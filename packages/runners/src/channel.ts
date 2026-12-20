import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { connect as netConnect, type Socket } from 'node:net';
import * as path from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  EnvironmentError,
  SchemaError,
  ToolUnavailableError,
} from '@unfold-lens/core';
import type { ChannelRequest, InteractiveChannel } from '@unfold-lens/plugin-sdk';
import { toFsPath } from '@unfold-lens/store';
import {
  DEFAULT_KILL_GRACE_MS,
  isSpawnNotFoundError,
  killProcessTree,
  resolveCommandForPlatform,
} from './process-utils.js';

export interface TranscriptEntry {
  readonly seq: number;
  readonly direction: 'outbound' | 'inbound';
  readonly timestamp: string;
  readonly protocol: 'dap' | 'lsp';
  readonly message: Readonly<Record<string, unknown>>;
}

export interface ManagedInteractiveChannel extends InteractiveChannel {
  readonly transcriptPath?: string;
}

/**
 * DAP / LSP 표준 `Content-Length` 헤더 프레이밍으로 JSON-RPC 메시지를 인코딩한다.
 */
export function encodeJsonRpcFrame(message: Readonly<Record<string, unknown>>): Buffer {
  const body = JSON.stringify(message);
  const bodyBuffer = Buffer.from(body, 'utf8');
  const header = Buffer.from(`Content-Length: ${bodyBuffer.byteLength}\r\n\r\n`, 'ascii');
  return Buffer.concat([header, bodyBuffer]);
}

const CRLF_SEP = Buffer.from('\r\n\r\n', 'ascii');
const LF_SEP = Buffer.from('\n\n', 'ascii');

/**
 * 임의 청크 경계와 멀티바이트 UTF-8을 안전하게 처리하는 증분 JSON-RPC 프레임 파서.
 */
export class JsonRpcFrameParser {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly onFrame: (message: Readonly<Record<string, unknown>>) => void;
  private readonly onProtocolError?: (error: Error) => void;

  constructor(
    onFrame: (message: Readonly<Record<string, unknown>>) => void,
    onProtocolError?: (error: Error) => void,
  ) {
    this.onFrame = onFrame;
    this.onProtocolError = onProtocolError;
  }

  push(chunk: Buffer | string): void {
    const incoming = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    if (incoming.byteLength === 0) return;
    this.buffer =
      this.buffer.byteLength === 0 ? incoming : Buffer.concat([this.buffer, incoming]);
    this.drain();
  }

  private drain(): void {
    while (true) {
      const crlfIdx = this.buffer.indexOf(CRLF_SEP);
      const lfIdx = this.buffer.indexOf(LF_SEP);

      let headerEnd = -1;
      let sepLength = 0;
      if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
        headerEnd = crlfIdx;
        sepLength = 4;
      } else if (lfIdx !== -1) {
        headerEnd = lfIdx;
        sepLength = 2;
      } else {
        return;
      }

      const headerText = this.buffer.subarray(0, headerEnd).toString('ascii');
      let contentLength = -1;
      for (const line of headerText.split(/\r?\n/)) {
        const colonIdx = line.indexOf(':');
        if (colonIdx === -1) continue;
        const name = line.slice(0, colonIdx).trim().toLowerCase();
        if (name === 'content-length') {
          const parsed = Number.parseInt(line.slice(colonIdx + 1).trim(), 10);
          if (Number.isSafeInteger(parsed) && parsed >= 0) {
            contentLength = parsed;
          }
        }
      }

      const bodyStart = headerEnd + sepLength;
      if (contentLength < 0) {
        this.buffer = this.buffer.subarray(bodyStart);
        this.onProtocolError?.(
          new SchemaError(`Missing or invalid Content-Length header in JSON-RPC frame: ${headerText}`),
        );
        continue;
      }

      const bodyEnd = bodyStart + contentLength;
      if (this.buffer.byteLength < bodyEnd) {
        return;
      }

      const bodyText = this.buffer.subarray(bodyStart, bodyEnd).toString('utf8');
      this.buffer = this.buffer.subarray(bodyEnd);

      try {
        const parsed: unknown = JSON.parse(bodyText);
        if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.onFrame(parsed as Readonly<Record<string, unknown>>);
        } else {
          this.onProtocolError?.(
            new SchemaError('JSON-RPC frame payload must be a JSON object'),
          );
        }
      } catch (err) {
        this.onProtocolError?.(
          new SchemaError(`Invalid JSON in JSON-RPC frame payload: ${(err as Error).message}`, {
            cause: err,
          }),
        );
      }
    }
  }
}


