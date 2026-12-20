import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import {
  CorruptionError,
  SCHEMA_VERSIONS,
  SchemaError,
  canonicalJson,
  defaultLinkId,
  isValidCommitHash,
  isValidRecordId,
  isValidScenarioId,
  validateBehavior,
  validateBehaviorsFile,
  validateEnvConfigFile,
  validateExplanationFile,
  validateImportManifest,
  validateLink,
  validateLinksFile,
  validateRecord,
  validateScenarioFile,
  validateScopeSearch,
  validateSearchesFile,
  verifyRecordId,
  type AnyRecord,
  type Behavior,
  type BehaviorsFile,
  type EnvConfigFile,
  type ExplanationFile,
  type ImplementationSearch,
  type ImportManifest,
  type ImportManifestArtifactEntry,
  type ImportManifestRecordEntry,
  type Link,
  type LinksFile,
  type ObservationRecord,
  type RecordKind,
  type RunRecord,
  type ScenarioFile,
  type ScopeSearch,
  type SearchesFile,
  type SpecificationSearch,
  type VerificationRecord,
} from '@unfold-lens/core';
import {
  assertGitRepo,
  decodeFileBuffer,
  gitBlobHash,
  gitDiffNameStatus,
  gitDiffUnified,
  gitListCommitFiles,
  readCommitFile,
  readCommitFileBuffer,
  readCommitLines,
  resolveCommit,
  sliceTextLines,
  type BinaryFileSummary,
  type CommitFileContent,
  type CommitLinesResult,
  type GitDiffNameStatusEntry,
  type GitDiffUnifiedOptions,
} from './git.js';
import {
  acquireWriteLock,
  assertCleanBeforeRun,
  checkCleanliness,
  verifyAfterRunAndCleanup,
  type AcquireWriteLockOptions,
  type AfterRunVerificationResult,
  type IntegritySnapshot,
  type WriteLockHandle,
} from './integrity.js';
import {
  LENS_DIR_NAME,
  STANDARD_LENS_SUBDIRS,
  assertExplanationName,
  assertSafeRelativePosixPath,
  getEnvConfigPath,
  getExplanationFilePath,
  getExplanationsDir,
  getGitignorePath,
  getLensRoot,
  getLensSubpath,
  getRecordFilePath,
  getRecordsDir,
  getReviewFilePath,
  getReviewsDir,
  getScenarioFilePath,
  getScenariosDir,
  resolveCacheRoot,
  toFsPath,
  toHostPath,
  toPosixPath,
  type PathPlatformOptions,
} from './paths.js';
import { scanSecretPatterns, type SecretWarning } from './secrets.js';

const DEFAULT_MAX_PREVIEW_BYTES = 64 * 1024;

export interface InitStoreResult {
  readonly targetRoot: string;
  readonly lensRoot: string;
  readonly gitignorePath: string;
  readonly directories: readonly string[];
}

export interface CommitRecordSet {
  readonly commit: string;
  readonly records: readonly AnyRecord[];
  readonly evidence: readonly Exclude<AnyRecord, VerificationRecord>[];
  readonly verifications: readonly VerificationRecord[];
  readonly byId: ReadonlyMap<string, AnyRecord>;
}

export interface CommitReviews {
  readonly commit: string;
  readonly behaviors: readonly Behavior[];
  readonly suggestedBehaviors: readonly Behavior[];
  readonly links: readonly Link[];
  readonly specificationSearches: readonly SpecificationSearch[];
  readonly implementationSearches: readonly ImplementationSearch[];
}

export type AnnotateWriteMode = 'add' | 'upsert' | 'replace';
export type AnnotateAction = 'added' | 'updated' | 'unchanged';

export type LinkDraft = Omit<Link, 'id'> & { readonly id?: string };

export interface AnnotationBatch {
  readonly behaviors?: readonly Behavior[];
  readonly suggestedBehaviors?: readonly Behavior[];
  readonly links?: readonly LinkDraft[];
  readonly specificationSearches?: readonly SpecificationSearch[];
  readonly implementationSearches?: readonly ImplementationSearch[];
}

export interface ApplyAnnotationsOptions {
  readonly mode?: AnnotateWriteMode;
  readonly idempotent?: boolean;
}

export interface ApplyAnnotationsResult {
  readonly commit: string;
  readonly behaviors: { readonly added: number; readonly updated: number; readonly unchanged: number };
  readonly suggestedBehaviors: { readonly added: number; readonly updated: number; readonly unchanged: number };
  readonly links: { readonly added: number; readonly updated: number; readonly unchanged: number };
  readonly specificationSearches: { readonly added: number; readonly updated: number; readonly unchanged: number };
  readonly implementationSearches: { readonly added: number; readonly updated: number; readonly unchanged: number };
}

export interface StoredExplanation {
  readonly name: string;
  readonly path: string;
  readonly explanation: ExplanationFile;
}

export interface ReadArtifactSliceOptions {
  readonly maxPreviewBytes?: number;
}

export interface TextArtifactSlice {
  readonly encoding: 'utf8';
  readonly recordId: string;
  readonly commit: string;
  readonly kind: RecordKind;
  readonly locator: string;
  readonly path?: string;
  readonly lines?: readonly [number, number];
  readonly text: string;
  readonly truncated?: boolean;
  readonly value?: unknown;
  readonly limits: readonly string[];
}

export interface BinaryArtifactSlice extends BinaryFileSummary {
  readonly recordId: string;
  readonly commit: string;
  readonly kind: RecordKind;
  readonly locator: string;
  readonly path?: string;
  readonly limits: readonly string[];
}

export type ArtifactSlice = TextArtifactSlice | BinaryArtifactSlice;

export interface ExportBundleOptions {
  readonly platform?: string;
  readonly scenario?: string;
}

export interface ExportBundleResult {
  readonly outDir: string;
  readonly manifestPath: string;
  readonly manifest: ImportManifest;
  readonly warnings: readonly SecretWarning[];
}

export interface VerifiedBundleArtifact {
  readonly path: string;
  readonly sourcePath: string;
  readonly sha256: string;
  readonly byteLength: number;
}

export interface VerifiedImportBundle {
  readonly bundleDir: string;
  readonly commit: string;
  readonly manifest: ImportManifest;
  readonly records: readonly AnyRecord[];
  readonly artifacts: readonly VerifiedBundleArtifact[];
  readonly warnings: readonly SecretWarning[];
}

export interface ImportBundleOptions {
  readonly dryRun?: boolean;
}

export interface ImportBundleResult {
  readonly bundleDir: string;
  readonly commit: string;
  readonly dryRun: boolean;
  readonly importedRecordIds: readonly string[];
  readonly importedArtifactPaths: readonly string[];
  readonly warnings: readonly SecretWarning[];
}

export interface WindowsLongPathsDiagnostic {
  readonly platform: NodeJS.Platform;
  readonly applicable: boolean;
  readonly status: 'ok' | 'warn' | 'not-applicable';
  readonly enabled: boolean | null;
  readonly detail: string;
}

export interface CheckWindowsLongPathsOptions {
  readonly platform?: NodeJS.Platform;
  readonly queryRegistryValue?: () => Promise<number | null>;
}

function getErrnoCode(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(toFsPath(dir), { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomUUID()}`,
  );
  try {
    await writeFile(toFsPath(tmpPath), content);
    await rename(toFsPath(tmpPath), toFsPath(filePath));
  } catch (err) {
    await unlink(toFsPath(tmpPath)).catch(() => undefined);
    throw err;
  }
}

async function writeFileAppendOnly(filePath: string, content: Buffer): Promise<'created' | 'exists'> {
  const dir = path.dirname(filePath);
  await mkdir(toFsPath(dir), { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp-${process.pid}-${randomUUID()}`,
  );
  try {
    await writeFile(toFsPath(tmpPath), content);
    try {
      await link(toFsPath(tmpPath), toFsPath(filePath));
      await unlink(toFsPath(tmpPath)).catch(() => undefined);
      return 'created';
    } catch (linkErr) {
      const code = getErrnoCode(linkErr);
      if (code === 'EEXIST') {
        await unlink(toFsPath(tmpPath)).catch(() => undefined);
        return 'exists';
      }
      // 일부 파일시스템이 hardlink를 지원하지 않으면 `wx` 배타 쓰기로 대체한다.
      await unlink(toFsPath(tmpPath)).catch(() => undefined);
      try {
        await writeFile(toFsPath(filePath), content, { flag: 'wx' });
        return 'created';
      } catch (wxErr) {
        if (getErrnoCode(wxErr) === 'EEXIST') {
          return 'exists';
        }
        throw wxErr;
      }
    }
  } catch (err) {
    await unlink(toFsPath(tmpPath)).catch(() => undefined);
    throw err;
  }
}

function parseJsonOrThrowCorruption(raw: string, filePath: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch (err) {
    throw new CorruptionError(`Invalid JSON in ${filePath}`, {
      path: filePath,
      cause: err,
    });
  }
}

function validateLoadedRecord(
  parsed: unknown,
  expectedCommit: string,
  expectedId: string,
  filePath: string,
): AnyRecord {
  if (!isPlainObject(parsed)) {
    throw new CorruptionError(`Record file does not contain a JSON object: ${filePath}`, {
      path: filePath,
    });
  }
  const actualId = typeof parsed.id === 'string' ? parsed.id : undefined;
  if (actualId !== expectedId) {
    throw new CorruptionError(
      `Record id mismatch in ${filePath}: expected ${expectedId}, got ${actualId ?? '(missing)'}`,
      { expectedId, actualId, path: filePath },
    );
  }
  if (parsed.commit !== expectedCommit) {
    throw new CorruptionError(
      `Record commit mismatch in ${filePath}: expected ${expectedCommit}, got ${String(parsed.commit)}`,
      { path: filePath, details: { expectedCommit, actualCommit: parsed.commit } },
    );
  }
  verifyRecordId(parsed, filePath);
  return validateRecord(parsed, { verifyId: true, strictIds: true });
}

