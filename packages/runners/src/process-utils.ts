import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  createWriteStream,
  existsSync,
  statSync,
} from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import {
  EnvironmentError,
  SchemaError,
  ToolUnavailableError,
  type ExecutionEnvironment,
} from '@unfold-lens/core';
import type { ExecutionRequest } from '@unfold-lens/plugin-sdk';
import {
  filterRecordedEnv,
  getHostPlatform,
  toFsPath,
} from '@unfold-lens/store';

export const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_KILL_GRACE_MS = 500;
export const DEFAULT_MAX_OUTPUT_BYTES_WARN = 64 * 1024 * 1024;

export interface ParsedPlatform {
  readonly os: string;
  readonly arch: string;
  readonly platform: string;
}

export function normalizeOsName(rawOs: string): string {
  const lower = rawOs.trim().toLowerCase();
  if (lower === 'win32' || lower === 'win' || lower === 'windows') return 'windows';
  if (lower === 'macos' || lower === 'osx' || lower === 'darwin') return 'darwin';
  return lower;
}

export function normalizeArchName(rawArch: string): string {
  const lower = rawArch.trim().toLowerCase();
  if (lower === 'x64' || lower === 'x86_64' || lower === 'amd64') return 'amd64';
  if (lower === 'aarch64' || lower === 'arm64') return 'arm64';
  return lower;
}

/**
 * `<os>-<arch>` 또는 `<os>/<arch>` 플랫폼 문자열을 정규화해 분해한다.
 */
export function parsePlatformString(rawPlatform: string): ParsedPlatform {
  const trimmed = rawPlatform.trim();
  const sep = trimmed.includes('/') ? '/' : '-';
  const parts = trimmed.split(sep).filter(part => part.length > 0);
  if (parts.length !== 2) {
    throw new SchemaError(`Invalid platform string (expected <os>-<arch> or <os>/<arch>): ${rawPlatform}`, {
      path: 'platform',
    });
  }
  const os = normalizeOsName(parts[0]);
  const arch = normalizeArchName(parts[1]);
  return {
    os,
    arch,
    platform: `${os}-${arch}`,
  };
}

export function getHostOsArch(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): ParsedPlatform {
  return parsePlatformString(getHostPlatform(platform, arch));
}

export function buildHostEnvironment(options: {
  readonly runner: ExecutionEnvironment['runner'];
  readonly toolchains?: Readonly<Record<string, string>>;
  readonly lockfileHashes?: Readonly<Record<string, string>>;
  readonly emulated?: boolean;
  readonly emulator?: string;
  readonly containerImage?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: string;
}): ExecutionEnvironment {
  const host = getHostOsArch(options.platform, options.arch);
  const hasToolchains =
    options.toolchains !== undefined && Object.keys(options.toolchains).length > 0;
  const hasLockfiles =
    options.lockfileHashes !== undefined && Object.keys(options.lockfileHashes).length > 0;

  return {
    os: host.os,
    arch: host.arch,
    osVersion: `node ${process.version} (${options.platform ?? process.platform}/${options.arch ?? process.arch})`,
    runner: options.runner,
    emulated: options.emulated ?? false,
    ...(options.emulator !== undefined ? { emulator: options.emulator } : {}),
    ...(options.containerImage !== undefined ? { containerImage: options.containerImage } : {}),
    ...(hasToolchains ? { toolchains: { ...options.toolchains } } : {}),
    ...(hasLockfiles ? { lockfileHashes: { ...options.lockfileHashes } } : {}),
  };
}

/**
 * 플랫폼별 `PATH`에서 실행 파일 경로를 해석한다 (`UL-ARCH-014`).
 * - Windows: 확장자가 생략된 실행 파일 이름을 `PATH`의 `.exe`로 보조 해석한다.
 * - POSIX: 경로 구분자(`/`)가 없는 bare 명령을 `PATH`에서 순차 탐색해 실행 가능한
 *   일반 파일(심볼릭 링크 대상 포함) 경로를 반환한다. 선행 `PATH` 항목이 `EPERM`/`EACCES`/`ENOENT`로
 *   차단돼도 건너뛰어 `posix_spawnp`의 조기 `EPERM` 실패를 방지한다. 일치 항목이 없으면
 *   원래 `command`를 그대로 반환한다.
 */
