import { realpathSync } from 'node:fs';
import * as path from 'node:path';
import {
  CODE_ROLES,
  SchemaError,
  isValidBehaviorId,
  normalizePosixRelativePath,
  recordId,
  validateRecord,
  type AnyRecord,
  type BuildAt,
  type BuildRecord,
  type CodeAt,
  type CodeRecord,
  type CodeRole,
  type ExecutionEnvironment,
  type IndexAt,
  type IndexRecord,
  type ObservationAt,
  type ObservationRecord,
  type ProofAt,
  type ProofRecord,
  type RunAt,
  type RunRecord,
  type VerdictCriterion,
  type VerdictOutcome,
  type VerificationRecord,
} from '@unfold-lens/core';

export const IMPLEMENTED_BY_OR_EXTERN_LIMIT =
  'implemented_by 또는 extern 정의가 포함되어 논리적 정의에 대한 증명("증명됨")과 컴파일된 구현의 실행("그렇게 실행됨")이 다를 수 있으며 동치성은 검사되지 않는다.';

export const SORRY_AX_INCOMPLETE_LIMIT =
  '공리 목록에 sorryAx가 포함되어 증명이 완료되지 않았다(complete: false).';

/** `id`를 제외한 필드로 `recordId()`를 계산해 결정적 레코드를 생성한다. */
export function mintRecord<T extends AnyRecord>(fields: Omit<T, 'id'>): T {
  const id = recordId(fields as Readonly<Record<string, unknown>>);
  return { id, ...fields } as T;
}

/** 문자열 배열에서 빈 공백 항목과 중복을 제거한다(원래 순서 유지). */
export function dedupeLimits(limits: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of limits) {
    const trimmed = item.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/** `Behavior.id` 규칙(`/^[a-z0-9](?:[a-z0-9_/-]*[a-z0-9])?$/`)을 만족하는 결정적 슬러그를 생성한다. */
export function toBehaviorSlug(raw: string, fallback = 'behavior'): string {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replaceAll('::', '/')
    .replaceAll('\\', '/')
    .replace(/[^a-z0-9_/-]+/g, '-')
    .replace(/\/+/g, '/')
    .replace(/-+/g, '-')
    .replace(/\/-|-\//g, '/')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');

  if (normalized.length > 0 && isValidBehaviorId(normalized)) {
    return normalized;
  }
  const safeFallback = fallback
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_/-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  return safeFallback.length > 0 && isValidBehaviorId(safeFallback) ? safeFallback : 'behavior';
}

/**
 * `file://` URI를 크로스 플랫폼 경로 문자열로 디코딩한다.
 * macOS/Linux 호스트에서도 Windows URI(`file:///C:/repo/src/a.ts`)를 안전하게 변환한다.
 */
export function fileUriToPath(uri: string): string | null {
  if (!uri.startsWith('file://')) return null;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'file:') return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(parsed.pathname);
  } catch {
    pathname = parsed.pathname;
  }
  // Windows 드라이브 URI (`file:///C:/path` → `C:/path`)
  if (/^\/[a-zA-Z]:\//.test(pathname)) {
    pathname = pathname.slice(1);
  }
  if (parsed.hostname && parsed.hostname !== 'localhost') {
    return `//${parsed.hostname}${pathname}`;
  }
  return pathname;
}

function normalizePosixAbsoluteOrRelative(raw: string): string {
  const withSlashes = raw.replaceAll('\\', '/');
  if (/^[a-zA-Z]:\//.test(withSlashes)) {
    const drive = withSlashes.slice(0, 2);
    const rest = path.posix.normalize(withSlashes.slice(2));
    return `${drive}${rest}`;
  }
  return path.posix.normalize(withSlashes);
}