function spawnChannelProcess(
  command: readonly string[],
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  stdio: 'pipe' | 'ignore',
): Promise<ChildProcess> {
  if (command.length === 0 || command[0].trim().length === 0) {
    return Promise.reject(
      new SchemaError('Channel command must be a non-empty argument array', { path: 'command' }),
    );
  }
  const executable = resolveCommandForPlatform(command[0], process.platform, env);
  const args = command.slice(1);

  return new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    let child: ChildProcess;
    try {
      child = spawn(executable, args, {
        cwd: toFsPath(cwd),
        env: env as NodeJS.ProcessEnv,
        shell: false,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: stdio === 'pipe' ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
      });
    } catch (err) {
      if (isSpawnNotFoundError(err, executable, env)) {
        rejectPromise(
          new ToolUnavailableError(`Channel executable not found: ${command[0]}`, {
            tool: command[0],
            cause: err,
          }),
        );
      } else {
        rejectPromise(
          new EnvironmentError(`Failed to spawn channel command '${command[0]}'`, { cause: err }),
        );
      }
      return;
    }

    child.stderr?.resume();

    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      resolvePromise(child);
    });

    child.once('error', err => {
      if (settled) return;
      settled = true;
      if (isSpawnNotFoundError(err, executable, env)) {
        rejectPromise(
          new ToolUnavailableError(`Channel executable not found: ${command[0]}`, {
            tool: command[0],
            cause: err,
          }),
        );
      } else {
        rejectPromise(
          new EnvironmentError(`Channel process error for '${command[0]}': ${err.message}`, {
            cause: err,
          }),
        );
      }
    });
  });
}

function connectLoopbackWithRetry(
  port: number,
  timeoutMs: number,
  child?: ChildProcess,
): Promise<Socket> {
  const deadline = Date.now() + Math.max(200, timeoutMs);

  return new Promise((resolvePromise, rejectPromise) => {
    const attempt = (): void => {
      if (child && (child.exitCode !== null || child.signalCode !== null)) {
        rejectPromise(
          new EnvironmentError(
            `Channel adapter process exited before TCP port 127.0.0.1:${port} became ready (exitCode=${String(child.exitCode)})`,
          ),
        );
        return;
      }

      const socket = netConnect({ host: '127.0.0.1', port });
      const onConnect = (): void => {
        socket.off('error', onError);
        resolvePromise(socket);
      };
      const onError = (err: Error): void => {
        socket.off('connect', onConnect);
        socket.destroy();
        if (Date.now() >= deadline) {
          rejectPromise(
            new EnvironmentError(
              `Timed out connecting to ${port} on 127.0.0.1: ${err.message}`,
              { cause: err },
            ),
          );
          return;
        }
        const retryTimer = setTimeout(attempt, 50);
        retryTimer.unref?.();
      };

      socket.once('connect', onConnect);
      socket.once('error', onError);
    };

    attempt();
  });
}

function writeBufferToStream(writable: Writable, data: Buffer | string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    if (writable.destroyed || writable.writableEnded) {
      rejectPromise(new EnvironmentError('Interactive channel stream is closed'));
      return;
    }
    const onError = (err: Error): void => {
      writable.off('drain', onDrain);
      rejectPromise(new EnvironmentError(`Failed to write to channel stream: ${err.message}`, { cause: err }));
    };
    const onDrain = (): void => {
      writable.off('error', onError);
      resolvePromise();
    };

    writable.once('error', onError);
    const ok = writable.write(data);
    if (ok) {
      writable.off('error', onError);
      resolvePromise();
    } else {
      writable.once('drain', onDrain);
    }
  });
}

function closeWriteStream(stream: WriteStream): Promise<void> {
  if (stream.writableFinished || stream.destroyed) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const finish = (): void => {
      stream.off('finish', finish);
      stream.off('close', finish);
      stream.off('error', finish);
      resolve();
    };
    stream.once('finish', finish);
    stream.once('close', finish);
    stream.once('error', finish);
    stream.end();
  });
}

/**
 * DAP / LSP 양방향 JSON-RPC 채널(stdio 파이프 또는 로컬 루프백 TCP)을 연다 (`UL-RUN-002`).
 * `req.logDir`이 주어지면 송수신 원시 메시지를 `<logDir>/messages.jsonl`에 순번과 함께 기록한다.
 */
