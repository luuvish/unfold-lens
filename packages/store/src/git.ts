import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import {
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  isValidCommitHash,
} from '@unfold-lens/core';
import {
  LENS_DIR_NAME,
  assertSafeRelativePosixPath,
  toFsPath,
  toPosixPath,
} from './paths.js';

const DEFAULT_GIT_MAX_BUFFER = 64 * 1024 * 1024;
const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export interface BinaryFileSummary {
  readonly encoding: 'binary';
  readonly byteLength: number;
  readonly sha256: string;
}

export interface Utf8FileContent {
  readonly encoding: 'utf8';
  readonly text: string;
  readonly lineCount: number;
}

export type CommitFileContent = Utf8FileContent | BinaryFileSummary;

export interface Utf8LineSlice {
  readonly encoding: 'utf8';
  readonly text: string;
  readonly lines: readonly [number, number];
  readonly lineCount: number;
}

export type CommitLinesResult = Utf8LineSlice | BinaryFileSummary;

export interface GitStatusEntry {
  readonly status: string;
  readonly path: string;
  readonly origPath?: string;
}

export interface GitStatusSnapshotOptions {
  readonly includeLensDir?: boolean;
}

export type GitDiffStatusCode = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U' | 'X';

export interface GitDiffNameStatusEntry {
  readonly status: GitDiffStatusCode;
  readonly path: string;
  readonly previousPath?: string;
  readonly score?: number;
}

export interface GitExecOptions {
  readonly maxBuffer?: number;
}

interface GitExecFailure {
  readonly code: number | string | null;
  readonly stderr: string;
  readonly message: string;
  readonly cause: unknown;
}

function isGitNotFoundError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'code' in err &&
    (err as { code?: unknown }).code === 'ENOENT'
  );
}

function isNotGitRepoMessage(stderr: string): boolean {
  return /not a git repository/i.test(stderr);
}

function execGitText(
  targetRoot: string,
  args: readonly string[],
  options: GitExecOptions = {},
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER;
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      ['-C', targetRoot, '-c', 'core.quotepath=false', ...args],
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer,
      },
      (error, stdout, stderr) => {
        if (error) {
          if (isGitNotFoundError(error)) {
            rejectPromise(
              new ToolUnavailableError('git executable was not found on PATH', {
                tool: 'git',
                cause: error,
              }),
            );
            return;
          }
          const failure: GitExecFailure = {
            code: typeof error.code === 'number' || typeof error.code === 'string' ? error.code : null,
            stderr: typeof stderr === 'string' ? stderr : '',
            message: error.message,
            cause: error,
          };
          rejectPromise(failure);
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
  });
}

function execGitBuffer(
  targetRoot: string,
  args: readonly string[],
  options: GitExecOptions = {},
): Promise<{ readonly stdout: Buffer; readonly stderr: string }> {
  const maxBuffer = options.maxBuffer ?? DEFAULT_GIT_MAX_BUFFER;
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      'git',
      ['-C', targetRoot, '-c', 'core.quotepath=false', ...args],
      {
        shell: false,
        windowsHide: true,
        encoding: 'buffer',
        maxBuffer,
      },
      (error, stdout, stderr) => {
        const stderrText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
        if (error) {
          if (isGitNotFoundError(error)) {
            rejectPromise(
              new ToolUnavailableError('git executable was not found on PATH', {
                tool: 'git',
                cause: error,
              }),
            );
            return;
          }
          const failure: GitExecFailure = {
            code: typeof error.code === 'number' || typeof error.code === 'string' ? error.code : null,
            stderr: stderrText,
            message: error.message,
            cause: error,
          };
          rejectPromise(failure);
          return;
        }
        resolvePromise({
          stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout),
          stderr: stderrText,
        });
      },
    );
  });
}

function isGitExecFailure(err: unknown): err is GitExecFailure {
  return err !== null && typeof err === 'object' && 'stderr' in err && 'cause' in err;
}

