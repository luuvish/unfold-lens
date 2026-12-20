import { mkdir, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { SchemaError } from '@unfold-lens/core';
import type {
  ExecutionRequest,
  ExecutionResult,
  Runner,
  RunnerAvailability,
} from '@unfold-lens/plugin-sdk';
import {
  getHostPlatform,
  openLensStore,
  toFsPath,
  verifyImportBundle,
  type AcquireWriteLockOptions,
  type ImportBundleResult,
  type LensStore,
  type VerifiedImportBundle,
} from '@unfold-lens/store';
import { buildHostEnvironment } from './process-utils.js';

export interface ImportRunnerOptions {
  readonly name?: string;
}

export interface ImportBundleRunOptions {
  readonly store?: LensStore;
  readonly targetRoot?: string;
  readonly bundleDir: string;
  readonly commit: string;
  readonly dryRun?: boolean;
  readonly lockOptions?: AcquireWriteLockOptions;
}

function parseImportExecuteCommand(command: readonly string[]): {
  readonly bundleDir: string;
  readonly dryRun: boolean;
} {
  let dryRun = false;
  const positional: string[] = [];
  for (const token of command) {
    if (token === '--dry-run') {
      dryRun = true;
      continue;
    }
    positional.push(token);
  }
  const bundleDir =
    positional[0] === 'import' ? positional[1] : positional[0];
  if (typeof bundleDir !== 'string' || bundleDir.trim().length === 0) {
    throw new SchemaError(
      'ImportRunner.execute requires command to specify a bundle directory (e.g. ["import", "<bundleDir>"])',
      { path: 'command' },
    );
  }
  return { bundleDir, dryRun };
}

/**
 * 1차 외부 산출물 반입 백엔드 (`UL-RUN-001`, `UL-RUN-005`, `UL-ARCH-013`).
 * `@unfold-lens/store`의 `verifyImportBundle`과 원자적 `importBundle`을 감싸
 * 커밋·`recordId()`·SHA-256·`..` 탈출·`at.environment`를 검증하고 `dryRun`을 지원한다.
 * 위변조·불일치 번들은 `SchemaError` 또는 `CorruptionError`(종료 코드 3)로 전체 거부한다.
 */
export class ImportRunner implements Runner {
  readonly kind = 'import' as const;
  readonly name: string;

  constructor(options: ImportRunnerOptions = {}) {
    this.name = options.name ?? 'import';
  }

  async probe(): Promise<RunnerAvailability> {
    return {
      kind: 'import',
      available: true,
      platform: getHostPlatform(),
      details: {
        mode: 'bundle-verification',
        supportsDryRun: true,
      },
    };
  }

  /**
   * 반입 번들의 `manifest.json`, 커밋 일치, 파일 SHA-256, `byteLength`, `recordId()`를 사전 검증한다.
   */
  verifyBundle(bundleDir: string, expectedCommit: string): Promise<VerifiedImportBundle> {
    return verifyImportBundle(bundleDir, expectedCommit);
  }

  /**
   * 외부 번들을 검증하고 `.unfold-lens/`에 원자적으로 반입한다 (`UL-RUN-005`, `UL-ARCH-013`).
   * - `dryRun: true`이면 쓰기 락이나 파일 생성 없이 검증·충돌 선검사 결과만 반환한다.
   * - `dryRun: false`(기본값)이면 저장소 단위 쓰기 락을 획득한 뒤 원자 반입한다.
   */
  async importBundle(options: ImportBundleRunOptions): Promise<ImportBundleResult> {
    const store =
      options.store ??
      (options.targetRoot !== undefined ? openLensStore(options.targetRoot) : undefined);
    if (!store) {
      throw new SchemaError('ImportRunner.importBundle requires either store or targetRoot', {
        path: 'targetRoot',
      });
    }

    const dryRun = options.dryRun ?? false;
    if (dryRun) {
      return store.importBundle(options.bundleDir, options.commit, { dryRun: true });
    }

    const lock = await store.acquireWriteLock(options.lockOptions);
    try {
      return await store.importBundle(options.bundleDir, options.commit, { dryRun: false });
    } finally {
      await lock.release();
    }
  }

  /**
   * `Runner` 인터페이스 진입점. `req.command`에서 번들 경로와 `--dry-run` 옵션을 읽어 반입을 수행한다.
   */
  async execute(req: ExecutionRequest): Promise<ExecutionResult> {
    const startedAt = new Date().toISOString();
    const { bundleDir, dryRun } = parseImportExecuteCommand(req.command);

    const result = await this.importBundle({
      targetRoot: req.targetRoot,
      bundleDir,
      commit: req.commit,
      dryRun,
    });

    const stdoutPath = path.resolve(
      req.stdoutPath ?? path.join(req.outputDir, 'process', 'stdout'),
    );
    const stderrPath = path.resolve(
      req.stderrPath ?? path.join(req.outputDir, 'process', 'stderr'),
    );

    if (!dryRun || req.stdoutPath !== undefined) {
      await Promise.all([
        mkdir(toFsPath(path.dirname(stdoutPath)), { recursive: true }),
        mkdir(toFsPath(path.dirname(stderrPath)), { recursive: true }),
      ]);
      await writeFile(toFsPath(stdoutPath), `${JSON.stringify(result, null, 2)}\n`, 'utf8');
      await writeFile(
        toFsPath(stderrPath),
        result.warnings.map(warning => warning.message).join('\n'),
        'utf8',
      );
    }

    const finishedAt = new Date().toISOString();
    const environment = buildHostEnvironment({
      runner: 'import',
      toolchains: req.toolchain?.toolchains,
      lockfileHashes: req.toolchain?.lockfileHashes,
    });

    return {
      exitCode: 0,
      signal: null,
      timedOut: false,
      startedAt,
      finishedAt,
      stdoutPath,
      stderrPath,
      environment,
      recordedEnv: {},
      limits: result.warnings.map(warning => warning.message),
    };
  }
}