export function resolveCommandForPlatform(
  command: string,
  platform: NodeJS.Platform = process.platform,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (command.length === 0) return command;

  if (platform === 'win32') {
    if (path.win32.extname(command).length > 0) return command;
    if (command.includes('\\') || command.includes('/')) {
      const withExe = `${command}.exe`;
      return existsSync(toFsPath(withExe, platform)) ? withExe : command;
    }

    const rawPath = env.PATH ?? env.Path ?? '';
    for (const dir of rawPath.split(';')) {
      const trimmed = dir.trim().replace(/^"|"$/g, '');
      if (trimmed.length === 0) continue;
      const candidate = path.win32.join(trimmed, `${command}.exe`);
      if (existsSync(toFsPath(candidate, platform))) {
        return candidate;
      }
    }
    return command;
  }

  // POSIX: 경로 구분자('/')가 포함된 명령은 PATH 탐색 대상이 아니므로 그대로 반환한다.
  if (command.includes('/')) return command;

  const rawPath = env.PATH ?? '';
  if (rawPath.length === 0) return command;

  for (const dir of rawPath.split(':')) {
    if (dir.length === 0) continue;
    const joined = path.posix.join(dir, command);
    const candidate = joined.includes('/') ? joined : `./${joined}`;
    const fsCandidate = toFsPath(candidate, platform);
    try {
      const info = statSync(fsCandidate);
      if (!info.isFile()) continue;
      accessSync(fsCandidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // ENOENT / EACCES / EPERM / ENOTDIR 등 접근 불가 PATH 디렉터리는 건너뛴다.
      continue;
    }
  }
  return command;
}

export interface PreparedExecutionInput {
  readonly effectiveCommand: readonly string[];
  readonly mergedEnv: Readonly<Record<string, string | undefined>>;
  readonly injectedEnv: Readonly<Record<string, string>>;
  readonly injectedEnvKeys: readonly string[];
  readonly recordedEnv: Readonly<Record<string, string>>;
  readonly blockedEnvKeys: readonly string[];
  readonly envWarnings: readonly string[];
}

/**
 * `profile.env` → `toolchain.env` → `req.env` 순서로 실행 환경과 인자 접두사를 결합하고
 * `filterRecordedEnv`로 `at.env` 기록 대상과 민감 키 차단을 계산한다 (`UL-SAFE-002`).
 */
export function prepareExecutionInput(
  req: Pick<ExecutionRequest, 'command' | 'env' | 'allowedEnvKeys' | 'profile' | 'toolchain'>,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
): PreparedExecutionInput {
  const prefix = req.toolchain?.commandPrefix ?? [];
  const effectiveCommand = [...prefix, ...req.command];
  if (effectiveCommand.length === 0 || effectiveCommand[0].trim().length === 0) {
    throw new SchemaError('Execution command must be a non-empty argument array', {
      path: 'command',
    });
  }

  const injectedEnv: Record<string, string> = {};
  for (const source of [req.profile?.env, req.toolchain?.env, req.env]) {
    if (!source) continue;
    for (const [key, value] of Object.entries(source)) {
      injectedEnv[key] = value;
    }
  }

  const mergedEnv: Record<string, string | undefined> = {
    ...baseEnv,
    ...injectedEnv,
  };
  // `mise` 프로바이더 사용 시 호스트 셸의 `__MISE_*` 및 `MISE_SHELL`을 제거해 격리 실행 경고·오염을 차단한다.
  if (req.toolchain?.provider === 'mise') {
    for (const key of Object.keys(mergedEnv)) {
      if (/^__MISE_/i.test(key) || key === 'MISE_SHELL' || key.toUpperCase() === 'MISE_SHELL') {
        delete mergedEnv[key];
      }
    }
  }
  const injectedEnvKeys = Object.keys(injectedEnv).sort();
  const filtered = filterRecordedEnv(mergedEnv, {
    allowedEnvKeys: req.allowedEnvKeys,
    injectedEnvKeys,
  });

  return {
    effectiveCommand,
    mergedEnv,
    injectedEnv,
    injectedEnvKeys,
    recordedEnv: filtered.env,
    blockedEnvKeys: filtered.blockedKeys,
    envWarnings: filtered.warnings,
  };
}

export function dedupeLimits(lists: readonly (readonly string[] | undefined)[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of lists) {
    if (!list) continue;
    for (const item of list) {
      const trimmed = item.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function getErrnoCode(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function hasPathSeparator(command: string): boolean {
  return command.includes('/') || command.includes('\\');
}

/**
 * 명령 실행 파일이 현재 호스트의 파일시스템 또는 읽기 가능한 `PATH` 항목에 존재하는지 확인한다.
 * 일부 `PATH` 항목 접근이 샌드박스 등으로 `EPERM` 차단된 환경에서 미설치 명령의 `spawn EPERM`을
 * `ToolUnavailableError`(`notFound`)로 정확히 판별하기 위해 사용한다.
 */
export function isCommandPresentOnHost(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (hasPathSeparator(command)) {
    try {
      if (existsSync(toFsPath(command, platform))) return true;
      if (platform === 'win32' && path.win32.extname(command).length === 0) {
        return existsSync(toFsPath(`${command}.exe`, platform));
      }
    } catch {
      return false;
    }
    return false;
  }

  const sep = platform === 'win32' ? ';' : ':';
  const rawPath = (platform === 'win32' ? env.PATH ?? env.Path : env.PATH) ?? '';
  const extensions =
    platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : [''];

  for (const dir of rawPath.split(sep)) {
    const trimmed = dir.trim().replace(/^"|"$/g, '');
    if (trimmed.length === 0) continue;
    for (const ext of extensions) {
      const candidate =
        platform === 'win32'
          ? path.win32.join(trimmed, command.endsWith(ext) ? command : `${command}${ext}`)
          : path.posix.join(trimmed, command);
      try {
        if (existsSync(toFsPath(candidate, platform))) {
          return true;
        }
      } catch {
        // 접근이 제한된 PATH 디렉터리는 건너뛴다.
      }
    }
  }
  return false;
}

export function isSpawnNotFoundError(
  err: unknown,
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const code = getErrnoCode(err);
  if (code === 'ENOENT') return true;
  if (code === 'EPERM' || code === 'EACCES') {
    return !isCommandPresentOnHost(command, env);
  }
  return false;
}

function waitForChildExit(child: ChildProcess, maxWaitMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise(resolve => {
    let settled = false;
    const done = (exited: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      child.off('close', onExit);
      resolve(exited);
    };
    const onExit = (): void => done(true);
    const timer = setTimeout(() => done(false), Math.max(0, maxWaitMs));
    timer.unref?.();
    child.once('exit', onExit);
    child.once('close', onExit);
  });
}

function runWindowsTaskkill(pid: number): Promise<boolean> {
  return new Promise(resolve => {
    const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      shell: false,
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => resolve(false));
    killer.once('close', code => resolve(code === 0));
  });
}

/**
 * 자식 프로세스 트리를 플랫폼별로 안전하게 종료한다 (`UL-RUN-007`).
 * - POSIX: 음수 프로세스 그룹 ID(`-pid`)에 `SIGTERM` 후 유예 시간 뒤 `SIGKILL` 전송
 * - Windows: `taskkill /PID <pid> /T /F` 후 실패 시 `child.kill()` 폴백
 */
export async function killProcessTree(
  child: ChildProcess,
  graceMs = DEFAULT_KILL_GRACE_MS,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (platform === 'win32') {
    const killed = await runWindowsTaskkill(pid);
    if (!killed) {
      try {
        child.kill();
      } catch {
        // 이미 종료된 경우 무시
      }
    }
    await waitForChildExit(child, graceMs);
    return;
  }

  const sendPosixSignal = (signal: NodeJS.Signals): void => {
    try {
      process.kill(-pid, signal);
    } catch (err) {
      if (getErrnoCode(err) !== 'ESRCH') {
        try {
          child.kill(signal);
        } catch {
          // 이미 종료된 경우 무시
        }
        return;
      }
      try {
        child.kill(signal);
      } catch {
        // 이미 종료된 경우 무시
      }
    }
  };

  sendPosixSignal('SIGTERM');
  const exited = await waitForChildExit(child, graceMs);
  if (!exited && child.exitCode === null && child.signalCode === null) {
    sendPosixSignal('SIGKILL');
    await waitForChildExit(child, graceMs);
  }
}

export interface SpawnStreamingOptions {
  readonly command: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly timeoutMs?: number;
  readonly killGraceMs?: number;
  readonly maxOutputBytesWarn?: number;
  readonly detached?: boolean;
  readonly onTimeout?: (child: ChildProcess) => Promise<void> | void;
}

export interface SpawnStreamingResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly stdoutBytes: number;
  readonly stderrBytes: number;
  readonly limits: readonly string[];
}

function closeStreamCleanly(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  if (stream.writableFinished || stream.destroyed) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const finish = (): void => {
      stream.off('close', finish);
      stream.off('finish', finish);
      stream.off('error', finish);
      resolve();
    };
    stream.once('close', finish);
    stream.once('finish', finish);
    stream.once('error', finish);
    stream.end();
  });
}

function waitStreamFinish(stream: ReturnType<typeof createWriteStream>): Promise<void> {
  if (stream.writableFinished || stream.destroyed) {
    return Promise.resolve();
  }
  return new Promise(resolve => {
    const finish = (): void => {
      stream.off('close', finish);
      stream.off('finish', finish);
      stream.off('error', finish);
      resolve();
    };
    stream.once('close', finish);
    stream.once('finish', finish);
    stream.once('error', finish);
  });
}

/**
 * `spawn(cmd, args, { shell: false })`로 외부 명령을 실행하며 `stdout`/`stderr`를
 * 메모리 버퍼에 쌓지 않고 파일로 직접 스트리밍한다 (`UL-ARCH-012`, `UL-ARCH-014`, `UL-RUN-007`).
 * 대상 명령의 0이 아닌 종료 코드(`TargetRuntimeFailure`)는 오류로 던지지 않고 정상 결과로 반환한다.
 */
export async function spawnStreamingProcess(
  options: SpawnStreamingOptions,
): Promise<SpawnStreamingResult> {
  if (options.command.length === 0 || options.command[0].trim().length === 0) {
    throw new SchemaError('Execution command must be a non-empty argument array', {
      path: 'command',
    });
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
  const maxOutputBytesWarn = options.maxOutputBytesWarn ?? DEFAULT_MAX_OUTPUT_BYTES_WARN;
  const detached = options.detached ?? process.platform !== 'win32';

  await Promise.all([
    mkdir(toFsPath(path.dirname(options.stdoutPath)), { recursive: true }),
    mkdir(toFsPath(path.dirname(options.stderrPath)), { recursive: true }),
  ]);

  const stdoutStream = createWriteStream(toFsPath(options.stdoutPath));
  const stderrStream = createWriteStream(toFsPath(options.stderrPath));

  const executable = resolveCommandForPlatform(options.command[0], process.platform, options.env);
  const args = options.command.slice(1);
  const startedAt = new Date().toISOString();

  return new Promise<SpawnStreamingResult>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let child: ChildProcess | undefined;

    const cleanupTimer = (): void => {
      if (timeoutHandle !== undefined) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }
    };

    const fail = async (err: unknown): Promise<void> => {
      if (settled) return;
      settled = true;
      cleanupTimer();
      if (child) {
        await killProcessTree(child, killGraceMs).catch(() => undefined);
      }
      await Promise.all([
        closeStreamCleanly(stdoutStream),
        closeStreamCleanly(stderrStream),
      ]);
      rejectPromise(err);
    };

    const onStreamError = (label: string) => (streamErr: Error): void => {
      void fail(
        new EnvironmentError(`Failed to stream ${label} to disk: ${streamErr.message}`, {
          cause: streamErr,
          details: { stream: label },
        }),
      );
    };
    stdoutStream.once('error', onStreamError('stdout'));
    stderrStream.once('error', onStreamError('stderr'));

    try {
      child = spawn(executable, args, {
        cwd: toFsPath(options.cwd),
        env: options.env as NodeJS.ProcessEnv,
        shell: false,
        windowsHide: true,
        detached,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (spawnErr) {
      if (isSpawnNotFoundError(spawnErr, executable, options.env)) {
        void fail(
          new ToolUnavailableError(`Executable not found: ${options.command[0]}`, {
            tool: options.command[0],
            cause: spawnErr,
          }),
        );
      } else {
        void fail(
          new EnvironmentError(`Failed to spawn command '${options.command[0]}'`, {
            cause: spawnErr,
            details: { command: options.command[0] },
          }),
        );
      }
      return;
    }

    if (child.stdout) {
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.byteLength;
      });
      child.stdout.pipe(stdoutStream);
    } else {
      stdoutStream.end();
    }

    if (child.stderr) {
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.byteLength;
      });
      child.stderr.pipe(stderrStream);
    } else {
      stderrStream.end();
    }

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        const activeChild = child;
        if (!activeChild) return;
        void Promise.resolve(options.onTimeout?.(activeChild))
          .catch(() => undefined)
          .then(() => killProcessTree(activeChild, killGraceMs));
      }, timeoutMs);
      timeoutHandle.unref?.();
    }

    child.once('error', spawnErr => {
      const code = getErrnoCode(spawnErr);
      if (isSpawnNotFoundError(spawnErr, executable, options.env)) {
        void fail(
          new ToolUnavailableError(`Executable not found: ${options.command[0]}`, {
            tool: options.command[0],
            cause: spawnErr,
          }),
        );
      } else {
        void fail(
          new EnvironmentError(`Process error while running '${options.command[0]}': ${spawnErr.message}`, {
            cause: spawnErr,
            details: { command: options.command[0], code },
          }),
        );
      }
    });

    child.once('close', (exitCode, signal) => {
      if (settled) return;
      settled = true;
      cleanupTimer();

      void Promise.all([
        waitStreamFinish(stdoutStream),
        waitStreamFinish(stderrStream),
      ]).then(() => {
        const finishedAt = new Date().toISOString();
        const limits: string[] = [];
        if (timedOut) {
          limits.push(
            `Execution timed out after ${timeoutMs}ms and the child process tree was terminated.`,
          );
        }
        if (stdoutBytes > maxOutputBytesWarn) {
          limits.push(
            `stdout stream size (${stdoutBytes} bytes) exceeded warning threshold (${maxOutputBytesWarn} bytes).`,
          );
        }
        if (stderrBytes > maxOutputBytesWarn) {
          limits.push(
            `stderr stream size (${stderrBytes} bytes) exceeded warning threshold (${maxOutputBytesWarn} bytes).`,
          );
        }

        resolvePromise({
          exitCode: exitCode ?? null,
          signal: signal ?? null,
          timedOut,
          startedAt,
          finishedAt,
          stdoutBytes,
          stderrBytes,
          limits,
        });
      });
    });
  });
}