function assertCommitHashArg(commit: string, fieldPath = 'commit'): string {
  if (typeof commit !== 'string' || !isValidCommitHash(commit)) {
    throw new SchemaError(
      `${fieldPath} must be a full lowercase hex commit hash (40 or 64 chars): ${String(commit)}`,
      { path: fieldPath },
    );
  }
  return commit;
}

/**
 * 바이너리 버퍼 여부를 판별한다 (`UL-DATA-019`).
 * NUL(`0x00`) 바이트가 포함되거나 엄격한 UTF-8 디코딩에 실패하면 바이너리로 판정한다.
 */
export function detectBinaryBuffer(buffer: Buffer): boolean {
  if (buffer.byteLength === 0) return false;
  if (buffer.includes(0)) return true;
  try {
    STRICT_UTF8_DECODER.decode(buffer);
    return false;
  } catch {
    return true;
  }
}

/**
 * 텍스트를 1-indexed 줄 배열로 분리한다. 마지막 후행 개행(`\n`)은 빈 줄로 세지 않는다.
 */
export function splitTextLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  const rawLines = text.split('\n');
  if (text.endsWith('\n')) {
    rawLines.pop();
  }
  return rawLines.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

export function countTextLines(text: string): number {
  return splitTextLines(text).length;
}

/**
 * 임의 파일 바이트 버퍼를 UTF-8 텍스트 또는 바이너리 메타 요약으로 안전 변환한다 (`UL-DATA-019`).
 */
export function decodeFileBuffer(buffer: Buffer): CommitFileContent {
  if (detectBinaryBuffer(buffer)) {
    return {
      encoding: 'binary',
      byteLength: buffer.byteLength,
      sha256: createHash('sha256').update(buffer).digest('hex'),
    };
  }
  const text = STRICT_UTF8_DECODER.decode(buffer);
  return {
    encoding: 'utf8',
    text,
    lineCount: countTextLines(text),
  };
}

/**
 * 텍스트에서 1-indexed 양끝 포함(`[start, end]`) 줄 구간을 검증·추출한다 (`UL-DATA-003`).
 */
export function sliceTextLines(
  text: string,
  lines: readonly [number, number],
  fieldPath = 'lines',
): Utf8LineSlice {
  const [start, end] = lines;
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  ) {
    throw new SchemaError(`${fieldPath} must satisfy 1 <= start <= end with integers`, {
      path: fieldPath,
      details: { lines },
    });
  }
  const allLines = splitTextLines(text);
  if (end > allLines.length) {
    throw new SchemaError(
      `Line range [${start}, ${end}] exceeds file line count (${allLines.length})`,
      {
        path: fieldPath,
        details: { lines, lineCount: allLines.length },
      },
    );
  }
  return {
    encoding: 'utf8',
    text: allLines.slice(start - 1, end).join('\n'),
    lines: [start, end],
    lineCount: allLines.length,
  };
}