function assertCommitArg(commit: string, fieldPath = 'commit'): string {
  if (typeof commit !== 'string' || !isValidCommitHash(commit)) {
    throw new SchemaError(
      `${fieldPath} must be a full lowercase hex commit hash (40 or 64 chars): ${String(commit)}`,
      { path: fieldPath },
    );
  }
  return commit;
}

/**
 * RFC 6901 JSON Pointer를 해석해 값을 추출한다.
 */
export function resolveJsonPointer(document: unknown, pointer: string): unknown {
  if (pointer === '') return document;
  if (!pointer.startsWith('/')) {
    throw new SchemaError(`Invalid RFC 6901 JSON Pointer: ${pointer}`, { path: 'pointer' });
  }
  if (/~(?![01])/.test(pointer)) {
    throw new SchemaError(`Invalid escape sequence in RFC 6901 JSON Pointer: ${pointer}`, {
      path: 'pointer',
    });
  }

  const tokens = pointer
    .slice(1)
    .split('/')
    .map(segment => segment.replaceAll('~1', '/').replaceAll('~0', '~'));

  let current: unknown = document;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(token)) {
        throw new SchemaError(
          `JSON Pointer array index '${token}' is invalid at '${pointer}'`,
          { path: 'pointer' },
        );
      }
      const index = Number.parseInt(token, 10);
      if (index < 0 || index >= current.length) {
        throw new SchemaError(
          `JSON Pointer array index ${index} out of bounds at '${pointer}'`,
          { path: 'pointer' },
        );
      }
      current = current[index];
      continue;
    }
    if (isPlainObject(current) && Object.hasOwn(current, token)) {
      current = current[token];
      continue;
    }
    throw new SchemaError(`JSON Pointer '${pointer}' could not be resolved at token '${token}'`, {
      path: 'pointer',
    });
  }
  return current;
}

function extractAppMapEvents(
  document: unknown,
  requestedIds: readonly number[],
  singleMode: boolean,
  filePath: string,
): unknown {
  if (!isPlainObject(document) || !Array.isArray(document.events)) {
    throw new SchemaError(`AppMap artifact '${filePath}' does not contain an events array`, {
      path: filePath,
    });
  }
  const byEventId = new Map<number, unknown>();
  for (const event of document.events) {
    if (isPlainObject(event) && typeof event.id === 'number' && Number.isSafeInteger(event.id)) {
      if (!byEventId.has(event.id)) {
        byEventId.set(event.id, event);
      }
    }
  }
  const matched: unknown[] = [];
  for (const id of requestedIds) {
    const event = byEventId.get(id);
    if (event === undefined) {
      throw new SchemaError(`AppMap eventId ${id} was not found in '${filePath}'`, {
        path: filePath,
        details: { eventId: id },
      });
    }
    matched.push(event);
  }
  return singleMode ? matched[0] : matched;
}

interface LcovSliceMatch {
  readonly sfPath: string;
  readonly recordText: string;
  readonly lineHits: Readonly<Record<string, number>>;
}

function extractLcovSlice(
  lcovText: string,
  coveredPath: string,
  coveredLines?: readonly number[],
): LcovSliceMatch | null {
  const normalizedTarget = assertSafeRelativePosixPath(coveredPath, 'coveredPath');
  const blocks = lcovText.split(/\r?\n(?=SF:)/);
  for (const rawBlock of blocks) {
    const lines = rawBlock.split(/\r?\n/);
    const sfLine = lines.find(line => line.startsWith('SF:'));
    if (!sfLine) continue;
    const rawSf = sfLine.slice(3).trim();
    const posixSf = toPosixPath(rawSf);
    const matches =
      posixSf === normalizedTarget ||
      posixSf.endsWith(`/${normalizedTarget}`);
    if (!matches) continue;

    const endIdx = lines.findIndex(line => line.trim() === 'end_of_record');
    const blockLines = endIdx >= 0 ? lines.slice(0, endIdx + 1) : lines;
    const lineHits: Record<string, number> = {};
    const wantedSet = coveredLines ? new Set(coveredLines) : null;
    for (const line of blockLines) {
      if (!line.startsWith('DA:')) continue;
      const parts = line.slice(3).split(',');
      const lineNo = Number.parseInt(parts[0] ?? '', 10);
      const hits = Number.parseInt(parts[1] ?? '', 10);
      if (Number.isSafeInteger(lineNo) && Number.isSafeInteger(hits)) {
        if (wantedSet === null || wantedSet.has(lineNo)) {
          lineHits[String(lineNo)] = hits;
        }
      }
    }
    return {
      sfPath: posixSf,
      recordText: blockLines.join('\n').trimEnd(),
      lineHits,
    };
  }
  return null;
}

