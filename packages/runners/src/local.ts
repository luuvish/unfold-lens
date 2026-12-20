import * as path from 'node:path';
import type {
  ChannelRequest,
  ExecutionRequest,
  ExecutionResult,
  Runner,
  RunnerAvailability,
} from '@unfold-lens/plugin-sdk';
import { getHostPlatform } from '@unfold-lens/store';
import { openInteractiveChannel, type ManagedInteractiveChannel } from './channel.js';
import {
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_MAX_OUTPUT_BYTES_WARN,
  DEFAULT_TIMEOUT_MS,
  buildHostEnvironment,
  dedupeLimits,
  getHostOsArch,
  parsePlatformString,
  prepareExecutionInput,
  spawnStreamingProcess,
} from './process-utils.js';

export interface LocalRunnerOptions {
  readonly name?: string;
  readonly defaultTimeoutMs?: number;
  readonly killGraceMs?: number;
  readonly maxOutputBytesWarn?: number;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
}

/**
 * 1차 로컬 실행 백엔드 (`UL-RUN-001`, `UL-RUN-002`, `UL-RUN-007`, `UL-ARCH-012`, `UL-ARCH-014`).
 * 호스트 OS에서 `spawn(cmd, args, { shell: false })`로 직접 실행하고,
 * 표준 출력/오류를 파일로 직접 스트리밍하며, 타임아웃 시 프로세스 트리를 종료한다.
 */
export class LocalRunner implements Runner {
  readonly kind = 'local' as const;
  readonly name: string;
  private readonly defaultTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly maxOutputBytesWarn: number;
  private readonly baseEnv: Readonly<Record<string, string | undefined>>;

  constructor(options: LocalRunnerOptions = {}) {
    this.name = options.name ?? 'local';
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.maxOutputBytesWarn = options.maxOutputBytesWarn ?? DEFAULT_MAX_OUTPUT_BYTES_WARN;
    this.baseEnv = options.baseEnv ?? process.env;
  }

  async probe(): Promise<RunnerAvailability> {
    const host = getHostOsArch();
    return {
      kind: 'local',
      available: true,
      platform: host.platform,
      details: {
        os: host.os,
        arch: host.arch,
        nodeVersion: process.version,
      },
    };
  }

  async execute(req: ExecutionRequest): Promise<ExecutionResult> {
    const prepared = prepareExecutionInput(req, this.baseEnv);
    const cwd = path.resolve(req.cwd ?? req.targetRoot);
    const stdoutPath = path.resolve(
      req.stdoutPath ?? path.join(req.outputDir, 'process', 'stdout'),
    );
    const stderrPath = path.resolve(
      req.stderrPath ?? path.join(req.outputDir, 'process', 'stderr'),
    );
    const timeoutMs = req.timeoutMs ?? req.profile?.timeoutMs ?? this.defaultTimeoutMs;

    const procResult = await spawnStreamingProcess({
      command: prepared.effectiveCommand,
      cwd,
      env: prepared.mergedEnv,
      stdoutPath,
      stderrPath,
      timeoutMs,
      killGraceMs: this.killGraceMs,
      maxOutputBytesWarn: this.maxOutputBytesWarn,
    });

    const environment = buildHostEnvironment({
      runner: 'local',
      toolchains: req.toolchain?.toolchains,
      lockfileHashes: req.toolchain?.lockfileHashes,
    });

    const extraLimits: string[] = [];
    const requestedPlatform = req.platform ?? req.profile?.platform;
    if (requestedPlatform !== undefined && requestedPlatform.trim().length > 0) {
      const normalizedRequested = parsePlatformString(requestedPlatform).platform;
      const hostPlatform = getHostPlatform();
      if (normalizedRequested !== hostPlatform) {
        extraLimits.push(
          `Executed on host platform (${hostPlatform}) instead of requested target platform (${normalizedRequested}); do not generalize host-only behavior to target platform.`,
        );
      }
    }

    const limits = dedupeLimits([
      req.toolchain?.limits,
      prepared.envWarnings,
      extraLimits,
      procResult.limits,
    ]);

    return {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      timedOut: procResult.timedOut,
      startedAt: procResult.startedAt,
      finishedAt: procResult.finishedAt,
      stdoutPath,
      stderrPath,
      environment,
      recordedEnv: prepared.recordedEnv,
      limits,
    };
  }

  openChannel(req: ChannelRequest): Promise<ManagedInteractiveChannel> {
    return openInteractiveChannel(req, this.baseEnv);
  }
}