function normalizePathForComparison(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/**
 * 대상 경로가 유효한 git 작업 트리 루트인지 검증한다 (`UL-SAFE-001`, `UL-CLI-003`).
 * git 저장소가 아니거나 저장소 루트가 아니면 `IntegrityError`를 던진다.
 */
export async function assertGitRepo(targetRoot: string): Promise<string> {
  const resolvedTarget = path.resolve(targetRoot);
  try {
    const info = await stat(toFsPath(resolvedTarget));
    if (!info.isDirectory()) {
      throw new IntegrityError(`Target path is not a directory: ${resolvedTarget}`);
    }
  } catch (err) {
    if (err instanceof IntegrityError) throw err;
    const errCode =
      err !== null && typeof err === 'object' && 'code' in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (errCode === 'EPERM' || errCode === 'EACCES') {
      throw new IntegrityError(
        `Permission denied accessing target directory: ${resolvedTarget}`,
        { cause: err },
      );
    }
    throw new IntegrityError(`Target directory does not exist: ${resolvedTarget}`, { cause: err });
  }

  let inside: string;
  let toplevel: string;
  try {
    inside = (await execGitText(resolvedTarget, ['rev-parse', '--is-inside-work-tree'])).stdout.trim();
    toplevel = (await execGitText(resolvedTarget, ['rev-parse', '--show-toplevel'])).stdout.trim();
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
      cause: isGitExecFailure(err) ? err.cause : err,
      details: isGitExecFailure(err) ? { stderr: err.stderr.trim() } : undefined,
    });
  }

  if (inside !== 'true' || toplevel.length === 0) {
    throw new IntegrityError(`Target path is not inside a git work tree: ${resolvedTarget}`);
  }

  const [realTarget, realToplevel] = await Promise.all([
    realpath(toFsPath(resolvedTarget)),
    realpath(toFsPath(toplevel)),
  ]);
  if (normalizePathForComparison(realTarget) !== normalizePathForComparison(realToplevel)) {
    throw new IntegrityError(
      `Target path must be the git repository root (expected '${realToplevel}', got '${realTarget}')`,
      { details: { targetRoot: realTarget, gitToplevel: realToplevel } },
    );
  }

  return resolvedTarget;
}

/**
 * git 리비전(기본 `'HEAD'`)을 전체 소문자 16진수 커밋 해시(40자 SHA-1 또는 64자 SHA-256)로 해석한다 (`UL-DATA-003`).
 */
export async function resolveCommit(targetRoot: string, rev = 'HEAD'): Promise<string> {
  const resolvedTarget = await assertGitRepo(targetRoot);
  if (typeof rev !== 'string' || rev.trim().length === 0 || rev.startsWith('-')) {
    throw new SchemaError(`Invalid git revision specifier: ${String(rev)}`, { path: 'commit' });
  }
  const trimmedRev = rev.trim();
  try {
    const { stdout } = await execGitText(resolvedTarget, [
      'rev-parse',
      '--verify',
      `${trimmedRev}^{commit}`,
    ]);
    const commit = stdout.trim().toLowerCase();
    if (!isValidCommitHash(commit)) {
      throw new SchemaError(`Resolved commit is not a valid 40/64-hex hash: ${commit}`, {
        path: 'commit',
      });
    }
    return commit;
  } catch (err) {
    if (err instanceof ToolUnavailableError || err instanceof SchemaError || err instanceof IntegrityError) {
      throw err;
    }
    const stderr = isGitExecFailure(err) ? err.stderr.trim() : '';
    if (trimmedRev === 'HEAD') {
      throw new IntegrityError(
        `Target git repository has no resolvable HEAD commit: ${resolvedTarget}`,
        { cause: isGitExecFailure(err) ? err.cause : err, details: { stderr } },
      );
    }
    throw new SchemaError(`Could not resolve git commit '${trimmedRev}' in ${resolvedTarget}`, {
      path: 'commit',
      cause: isGitExecFailure(err) ? err.cause : err,
      details: { rev: trimmedRev, stderr },
    });
  }
}

/**
 * 지정 커밋의 원본 git blob 바이트 버퍼를 직접 읽는다 (`git show <commit>:<path>` blob 기준, `UL-DATA-003`).
 * 디렉터리(tree) 객체나 `.gitattributes` textconv 필터를 배제하기 위해 `git cat-file blob`을 사용한다.
 */
export async function readCommitFileBuffer(
  targetRoot: string,
  commit: string,
  posixPath: string,
): Promise<Buffer> {
  const safeCommit = assertCommitHashArg(commit);
  const safePath = assertSafeRelativePosixPath(posixPath, 'path');
  const resolvedTarget = path.resolve(targetRoot);

  try {
    const { stdout } = await execGitBuffer(resolvedTarget, [
      'cat-file',
      'blob',
      `${safeCommit}:${safePath}`,
    ]);
    return stdout;
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    if (isGitExecFailure(err) && isNotGitRepoMessage(err.stderr)) {
      throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
        cause: err.cause,
        details: { stderr: err.stderr.trim() },
      });
    }
    throw new SchemaError(`Failed to read '${safePath}' at commit ${safeCommit}`, {
      path: safePath,
      cause: isGitExecFailure(err) ? err.cause : err,
      details: {
        commit: safeCommit,
        path: safePath,
        stderr: isGitExecFailure(err) ? err.stderr.trim() : undefined,
      },
    });
  }
}