function stripRootPrefix(normalizedCandidate: string, normalizedRoot: string): string | null {
  const cleanRoot = normalizedRoot.replace(/\/+$/, '');
  const isWindowsDrive =
    /^[a-zA-Z]:\//.test(cleanRoot) || /^[a-zA-Z]:\//.test(normalizedCandidate);

  const compareRoot = isWindowsDrive ? cleanRoot.toLowerCase() : cleanRoot;
  const compareCandidate = isWindowsDrive
    ? normalizedCandidate.toLowerCase()
    : normalizedCandidate;

  const prefix = `${compareRoot}/`;
  if (!compareCandidate.startsWith(prefix)) {
    return null;
  }
  const rel = normalizedCandidate.slice(cleanRoot.length + 1);
  try {
    return normalizePosixRelativePath(rel);
  } catch {
    return null;
  }
}

/**
 * 외부 도구 출력의 파일 경로(상대 경로, 절대 경로, Windows 경로, `file://` URI)를
 * 대상 저장소 기준 정규화 POSIX 상대 경로로 변환한다 (`UL-DATA-003`).
 * 대상 저장소 밖이거나 변환할 수 없으면 `null`을 반환한다.
 */
export function toRepoRelativePosixPath(rawPath: string, targetRoot?: string): string | null {
  if (typeof rawPath !== 'string') return null;
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) return null;

  let candidate = trimmed;
  if (candidate.startsWith('file://')) {
    const decoded = fileUriToPath(candidate);
    if (decoded === null) return null;
    candidate = decoded;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(candidate) && !/^[a-zA-Z]:[\\/]/.test(candidate)) {
    // `node:internal/...`, `https://...`, `untitled:...` 등 파일 시스템 경로가 아닌 스킴 제외
    return null;
  }

  const normalizedCandidate = normalizePosixAbsoluteOrRelative(candidate);
  const isAbsolute =
    normalizedCandidate.startsWith('/') || /^[a-zA-Z]:\//.test(normalizedCandidate);

  if (isAbsolute) {
    if (targetRoot === undefined || targetRoot.trim().length === 0) {
      return null;
    }
    const normalizedRoot = normalizePosixAbsoluteOrRelative(targetRoot);
    const direct = stripRootPrefix(normalizedCandidate, normalizedRoot);
    if (direct !== null) return direct;

    // macOS `/var` → `/private/var` 등 심볼릭 링크 루트 차이를 realpath로 보정한다.
    try {
      const realRoot = normalizePosixAbsoluteOrRelative(realpathSync(targetRoot));
      const viaRealRoot = stripRootPrefix(normalizedCandidate, realRoot);
      if (viaRealRoot !== null) return viaRealRoot;

      const realCandidate = normalizePosixAbsoluteOrRelative(realpathSync(candidate));
      return stripRootPrefix(realCandidate, realRoot);
    } catch {
      return null;
    }
  }

  try {
    return normalizePosixRelativePath(normalizedCandidate);
  } catch {
    return null;
  }
}

export interface CreateCodeRecordInput {
  readonly commit: string;
  readonly path: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly roles?: readonly CodeRole[];
  readonly url?: string;
  readonly from?: string;
  readonly limits?: readonly string[];
}

