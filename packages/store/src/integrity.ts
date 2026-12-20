import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import * as path from 'node:path';
import { IntegrityError, SchemaError, isValidCommitHash } from '@unfold-lens/core';
import {
  assertGitRepo,
  gitStatusSnapshot,
  resolveCommit,
  type GitStatusEntry,
} from './git.js';
import {
  LENS_DIR_NAME,
  assertSafeRelativePosixPath,
  getLensRoot,
  getLockFilePath,
  toFsPath,
  toHostPath,
} from './paths.js';

const DEFAULT_STALE_LOCK_MS = 5 * 60 * 1000;
const DEFAULT_LOCK_POLL_INTERVAL_MS = 50;
const LOCK_WRITE_GRACE_MS = 100;

export interface AcquireWriteLockOptions {
  /** 잠금이 이미 점유된 경우 대기할 최대 시간(ms). 기본값 `0`(즉시 실패). */
  readonly timeoutMs?: number;
  /** `timeoutMs > 0`일 때 재시도 간격(ms). 기본값 `50`. */
  readonly pollIntervalMs?: number;
  /** 잠금을 오래된(stale) 것으로 간주할 경과 시간(ms). 기본값 5분. */
  readonly staleMs?: number;
}

export interface LockFileMetadata {
  readonly pid: number;
  readonly acquiredAt: string;
  readonly token: string;
}

export interface WriteLockHandle extends AsyncDisposable {
  readonly lockPath: string;
  readonly pid: number;
  readonly acquiredAt: string;
  readonly token: string;
  release(): Promise<void>;
}

export interface IntegritySnapshot {
  readonly commit: string;
  readonly clean: boolean;
  readonly changedPaths: readonly string[];
  readonly entries: readonly GitStatusEntry[];
  readonly existingRootEntries: readonly string[];
  readonly existingExceptionPaths: readonly string[];
}

export interface AfterRunVerificationResult {
  readonly commit: string;
  readonly clean: true;
  readonly cleanedPaths: readonly string[];
  readonly preservedExceptionPaths: readonly string[];
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms);
  });
}

function getErrnoCode(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM은 프로세스가 존재하지만 신호 권한만 없음을 뜻한다.
    return getErrnoCode(err) === 'EPERM';
  }
}

async function readLockMetadata(lockPath: string): Promise<{
  readonly metadata: LockFileMetadata | null;
  readonly mtimeMs: number | null;
}> {
  try {
    const fsPath = toFsPath(lockPath);
    const [raw, info] = await Promise.all([readFile(fsPath, 'utf8'), stat(fsPath)]);
    if (raw.trim().length === 0) {
      return { metadata: null, mtimeMs: info.mtimeMs };
    }
    const parsed = JSON.parse(raw) as Partial<LockFileMetadata>;
    if (
      typeof parsed.pid === 'number' &&
      typeof parsed.acquiredAt === 'string' &&
      typeof parsed.token === 'string'
    ) {
      return {
        metadata: {
          pid: parsed.pid,
          acquiredAt: parsed.acquiredAt,
          token: parsed.token,
        },
        mtimeMs: info.mtimeMs,
      };
    }
    return { metadata: null, mtimeMs: info.mtimeMs };
  } catch {
    return { metadata: null, mtimeMs: null };
  }
}

function isLockStale(
  metadata: LockFileMetadata | null,
  mtimeMs: number | null,
  staleMs: number,
  nowMs: number,
): boolean {
  if (metadata !== null) {
    const acquiredMs = Date.parse(metadata.acquiredAt);
    if (!Number.isNaN(acquiredMs) && nowMs - acquiredMs > staleMs) {
      return true;
    }
    if (!isProcessAlive(metadata.pid)) {
      return true;
    }
    return false;
  }
  if (mtimeMs !== null && nowMs - mtimeMs > Math.max(staleMs, LOCK_WRITE_GRACE_MS)) {
    return true;
  }
  return false;
}

/**
 * 대상 저장소 단위 파일 락(`.unfold-lens/.lock`)을 원자적(`wx`)으로 획득한다 (`UL-ARCH-013`).
 * - 죽은 PID 또는 `staleMs` 경과 락을 자동 감지해 복구한다.
 * - `release()`와 `await using` (`Symbol.asyncDispose`)을 모두 지원한다.
 */
