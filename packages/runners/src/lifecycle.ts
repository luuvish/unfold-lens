import { lstat, mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import {
  SchemaError,
  isValidCommitHash,
  isValidScenarioId,
  recordId,
  type BuildRecord,
  type EnvProfile,
  type IndexRecord,
  type ProducerAtBase,
  type RunRecord,
} from '@unfold-lens/core';
import type {
  ExecutionRequest,
  ExecutionResult,
  ResolvedToolchain,
  Runner,
} from '@unfold-lens/plugin-sdk';
import {
  assertSafeRelativePosixPath,
  filterRecordedEnv,
  formatRunTimestamp,
  getBuildDir,
  getHostPlatform,
  getIndexDir,
  getRunsDir,
  toFsPath,
  type AcquireWriteLockOptions,
  type AfterRunVerificationResult,
  type LensStore,
} from '@unfold-lens/store';
import { dedupeLimits, parsePlatformString } from './process-utils.js';

export type ProducerRecordKind = 'index' | 'build' | 'run';
export type ProducerRecord = IndexRecord | BuildRecord | RunRecord;

export interface ExecuteWithIntegrityBaseOptions {
  readonly store: LensStore;
  readonly runner: Runner;
  readonly commit: string;
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly allowedEnvKeys?: readonly string[];
  readonly timeoutMs?: number;
  readonly network?: 'none' | 'default';
  readonly platform?: string;
  readonly containerImage?: string;
  readonly profile?: EnvProfile;
  readonly toolchain?: ResolvedToolchain;
  readonly allowedExceptionPaths?: readonly string[];
  readonly lockOptions?: AcquireWriteLockOptions;
  readonly tool?: string;
  readonly toolVersion?: string;
  readonly from?: string;
  readonly extraLimits?: readonly string[];
}

export interface ExecuteRunWithIntegrityOptions extends ExecuteWithIntegrityBaseOptions {
  readonly kind: 'run';
  readonly scenario: string;
  /** 미지정 시 `YYYYMMDDTHHMMSSZ` (충돌 시 `-01`, `-02` 접미사) 자동 생성 (`UL-DATA-003`). */
  readonly runId?: string;
}

export interface ExecuteBuildWithIntegrityOptions extends ExecuteWithIntegrityBaseOptions {
  readonly kind: 'build';
  readonly configuration: string;
}

export interface ExecuteIndexWithIntegrityOptions extends ExecuteWithIntegrityBaseOptions {
  readonly kind: 'index';
  /** 플랫폼 비의존 색인은 `'any'`, 미지정 시 실행 플랫폼을 사용한다. */
  readonly indexPlatform?: string;
}

export type ExecuteWithIntegrityOptions =
  | ExecuteRunWithIntegrityOptions
  | ExecuteBuildWithIntegrityOptions
  | ExecuteIndexWithIntegrityOptions;

export interface ExecuteWithIntegrityResult<TRecord extends ProducerRecord = ProducerRecord> {
  readonly record: TRecord;
  readonly recordId: string;
  readonly execution: ExecutionResult;
  readonly verification: AfterRunVerificationResult;
  readonly outputDir: string;
  readonly relativeDirectory: string;
  readonly runId?: string;
  /** 대상 프로세스의 0이 아닌 종료 코드(`TargetRuntimeFailure`) 여부. 도구 오류가 아닌 정상 관찰이다 (`UL-ARCH-010`). */
  readonly targetRuntimeFailure: boolean;
  readonly envWarnings: readonly string[];
}

async function pathExists(hostPath: string): Promise<boolean> {
  try {
    await lstat(toFsPath(hostPath));
    return true;
  } catch {
    return false;
  }
}

async function allocateRunId(
  store: LensStore,
  commit: string,
  scenario: string,
  requestedRunId?: string,
): Promise<string> {
  if (requestedRunId !== undefined) {
    if (
      requestedRunId.trim().length === 0 ||
      requestedRunId === '.' ||
      requestedRunId === '..' ||
      requestedRunId.includes('/') ||
      requestedRunId.includes('\\')
    ) {
      throw new SchemaError(`Invalid runId segment: ${requestedRunId}`, { path: 'runId' });
    }
    return requestedRunId;
  }

  const baseStamp = formatRunTimestamp();
  const baseDir = getRunsDir(store.targetRoot, commit, scenario, baseStamp);
  if (!(await pathExists(baseDir))) {
    return baseStamp;
  }
  for (let suffix = 1; suffix <= 999; suffix++) {
    const candidate = `${baseStamp}-${String(suffix).padStart(2, '0')}`;
    const candidateDir = getRunsDir(store.targetRoot, commit, scenario, candidate);
    if (!(await pathExists(candidateDir))) {
      return candidate;
    }
  }
  throw new SchemaError(`Could not allocate unique runId under runs/${commit}/${scenario}`, {
    path: 'runId',
  });
}

function sanitizeDirSegment(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replaceAll('\\', '/')
    .split('/')
    .pop()
    ?.replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return fallback;
  }
  return cleaned;
}