function truncateUtf8Preview(text: string, maxBytes: number): { readonly text: string; readonly truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  let end = maxBytes;
  // UTF-8 멀티바이트 연속 바이트(10xxxxxx) 중간에서 잘리지 않도록 보정한다.
  while (end > 0 && (buf[end] & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return {
    text: buf.subarray(0, end).toString('utf8'),
    truncated: true,
  };
}

async function collectFilesRecursively(
  baseDir: string,
  currentDir: string,
  prefixPosix: string,
  out: string[],
): Promise<void> {
  const entries = (await readdir(toFsPath(currentDir))).sort();
  for (const entry of entries) {
    const childHost = path.join(currentDir, entry);
    const info = await lstat(toFsPath(childHost));
    if (info.isSymbolicLink()) {
      throw new CorruptionError(`Refusing to follow symbolic link inside artifact directory: ${childHost}`, {
        path: childHost,
      });
    }
    const childPosix = `${prefixPosix}/${entry}`;
    if (info.isDirectory()) {
      await collectFilesRecursively(baseDir, childHost, childPosix, out);
    } else if (info.isFile()) {
      out.push(assertSafeRelativePosixPath(childPosix));
    }
  }
}

function queryWindowsLongPathsRegistry(): Promise<number | null> {
  return new Promise(resolvePromise => {
    execFile(
      'reg',
      [
        'query',
        'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem',
        '/v',
        'LongPathsEnabled',
      ],
      { shell: false, windowsHide: true, encoding: 'utf8' },
      (err, stdout) => {
        if (err || typeof stdout !== 'string') {
          resolvePromise(null);
          return;
        }
        const match = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i.exec(stdout);
        if (!match) {
          resolvePromise(null);
          return;
        }
        resolvePromise(Number.parseInt(match[1], 16));
      },
    );
  });
}

/**
 * Windows `LongPathsEnabled` 레지스트리 설정을 진단한다 (`UL-SAFE-004`, `doctor`용).
 * 비-Windows 플랫폼에서는 `status: 'not-applicable'`을 반환한다.
 */
export async function checkWindowsLongPaths(
  options: CheckWindowsLongPathsOptions = {},
): Promise<WindowsLongPathsDiagnostic> {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') {
    return {
      platform,
      applicable: false,
      status: 'not-applicable',
      enabled: null,
      detail: 'Windows MAX_PATH (LongPathsEnabled) check is not applicable on this platform.',
    };
  }
  const query = options.queryRegistryValue ?? queryWindowsLongPathsRegistry;
  const value = await query();
  if (value === 1) {
    return {
      platform,
      applicable: true,
      status: 'ok',
      enabled: true,
      detail: 'Windows LongPathsEnabled is set to 1.',
    };
  }
  if (value === 0) {
    return {
      platform,
      applicable: true,
      status: 'warn',
      enabled: false,
      detail:
        'Windows LongPathsEnabled is 0 (260-char MAX_PATH limit active). Enable LongPathsEnabled or configure .unfold-lens/config/env.json#cacheRoot.',
    };
  }
  return {
    platform,
    applicable: true,
    status: 'warn',
    enabled: null,
    detail:
      'Could not determine Windows LongPathsEnabled registry value. Consider configuring .unfold-lens/config/env.json#cacheRoot if long paths fail.',
  };
}

/**
 * 외부 반입 번들(`manifest.json`, 레코드, `runs/` 산출물)의 무결성을 검증한다 (`UL-DATA-015`, `UL-DATA-017`).
 * - `ImportManifest` 스키마·`..` 경로 탈출·커밋 일치·파일 SHA-256·`byteLength`·`recordId()`·`at.environment`를 모두 검증한다.
 * - 위반 시 `SchemaError` 또는 `CorruptionError`를 던진다.
 */
export async function verifyImportBundle(
  bundleDir: string,
  expectedCommit: string,
): Promise<VerifiedImportBundle> {
  const safeCommit = assertCommitArg(expectedCommit, 'expectedCommit');
  const resolvedBundleDir = path.resolve(bundleDir);
  const manifestPath = path.join(resolvedBundleDir, 'manifest.json');

  let manifestRaw: string;
  try {
    manifestRaw = await readFile(toFsPath(manifestPath), 'utf8');
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') {
      throw new SchemaError(`Import bundle is missing manifest.json: ${manifestPath}`, {
        path: 'manifest.json',
        cause: err,
      });
    }
    throw new CorruptionError(`Failed to read manifest.json in ${resolvedBundleDir}`, {
      path: manifestPath,
      cause: err,
    });
  }

  const parsedManifest = parseJsonOrThrowCorruption(manifestRaw, manifestPath);
  const manifest = validateImportManifest(parsedManifest);

  if (manifest.commit !== safeCommit) {
    throw new CorruptionError(
      `Import bundle commit mismatch: expected ${safeCommit}, got ${manifest.commit}`,
      {
        path: 'manifest.commit',
        details: { expectedCommit: safeCommit, actualCommit: manifest.commit },
      },
    );
  }

  const verifiedRecords: AnyRecord[] = [];
  const recordById = new Map<string, AnyRecord>();
  const warnings: SecretWarning[] = [];

  for (const entry of manifest.records) {
    const safeRel = assertSafeRelativePosixPath(entry.path, `manifest.records[${entry.id}].path`);
    const expectedPrefix = `records/${safeCommit}/`;
    if (!safeRel.startsWith(expectedPrefix) || safeRel !== `${expectedPrefix}${entry.id}.json`) {
      throw new SchemaError(
        `Manifest record path '${safeRel}' must match '${expectedPrefix}${entry.id}.json'`,
        { path: safeRel },
      );
    }

    const hostFile = toHostPath(resolvedBundleDir, safeRel);
    let buffer: Buffer;
    try {
      const info = await lstat(toFsPath(hostFile));
      if (!info.isFile()) {
        throw new CorruptionError(`Bundle record entry is not a regular file: ${safeRel}`, {
          path: safeRel,
        });
      }
      buffer = await readFile(toFsPath(hostFile));
    } catch (err) {
      if (err instanceof CorruptionError) throw err;
      throw new CorruptionError(`Bundle record file missing or unreadable: ${safeRel}`, {
        path: safeRel,
        cause: err,
      });
    }

    const actualSha256 = sha256Buffer(buffer);
    if (actualSha256 !== entry.sha256) {
      throw new CorruptionError(
        `SHA-256 mismatch for bundle record '${safeRel}': expected ${entry.sha256}, got ${actualSha256}`,
        {
          path: safeRel,
          details: { expectedSha256: entry.sha256, actualSha256 },
        },
      );
    }

    const text = buffer.toString('utf8');
    const parsedRecord = parseJsonOrThrowCorruption(text, safeRel);
    const validatedRecord = validateLoadedRecord(parsedRecord, safeCommit, entry.id, safeRel);

    if (
      validatedRecord.kind === 'index' ||
      validatedRecord.kind === 'build' ||
      validatedRecord.kind === 'run'
    ) {
      const env = validatedRecord.at.environment;
      if (!env || typeof env.os !== 'string' || typeof env.arch !== 'string') {
        throw new SchemaError(
          `Producer record '${validatedRecord.id}' is missing valid at.environment metadata`,
          { path: `${safeRel}#at.environment` },
        );
      }
      if (validatedRecord.kind === 'run') {
        const safeDir = assertSafeRelativePosixPath(
          validatedRecord.at.directory,
          `${safeRel}#at.directory`,
        );
        if (!safeDir.startsWith(`runs/${safeCommit}/`)) {
          throw new SchemaError(
            `Run record '${validatedRecord.id}' directory '${safeDir}' must reside under 'runs/${safeCommit}/'`,
            { path: `${safeRel}#at.directory` },
          );
        }
      }
    }

    warnings.push(...scanSecretPatterns(text, { path: safeRel }));
    verifiedRecords.push(validatedRecord);
    recordById.set(validatedRecord.id, validatedRecord);
  }

  const verifiedArtifacts: VerifiedBundleArtifact[] = [];
  const artifactPathSet = new Set<string>();

  for (const entry of manifest.artifacts) {
    const safeRel = assertSafeRelativePosixPath(entry.path, `manifest.artifacts[${entry.path}].path`);
    const expectedPrefix = `runs/${safeCommit}/`;
    if (!safeRel.startsWith(expectedPrefix)) {
      throw new SchemaError(
        `Manifest artifact path '${safeRel}' must reside under '${expectedPrefix}'`,
        { path: safeRel },
      );
    }

    const hostFile = toHostPath(resolvedBundleDir, safeRel);
    let buffer: Buffer;
    try {
      const info = await lstat(toFsPath(hostFile));
      if (!info.isFile()) {
        throw new CorruptionError(`Bundle artifact entry is not a regular file: ${safeRel}`, {
          path: safeRel,
        });
      }
      buffer = await readFile(toFsPath(hostFile));
    } catch (err) {
      if (err instanceof CorruptionError) throw err;
      throw new CorruptionError(`Bundle artifact file missing or unreadable: ${safeRel}`, {
        path: safeRel,
        cause: err,
      });
    }

    if (buffer.byteLength !== entry.byteLength) {
      throw new CorruptionError(
        `Byte length mismatch for bundle artifact '${safeRel}': expected ${entry.byteLength}, got ${buffer.byteLength}`,
        {
          path: safeRel,
          details: { expectedByteLength: entry.byteLength, actualByteLength: buffer.byteLength },
        },
      );
    }

    const actualSha256 = sha256Buffer(buffer);
    if (actualSha256 !== entry.sha256) {
      throw new CorruptionError(
        `SHA-256 mismatch for bundle artifact '${safeRel}': expected ${entry.sha256}, got ${actualSha256}`,
        {
          path: safeRel,
          details: { expectedSha256: entry.sha256, actualSha256 },
        },
      );
    }

    const decoded = decodeFileBuffer(buffer);
    if (decoded.encoding === 'utf8') {
      warnings.push(...scanSecretPatterns(decoded.text, { path: safeRel }));
    }

    verifiedArtifacts.push({
      path: safeRel,
      sourcePath: hostFile,
      sha256: actualSha256,
      byteLength: buffer.byteLength,
    });
    artifactPathSet.add(safeRel);
  }

  // 번들 내부 observation 레코드의 run 참조와 산출물 존재를 교차 검증한다.
  for (const record of verifiedRecords) {
    if (record.kind !== 'observation') continue;
    const parent = recordById.get(record.from);
    if (!parent || parent.kind !== 'run') {
      throw new CorruptionError(
        `Observation record '${record.id}' references missing run record '${record.from}' in bundle`,
        { path: `records/${safeCommit}/${record.id}.json` },
      );
    }
    const expectedArtifact = assertSafeRelativePosixPath(`${parent.at.directory}/${record.at.file}`);
    if (!artifactPathSet.has(expectedArtifact)) {
      throw new CorruptionError(
        `Observation record '${record.id}' references missing artifact '${expectedArtifact}' in bundle`,
        { path: expectedArtifact },
      );
    }
  }

  return {
    bundleDir: resolvedBundleDir,
    commit: safeCommit,
    manifest,
    records: verifiedRecords,
    artifacts: verifiedArtifacts,
    warnings,
  };
}

function recordMatchesPlatform(record: AnyRecord, platform: string): boolean {
  switch (record.kind) {
    case 'index':
    case 'build':
      return (
        record.at.platform === platform ||
        `${record.at.environment.os}-${record.at.environment.arch}` === platform
      );
    case 'run':
      return `${record.at.environment.os}-${record.at.environment.arch}` === platform;
    case 'verdict':
      return record.platform === platform;
    default:
      return false;
  }
}

function collectRecordPlatforms(records: readonly AnyRecord[]): readonly string[] {
  const platforms = new Set<string>();
  for (const record of records) {
    if (record.kind === 'index' || record.kind === 'build') {
      platforms.add(record.at.platform);
    } else if (record.kind === 'run') {
      platforms.add(`${record.at.environment.os}-${record.at.environment.arch}`);
    } else if (record.kind === 'verdict' && record.platform) {
      platforms.add(record.platform);
    }
  }
  return Array.from(platforms).sort();
}

function applyUpsertById<T extends { readonly id: string }>(
  existing: readonly T[],
  incoming: T,
  mode: AnnotateWriteMode,
  idempotent: boolean,
  entityLabel: string,
): { readonly next: readonly T[]; readonly action: AnnotateAction } {
  const index = existing.findIndex(item => item.id === incoming.id);
  if (index === -1) {
    if (mode === 'replace') {
      throw new SchemaError(`${entityLabel} '${incoming.id}' does not exist for replace`, {
        path: `${entityLabel}.id`,
      });
    }
    return { next: [...existing, incoming], action: 'added' };
  }
  const current = existing[index];
  if (canonicalJson(current) === canonicalJson(incoming)) {
    if (mode === 'add' && !idempotent) {
      throw new SchemaError(`Duplicate ${entityLabel} id: ${incoming.id}`, {
        path: `${entityLabel}.id`,
      });
    }
    return { next: existing, action: 'unchanged' };
  }
  if (mode === 'add') {
    throw new SchemaError(`Duplicate ${entityLabel} id: ${incoming.id}`, {
      path: `${entityLabel}.id`,
    });
  }
  const updated = [...existing];
  updated[index] = incoming;
  return { next: updated, action: 'updated' };
}

function applyUpsertScopeSearch(
  existing: readonly ScopeSearch[],
  incoming: ScopeSearch,
  mode: AnnotateWriteMode,
  idempotent: boolean,
  axisLabel: string,
): { readonly next: readonly ScopeSearch[]; readonly action: AnnotateAction } {
  const exactIndex = existing.findIndex(item => canonicalJson(item) === canonicalJson(incoming));
  if (exactIndex !== -1) {
    if (mode === 'add' && !idempotent) {
      throw new SchemaError(`Duplicate ${axisLabel} search for behavior '${incoming.behaviorId}'`, {
        path: `${axisLabel}.behaviorId`,
      });
    }
    return { next: existing, action: 'unchanged' };
  }

  const byBehaviorIndex = existing.findIndex(item => item.behaviorId === incoming.behaviorId);
  if (byBehaviorIndex === -1) {
    if (mode === 'replace') {
      throw new SchemaError(
        `${axisLabel} search for behavior '${incoming.behaviorId}' does not exist for replace`,
        { path: `${axisLabel}.behaviorId` },
      );
    }
    return { next: [...existing, incoming], action: 'added' };
  }

  if (mode === 'add') {
    throw new SchemaError(
      `${axisLabel} search already exists for behavior '${incoming.behaviorId}' (use upsert/replace to update)`,
      { path: `${axisLabel}.behaviorId` },
    );
  }
  const updated = [...existing];
  updated[byBehaviorIndex] = incoming;
  return { next: updated, action: 'updated' };
}

/**
 * 대상 git 저장소와 `.unfold-lens/` 데이터 접근의 단일 무결성 관문 (`UL-ARCH-004`).
 */
export class LensStore {
  readonly targetRoot: string;
  readonly lensRoot: string;

  constructor(targetRoot: string) {
    this.targetRoot = path.resolve(targetRoot);
    this.lensRoot = getLensRoot(this.targetRoot);
  }