export function createCodeRecord(input: CreateCodeRecordInput): CodeRecord {
  const safePath = normalizePosixRelativePath(input.path, 'code.at.path');
  const filteredRoles =
    input.roles !== undefined
      ? Array.from(new Set(input.roles.filter(role => CODE_ROLES.includes(role))))
      : undefined;

  const at: CodeAt = {
    path: safePath,
    ...(input.lines !== undefined ? { lines: [input.lines[0], input.lines[1]] as const } : {}),
    ...(input.symbol !== undefined && input.symbol.trim().length > 0
      ? { symbol: input.symbol }
      : {}),
    ...(filteredRoles !== undefined && filteredRoles.length > 0 ? { roles: filteredRoles } : {}),
    ...(input.url !== undefined && input.url.trim().length > 0 ? { url: input.url } : {}),
  };

  const record = mintRecord<CodeRecord>({
    kind: 'code',
    commit: input.commit,
    ...(input.from !== undefined && input.from.trim().length > 0 ? { from: input.from } : {}),
    at,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export interface CreateObservationRecordInput {
  readonly commit: string;
  readonly from: string;
  readonly file: string;
  readonly lines?: readonly [number, number];
  readonly pointer?: string;
  readonly eventId?: number;
  readonly eventIds?: readonly number[];
  readonly signal?: string;
  readonly timeRange?: readonly [number, number];
  readonly timeUnit?: string;
  readonly coveredPath?: string;
  readonly coveredLines?: readonly number[];
  readonly limits?: readonly string[];
}

export function createObservationRecord(input: CreateObservationRecordInput): ObservationRecord {
  const safeFile = normalizePosixRelativePath(input.file, 'observation.at.file');
  const safeCoveredPath =
    input.coveredPath !== undefined
      ? normalizePosixRelativePath(input.coveredPath, 'observation.at.coveredPath')
      : undefined;

  const at: ObservationAt = {
    file: safeFile,
    ...(input.lines !== undefined ? { lines: [input.lines[0], input.lines[1]] as const } : {}),
    ...(input.pointer !== undefined ? { pointer: input.pointer } : {}),
    ...(input.eventId !== undefined ? { eventId: input.eventId } : {}),
    ...(input.eventIds !== undefined ? { eventIds: [...input.eventIds] } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
    ...(input.timeRange !== undefined
      ? { timeRange: [input.timeRange[0], input.timeRange[1]] as const }
      : {}),
    ...(input.timeUnit !== undefined ? { timeUnit: input.timeUnit } : {}),
    ...(safeCoveredPath !== undefined ? { coveredPath: safeCoveredPath } : {}),
    ...(input.coveredLines !== undefined ? { coveredLines: [...input.coveredLines] } : {}),
  };

  const record = mintRecord<ObservationRecord>({
    kind: 'observation',
    commit: input.commit,
    from: input.from,
    at,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export interface CreateProofRecordInput {
  readonly commit: string;
  readonly from?: string;
  readonly theorem: string;
  readonly axioms: readonly string[];
  readonly complete?: boolean;
  readonly path?: string;
  readonly lines?: readonly [number, number];
  readonly usesImplementedByOrExtern?: boolean;
  readonly limits?: readonly string[];
}

export function createProofRecord(input: CreateProofRecordInput): ProofRecord {
  const axioms = Array.from(new Set(input.axioms.map(item => item.trim()).filter(Boolean)));
  const hasSorry = axioms.includes('sorryAx');
  const complete = hasSorry ? false : (input.complete ?? true);
  const usesImplementedByOrExtern = input.usesImplementedByOrExtern;

  const rawLimits = [...(input.limits ?? [])];
  if (hasSorry) {
    rawLimits.push(SORRY_AX_INCOMPLETE_LIMIT);
  }
  if (usesImplementedByOrExtern === true) {
    rawLimits.push(IMPLEMENTED_BY_OR_EXTERN_LIMIT);
  }

  const safePath =
    input.path !== undefined
      ? normalizePosixRelativePath(input.path, 'proof.at.path')
      : undefined;

  const at: ProofAt = {
    theorem: input.theorem.trim(),
    axioms,
    complete,
    ...(safePath !== undefined ? { path: safePath } : {}),
    ...(input.lines !== undefined ? { lines: [input.lines[0], input.lines[1]] as const } : {}),
    ...(usesImplementedByOrExtern !== undefined ? { usesImplementedByOrExtern } : {}),
  };

  const record = mintRecord<ProofRecord>({
    kind: 'proof',
    commit: input.commit,
    ...(input.from !== undefined && input.from.trim().length > 0 ? { from: input.from } : {}),
    at,
    limits: dedupeLimits(rawLimits),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export interface CreateVerdictRecordInput {
  readonly commit: string;
  readonly from?: string;
  readonly criterion: VerdictCriterion;
  readonly condition: string;
  readonly evidenceIds: readonly string[];
  readonly definitionId?: string;
  readonly platform?: string;
  readonly outcome: VerdictOutcome;
  readonly limits?: readonly string[];
}

export function createVerdictRecord(input: CreateVerdictRecordInput): VerificationRecord {
  const evidenceIds = Array.from(new Set(input.evidenceIds.filter(id => id.trim().length > 0)));
  if (evidenceIds.length === 0) {
    throw new SchemaError('verdict record requires at least one evidenceId', {
      path: 'verdict.evidenceIds',
    });
  }
  const record = mintRecord<VerificationRecord>({
    kind: 'verdict',
    commit: input.commit,
    ...(input.from !== undefined && input.from.trim().length > 0 ? { from: input.from } : {}),
    criterion: input.criterion,
    condition: input.condition.trim(),
    evidenceIds,
    ...(input.definitionId !== undefined && input.definitionId.trim().length > 0
      ? { definitionId: input.definitionId }
      : {}),
    ...(input.platform !== undefined && input.platform.trim().length > 0
      ? { platform: input.platform }
      : {}),
    outcome: input.outcome,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export interface CreateProducerBaseInput {
  readonly commit: string;
  readonly from?: string;
  readonly tool: string;
  readonly version: string;
  readonly command: readonly string[];
  readonly exitCode: number | null;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly timedOut?: boolean;
  readonly directory: string;
  readonly environment: ExecutionEnvironment;
  readonly limits?: readonly string[];
}

export function createIndexRecord(
  input: CreateProducerBaseInput & { readonly platform: string },
): IndexRecord {
  const at: IndexAt = {
    tool: input.tool,
    version: input.version,
    command: [...input.command],
    exitCode: input.exitCode,
    startedAt: input.startedAt,
    ...(input.finishedAt !== undefined ? { finishedAt: input.finishedAt } : {}),
    ...(input.timedOut !== undefined ? { timedOut: input.timedOut } : {}),
    directory: normalizePosixRelativePath(input.directory, 'index.at.directory'),
    environment: input.environment,
    platform: input.platform,
  };
  const record = mintRecord<IndexRecord>({
    kind: 'index',
    commit: input.commit,
    ...(input.from !== undefined ? { from: input.from } : {}),
    at,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export function createBuildRecord(
  input: CreateProducerBaseInput & {
    readonly platform: string;
    readonly configuration: string;
  },
): BuildRecord {
  const at: BuildAt = {
    tool: input.tool,
    version: input.version,
    command: [...input.command],
    exitCode: input.exitCode,
    startedAt: input.startedAt,
    ...(input.finishedAt !== undefined ? { finishedAt: input.finishedAt } : {}),
    ...(input.timedOut !== undefined ? { timedOut: input.timedOut } : {}),
    directory: normalizePosixRelativePath(input.directory, 'build.at.directory'),
    environment: input.environment,
    platform: input.platform,
    configuration: input.configuration,
  };
  const record = mintRecord<BuildRecord>({
    kind: 'build',
    commit: input.commit,
    ...(input.from !== undefined ? { from: input.from } : {}),
    at,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}

export function createRunRecord(
  input: CreateProducerBaseInput & {
    readonly scenario: string;
    readonly env: Readonly<Record<string, string>>;
  },
): RunRecord {
  const at: RunAt = {
    tool: input.tool,
    version: input.version,
    command: [...input.command],
    exitCode: input.exitCode,
    startedAt: input.startedAt,
    ...(input.finishedAt !== undefined ? { finishedAt: input.finishedAt } : {}),
    ...(input.timedOut !== undefined ? { timedOut: input.timedOut } : {}),
    directory: normalizePosixRelativePath(input.directory, 'run.at.directory'),
    environment: input.environment,
    scenario: input.scenario,
    env: { ...input.env },
  };
  const record = mintRecord<RunRecord>({
    kind: 'run',
    commit: input.commit,
    ...(input.from !== undefined ? { from: input.from } : {}),
    at,
    limits: dedupeLimits(input.limits ?? []),
  });
  validateRecord(record, { verifyId: true, strictIds: false });
  return record;
}