/**
 * 지정 커밋의 파일을 읽고 바이너리 여부에 따라 `{ encoding: 'utf8', text, lineCount }` 또는
 * `{ encoding: 'binary', byteLength, sha256 }`를 반환한다 (`UL-DATA-019`).
 */
export async function readCommitFile(
  targetRoot: string,
  commit: string,
  posixPath: string,
): Promise<CommitFileContent> {
  const buffer = await readCommitFileBuffer(targetRoot, commit, posixPath);
  return decodeFileBuffer(buffer);
}

/**
 * 지정 커밋 파일의 1-indexed 양끝 포함 줄 범위를 `git show` 원문 기준으로 검증·조회한다 (`UL-DATA-003`, `UL-DATA-019`).
 * 바이너리 파일인 경우 강제 디코딩 없이 `{ encoding: 'binary', byteLength, sha256 }` 요약을 반환한다.
 */
export async function readCommitLines(
  targetRoot: string,
  commit: string,
  posixPath: string,
  lines: readonly [number, number],
): Promise<CommitLinesResult> {
  const content = await readCommitFile(targetRoot, commit, posixPath);
  if (content.encoding === 'binary') {
    return content;
  }
  return sliceTextLines(content.text, lines, `${posixPath}:lines`);
}

function isInsideLensDir(posixPath: string): boolean {
  return posixPath === LENS_DIR_NAME || posixPath.startsWith(`${LENS_DIR_NAME}/`);
}

/**
 * `git status --porcelain --ignored -uall -z` 스냅샷을 파싱해 반환한다.
 * 기본적으로 `.unfold-lens/` 아래 항목은 제외한다.
 */
export async function gitStatusSnapshot(
  targetRoot: string,
  options: GitStatusSnapshotOptions = {},
): Promise<readonly GitStatusEntry[]> {
  const resolvedTarget = path.resolve(targetRoot);
  const includeLensDir = options.includeLensDir ?? false;

  let stdout: string;
  try {
    ({ stdout } = await execGitText(resolvedTarget, [
      'status',
      '--porcelain',
      '--ignored',
      '-uall',
      '-z',
    ]));
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    throw new IntegrityError(`Failed to inspect git status in ${resolvedTarget}`, {
      cause: isGitExecFailure(err) ? err.cause : err,
      details: isGitExecFailure(err) ? { stderr: err.stderr.trim() } : undefined,
    });
  }

  if (stdout.length === 0) return [];
  const tokens = stdout.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }

  const entries: GitStatusEntry[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.length < 4) continue;
    const status = token.slice(0, 2);
    const entryPath = toPosixPath(token.slice(3));
    const isRenameOrCopy =
      status[0] === 'R' || status[0] === 'C' || status[1] === 'R' || status[1] === 'C';
    let origPath: string | undefined;
    if (isRenameOrCopy && i + 1 < tokens.length) {
      i += 1;
      origPath = toPosixPath(tokens[i]);
    }
    if (!includeLensDir && isInsideLensDir(entryPath)) {
      continue;
    }
    entries.push({
      status,
      path: entryPath,
      ...(origPath !== undefined ? { origPath } : {}),
    });
  }
  return entries;
}

/**
 * 두 커밋 간 파일 변경 목록(`git diff --name-status -M -z`)을 POSIX 경로로 반환한다.
 */