  /** `.unfold-lens/`, `.gitignore`(`*\n`), 표준 하위 디렉터리를 초기화한다 (`UL-DATA-001`). */
  async init(): Promise<InitStoreResult> {
    await assertGitRepo(this.targetRoot);
    await mkdir(toFsPath(this.lensRoot), { recursive: true });

    const gitignorePath = getGitignorePath(this.targetRoot);
    await writeFileAtomic(gitignorePath, '*\n');

    const directories: string[] = [];
    for (const subdir of STANDARD_LENS_SUBDIRS) {
      const dirPath = getLensSubpath(this.targetRoot, subdir);
      await mkdir(toFsPath(dirPath), { recursive: true });
      directories.push(dirPath);
    }

    return {
      targetRoot: this.targetRoot,
      lensRoot: this.lensRoot,
      gitignorePath,
      directories,
    };
  }

  /** 대상 저장소 단위 쓰기 락(`.unfold-lens/.lock`)을 획득한다 (`UL-ARCH-013`). */
  acquireWriteLock(options?: AcquireWriteLockOptions): Promise<WriteLockHandle> {
    return acquireWriteLock(this.targetRoot, options);
  }

  assertGitRepo(): Promise<string> {
    return assertGitRepo(this.targetRoot);
  }

  resolveCommit(rev = 'HEAD'): Promise<string> {
    return resolveCommit(this.targetRoot, rev);
  }

  checkCleanliness(allowedExceptions: readonly string[] = []): Promise<IntegritySnapshot> {
    return checkCleanliness(this.targetRoot, allowedExceptions);
  }

  assertCleanBeforeRun(
    commit: string,
    allowedExceptions: readonly string[] = [],
  ): Promise<IntegritySnapshot> {
    return assertCleanBeforeRun(this.targetRoot, commit, allowedExceptions);
  }

  verifyAfterRunAndCleanup(
    before: IntegritySnapshot,
    allowedExceptionPaths: readonly string[] = [],
  ): Promise<AfterRunVerificationResult> {
    return verifyAfterRunAndCleanup(this.targetRoot, before, allowedExceptionPaths);
  }

  readCommitFileBuffer(commit: string, posixPath: string): Promise<Buffer> {
    return readCommitFileBuffer(this.targetRoot, commit, posixPath);
  }

  readCommitFile(commit: string, posixPath: string): Promise<CommitFileContent> {
    return readCommitFile(this.targetRoot, commit, posixPath);
  }

  readCommitLines(
    commit: string,
    posixPath: string,
    lines: readonly [number, number],
  ): Promise<CommitLinesResult> {
    return readCommitLines(this.targetRoot, commit, posixPath, lines);
  }

  gitDiffNameStatus(
    baseCommit: string,
    headCommit: string,
  ): Promise<readonly GitDiffNameStatusEntry[]> {
    return gitDiffNameStatus(this.targetRoot, baseCommit, headCommit);
  }

  gitBlobHash(commit: string, posixPath: string): Promise<string | null> {
    return gitBlobHash(this.targetRoot, commit, posixPath);
  }

  gitDiffUnified(
    baseCommit: string,
    headCommit: string,
    posixPath?: string,
    options?: GitDiffUnifiedOptions,
  ): Promise<string> {
    return gitDiffUnified(this.targetRoot, baseCommit, headCommit, posixPath, options);
  }

  gitListCommitFiles(commit: string): Promise<readonly string[]> {
    return gitListCommitFiles(this.targetRoot, commit);
  }

  getCacheRoot(
    envConfig?: Pick<EnvConfigFile, 'cacheRoot'> | null,
    options?: PathPlatformOptions,
  ): string {
    return resolveCacheRoot(this.targetRoot, envConfig, options);
  }

  checkWindowsLongPaths(
    options?: CheckWindowsLongPathsOptions,
  ): Promise<WindowsLongPathsDiagnostic> {
    return checkWindowsLongPaths(options);
  }

  // -------------------------------------------------------------------------
  // 불변 레코드 저장·조회 (`records/<commit>/<id>.json`)
  // -------------------------------------------------------------------------

  /**
   * 레코드 스키마·POSIX 경로·`recordId()`를 검증한 뒤 불변 append-only로 저장한다 (`UL-DATA-002`, `UL-DATA-015`).
   * - 동일 내용의 기존 파일이 있으면 멱등 no-op으로 기존 `id`를 반환한다.
   * - 다른 내용의 충돌 파일이 있으면 `CorruptionError`를 던진다.
   */
  async putRecord(record: AnyRecord): Promise<string> {
    const validated = validateRecord(record, { verifyId: true, strictIds: true });
    const recordPath = getRecordFilePath(this.targetRoot, validated.commit, validated.id);
    const serialized = `${JSON.stringify(validated, null, 2)}\n`;
    const serializedBuffer = Buffer.from(serialized, 'utf8');

    const status = await writeFileAppendOnly(recordPath, serializedBuffer);
    if (status === 'exists') {
      let existingRaw: string;
      try {
        existingRaw = await readFile(toFsPath(recordPath), 'utf8');
      } catch (err) {
        throw new CorruptionError(`Failed to read existing record file at ${recordPath}`, {
          expectedId: validated.id,
          path: recordPath,
          cause: err,
        });
      }
      const existingParsed = parseJsonOrThrowCorruption(existingRaw, recordPath);
      if (canonicalJson(existingParsed) !== canonicalJson(validated)) {
        throw new CorruptionError(
          `Conflicting immutable record already exists at ${recordPath}`,
          { expectedId: validated.id, path: recordPath },
        );
      }
    }

    return validated.id;
  }

  /**
   * 단일 레코드를 로드하고 `recordId()`와 `commit` 일치를 재검증한다 (`UL-DATA-015`).
   */
  async getRecord(commit: string, id: string): Promise<AnyRecord | null> {
    const safeCommit = assertCommitArg(commit);
    if (typeof id !== 'string' || !isValidRecordId(id)) {
      throw new SchemaError(`Invalid record id: ${String(id)}`, { path: 'id' });
    }
    const recordPath = getRecordFilePath(this.targetRoot, safeCommit, id);
    let raw: string;
    try {
      raw = await readFile(toFsPath(recordPath), 'utf8');
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return null;
      throw new CorruptionError(`Failed to read record file ${recordPath}`, {
        path: recordPath,
        cause: err,
      });
    }
    const parsed = parseJsonOrThrowCorruption(raw, recordPath);
    return validateLoadedRecord(parsed, safeCommit, id, recordPath);
  }

  /**
   * 커밋의 모든 레코드를 로드하고 각 파일의 `recordId()`와 `commit`을 재검증한다 (`UL-DATA-015`).
   */
  async loadCommitRecords(commit: string): Promise<CommitRecordSet> {
    const safeCommit = assertCommitArg(commit);
    const dir = getRecordsDir(this.targetRoot, safeCommit);
    let entries: string[];
    try {
      entries = (await readdir(toFsPath(dir))).sort();
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        return {
          commit: safeCommit,
          records: [],
          evidence: [],
          verifications: [],
          byId: new Map(),
        };
      }
      throw new CorruptionError(`Failed to read records directory ${dir}`, {
        path: dir,
        cause: err,
      });
    }

    const records: AnyRecord[] = [];
    const evidence: Exclude<AnyRecord, VerificationRecord>[] = [];
    const verifications: VerificationRecord[] = [];
    const byId = new Map<string, AnyRecord>();

    for (const filename of entries) {
      if (!filename.endsWith('.json')) continue;
      const expectedId = filename.slice(0, -5);
      const filePath = path.join(dir, filename);
      if (!isValidRecordId(expectedId)) {
        throw new CorruptionError(`Unexpected record filename in ${dir}: ${filename}`, {
          path: filePath,
          actualId: expectedId,
        });
      }
      const raw = await readFile(toFsPath(filePath), 'utf8');
      const parsed = parseJsonOrThrowCorruption(raw, filePath);
      const validated = validateLoadedRecord(parsed, safeCommit, expectedId, filePath);
      if (byId.has(validated.id)) {
        throw new CorruptionError(`Duplicate record id '${validated.id}' in ${dir}`, {
          expectedId: validated.id,
          path: filePath,
        });
      }
      byId.set(validated.id, validated);
      records.push(validated);
      if (validated.kind === 'verdict') {
        verifications.push(validated);
      } else {
        evidence.push(validated);
      }
    }