export async function acquireWriteLock(
  targetRoot: string,
  options: AcquireWriteLockOptions = {},
): Promise<WriteLockHandle> {
  const resolvedTarget = path.resolve(targetRoot);
  const lensRoot = getLensRoot(resolvedTarget);
  const lockPath = getLockFilePath(resolvedTarget);
  const timeoutMs = options.timeoutMs ?? 0;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_LOCK_POLL_INTERVAL_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_LOCK_MS;

  await mkdir(toFsPath(lensRoot), { recursive: true });

  const deadline = Date.now() + Math.max(0, timeoutMs);
  let staleRecoveryAttempts = 0;

  while (true) {
    const acquiredAt = new Date().toISOString();
    const token = randomUUID();
    const payload: LockFileMetadata = {
      pid: process.pid,
      acquiredAt,
      token,
    };

    try {
      const handle = await open(toFsPath(lockPath), 'wx');
      try {
        await handle.writeFile(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      } finally {
        await handle.close();
      }

      let released = false;
      const release = async (): Promise<void> => {
        if (released) return;
        released = true;
        try {
          const current = await readLockMetadata(lockPath);
          if (current.metadata !== null && current.metadata.token !== token) {
            return;
          }
          await unlink(toFsPath(lockPath));
        } catch (err) {
          if (getErrnoCode(err) !== 'ENOENT') {
            throw err;
          }
        }
      };

      return {
        lockPath,
        pid: payload.pid,
        acquiredAt,
        token,
        release,
        async [Symbol.asyncDispose](): Promise<void> {
          await release();
        },
      };
    } catch (err) {
      if (getErrnoCode(err) !== 'EEXIST') {
        throw new IntegrityError(`Failed to acquire write lock at ${lockPath}`, { cause: err });
      }

      const nowMs = Date.now();
      const existing = await readLockMetadata(lockPath);
      if (
        staleRecoveryAttempts < 2 &&
        isLockStale(existing.metadata, existing.mtimeMs, staleMs, nowMs)
      ) {
        staleRecoveryAttempts += 1;
        try {
          await unlink(toFsPath(lockPath));
        } catch (unlinkErr) {
          if (getErrnoCode(unlinkErr) !== 'ENOENT') {
            throw new IntegrityError(`Failed to remove stale write lock at ${lockPath}`, {
              cause: unlinkErr,
            });
          }
        }
        continue;
      }

      if (timeoutMs > 0 && nowMs < deadline) {
        await sleep(Math.min(pollIntervalMs, deadline - nowMs));
        continue;
      }

      throw new IntegrityError(
        `Write lock is already held for ${resolvedTarget} (${lockPath})`,
        {
          details: {
            lockPath,
            holderPid: existing.metadata?.pid,
            holderAcquiredAt: existing.metadata?.acquiredAt,
          },
        },
      );
    }
  }
}

async function pathExists(hostPath: string): Promise<boolean> {
  try {
    await lstat(toFsPath(hostPath));
    return true;
  } catch {
    return false;
  }
}

function normalizeAllowedExceptions(
  allowedExceptions: readonly string[],
): readonly string[] {
  const unique = new Set<string>();
  for (let i = 0; i < allowedExceptions.length; i++) {
    const safe = assertSafeRelativePosixPath(allowedExceptions[i], `allowedExceptionPaths[${i}]`);
    if (safe === LENS_DIR_NAME || safe.startsWith(`${LENS_DIR_NAME}/`)) {
      continue;
    }
    unique.add(safe);
  }
  return Array.from(unique).sort();
}

function matchesExceptionPath(posixPath: string, exceptionPaths: readonly string[]): boolean {
  return exceptionPaths.some(exc => posixPath === exc || posixPath.startsWith(`${exc}/`));
}

function entryKey(entry: GitStatusEntry): string {
  return `${entry.status}\0${entry.path}\0${entry.origPath ?? ''}`;
}

/**
 * 대상 저장소의 현재 작업 트리 청결 상태와 사전 스냅샷을 수집한다.
 * `.unfold-lens/` 아래 항목과 기존 gitignored(`!!`) 항목은 미커밋 변경으로 취급하지 않는다.
 */
export async function checkCleanliness(
  targetRoot: string,
  allowedExceptions: readonly string[] = [],
): Promise<IntegritySnapshot> {
  const resolvedTarget = await assertGitRepo(targetRoot);
  const commit = await resolveCommit(resolvedTarget, 'HEAD');
  const normalizedExceptions = normalizeAllowedExceptions(allowedExceptions);
  const [entries, rootDirEntries] = await Promise.all([
    gitStatusSnapshot(resolvedTarget),
    readdir(toFsPath(resolvedTarget)),
  ]);

  const uncommittedPaths = Array.from(
    new Set(
      entries
        .filter(entry => entry.status !== '!!')
        .map(entry => entry.path),
    ),
  ).sort();

  const existingExceptionPaths: string[] = [];
  for (const exc of normalizedExceptions) {
    if (await pathExists(toHostPath(resolvedTarget, exc))) {
      existingExceptionPaths.push(exc);
    }
  }

  return {
    commit,
    clean: uncommittedPaths.length === 0,
    changedPaths: uncommittedPaths,
    entries,
    existingRootEntries: [...rootDirEntries].sort(),
    existingExceptionPaths,
  };
}

/**
 * 실행 전 무결성 전제를 검증한다 (`UL-CLI-003`, `UL-SAFE-001`):
 * 1. 대상이 git 저장소 루트여야 한다.
 * 2. `HEAD` 커밋 해시가 요청 `commit`과 일치해야 한다.
 * 3. `.unfold-lens/` 밖에 추적 변경 또는 미추적 파일(`??`)이 하나도 없어야 한다.
 * 위반 시 `IntegrityError`(종료 코드 2)를 던진다.
 */
export async function assertCleanBeforeRun(
  targetRoot: string,
  commit: string,
  allowedExceptions: readonly string[] = [],
): Promise<IntegritySnapshot> {
  if (typeof commit !== 'string' || !isValidCommitHash(commit)) {
    throw new SchemaError(
      `commit must be a full lowercase hex commit hash (40 or 64 chars): ${String(commit)}`,
      { path: 'commit' },
    );
  }
  const snapshot = await checkCleanliness(targetRoot, allowedExceptions);
  if (snapshot.commit !== commit) {
    throw new IntegrityError(
      `Target repository HEAD (${snapshot.commit}) does not match expected commit (${commit})`,
      {
        details: {
          head: snapshot.commit,
          expectedCommit: commit,
        },
      },
    );
  }
  if (!snapshot.clean) {
    throw new IntegrityError(
      `Target repository has uncommitted or untracked changes outside .unfold-lens/: ${snapshot.changedPaths.join(', ')}`,
      {
        changedPaths: snapshot.changedPaths,
        details: { commit, changedPaths: snapshot.changedPaths },
      },
    );
  }
  return snapshot;
}

/**
 * 실행 후 작업 트리 무결성을 대조하고 예외 목록의 신규 생성 항목만 안전하게 정리한다 (`UL-ARCH-010`, `UL-CLI-004`, `UL-SAFE-001`):
 * 1. 실행 중 `HEAD`가 변경되었거나, `.unfold-lens/` 및 `allowedExceptionPaths`의 신규 생성 항목(`??`/`!!`) 밖에서
 *    변경이 하나라도 감지되면 **어떤 파일도 되돌리거나 삭제하지 않고** 즉시 `IntegrityError`를 던진다.
 * 2. 실행 전부터 존재하던 예외 디렉터리/파일은 절대 삭제하지 않는다.
 * 3. 실행 전에는 없었고 `allowedExceptionPaths` 안에 새로 생성된 항목과 그 빈 신규 부모 디렉터리만 정리한다.
 */
export async function verifyAfterRunAndCleanup(
  targetRoot: string,
  before: IntegritySnapshot,
  allowedExceptionPaths: readonly string[] = [],
): Promise<AfterRunVerificationResult> {
  const resolvedTarget = await assertGitRepo(targetRoot);
  const currentHead = await resolveCommit(resolvedTarget, 'HEAD');
  if (currentHead !== before.commit) {
    throw new IntegrityError(
      `Target repository HEAD changed during execution (before: ${before.commit}, after: ${currentHead}). No files were reverted.`,
      {
        details: {
          beforeCommit: before.commit,
          afterCommit: currentHead,
        },
      },
    );
  }

  const normalizedExceptions = normalizeAllowedExceptions(allowedExceptionPaths);
  const afterEntries = await gitStatusSnapshot(resolvedTarget);

  const beforeEntryKeys = new Set(before.entries.map(entryKey));
  const beforePaths = new Set(before.entries.map(entry => entry.path));

  const toClean: GitStatusEntry[] = [];
  const unauthorized: GitStatusEntry[] = [];

  for (const entry of afterEntries) {
    if (beforeEntryKeys.has(entryKey(entry))) {
      continue;
    }

    const isNewlyCreatedUntrackedOrIgnored =
      (entry.status === '??' || entry.status === '!!') && !beforePaths.has(entry.path);

    if (
      isNewlyCreatedUntrackedOrIgnored &&
      matchesExceptionPath(entry.path, normalizedExceptions)
    ) {
      toClean.push(entry);
    } else {
      unauthorized.push(entry);
    }
  }

  // 예외 밖 변경 또는 추적 파일 수정이 하나라도 있으면 어떤 파일도 되돌리거나 삭제하지 않고 즉시 중단한다.
  if (unauthorized.length > 0) {
    const changedPaths = Array.from(new Set(unauthorized.map(entry => entry.path))).sort();
    throw new IntegrityError(
      `Target repository was modified outside .unfold-lens/ and newly-created exception paths (no files reverted): ${changedPaths.join(', ')}`,
      {
        changedPaths,
        details: {
          commit: before.commit,
          changedPaths,
          entries: unauthorized,
        },
      },
    );
  }

  const preExistingRoots = new Set(before.existingRootEntries);
  const preExistingExceptions = new Set(before.existingExceptionPaths);
  const cleanedPaths: string[] = [];
  const candidateParentDirs = new Set<string>();

  for (const entry of toClean) {
    const hostPath = toHostPath(resolvedTarget, entry.path);
    await rm(toFsPath(hostPath), { force: true, recursive: true });
    cleanedPaths.push(entry.path);

    let parent = path.posix.dirname(entry.path);
    while (parent !== '.' && parent !== '' && parent !== '/') {
      candidateParentDirs.add(parent);
      parent = path.posix.dirname(parent);
    }
  }

  // 실행 전에는 없었던 빈 부모 디렉터리만 깊은 순서대로 rmdir로 안전하게 제거한다.
  const sortedDirs = Array.from(candidateParentDirs).sort((a, b) => {
    const depthDiff = b.split('/').length - a.split('/').length;
    return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
  });

  const hasPreExistingUnderDir = (dirPosix: string): boolean => {
    if (preExistingExceptions.has(dirPosix)) return true;
    if (!dirPosix.includes('/') && preExistingRoots.has(dirPosix)) return true;
    for (const prev of beforePaths) {
      if (prev === dirPosix || prev.startsWith(`${dirPosix}/`)) {
        return true;
      }
    }
    return false;
  };

  for (const dirPosix of sortedDirs) {
    if (dirPosix === LENS_DIR_NAME || dirPosix.startsWith(`${LENS_DIR_NAME}/`)) {
      continue;
    }
    if (hasPreExistingUnderDir(dirPosix)) {
      continue;
    }
    const dirHost = toHostPath(resolvedTarget, dirPosix);
    try {
      await rmdir(toFsPath(dirHost));
    } catch {
      // 비어 있지 않거나 이미 사라진 디렉터리는 그대로 보존한다.
    }
  }

  const preservedExceptionPaths: string[] = [];
  for (const exc of normalizedExceptions) {
    if (await pathExists(toHostPath(resolvedTarget, exc))) {
      preservedExceptionPaths.push(exc);
    }
  }

  // 정리 후 최종 청결성 재확인
  const finalEntries = await gitStatusSnapshot(resolvedTarget);
  const remainingUncommitted = finalEntries
    .filter(entry => entry.status !== '!!')
    .map(entry => entry.path);
  if (remainingUncommitted.length > 0) {
    const sortedRemaining = Array.from(new Set(remainingUncommitted)).sort();
    throw new IntegrityError(
      `Repository remained dirty after exception cleanup: ${sortedRemaining.join(', ')}`,
      { changedPaths: sortedRemaining },
    );
  }

  return {
    commit: before.commit,
    clean: true,
    cleanedPaths: cleanedPaths.sort(),
    preservedExceptionPaths: preservedExceptionPaths.sort(),
  };
}