export interface SmallCommandCapture {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly notFound: boolean;
  readonly error?: Error;
}

/**
 * `probe()`나 이미지 digest 조회 같은 소형 보조 명령을 `shell: false`로 실행한다.
 */
export function execSmallCapture(
  cmd: string,
  args: readonly string[],
  options: { readonly timeoutMs?: number; readonly env?: Readonly<Record<string, string | undefined>> } = {},
): Promise<SmallCommandCapture> {
  return new Promise(resolve => {
    const env = options.env ?? process.env;
    const executable = resolveCommandForPlatform(cmd, process.platform, env);
    try {
      execFile(
        executable,
        [...args],
        {
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          timeout: options.timeoutMs ?? 10_000,
          maxBuffer: 4 * 1024 * 1024,
          env: env as NodeJS.ProcessEnv,
        },
        (error, stdout, stderr) => {
          const out = typeof stdout === 'string' ? stdout : '';
          const errText = typeof stderr === 'string' ? stderr : '';
          if (error) {
            resolve({
              ok: false,
              exitCode: typeof error.code === 'number' ? error.code : null,
              stdout: out,
              stderr: errText || error.message,
              notFound: isSpawnNotFoundError(error, executable, env),
              error,
            });
            return;
          }
          resolve({
            ok: true,
            exitCode: 0,
            stdout: out,
            stderr: errText,
            notFound: false,
          });
        },
      );
    } catch (syncErr) {
      const error = syncErr instanceof Error ? syncErr : new Error(String(syncErr));
      resolve({
        ok: false,
        exitCode: null,
        stdout: '',
        stderr: error.message,
        notFound: isSpawnNotFoundError(syncErr, executable, env),
        error,
      });
    }
  });
}