    return {
      commit: safeCommit,
      records,
      evidence,
      verifications,
      byId,
    };
  }

  // -------------------------------------------------------------------------
  // 누적 검토 입력 (`reviews/<commit>/`)
  // -------------------------------------------------------------------------

  async loadReviews(commit: string): Promise<CommitReviews> {
    const safeCommit = assertCommitArg(commit);
    const loadOptional = async (filePath: string): Promise<unknown | null> => {
      try {
        const raw = await readFile(toFsPath(filePath), 'utf8');
        return parseJsonOrThrowCorruption(raw, filePath);
      } catch (err) {
        if (getErrnoCode(err) === 'ENOENT') return null;
        throw err;
      }
    };

    const behaviorsPath = getReviewFilePath(this.targetRoot, safeCommit, 'behaviors');
    const suggestedPath = getReviewFilePath(this.targetRoot, safeCommit, 'suggested-behaviors');
    const linksPath = getReviewFilePath(this.targetRoot, safeCommit, 'links');
    const searchesPath = getReviewFilePath(this.targetRoot, safeCommit, 'searches');

    const [rawBehaviors, rawSuggested, rawLinks, rawSearches] = await Promise.all([
      loadOptional(behaviorsPath),
      loadOptional(suggestedPath),
      loadOptional(linksPath),
      loadOptional(searchesPath),
    ]);

    let behaviors: readonly Behavior[] = [];
    if (rawBehaviors !== null) {
      const parsed = validateBehaviorsFile(rawBehaviors);
      if (parsed.schemaVersion !== SCHEMA_VERSIONS.BEHAVIORS) {
        throw new SchemaError(
          `Expected schemaVersion '${SCHEMA_VERSIONS.BEHAVIORS}' in ${behaviorsPath}`,
          { path: behaviorsPath },
        );
      }
      if (parsed.commit !== safeCommit) {
        throw new CorruptionError(
          `Commit mismatch in ${behaviorsPath}: expected ${safeCommit}, got ${parsed.commit}`,
          { path: behaviorsPath },
        );
      }
      behaviors = parsed.behaviors;
    }

    let suggestedBehaviors: readonly Behavior[] = [];
    if (rawSuggested !== null) {
      const parsed = validateBehaviorsFile(rawSuggested);
      if (parsed.schemaVersion !== SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS) {
        throw new SchemaError(
          `Expected schemaVersion '${SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS}' in ${suggestedPath}`,
          { path: suggestedPath },
        );
      }
      if (parsed.commit !== safeCommit) {
        throw new CorruptionError(
          `Commit mismatch in ${suggestedPath}: expected ${safeCommit}, got ${parsed.commit}`,
          { path: suggestedPath },
        );
      }
      suggestedBehaviors = parsed.behaviors;
    }

    let links: readonly Link[] = [];
    if (rawLinks !== null) {
      const parsed = validateLinksFile(rawLinks);
      if (parsed.commit !== safeCommit) {
        throw new CorruptionError(
          `Commit mismatch in ${linksPath}: expected ${safeCommit}, got ${parsed.commit}`,
          { path: linksPath },
        );
      }
      links = parsed.links;
    }

    let specificationSearches: readonly SpecificationSearch[] = [];
    let implementationSearches: readonly ImplementationSearch[] = [];
    if (rawSearches !== null) {
      const parsed = validateSearchesFile(rawSearches);
      if (parsed.commit !== safeCommit) {
        throw new CorruptionError(
          `Commit mismatch in ${searchesPath}: expected ${safeCommit}, got ${parsed.commit}`,
          { path: searchesPath },
        );
      }
      specificationSearches = parsed.specificationSearches;
      implementationSearches = parsed.implementationSearches;
    }

    return {
      commit: safeCommit,
      behaviors,
      suggestedBehaviors,
      links,
      specificationSearches,
      implementationSearches,
    };
  }

  async saveBehaviors(commit: string, behaviors: readonly Behavior[]): Promise<BehaviorsFile> {
    const safeCommit = assertCommitArg(commit);
    const payload: BehaviorsFile = {
      schemaVersion: SCHEMA_VERSIONS.BEHAVIORS,
      commit: safeCommit,
      behaviors,
    };
    const validated = validateBehaviorsFile(payload);
    const filePath = getReviewFilePath(this.targetRoot, safeCommit, 'behaviors');
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  }

  async saveSuggestedBehaviors(
    commit: string,
    behaviors: readonly Behavior[],
  ): Promise<BehaviorsFile> {
    const safeCommit = assertCommitArg(commit);
    const payload: BehaviorsFile = {
      schemaVersion: SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS,
      commit: safeCommit,
      behaviors,
    };
    const validated = validateBehaviorsFile(payload);
    const filePath = getReviewFilePath(this.targetRoot, safeCommit, 'suggested-behaviors');
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  }

  async saveLinks(commit: string, links: readonly Link[]): Promise<LinksFile> {
    const safeCommit = assertCommitArg(commit);
    const payload: LinksFile = {
      schemaVersion: SCHEMA_VERSIONS.LINKS,
      commit: safeCommit,
      links,
    };
    const validated = validateLinksFile(payload);
    const filePath = getReviewFilePath(this.targetRoot, safeCommit, 'links');
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  }

  async saveSearches(
    commit: string,
    searches: {
      readonly specificationSearches: readonly SpecificationSearch[];
      readonly implementationSearches: readonly ImplementationSearch[];
    },
  ): Promise<SearchesFile> {
    const safeCommit = assertCommitArg(commit);
    const payload: SearchesFile = {
      schemaVersion: SCHEMA_VERSIONS.SEARCHES,
      commit: safeCommit,
      specificationSearches: searches.specificationSearches,
      implementationSearches: searches.implementationSearches,
    };
    const validated = validateSearchesFile(payload);
    const filePath = getReviewFilePath(this.targetRoot, safeCommit, 'searches');
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return validated;
  }

  async upsertBehavior(
    commit: string,
    behavior: Behavior,
    mode: AnnotateWriteMode = 'add',
  ): Promise<{ readonly action: AnnotateAction; readonly behavior: Behavior }> {
    const safeCommit = assertCommitArg(commit);
    const validated = validateBehavior(behavior, 'behavior');
    const reviews = await this.loadReviews(safeCommit);
    const { next, action } = applyUpsertById(
      reviews.behaviors,
      validated,
      mode,
      false,
      'behavior',
    );
    if (action !== 'unchanged') {
      await this.saveBehaviors(safeCommit, next);
    }
    return { action, behavior: validated };
  }

  async removeBehavior(commit: string, behaviorId: string): Promise<boolean> {
    const safeCommit = assertCommitArg(commit);
    const reviews = await this.loadReviews(safeCommit);
    const next = reviews.behaviors.filter(item => item.id !== behaviorId);
    if (next.length === reviews.behaviors.length) return false;
    await this.saveBehaviors(safeCommit, next);
    return true;
  }

  async upsertLink(
    commit: string,
    draft: LinkDraft,
    mode: AnnotateWriteMode = 'add',
  ): Promise<{ readonly action: AnnotateAction; readonly link: Link }> {
    const safeCommit = assertCommitArg(commit);
    const resolvedId =
      draft.id !== undefined ? draft.id : defaultLinkId(draft.behaviorId, draft.kind, draft.targetId);
    const validated = validateLink({ ...draft, id: resolvedId }, 'link');
    const reviews = await this.loadReviews(safeCommit);
    const { next, action } = applyUpsertById(reviews.links, validated, mode, false, 'link');
    if (action !== 'unchanged') {
      await this.saveLinks(safeCommit, next);
    }
    return { action, link: validated };
  }

  async removeLink(commit: string, linkId: string): Promise<boolean> {
    const safeCommit = assertCommitArg(commit);
    const reviews = await this.loadReviews(safeCommit);
    const next = reviews.links.filter(item => item.id !== linkId);
    if (next.length === reviews.links.length) return false;
    await this.saveLinks(safeCommit, next);
    return true;
  }

  async upsertSearch(
    commit: string,
    axis: 'specification' | 'implementation',
    search: ScopeSearch,
    mode: AnnotateWriteMode = 'add',
  ): Promise<{ readonly action: AnnotateAction; readonly search: ScopeSearch }> {
    const safeCommit = assertCommitArg(commit);
    const validated = validateScopeSearch(search, `${axis}Search`);
    const reviews = await this.loadReviews(safeCommit);
    const targetList =
      axis === 'specification' ? reviews.specificationSearches : reviews.implementationSearches;
    const { next, action } = applyUpsertScopeSearch(targetList, validated, mode, false, axis);
    if (action !== 'unchanged') {
      await this.saveSearches(safeCommit, {
        specificationSearches: axis === 'specification' ? next : reviews.specificationSearches,
        implementationSearches: axis === 'implementation' ? next : reviews.implementationSearches,
      });
    }
    return { action, search: validated };
  }

  async removeSearch(
    commit: string,
    axis: 'specification' | 'implementation',
    behaviorId: string,
  ): Promise<boolean> {
    const safeCommit = assertCommitArg(commit);
    const reviews = await this.loadReviews(safeCommit);
    const current =
      axis === 'specification' ? reviews.specificationSearches : reviews.implementationSearches;
    const next = current.filter(item => item.behaviorId !== behaviorId);
    if (next.length === current.length) return false;
    await this.saveSearches(safeCommit, {
      specificationSearches: axis === 'specification' ? next : reviews.specificationSearches,
      implementationSearches: axis === 'implementation' ? next : reviews.implementationSearches,
    });
    return true;
  }

  /**
   * `annotate --from-file`용 일괄 등록·갱신 (`UL-CLI-009`).
   * 기본적으로 동일 내용 재실행 시 멱등(idempotent)하게 처리하며, 모든 항목 검증을 통과한 뒤에만 원자 저장한다.
   */
  async applyAnnotations(
    commit: string,
    batch: AnnotationBatch,
    options: ApplyAnnotationsOptions = {},
  ): Promise<ApplyAnnotationsResult> {
    const safeCommit = assertCommitArg(commit);
    const mode = options.mode ?? 'add';
    const idempotent = options.idempotent ?? true;
    const reviews = await this.loadReviews(safeCommit);

    let nextBehaviors = reviews.behaviors;
    let nextSuggested = reviews.suggestedBehaviors;
    let nextLinks = reviews.links;
    let nextSpecSearches = reviews.specificationSearches;
    let nextImplSearches = reviews.implementationSearches;

    const counts = {
      behaviors: { added: 0, updated: 0, unchanged: 0 },
      suggestedBehaviors: { added: 0, updated: 0, unchanged: 0 },
      links: { added: 0, updated: 0, unchanged: 0 },
      specificationSearches: { added: 0, updated: 0, unchanged: 0 },
      implementationSearches: { added: 0, updated: 0, unchanged: 0 },
    };

    for (let i = 0; i < (batch.behaviors?.length ?? 0); i++) {
      const validated = validateBehavior(batch.behaviors![i], `behaviors[${i}]`);
      const res = applyUpsertById(nextBehaviors, validated, mode, idempotent, 'behavior');
      nextBehaviors = res.next;
      counts.behaviors[res.action] += 1;
    }

    for (let i = 0; i < (batch.suggestedBehaviors?.length ?? 0); i++) {
      const validated = validateBehavior(
        batch.suggestedBehaviors![i],
        `suggestedBehaviors[${i}]`,
      );
      const res = applyUpsertById(
        nextSuggested,
        validated,
        mode,
        idempotent,
        'suggestedBehavior',
      );
      nextSuggested = res.next;
      counts.suggestedBehaviors[res.action] += 1;
    }

    for (let i = 0; i < (batch.links?.length ?? 0); i++) {
      const draft = batch.links![i];
      const resolvedId =
        draft.id !== undefined
          ? draft.id
          : defaultLinkId(draft.behaviorId, draft.kind, draft.targetId);
      const validated = validateLink({ ...draft, id: resolvedId }, `links[${i}]`);
      const res = applyUpsertById(nextLinks, validated, mode, idempotent, 'link');
      nextLinks = res.next;
      counts.links[res.action] += 1;
    }

    for (let i = 0; i < (batch.specificationSearches?.length ?? 0); i++) {
      const validated = validateScopeSearch(
        batch.specificationSearches![i],
        `specificationSearches[${i}]`,
      );
      const res = applyUpsertScopeSearch(
        nextSpecSearches,
        validated,
        mode,
        idempotent,
        'specification',
      );
      nextSpecSearches = res.next;
      counts.specificationSearches[res.action] += 1;
    }

    for (let i = 0; i < (batch.implementationSearches?.length ?? 0); i++) {
      const validated = validateScopeSearch(
        batch.implementationSearches![i],
        `implementationSearches[${i}]`,
      );
      const res = applyUpsertScopeSearch(
        nextImplSearches,
        validated,
        mode,
        idempotent,
        'implementation',
      );
      nextImplSearches = res.next;
      counts.implementationSearches[res.action] += 1;
    }

    if (counts.behaviors.added > 0 || counts.behaviors.updated > 0) {
      await this.saveBehaviors(safeCommit, nextBehaviors);
    }
    if (counts.suggestedBehaviors.added > 0 || counts.suggestedBehaviors.updated > 0) {
      await this.saveSuggestedBehaviors(safeCommit, nextSuggested);
    }
    if (counts.links.added > 0 || counts.links.updated > 0) {
      await this.saveLinks(safeCommit, nextLinks);
    }
    if (
      counts.specificationSearches.added > 0 ||
      counts.specificationSearches.updated > 0 ||
      counts.implementationSearches.added > 0 ||
      counts.implementationSearches.updated > 0
    ) {
      await this.saveSearches(safeCommit, {
        specificationSearches: nextSpecSearches,
        implementationSearches: nextImplSearches,
      });
    }

    return {
      commit: safeCommit,
      ...counts,
    };
  }

  // -------------------------------------------------------------------------
  // 설명 파일 (`explanations/<commit>/<name>.json`)
  // -------------------------------------------------------------------------

  async loadExplanation(commit: string, name: string): Promise<ExplanationFile | null> {
    const safeCommit = assertCommitArg(commit);
    const safeName = assertExplanationName(name);
    const filePath = getExplanationFilePath(this.targetRoot, safeCommit, safeName);
    let raw: string;
    try {
      raw = await readFile(toFsPath(filePath), 'utf8');
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return null;
      throw new CorruptionError(`Failed to read explanation file ${filePath}`, {
        path: filePath,
        cause: err,
      });
    }
    const parsed = parseJsonOrThrowCorruption(raw, filePath);
    const validated = validateExplanationFile(parsed);
    if (validated.commit !== safeCommit) {
      throw new CorruptionError(
        `Explanation commit mismatch in ${filePath}: expected ${safeCommit}, got ${validated.commit}`,
        { path: filePath },
      );
    }
    return validated;
  }

  async listExplanations(commit: string): Promise<readonly StoredExplanation[]> {
    const safeCommit = assertCommitArg(commit);
    const dir = getExplanationsDir(this.targetRoot, safeCommit);
    let entries: string[];
    try {
      entries = (await readdir(toFsPath(dir))).sort();
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return [];
      throw new CorruptionError(`Failed to list explanations directory ${dir}`, {
        path: dir,
        cause: err,
      });
    }
    const results: StoredExplanation[] = [];
    for (const filename of entries) {
      if (!filename.endsWith('.json')) continue;
      const name = filename.slice(0, -5);
      const explanation = await this.loadExplanation(safeCommit, name);
      if (explanation !== null) {
        results.push({
          name,
          path: getExplanationFilePath(this.targetRoot, safeCommit, name),
          explanation,
        });
      }
    }
    return results;
  }

  async saveExplanation(
    commit: string,
    name: string,
    explanation: ExplanationFile,
  ): Promise<string> {
    const safeCommit = assertCommitArg(commit);
    const safeName = assertExplanationName(name);
    const validated = validateExplanationFile(explanation);
    if (validated.commit !== safeCommit) {
      throw new SchemaError(
        `Explanation commit (${validated.commit}) does not match target commit (${safeCommit})`,
        { path: 'explanation.commit' },
      );
    }
    const filePath = getExplanationFilePath(this.targetRoot, safeCommit, safeName);
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return filePath;
  }

  // -------------------------------------------------------------------------
  // 설정 (`config/env.json`) 및 시나리오 (`scenarios/<name>/scenario.json`)
  // -------------------------------------------------------------------------

  async loadEnvConfig(): Promise<EnvConfigFile | null> {
    const filePath = getEnvConfigPath(this.targetRoot);
    let raw: string;
    try {
      raw = await readFile(toFsPath(filePath), 'utf8');
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return null;
      throw new CorruptionError(`Failed to read env config ${filePath}`, {
        path: filePath,
        cause: err,
      });
    }
    const parsed = parseJsonOrThrowCorruption(raw, filePath);
    return validateEnvConfigFile(parsed);
  }

  async saveEnvConfig(config: EnvConfigFile): Promise<string> {
    const validated = validateEnvConfigFile(config);
    const filePath = getEnvConfigPath(this.targetRoot);
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return filePath;
  }

  async loadScenario(name: string): Promise<ScenarioFile | null> {
    if (typeof name !== 'string' || !isValidScenarioId(name)) {
      throw new SchemaError(`Invalid scenario id slug: ${String(name)}`, { path: 'scenario' });
    }
    const filePath = getScenarioFilePath(this.targetRoot, name);
    let raw: string;
    try {
      raw = await readFile(toFsPath(filePath), 'utf8');
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return null;
      throw new CorruptionError(`Failed to read scenario file ${filePath}`, {
        path: filePath,
        cause: err,
      });
    }
    const parsed = parseJsonOrThrowCorruption(raw, filePath);
    const validated = validateScenarioFile(parsed);
    if (validated.id !== name) {
      throw new SchemaError(
        `Scenario id '${validated.id}' must match directory name '${name}'`,
        { path: 'scenario.id' },
      );
    }
    return validated;
  }

  async listScenarios(): Promise<readonly ScenarioFile[]> {
    const dir = getScenariosDir(this.targetRoot);
    let entries: string[];
    try {
      entries = (await readdir(toFsPath(dir))).sort();
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return [];
      throw new CorruptionError(`Failed to list scenarios directory ${dir}`, {
        path: dir,
        cause: err,
      });
    }

    const scenarios: ScenarioFile[] = [];
    for (const entry of entries) {
      const entryPath = path.join(dir, entry);
      const info = await stat(toFsPath(entryPath)).catch(() => null);
      if (!info || !info.isDirectory()) continue;
      if (!isValidScenarioId(entry)) {
        throw new SchemaError(`Invalid scenario directory slug: ${entry}`, { path: entryPath });
      }
      const scenario = await this.loadScenario(entry);
      if (scenario !== null) {
        scenarios.push(scenario);
      }
    }
    return scenarios;
  }

  async saveScenario(scenario: ScenarioFile): Promise<string> {
    const validated = validateScenarioFile(scenario);
    const filePath = getScenarioFilePath(this.targetRoot, validated.id);
    await writeFileAtomic(filePath, `${JSON.stringify(validated, null, 2)}\n`);
    return filePath;
  }

  // -------------------------------------------------------------------------
  // 분석된 커밋 목록 및 지연 슬라이스 조회
  // -------------------------------------------------------------------------

  async listAnalyzedCommits(): Promise<readonly string[]> {
    const commitBuckets = ['records', 'reviews', 'explanations', 'runs', 'index', 'build', 'env'] as const;
    const commits = new Set<string>();
    for (const bucket of commitBuckets) {
      const dir = getLensSubpath(this.targetRoot, bucket);
      let entries: string[];
      try {
        entries = await readdir(toFsPath(dir));
      } catch (err) {
        if (getErrnoCode(err) === 'ENOENT') continue;
        throw err;
      }
      for (const entry of entries) {
        if (!isValidCommitHash(entry)) continue;
        const info = await stat(toFsPath(path.join(dir, entry))).catch(() => null);
        if (info?.isDirectory()) {
          commits.add(entry);
        }
      }
    }
    return Array.from(commits).sort();
  }

  /**
   * 레코드 ID가 가리키는 원본(`code`, 저장소 내부 `doc`, `proof`, `observation`)의 필요한 구간만 지연 로딩한다 (`UL-ARCH-012`, `UL-DATA-019`).
   * 바이너리 파일이 감지되면 `{ encoding: 'binary', byteLength, sha256 }` 메타 요약을 반환한다.
   */
  async readArtifactSlice(
    commit: string,
    recordId: string,
    options: ReadArtifactSliceOptions = {},
  ): Promise<ArtifactSlice> {
    const safeCommit = assertCommitArg(commit);
    const maxPreviewBytes = options.maxPreviewBytes ?? DEFAULT_MAX_PREVIEW_BYTES;
    const record = await this.getRecord(safeCommit, recordId);
    if (record === null) {
      throw new SchemaError(`Record '${recordId}' was not found for commit ${safeCommit}`, {
        path: 'recordId',
      });
    }

    const sliceRepoFile = async (
      posixPath: string,
      lines?: readonly [number, number],
    ): Promise<ArtifactSlice> => {
      if (lines !== undefined) {
        const res = await this.readCommitLines(safeCommit, posixPath, lines);
        if (res.encoding === 'binary') {
          return {
            ...res,
            recordId: record.id,
            commit: safeCommit,
            kind: record.kind,
            locator: 'lines',
            path: posixPath,
            limits: record.limits,
          };
        }
        return {
          encoding: 'utf8',
          recordId: record.id,
          commit: safeCommit,
          kind: record.kind,
          locator: 'lines',
          path: posixPath,
          lines: res.lines,
          text: res.text,
          limits: record.limits,
        };
      }
      const content = await this.readCommitFile(safeCommit, posixPath);
      if (content.encoding === 'binary') {
        return {
          ...content,
          recordId: record.id,
          commit: safeCommit,
          kind: record.kind,
          locator: 'file',
          path: posixPath,
          limits: record.limits,
        };
      }
      const preview = truncateUtf8Preview(content.text, maxPreviewBytes);
      return {
        encoding: 'utf8',
        recordId: record.id,
        commit: safeCommit,
        kind: record.kind,
        locator: 'file',
        path: posixPath,
        text: preview.text,
        ...(preview.truncated ? { truncated: true } : {}),
        limits: record.limits,
      };
    };

    switch (record.kind) {
      case 'code':
        return sliceRepoFile(record.at.path, record.at.lines);

      case 'doc':
        if ('path' in record.at) {
          return sliceRepoFile(record.at.path, record.at.lines);
        }
        return {
          encoding: 'utf8',
          recordId: record.id,
          commit: safeCommit,
          kind: 'doc',
          locator: 'external-doc',
          text: `${record.at.url} (${record.at.version}) — ${record.at.section}`,
          value: record.at,
          limits: record.limits,
        };

      case 'proof':
        if (record.at.path !== undefined) {
          return sliceRepoFile(record.at.path, record.at.lines);
        }
        return {
          encoding: 'utf8',
          recordId: record.id,
          commit: safeCommit,
          kind: 'proof',
          locator: 'proof',
          text: JSON.stringify(record.at, null, 2),
          value: record.at,
          limits: record.limits,
        };

      case 'observation':
        return this.readObservationSlice(safeCommit, record, maxPreviewBytes);

      case 'run': {
        const stdoutRel = assertSafeRelativePosixPath(`${record.at.directory}/process/stdout`);
        const stdoutHost = toHostPath(this.lensRoot, stdoutRel);
        try {
          const buf = await readFile(toFsPath(stdoutHost));
          const decoded = decodeFileBuffer(buf);
          if (decoded.encoding === 'binary') {
            return {
              ...decoded,
              recordId: record.id,
              commit: safeCommit,
              kind: 'run',
              locator: 'run-stdout',
              path: stdoutRel,
              limits: record.limits,
            };
          }
          const preview = truncateUtf8Preview(decoded.text, maxPreviewBytes);
          return {
            encoding: 'utf8',
            recordId: record.id,
            commit: safeCommit,
            kind: 'run',
            locator: 'run-stdout',
            path: stdoutRel,
            text: preview.text,
            ...(preview.truncated ? { truncated: true } : {}),
            limits: record.limits,
          };
        } catch (err) {
          if (getErrnoCode(err) !== 'ENOENT') throw err;
          return {
            encoding: 'utf8',
            recordId: record.id,
            commit: safeCommit,
            kind: 'run',
            locator: 'record',
            path: record.at.directory,
            text: JSON.stringify(record, null, 2),
            value: record,
            limits: record.limits,
          };
        }
      }

      case 'index':
      case 'build':
      case 'verdict':
        return {
          encoding: 'utf8',
          recordId: record.id,
          commit: safeCommit,
          kind: record.kind,
          locator: 'record',
          text: JSON.stringify(record, null, 2),
          value: record,
          limits: record.limits,
        };
    }
  }

  private async readObservationSlice(
    commit: string,
    record: ObservationRecord,
    maxPreviewBytes: number,
  ): Promise<ArtifactSlice> {
    const parent = await this.getRecord(commit, record.from);
    if (parent === null || parent.kind !== 'run') {
      throw new CorruptionError(
        `Observation record '${record.id}' references missing or non-run producer '${record.from}'`,
        { path: record.from },
      );
    }
    const relArtifactPath = assertSafeRelativePosixPath(
      `${parent.at.directory}/${record.at.file}`,
      'observation.at.file',
    );
    const hostArtifactPath = toHostPath(this.lensRoot, relArtifactPath);

    let buffer: Buffer;
    try {
      buffer = await readFile(toFsPath(hostArtifactPath));
    } catch (err) {
      throw new CorruptionError(
        `Artifact file '${relArtifactPath}' referenced by observation '${record.id}' is missing or unreadable`,
        { path: relArtifactPath, cause: err },
      );
    }

    const decoded = decodeFileBuffer(buffer);
    if (decoded.encoding === 'binary') {
      return {
        ...decoded,
        recordId: record.id,
        commit,
        kind: 'observation',
        locator: 'binary',
        path: relArtifactPath,
        limits: record.limits,
      };
    }

    if (record.at.lines !== undefined) {
      const sliced = sliceTextLines(decoded.text, record.at.lines, `${relArtifactPath}:lines`);
      return {
        encoding: 'utf8',
        recordId: record.id,
        commit,
        kind: 'observation',
        locator: 'lines',
        path: relArtifactPath,
        lines: sliced.lines,
        text: sliced.text,
        limits: record.limits,
      };
    }

    if (record.at.pointer !== undefined) {
      const parsed = parseJsonOrThrowCorruption(decoded.text, relArtifactPath);
      const resolved = resolveJsonPointer(parsed, record.at.pointer);
      return {
        encoding: 'utf8',
        recordId: record.id,
        commit,
        kind: 'observation',
        locator: 'pointer',
        path: relArtifactPath,
        text: JSON.stringify(resolved, null, 2),
        value: resolved,
        limits: record.limits,
      };
    }

    if (record.at.eventId !== undefined || record.at.eventIds !== undefined) {
      const parsed = parseJsonOrThrowCorruption(decoded.text, relArtifactPath);
      const singleMode = record.at.eventIds === undefined;
      const requestedIds = record.at.eventIds ?? [record.at.eventId!];
      const extracted = extractAppMapEvents(parsed, requestedIds, singleMode, relArtifactPath);
      return {
        encoding: 'utf8',
        recordId: record.id,
        commit,
        kind: 'observation',
        locator: 'eventId',
        path: relArtifactPath,
        text: JSON.stringify(extracted, null, 2),
        value: extracted,
        limits: record.limits,
      };
    }

    if (record.at.coveredPath !== undefined) {
      const lcovMatch = extractLcovSlice(
        decoded.text,
        record.at.coveredPath,
        record.at.coveredLines,
      );
      if (lcovMatch !== null) {
        return {
          encoding: 'utf8',
          recordId: record.id,
          commit,
          kind: 'observation',
          locator: 'coveredPath',
          path: relArtifactPath,
          text: lcovMatch.recordText,
          value: {
            coveredPath: record.at.coveredPath,
            coveredLines: record.at.coveredLines,
            sfPath: lcovMatch.sfPath,
            lineHits: lcovMatch.lineHits,
          },
          limits: record.limits,
        };
      }
      const preview = truncateUtf8Preview(decoded.text, maxPreviewBytes);
      return {
        encoding: 'utf8',
        recordId: record.id,
        commit,
        kind: 'observation',
        locator: 'coveredPath',
        path: relArtifactPath,
        text: preview.text,
        ...(preview.truncated ? { truncated: true } : {}),
        value: {
          coveredPath: record.at.coveredPath,
          coveredLines: record.at.coveredLines,
        },
        limits: record.limits,
      };
    }

    const preview = truncateUtf8Preview(decoded.text, maxPreviewBytes);
    return {
      encoding: 'utf8',
      recordId: record.id,
      commit,
      kind: 'observation',
      locator: record.at.signal !== undefined ? 'signal' : 'preview',
      path: relArtifactPath,
      text: preview.text,
      ...(preview.truncated ? { truncated: true } : {}),
      ...(record.at.signal !== undefined
        ? {
            value: {
              signal: record.at.signal,
              timeRange: record.at.timeRange,
              timeUnit: record.at.timeUnit,
            },
          }
        : {}),
      limits: record.limits,
    };
  }

  // -------------------------------------------------------------------------
  // 반출·반입 번들 (`exportBundle` / `verifyImportBundle` / `importBundle`)
  // -------------------------------------------------------------------------

  /**
   * 지정 커밋의 레코드와 참조 `runs/` 산출물을 `ImportManifest`(SHA-256 포함)와 함께 번들로 반출한다 (`UL-DATA-017`, `UL-SAFE-002`).
   * 반출 파일에서 비밀 패턴이 탐지되면 `warnings`에 구조화 경고를 반환한다.
   */
  async exportBundle(
    commit: string,
    outDir: string,
    options: ExportBundleOptions = {},
  ): Promise<ExportBundleResult> {
    const safeCommit = assertCommitArg(commit);
    const resolvedOutDir = path.resolve(outDir);
    const recordSet = await this.loadCommitRecords(safeCommit);

    let selectedIds: Set<string>;
    if (options.platform !== undefined || options.scenario !== undefined) {
      selectedIds = new Set<string>();
      const selectedRunAndObsIds = new Set<string>();

      for (const record of recordSet.records) {
        if (options.scenario !== undefined) {
          if (record.kind === 'run' && record.at.scenario === options.scenario) {
            if (
              options.platform === undefined ||
              recordMatchesPlatform(record, options.platform)
            ) {
              selectedIds.add(record.id);
              selectedRunAndObsIds.add(record.id);
            }
          }
          continue;
        }
        if (options.platform !== undefined && recordMatchesPlatform(record, options.platform)) {
          selectedIds.add(record.id);
          if (record.kind === 'run') {
            selectedRunAndObsIds.add(record.id);
          }
        }
      }

      // 선택된 run에서 생성된 observation, 해당 run/observation에 근거한 verdict,
      // 그리고 선택된 레코드의 선행(from)·근거(evidenceIds)·definitionId·specificationId 폐포를 포함한다.
      // (공유 code/doc 레코드만 겹치는 다른 시나리오의 verdict는 끌고 오지 않는다.)
      let grew = true;
      while (grew) {
        grew = false;
        for (const record of recordSet.records) {
          if (selectedIds.has(record.id)) {
            if (
              record.from !== undefined &&
              recordSet.byId.has(record.from) &&
              !selectedIds.has(record.from)
            ) {
              selectedIds.add(record.from);
              const parent = recordSet.byId.get(record.from);
              if (parent && (parent.kind === 'run' || parent.kind === 'observation')) {
                selectedRunAndObsIds.add(parent.id);
              }
              grew = true;
            }
            if (record.kind === 'verdict') {
              for (const evId of record.evidenceIds) {
                if (recordSet.byId.has(evId) && !selectedIds.has(evId)) {
                  selectedIds.add(evId);
                  grew = true;
                }
              }
              if (
                record.definitionId !== undefined &&
                recordSet.byId.has(record.definitionId) &&
                !selectedIds.has(record.definitionId)
              ) {
                selectedIds.add(record.definitionId);
                grew = true;
              }
              if (
                record.criterion.kind === 'specification' &&
                recordSet.byId.has(record.criterion.specificationId) &&
                !selectedIds.has(record.criterion.specificationId)
              ) {
                selectedIds.add(record.criterion.specificationId);
                grew = true;
              }
            }
          } else if (
            record.kind === 'observation' &&
            selectedRunAndObsIds.has(record.from)
          ) {
            selectedIds.add(record.id);
            selectedRunAndObsIds.add(record.id);
            grew = true;
          } else if (record.kind === 'verdict') {
            const platformMatches =
              options.platform === undefined ||
              record.platform === undefined ||
              record.platform === options.platform;
            const tiedToSelectedRunOrObs =
              (record.from !== undefined && selectedRunAndObsIds.has(record.from)) ||
              record.evidenceIds.some(evId => selectedRunAndObsIds.has(evId));
            if (platformMatches && tiedToSelectedRunOrObs) {
              selectedIds.add(record.id);
              grew = true;
            }
          }
        }
      }
    } else {
      selectedIds = new Set(recordSet.records.map(r => r.id));
    }

    const selectedRecords = recordSet.records
      .filter(record => selectedIds.has(record.id))
      .sort((a, b) => a.id.localeCompare(b.id));

    const runRecords = selectedRecords.filter(
      (record): record is RunRecord => record.kind === 'run',
    );
    const runById = new Map<string, RunRecord>(runRecords.map(run => [run.id, run]));

    const artifactPaths = new Set<string>();
    for (const run of runRecords) {
      const safeDir = assertSafeRelativePosixPath(run.at.directory, 'run.at.directory');
      if (!safeDir.startsWith(`runs/${safeCommit}/`)) {
        throw new SchemaError(
          `Run record '${run.id}' directory '${safeDir}' must reside under 'runs/${safeCommit}/'`,
          { path: safeDir },
        );
      }
      const hostRunDir = toHostPath(this.lensRoot, safeDir);
      const info = await stat(toFsPath(hostRunDir)).catch(() => null);
      if (info?.isDirectory()) {
        const found: string[] = [];
        await collectFilesRecursively(this.lensRoot, hostRunDir, safeDir, found);
        for (const rel of found) {
          artifactPaths.add(rel);
        }
      }
    }

    for (const record of selectedRecords) {
      if (record.kind !== 'observation') continue;
      const parentRun = runById.get(record.from);
      if (!parentRun) {
        throw new CorruptionError(
          `Observation record '${record.id}' references missing run record '${record.from}'`,
          { path: record.from },
        );
      }
      const relFile = assertSafeRelativePosixPath(`${parentRun.at.directory}/${record.at.file}`);
      const hostFile = toHostPath(this.lensRoot, relFile);
      const info = await lstat(toFsPath(hostFile)).catch(() => null);
      if (!info || !info.isFile()) {
        throw new CorruptionError(
          `Observation record '${record.id}' references missing artifact '${relFile}'`,
          { path: relFile },
        );
      }
      artifactPaths.add(relFile);
    }

    await mkdir(toFsPath(resolvedOutDir), { recursive: true });

    const manifestRecords: ImportManifestRecordEntry[] = [];
    const manifestArtifacts: ImportManifestArtifactEntry[] = [];
    const warnings: SecretWarning[] = [];

    for (const record of selectedRecords) {
      const relPath = `records/${safeCommit}/${record.id}.json`;
      const sourcePath = getRecordFilePath(this.targetRoot, safeCommit, record.id);
      const bytes = await readFile(toFsPath(sourcePath));
      const destPath = toHostPath(resolvedOutDir, relPath);
      await writeFileAtomic(destPath, bytes);

      manifestRecords.push({
        id: record.id,
        path: relPath,
        sha256: sha256Buffer(bytes),
      });
      warnings.push(...scanSecretPatterns(bytes.toString('utf8'), { path: relPath }));
    }

    for (const relPath of Array.from(artifactPaths).sort()) {
      const sourcePath = toHostPath(this.lensRoot, relPath);
      const bytes = await readFile(toFsPath(sourcePath));
      const destPath = toHostPath(resolvedOutDir, relPath);
      await writeFileAtomic(destPath, bytes);

      manifestArtifacts.push({
        path: relPath,
        sha256: sha256Buffer(bytes),
        byteLength: bytes.byteLength,
      });

      const decoded = decodeFileBuffer(bytes);
      if (decoded.encoding === 'utf8') {
        warnings.push(...scanSecretPatterns(decoded.text, { path: relPath }));
      }
    }

    const manifest: ImportManifest = {
      schemaVersion: SCHEMA_VERSIONS.IMPORT_MANIFEST,
      commit: safeCommit,
      createdAt: new Date().toISOString(),
      platforms: collectRecordPlatforms(selectedRecords),
      records: manifestRecords,
      artifacts: manifestArtifacts,
    };
    validateImportManifest(manifest);

    const manifestPath = path.join(resolvedOutDir, 'manifest.json');
    await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    return {
      outDir: resolvedOutDir,
      manifestPath,
      manifest,
      warnings,
    };
  }

  verifyImportBundle(bundleDir: string, expectedCommit: string): Promise<VerifiedImportBundle> {
    return verifyImportBundle(bundleDir, expectedCommit);
  }

  /**
   * 외부 번들을 검증한 뒤 `.unfold-lens/runs/`와 `.unfold-lens/records/`에 불변 반입한다.
   * 어떤 파일도 쓰기 전에 대상 저장소의 기존 산출물·레코드 충돌을 모두 선검사해 부분 반입을 방지한다.
   */
  async importBundle(
    bundleDir: string,
    expectedCommit: string,
    options: ImportBundleOptions = {},
  ): Promise<ImportBundleResult> {
    const verified = await verifyImportBundle(bundleDir, expectedCommit);
    const dryRun = options.dryRun ?? false;

    // 선검사: 기존 산출물(SHA-256) 및 기존 레코드(canonicalJson) 충돌 여부를 쓰기 전에 전수 확인한다.
    for (const artifact of verified.artifacts) {
      const destPath = toHostPath(this.lensRoot, artifact.path);
      try {
        const existingBytes = await readFile(toFsPath(destPath));
        if (sha256Buffer(existingBytes) !== artifact.sha256) {
          throw new CorruptionError(
            `Conflicting artifact already exists at ${LENS_DIR_NAME}/${artifact.path}`,
            { path: artifact.path },
          );
        }
      } catch (err) {
        if (getErrnoCode(err) !== 'ENOENT') throw err;
      }
    }

    for (const record of verified.records) {
      const recordPath = getRecordFilePath(this.targetRoot, record.commit, record.id);
      try {
        const existingRaw = await readFile(toFsPath(recordPath), 'utf8');
        const existingParsed = parseJsonOrThrowCorruption(existingRaw, recordPath);
        if (canonicalJson(existingParsed) !== canonicalJson(record)) {
          throw new CorruptionError(
            `Conflicting immutable record already exists at ${recordPath}`,
            { expectedId: record.id, path: recordPath },
          );
        }
      } catch (err) {
        if (getErrnoCode(err) !== 'ENOENT') throw err;
      }
    }

    if (dryRun) {
      return {
        bundleDir: verified.bundleDir,
        commit: verified.commit,
        dryRun: true,
        importedRecordIds: verified.records.map(r => r.id),
        importedArtifactPaths: verified.artifacts.map(a => a.path),
        warnings: verified.warnings,
      };
    }

    const importedArtifactPaths: string[] = [];
    for (const artifact of verified.artifacts) {
      const destPath = toHostPath(this.lensRoot, artifact.path);
      const bytes = await readFile(toFsPath(artifact.sourcePath));
      const status = await writeFileAppendOnly(destPath, bytes);
      if (status === 'exists') {
        const existingBytes = await readFile(toFsPath(destPath));
        if (sha256Buffer(existingBytes) !== artifact.sha256) {
          throw new CorruptionError(
            `Conflicting artifact already exists at ${LENS_DIR_NAME}/${artifact.path}`,
            { path: artifact.path },
          );
        }
      }
      importedArtifactPaths.push(artifact.path);
    }

    const importedRecordIds: string[] = [];
    for (const record of verified.records) {
      const id = await this.putRecord(record);
      importedRecordIds.push(id);
    }

    return {
      bundleDir: verified.bundleDir,
      commit: verified.commit,
      dryRun: false,
      importedRecordIds,
      importedArtifactPaths,
      warnings: verified.warnings,
    };
  }
}

export function openLensStore(targetRoot: string): LensStore {
  return new LensStore(targetRoot);
}

/**
 * 외부 경로의 JSON 파일을 안전하게 읽어 파싱한다 (`annotate --from-file`용).
 * 파일이 없으면 `SchemaError`, JSON 파싱 실패 또는 읽기 손상은 `CorruptionError`를 던진다.
 */
export async function readExternalJsonFile(filePath: string): Promise<unknown> {
  if (typeof filePath !== 'string' || filePath.trim().length === 0) {
    throw new SchemaError('JSON file path must be a non-empty string', { path: 'filePath' });
  }
  const resolved = path.resolve(filePath);
  let raw: string;
  try {
    raw = await readFile(toFsPath(resolved), 'utf8');
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') {
      throw new SchemaError(`JSON file not found: ${resolved}`, {
        path: resolved,
        cause: err,
      });
    }
    throw new CorruptionError(`Failed to read JSON file: ${resolved}`, {
      path: resolved,
      cause: err,
    });
  }
  return parseJsonOrThrowCorruption(raw, resolved);
}