export async function openInteractiveChannel(
  req: ChannelRequest,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): Promise<ManagedInteractiveChannel> {
  if (req.protocol !== 'dap' && req.protocol !== 'lsp') {
    throw new SchemaError(`Unsupported channel protocol: ${String(req.protocol)}`, {
      path: 'protocol',
    });
  }

  let logStream: WriteStream | undefined;
  let transcriptPath: string | undefined;
  if (req.logDir !== undefined) {
    await mkdir(toFsPath(req.logDir), { recursive: true });
    transcriptPath = path.join(req.logDir, 'messages.jsonl');
    logStream = createWriteStream(toFsPath(transcriptPath), { flags: 'a' });
  }

  const mergedEnv: Record<string, string | undefined> = {
    ...baseEnv,
    ...(req.env ?? {}),
  };

  let child: ChildProcess | undefined;
  let socket: Socket | undefined;
  let readable: Readable;
  let writable: Writable;
  let transport: 'stdio' | 'tcp';

  try {
    if (req.port !== undefined) {
      if (!Number.isSafeInteger(req.port) || req.port <= 0 || req.port > 65535) {
        throw new SchemaError(`Invalid TCP port for interactive channel: ${String(req.port)}`, {
          path: 'port',
        });
      }
      transport = 'tcp';
      if (req.command.length > 0) {
        child = await spawnChannelProcess(req.command, req.targetRoot, mergedEnv, 'ignore');
      }
      socket = await connectLoopbackWithRetry(req.port, req.timeoutMs ?? 10_000, child);
      readable = socket;
      writable = socket;
    } else {
      transport = 'stdio';
      child = await spawnChannelProcess(req.command, req.targetRoot, mergedEnv, 'pipe');
      if (!child.stdout || !child.stdin) {
        throw new EnvironmentError('Spawned channel process did not expose stdio pipes');
      }
      readable = child.stdout;
      writable = child.stdin;
    }
  } catch (err) {
    if (child) {
      await killProcessTree(child, DEFAULT_KILL_GRACE_MS).catch(() => undefined);
    }
    if (logStream) {
      await closeWriteStream(logStream).catch(() => undefined);
    }
    throw err;
  }

  const handlers = new Set<(message: Readonly<Record<string, unknown>>) => void>();
  let seq = 0;
  let closed = false;
  let closingPromise: Promise<void> | undefined;
  let lifetimeTimer: ReturnType<typeof setTimeout> | undefined;

  const recordTranscript = (
    direction: 'outbound' | 'inbound',
    message: Readonly<Record<string, unknown>>,
  ): void => {
    if (!logStream || logStream.destroyed || logStream.writableEnded) return;
    seq += 1;
    const entry: TranscriptEntry = {
      seq,
      direction,
      timestamp: new Date().toISOString(),
      protocol: req.protocol,
      message,
    };
    logStream.write(`${JSON.stringify(entry)}\n`);
  };

  const parser = new JsonRpcFrameParser(message => {
    recordTranscript('inbound', message);
    for (const handler of Array.from(handlers)) {
      try {
        handler(message);
      } catch {
        // 개별 리스너 오류가 프로토콜 파서 루프를 중단시키지 않도록 보호한다.
      }
    }
  });

  const onData = (chunk: Buffer | string): void => {
    parser.push(chunk);
  };
  readable.on('data', onData);
  readable.on('error', () => {
    // 종료 과정의 파이프/소켓 오류로 인한 미처리 예외 방지
  });
  writable.on('error', () => {
    // 상대 프로세스 조기 종료 시 EPIPE 미처리 예외 방지
  });

  const close = (): Promise<void> => {
    if (closingPromise) return closingPromise;
    closed = true;
    if (lifetimeTimer !== undefined) {
      clearTimeout(lifetimeTimer);
      lifetimeTimer = undefined;
    }
    closingPromise = (async () => {
      readable.off('data', onData);
      handlers.clear();

      if (socket && !socket.destroyed) {
        socket.end();
        socket.destroy();
      } else if (!writable.destroyed && !writable.writableEnded) {
        writable.end();
      }

      if (child) {
        await killProcessTree(child, DEFAULT_KILL_GRACE_MS).catch(() => undefined);
      }

      if (logStream) {
        await closeWriteStream(logStream).catch(() => undefined);
      }
    })();
    return closingPromise;
  };

  if (req.timeoutMs !== undefined && req.timeoutMs > 0 && Number.isFinite(req.timeoutMs)) {
    lifetimeTimer = setTimeout(() => {
      void close();
    }, req.timeoutMs);
    lifetimeTimer.unref?.();
  }

  return {
    protocol: req.protocol,
    transport,
    ...(req.port !== undefined ? { port: req.port } : {}),
    ...(transcriptPath !== undefined ? { transcriptPath } : {}),
    async send(message: Readonly<Record<string, unknown>>): Promise<void> {
      if (closed) {
        throw new EnvironmentError('Cannot send message on a closed interactive channel');
      }
      recordTranscript('outbound', message);
      const frame = encodeJsonRpcFrame(message);
      await writeBufferToStream(writable, frame);
    },
    onMessage(handler: (message: Readonly<Record<string, unknown>>) => void): () => void {
      handlers.add(handler);
      return () => {
        handlers.delete(handler);
      };
    },
    close,
  };
}