export async function gitDiffNameStatus(
  targetRoot: string,
  baseCommit: string,
  headCommit: string,
): Promise<readonly GitDiffNameStatusEntry[]> {
  const safeBase = assertCommitHashArg(baseCommit, 'baseCommit');
  const safeHead = assertCommitHashArg(headCommit, 'headCommit');
  const resolvedTarget = path.resolve(targetRoot);

  let stdout: string;
  try {
    ({ stdout } = await execGitText(resolvedTarget, [
      'diff',
      '--name-status',
      '-M',
      '-z',
      safeBase,
      safeHead,
    ]));
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    if (isGitExecFailure(err) && isNotGitRepoMessage(err.stderr)) {
      throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
        cause: err.cause,
      });
    }
    throw new SchemaError(`Failed to diff ${safeBase}..${safeHead}`, {
      cause: isGitExecFailure(err) ? err.cause : err,
      details: {
        baseCommit: safeBase,
        headCommit: safeHead,
        stderr: isGitExecFailure(err) ? err.stderr.trim() : undefined,
      },
    });
  }

  if (stdout.length === 0) return [];
  const tokens = stdout.split('\0');
  if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
    tokens.pop();
  }

  const entries: GitDiffNameStatusEntry[] = [];
  let i = 0;
  while (i < tokens.length) {
    const rawCode = tokens[i];
    if (!rawCode) {
      i += 1;
      continue;
    }
    const kindChar = rawCode[0] as GitDiffStatusCode;
    if (kindChar === 'R' || kindChar === 'C') {
      const score = rawCode.length > 1 ? Number.parseInt(rawCode.slice(1), 10) : undefined;
      const previousPath = toPosixPath(tokens[i + 1] ?? '');
      const nextPath = toPosixPath(tokens[i + 2] ?? '');
      entries.push({
        status: kindChar,
        path: nextPath,
        previousPath,
        ...(score !== undefined && Number.isFinite(score) ? { score } : {}),
      });
      i += 3;
    } else {
      const nextPath = toPosixPath(tokens[i + 1] ?? '');
      entries.push({
        status: kindChar,
        path: nextPath,
      });
      i += 2;
    }
  }
  return entries;
}

/**
 * 특정 커밋에서 파일의 git blob 해시를 조회한다. 파일이 없거나 blob이 아니면 `null`을 반환한다.
 */
export async function gitBlobHash(
  targetRoot: string,
  commit: string,
  posixPath: string,
): Promise<string | null> {
  const safeCommit = assertCommitHashArg(commit);
  const safePath = assertSafeRelativePosixPath(posixPath, 'path');
  const resolvedTarget = path.resolve(targetRoot);

  let stdout: string;
  try {
    ({ stdout } = await execGitText(resolvedTarget, [
      'ls-tree',
      '-z',
      safeCommit,
      '--',
      safePath,
    ]));
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    if (isGitExecFailure(err) && isNotGitRepoMessage(err.stderr)) {
      throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
        cause: err.cause,
      });
    }
    throw new SchemaError(`Failed to inspect git tree for '${safePath}' at ${safeCommit}`, {
      path: safePath,
      cause: isGitExecFailure(err) ? err.cause : err,
    });
  }

  const trimmed = stdout.split('\0')[0] ?? '';
  if (trimmed.length === 0) return null;
  const [meta] = trimmed.split('\t');
  const parts = meta.trim().split(/\s+/);
  if (parts.length < 3 || parts[1] !== 'blob') return null;
  return parts[2].toLowerCase();
}

export interface GitDiffUnifiedOptions {
  readonly contextLines?: number;
}

/**
 * 두 커밋 간 unified diff 텍스트를 반환한다 (`@unfold-lens/incremental` 줄 범위 겹침 판별용).
 */