/**
 * 모든 실행 Runner의 6단계 공통 생명주기 래퍼 (`UL-ARCH-010`, `UL-ARCH-012`, `UL-ARCH-013`, `UL-RUN-002`, `UL-RUN-007`, `UL-SAFE-001`, `UL-SAFE-002`).
 *
 * 1. `store.acquireWriteLock()` — 대상 저장소 단위 쓰기 락 획득
 * 2. `store.assertCleanBeforeRun(commit)` — 사전 git 무결성 검사 (`IntegrityError` 종료 코드 2)
 * 3. 도구체인·프로필·요청 환경 변수와 명령 인자 준비 및 출력 디렉터리 생성
 * 4. `runner.execute()` — `stdout`/`stderr` 파일 직접 스트리밍 및 타임아웃 프로세스 트리 종료 (`TargetRuntimeFailure` 정상 수용)
 * 5. `store.verifyAfterRunAndCleanup()` — 사후 무결성 대조 및 신규 예외 뒤처리 (위반 시 미복원 `IntegrityError`, 무효 레코드 미발행)
 * 6. 불변 `index`/`build`/`run` 산출 레코드 발행 및 `store.putRecord()` 저장 (`at.environment`, `filterRecordedEnv` 적용 `at.env`)
 */
export function executeWithIntegrity(
  options: ExecuteRunWithIntegrityOptions,
): Promise<ExecuteWithIntegrityResult<RunRecord>>;
export function executeWithIntegrity(
  options: ExecuteBuildWithIntegrityOptions,
): Promise<ExecuteWithIntegrityResult<BuildRecord>>;
export function executeWithIntegrity(
  options: ExecuteIndexWithIntegrityOptions,
): Promise<ExecuteWithIntegrityResult<IndexRecord>>;
export async function executeWithIntegrity(
  options: ExecuteWithIntegrityOptions,
): Promise<ExecuteWithIntegrityResult> {
  if (!isValidCommitHash(options.commit)) {
    throw new SchemaError(
      `commit must be a full lowercase hex commit hash (40 or 64 chars): ${String(options.commit)}`,
      { path: 'commit' },
    );
  }
  if (options.kind === 'run' && !isValidScenarioId(options.scenario)) {
    throw new SchemaError(`Invalid scenario id slug: ${String(options.scenario)}`, {
      path: 'scenario',
    });
  }
  if (options.kind === 'build' && options.configuration.trim().length === 0) {
    throw new SchemaError('Build configuration must be a non-empty string', {
      path: 'configuration',
    });
  }

  const effectiveCommand = [
    ...(options.toolchain?.commandPrefix ?? []),
    ...options.command,
  ];
  if (effectiveCommand.length === 0 || effectiveCommand[0].trim().length === 0) {
    throw new SchemaError('Execution command must be a non-empty argument array', {
      path: 'command',
    });
  }

  const allowedExceptions = options.allowedExceptionPaths ?? [];

  // 1단계: 대상 저장소 단위 쓰기 락 획득
  const lock = await options.store.acquireWriteLock(options.lockOptions);

  try {
    // 2단계: 사전 무결성 검사
    const before = await options.store.assertCleanBeforeRun(options.commit, allowedExceptions);

    // 3단계: 준비된 env/args·설정 결합 및 산출 디렉터리 준비
    const envConfig = await options.store.loadEnvConfig();
    const combinedAllowedEnvKeys = Array.from(
      new Set<string>([
        ...(envConfig?.allowedEnvKeys ?? []),
        ...(options.allowedEnvKeys ?? []),
      ]),
    );

    const preparedEnv: Record<string, string> = {
      ...(options.profile?.env ?? {}),
      ...(options.toolchain?.env ?? {}),
      ...(options.env ?? {}),
    };
    const injectedEnvKeys = Object.keys(preparedEnv).sort();

    // Runner가 commandPrefix를 중복 결합하지 않도록 commandPrefix만 제거한 메타데이터 사본을 전달한다.
    const forwardedToolchain: ResolvedToolchain | undefined = options.toolchain
      ? {
          provider: options.toolchain.provider,
          env: options.toolchain.env,
          toolchains: options.toolchain.toolchains,
          lockfileHashes: options.toolchain.lockfileHashes,
          ...(options.toolchain.limits !== undefined ? { limits: options.toolchain.limits } : {}),
        }
      : undefined;

    const tool =
      options.tool?.trim() ||
      path.basename(effectiveCommand[0]) ||
      effectiveCommand[0];

    let outputDir: string;
    let relativeDirectory: string;
    let runId: string | undefined;
    let requestedPlatform = options.platform ?? options.profile?.platform;
    if (requestedPlatform !== undefined && requestedPlatform !== 'any') {
      requestedPlatform = parsePlatformString(requestedPlatform).platform;
    }

    if (options.kind === 'run') {
      runId = await allocateRunId(options.store, options.commit, options.scenario, options.runId);
      relativeDirectory = assertSafeRelativePosixPath(
        `runs/${options.commit}/${options.scenario}/${runId}`,
        'directory',
      );
      outputDir = getRunsDir(options.store.targetRoot, options.commit, options.scenario, runId);
    } else if (options.kind === 'build') {
      const buildPlatform = requestedPlatform ?? getHostPlatform();
      const safeConfig = sanitizeDirSegment(options.configuration, 'default');
      relativeDirectory = assertSafeRelativePosixPath(
        `build/${options.commit}/${buildPlatform}/${safeConfig}`,
        'directory',
      );
      outputDir = getBuildDir(
        options.store.targetRoot,
        options.commit,
        buildPlatform,
        safeConfig,
        envConfig,
      );
    } else {
      const indexPlatform =
        options.indexPlatform ?? requestedPlatform ?? getHostPlatform();
      const toolSegment = sanitizeDirSegment(tool, 'index');
      relativeDirectory = assertSafeRelativePosixPath(
        `index/${options.commit}/${indexPlatform}/${toolSegment}`,
        'directory',
      );
      outputDir = getIndexDir(
        options.store.targetRoot,
        options.commit,
        indexPlatform,
        toolSegment,
      );
    }

    const stdoutPath = path.join(outputDir, 'process', 'stdout');
    const stderrPath = path.join(outputDir, 'process', 'stderr');
    await mkdir(toFsPath(path.dirname(stdoutPath)), { recursive: true });

    const executionRequest: ExecutionRequest = {
      targetRoot: options.store.targetRoot,
      commit: options.commit,
      command: effectiveCommand,
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(Object.keys(preparedEnv).length > 0 ? { env: preparedEnv } : {}),
      ...(combinedAllowedEnvKeys.length > 0 ? { allowedEnvKeys: combinedAllowedEnvKeys } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      outputDir,
      stdoutPath,
      stderrPath,
      network: options.network ?? (options.kind === 'run' ? 'none' : 'default'),
      ...(requestedPlatform !== undefined && requestedPlatform !== 'any'
        ? { platform: requestedPlatform }
        : {}),
      ...(options.containerImage !== undefined ? { containerImage: options.containerImage } : {}),
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
      ...(forwardedToolchain !== undefined ? { toolchain: forwardedToolchain } : {}),
    };

    // 4단계: Runner.execute 호출 (stdout/stderr 스트리밍, 타임아웃 트리 종료, TargetRuntimeFailure 정상 수용)
    const execution = await options.runner.execute(executionRequest);

    // 5단계: 사후 무결성 대조 및 신규 예외 항목 정리 (위반 시 미복원 IntegrityError, 6단계 미진입)
    const verification = await options.store.verifyAfterRunAndCleanup(before, allowedExceptions);

    // 6단계: 불변 산출 레코드 발행 및 저장 (`at.environment`, `filterRecordedEnv` 이중 방어)
    const defensiveEnvFilter = filterRecordedEnv(execution.recordedEnv, {
      allowedEnvKeys: combinedAllowedEnvKeys,
      injectedEnvKeys,
    });
    const injectedKeyCheck = filterRecordedEnv(preparedEnv, {
      allowedEnvKeys: combinedAllowedEnvKeys,
      injectedEnvKeys,
    });
    const envWarnings = dedupeLimits([defensiveEnvFilter.warnings, injectedKeyCheck.warnings]);

    const timeoutLimits =
      execution.timedOut && !execution.limits.some(item => /timed out/i.test(item))
        ? ['Execution timed out and child process tree was terminated.']
        : [];

    const recordLimits = dedupeLimits([
      options.toolchain?.limits,
      execution.limits,
      timeoutLimits,
      options.extraLimits,
    ]);

    const toolVersion =
      options.toolVersion?.trim() ||
      execution.environment.toolchains?.[tool] ||
      options.toolchain?.toolchains?.[tool] ||
      'unknown';

    const baseAt: ProducerAtBase = {
      tool,
      version: toolVersion,
      command: effectiveCommand,
      exitCode: execution.exitCode,
      startedAt: execution.startedAt,
      finishedAt: execution.finishedAt,
      ...(execution.timedOut ? { timedOut: true } : {}),
      directory: relativeDirectory,
      environment: execution.environment,
    };

    const actualPlatform = `${execution.environment.os}-${execution.environment.arch}`;

    let record: ProducerRecord;
    if (options.kind === 'run') {
      const body = {
        kind: 'run' as const,
        commit: options.commit,
        ...(options.from !== undefined ? { from: options.from } : {}),
        at: {
          ...baseAt,
          scenario: options.scenario,
          env: defensiveEnvFilter.env,
        },
        limits: recordLimits,
      };
      record = {
        id: recordId(body),
        ...body,
      };
    } else if (options.kind === 'build') {
      const body = {
        kind: 'build' as const,
        commit: options.commit,
        ...(options.from !== undefined ? { from: options.from } : {}),
        at: {
          ...baseAt,
          platform: actualPlatform,
          configuration: options.configuration,
        },
        limits: recordLimits,
      };
      record = {
        id: recordId(body),
        ...body,
      };
    } else {
      const body = {
        kind: 'index' as const,
        commit: options.commit,
        ...(options.from !== undefined ? { from: options.from } : {}),
        at: {
          ...baseAt,
          platform: options.indexPlatform ?? actualPlatform,
        },
        limits: recordLimits,
      };
      record = {
        id: recordId(body),
        ...body,
      };
    }

    const storedId = await options.store.putRecord(record);
    const targetRuntimeFailure =
      !execution.timedOut && execution.exitCode !== null && execution.exitCode !== 0;

    return {
      record,
      recordId: storedId,
      execution,
      verification,
      outputDir,
      relativeDirectory,
      ...(runId !== undefined ? { runId } : {}),
      targetRuntimeFailure,
      envWarnings,
    };
  } finally {
    await lock.release();
  }
}