export async function gitDiffUnified(
  targetRoot: string,
  baseCommit: string,
  headCommit: string,
  posixPath?: string,
  options: GitDiffUnifiedOptions = {},
): Promise<string> {
  const safeBase = assertCommitHashArg(baseCommit, 'baseCommit');
  const safeHead = assertCommitHashArg(headCommit, 'headCommit');
  const contextLines = options.contextLines ?? 0;
  if (!Number.isSafeInteger(contextLines) || contextLines < 0) {
    throw new SchemaError('contextLines must be a non-negative integer', { path: 'contextLines' });
  }
  const resolvedTarget = path.resolve(targetRoot);
  const args = ['diff', '--no-color', `--unified=${contextLines}`, safeBase, safeHead];
  if (posixPath !== undefined) {
    args.push('--', assertSafeRelativePosixPath(posixPath, 'path'));
  }

  try {
    const { stdout } = await execGitText(resolvedTarget, args);
    return stdout;
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    if (isGitExecFailure(err) && isNotGitRepoMessage(err.stderr)) {
      throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
        cause: err.cause,
      });
    }
    throw new SchemaError(`Failed to compute unified diff ${safeBase}..${safeHead}`, {
      cause: isGitExecFailure(err) ? err.cause : err,
      details: {
        baseCommit: safeBase,
        headCommit: safeHead,
        path: posixPath,
        stderr: isGitExecFailure(err) ? err.stderr.trim() : undefined,
      },
    });
  }
}

/**
 * 지정 커밋 트리에 포함된 모든 추적 파일의 POSIX 경로 목록을 반환한다.
 */
export async function gitListCommitFiles(
  targetRoot: string,
  commit: string,
): Promise<readonly string[]> {
  const safeCommit = assertCommitHashArg(commit);
  const resolvedTarget = path.resolve(targetRoot);

  try {
    const { stdout } = await execGitText(resolvedTarget, [
      'ls-tree',
      '-r',
      '--name-only',
      '-z',
      safeCommit,
    ]);
    if (stdout.length === 0) return [];
    const tokens = stdout.split('\0');
    if (tokens.length > 0 && tokens[tokens.length - 1] === '') {
      tokens.pop();
    }
    return tokens.map(toPosixPath);
  } catch (err) {
    if (err instanceof ToolUnavailableError) throw err;
    if (isGitExecFailure(err) && isNotGitRepoMessage(err.stderr)) {
      throw new IntegrityError(`Target path is not a git repository: ${resolvedTarget}`, {
        cause: err.cause,
      });
    }
    throw new SchemaError(`Failed to list files at commit ${safeCommit}`, {
      cause: isGitExecFailure(err) ? err.cause : err,
    });
  }
}

/** 로컬 브랜치만 허용하고, 확정한 해시에서 첫 번째 부모만 따라간다. */
export async function localBranchHead(root: string, branch: string): Promise<string> {
  if (!branch || branch.trim() !== branch || branch.startsWith('-')) throw new SchemaError('로컬 브랜치 이름이 필요합니다.');
  const ref = 'refs/heads/' + branch;
  try {
    await execGitText(root, ['check-ref-format', ref]);
    const { stdout } = await execGitText(root, ['show-ref', '--verify', '--hash', ref]);
    const hash = stdout.trim();
    if (isValidCommitHash(hash)) return hash;
  } catch (error) {
    if (error instanceof ToolUnavailableError) throw error;
  }
  throw new SchemaError('지정한 로컬 브랜치를 확인할 수 없습니다. 마지막 성공 지점을 유지합니다.');
}

export class BranchHistoryError extends SchemaError {}

export async function firstParentChanges(root: string, base: string, head: string) {
  if (![base, head].every(isValidCommitHash)) throw new SchemaError('전체 커밋 해시가 필요합니다.');
  if (base === head) return [];
  const { stdout } = await execGitText(root, ['rev-list', '--first-parent', '--parents', head, '^' + base]);
  const chain = stdout.trim().split('\n').map(row => row.split(' '));
  if (chain[0][0] !== head || chain.at(-1)?.[1] !== base ||
    chain.some(([hash, parent], n) => !isValidCommitHash(hash) || (n + 1 < chain.length && parent !== chain[n+1][0]))) {
    throw new BranchHistoryError('브랜치 첫 부모 이력이 연결되지 않습니다. 마지막 성공 지점을 유지합니다.');
  }
  return chain.map(row => row[0]).reverse();
}
