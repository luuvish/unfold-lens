import { SchemaError } from './errors.js';
import { verifyRecordId } from './record.js';

export const RECORD_KINDS = [
  'index',
  'build',
  'run',
  'code',
  'doc',
  'observation',
  'proof',
  'verdict',
] as const;

export type RecordKind = (typeof RECORD_KINDS)[number];
export type EvidenceRecordKind = Exclude<RecordKind, 'verdict'>;

export const LINK_KINDS = [
  'specification',
  'implementation',
  'observation',
  'check',
  'verification',
] as const;

export type LinkKind = (typeof LINK_KINDS)[number];

export const LINK_CONFIDENCES = ['confirmed', 'inferred'] as const;
export type LinkConfidence = (typeof LINK_CONFIDENCES)[number];

export const BEHAVIOR_ORIGIN_KINDS = ['doc', 'code', 'test', 'manual'] as const;
export type BehaviorOriginKind = (typeof BEHAVIOR_ORIGIN_KINDS)[number];

export const SEARCH_STATES = ['complete', 'partial', 'failed'] as const;
export type SearchState = (typeof SEARCH_STATES)[number];

export const VERDICT_OUTCOMES = ['pass', 'fail', 'not-run'] as const;
export type VerdictOutcome = (typeof VERDICT_OUTCOMES)[number];

export const CODE_ROLES = [
  'definition',
  'reference',
  'read',
  'write',
  'test',
  'generated',
] as const;
export type CodeRole = (typeof CODE_ROLES)[number];

export const EVIDENCE_BASES = [
  'run',
  'proof',
  'code',
  'inference',
  'spec',
  'verdict',
] as const;
export type EvidenceBasis = (typeof EVIDENCE_BASES)[number];

export const DIAGRAM_KINDS = ['branch', 'sequence', 'state'] as const;
export type DiagramKind = (typeof DIAGRAM_KINDS)[number];

export const SCHEMA_VERSIONS = {
  BEHAVIORS: 'unfold-lens/behaviors/1',
  SUGGESTED_BEHAVIORS: 'unfold-lens/suggested-behaviors/1',
  LINKS: 'unfold-lens/links/1',
  SEARCHES: 'unfold-lens/searches/1',
  EXPLANATION: 'unfold-lens/explanation/1',
  ENV_CONFIG: 'unfold-lens/env-config/1',
  SCENARIO: 'unfold-lens/scenario/1',
  IMPORT_MANIFEST: 'unfold-lens/import-manifest/1',
} as const;

export const BEHAVIOR_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_/-]*[a-z0-9])?$/;
export const LINK_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_:/-]*[a-z0-9])?$/;
export const SCENARIO_ID_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
export const RECORD_ID_PATTERN = /^ev_[0-9a-f]{64}$/;
export const COMMIT_HASH_PATTERN = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
export const UTC_ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

// ---------------------------------------------------------------------------
// 8종 레코드 타입 ([03-data-and-schema.md] 3절)
// ---------------------------------------------------------------------------

export interface RecordBase {
  readonly schemaVersion?: string;
  readonly id: string;
  readonly kind: RecordKind;
  readonly commit: string;
  readonly from?: string;
  readonly limits: readonly string[];
}

export type ExecutionEnvironment = {
  readonly os: string;
  readonly arch: string;
  readonly osVersion?: string;
  readonly runner: 'local' | 'container' | 'remote' | 'import';
  readonly emulated: boolean;
  readonly emulator?: string;
  readonly containerImage?: string;
  readonly toolchains?: Readonly<Record<string, string>>;
  readonly lockfileHashes?: Readonly<Record<string, string>>;
};

export type ProducerAtBase = {
  readonly tool: string;
  readonly version: string;
  readonly command: readonly string[];
  readonly exitCode: number | null;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly timedOut?: boolean;
  readonly directory: string;
  readonly environment: ExecutionEnvironment;
};

export type IndexAt = ProducerAtBase & {
  readonly platform: string;
};

export type BuildAt = ProducerAtBase & {
  readonly platform: string;
  readonly configuration: string;
};

export type RunAt = ProducerAtBase & {
  readonly scenario: string;
  readonly env: Readonly<Record<string, string>>;
};

export type CodeAt = {
  readonly path: string;
  readonly lines?: readonly [number, number];
  readonly symbol?: string;
  readonly roles?: readonly CodeRole[];
  readonly url?: string;
};

export type RepoDocAt = {
  readonly path: string;
  readonly lines?: readonly [number, number];
  readonly section?: string;
  readonly specId?: string;
  readonly specRevision?: number;
  readonly url?: string;
};

export type ExternalDocAt = {
  readonly url: string;
  readonly version: string;
  readonly section: string;
  readonly specId?: string;
  readonly specRevision?: number;
};

export type DocAt = RepoDocAt | ExternalDocAt;

export type ObservationAt = {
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
};

export type ProofAt = {
  readonly theorem: string;
  readonly axioms: readonly string[];
  readonly complete: boolean;
  readonly path?: string;
  readonly lines?: readonly [number, number];
  readonly usesImplementedByOrExtern?: boolean;
};

export interface IndexRecord extends RecordBase {
  readonly kind: 'index';
  readonly at: IndexAt;
}

export interface BuildRecord extends RecordBase {
  readonly kind: 'build';
  readonly at: BuildAt;
}

export interface RunRecord extends RecordBase {
  readonly kind: 'run';
  readonly at: RunAt;
}

export interface CodeRecord extends RecordBase {
  readonly kind: 'code';
  readonly at: CodeAt;
}

export interface DocRecord extends RecordBase {
  readonly kind: 'doc';
  readonly at: DocAt;
}

export interface ObservationRecord extends RecordBase {
  readonly kind: 'observation';
  readonly from: string;
  readonly at: ObservationAt;
}

export interface ProofRecord extends RecordBase {
  readonly kind: 'proof';
  readonly at: ProofAt;
}

export type VerdictCriterion =
  | { readonly kind: 'test' | 'parity'; readonly label: string }
  | { readonly kind: 'specification'; readonly specificationId: string };

export interface VerificationRecord extends RecordBase {
  readonly kind: 'verdict';
  readonly criterion: VerdictCriterion;
  readonly condition: string;
  readonly evidenceIds: readonly string[];
  readonly definitionId?: string;
  readonly platform?: string;
  readonly outcome: VerdictOutcome;
}

export type AnyRecord =
  | IndexRecord
  | BuildRecord
  | RunRecord
  | CodeRecord
  | DocRecord
  | ObservationRecord
  | ProofRecord
  | VerificationRecord;

// ---------------------------------------------------------------------------
// 검토 입력 및 reviews/ 파일 타입 ([03-data-and-schema.md] 4절)
// ---------------------------------------------------------------------------

/** 검토 코어에 전달하는 일반화된 비-판정 레코드 주소. */
export interface EvidenceAddress {
  readonly schemaVersion?: string;
  readonly id: string;
  readonly commit: string;
  readonly kind: EvidenceRecordKind;
  readonly at: Readonly<Record<string, unknown>>;
  readonly from?: string;
  readonly limits: readonly string[];
}

export interface BehaviorOrigin {
  readonly kind: BehaviorOriginKind;
  readonly recordId?: string;
  readonly note?: string;
}

export interface Behavior {
  readonly id: string;
  readonly label: string;
  readonly condition?: string;
  readonly origin?: BehaviorOrigin;
}

/** 검증 판정 레코드다. `not-run`은 그 조건의 실행이 없었다는 기록이다. */
export type Verification = VerificationRecord;

export interface Link {
  readonly id: string;
  readonly behaviorId: string;
  readonly kind: LinkKind;
  readonly targetId: string;
  readonly confidence: LinkConfidence;
  readonly evidenceIds: readonly string[];
  readonly reason: string;
}

/** 한 동작의 예정 범위와 실제로 살펴본 범위다. 생략하면 미확인으로 둔다. */
export interface ScopeSearch {
  readonly behaviorId: string;
  readonly planned: readonly string[];
  readonly inspected: readonly string[];
  readonly state: SearchState;
}

export type SpecificationSearch = ScopeSearch;
export type ImplementationSearch = ScopeSearch;

export interface ReviewInput {
  readonly commit: string;
  readonly behaviors: readonly Behavior[];
  readonly evidence: readonly EvidenceAddress[];
  readonly verifications: readonly Verification[];
  readonly links: readonly Link[];
  readonly specificationSearches: readonly SpecificationSearch[];
  readonly implementationSearches?: readonly ImplementationSearch[];
}

export interface BehaviorsFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.BEHAVIORS | typeof SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS;
  readonly commit: string;
  readonly behaviors: readonly Behavior[];
}

export interface LinksFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.LINKS;
  readonly commit: string;
  readonly links: readonly Link[];
}

export interface SearchesFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.SEARCHES;
  readonly commit: string;
  readonly specificationSearches: readonly SpecificationSearch[];
  readonly implementationSearches: readonly ImplementationSearch[];
}

// ---------------------------------------------------------------------------
// 설명 파일 타입 ([03-data-and-schema.md] 5절)
// ---------------------------------------------------------------------------

export interface EvidenceRef {
  readonly id: string;
  readonly basis: EvidenceBasis;
}

export interface ExplanationSentence {
  readonly text: string;
  readonly evidence: readonly EvidenceRef[];
  readonly against?: readonly EvidenceRef[];
  readonly unknown?: string;
}

export interface ComparisonCell {
  readonly text: string;
  readonly evidence: readonly EvidenceRef[];
  readonly unknown?: string;
}

export interface ComparisonColumn {
  readonly id: string;
  readonly label: string;
  readonly runId?: string;
}

export interface ComparisonRow {
  readonly label: string;
  readonly cells: Readonly<Record<string, ComparisonCell>>;
}

export interface ComparisonTable {
  readonly id: string;
  readonly title: string;
  readonly columns: readonly ComparisonColumn[];
  readonly rows: readonly ComparisonRow[];
}

export interface FlowDiagramNode {
  readonly id: string;
  readonly label: string;
  readonly evidence?: readonly EvidenceRef[];
}

export interface FlowDiagramEdge {
  readonly from: string;
  readonly to: string;
  readonly label?: string;
  readonly diverged?: boolean;
  readonly evidence?: readonly EvidenceRef[];
}

export interface FlowDiagram {
  readonly id: string;
  readonly title: string;
  readonly kind: DiagramKind;
  readonly nodes: readonly FlowDiagramNode[];
  readonly edges: readonly FlowDiagramEdge[];
}

export interface ExplanationFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.EXPLANATION;
  readonly title: string;
  readonly commit: string;
  readonly behaviorIds?: readonly string[];
  readonly sentences: readonly ExplanationSentence[];
  readonly comparisons?: readonly ComparisonTable[];
  readonly diagrams?: readonly FlowDiagram[];
}

// ---------------------------------------------------------------------------
// 설정·시나리오·반입 매니페스트 타입 ([03-data-and-schema.md] 6절)
// ---------------------------------------------------------------------------

export interface EnvProfile {
  readonly runner: 'local' | 'container' | 'remote';
  readonly platform?: string;
  readonly toolchainProvider?: 'auto' | 'ambient' | 'uv' | 'mise';
  readonly image?: string;
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}

export interface EnvConfigFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.ENV_CONFIG;
  readonly defaultProfile?: string;
  readonly allowedEnvKeys?: readonly string[];
  readonly plugins?: readonly string[];
  readonly cacheRoot?: string;
  readonly profiles: Readonly<Record<string, EnvProfile>>;
}

export interface ScenarioFile {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.SCENARIO;
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly behaviorIds?: readonly string[];
  readonly buildConfiguration?: string;
  readonly command: readonly string[];
  readonly inputs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly expected?: readonly string[];
  readonly timeoutMs?: number;
}

export interface ImportManifestRecordEntry {
  readonly id: string;
  readonly path: string;
  readonly sha256: string;
}

export interface ImportManifestArtifactEntry {
  readonly path: string;
  readonly sha256: string;
  readonly byteLength: number;
}

export interface ImportManifest {
  readonly schemaVersion: typeof SCHEMA_VERSIONS.IMPORT_MANIFEST;
  readonly commit: string;
  readonly createdAt: string;
  readonly platforms: readonly string[];
  readonly records: readonly ImportManifestRecordEntry[];
  readonly artifacts: readonly ImportManifestArtifactEntry[];
}

// ---------------------------------------------------------------------------
// 슬러그·식별자·POSIX 경로 검증 및 정규화
// ---------------------------------------------------------------------------

export function isValidBehaviorId(id: string): boolean {
  return BEHAVIOR_ID_PATTERN.test(id);
}

export function isValidLinkId(id: string): boolean {
  return LINK_ID_PATTERN.test(id);
}

export function isValidScenarioId(id: string): boolean {
  return SCENARIO_ID_PATTERN.test(id);
}

export function isValidRecordId(id: string): boolean {
  return RECORD_ID_PATTERN.test(id);
}

export function isValidCommitHash(commit: string): boolean {
  return COMMIT_HASH_PATTERN.test(commit);
}

/**
 * `Link.id` 미지정 시 `<behaviorId>:<kind>:<targetId 접두사>`로 결정적 생성한다 (`UL-DATA-018`).
 */
export function defaultLinkId(behaviorId: string, kind: LinkKind, targetId: string): string {
  if (!isValidBehaviorId(behaviorId)) {
    throw new SchemaError(`Invalid behaviorId slug: ${behaviorId}`, { path: 'behaviorId' });
  }
  if (!LINK_KINDS.includes(kind)) {
    throw new SchemaError(`Invalid link kind: ${String(kind)}`, { path: 'kind' });
  }
  if (typeof targetId !== 'string' || targetId.trim().length === 0) {
    throw new SchemaError('targetId must be a non-empty string', { path: 'targetId' });
  }
  const rawPrefix = targetId.startsWith('ev_') ? targetId.slice(0, 15) : targetId.slice(0, 16);
  const sanitized = rawPrefix
    .toLowerCase()
    .replace(/[^a-z0-9_:/-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '');
  if (sanitized.length === 0) {
    throw new SchemaError(`Cannot derive valid Link.id prefix from targetId: ${targetId}`, {
      path: 'targetId',
    });
  }
  const generated = `${behaviorId}:${kind}:${sanitized}`;
  if (!isValidLinkId(generated)) {
    throw new SchemaError(`Derived Link.id is not a valid slug: ${generated}`, { path: 'id' });
  }
  return generated;
}

/**
 * 임의 OS 경로 문자열을 저장소/`.unfold-lens/` 상대 POSIX 경로로 정규화한다 (`UL-DATA-003`).
 * - 선행 `./`, 중복 `//`, 후행 `/` 제거
 * - 절대 경로, Windows 드라이브 경로, 제어 문자, `..` 루트 탈출 거부
 */
export function normalizePosixRelativePath(rawPath: string, fieldPath = 'path'): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new SchemaError(`${fieldPath} must be a non-empty string`, { path: fieldPath });
  }
  if (/[\u0000-\u001f]/.test(rawPath)) {
    throw new SchemaError(`${fieldPath} must not contain control characters`, { path: fieldPath });
  }
  if (/^[a-zA-Z]:/.test(rawPath)) {
    throw new SchemaError(`${fieldPath} must be a relative path without drive letter: ${rawPath}`, {
      path: fieldPath,
    });
  }
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) {
    throw new SchemaError(`${fieldPath} must be a relative path: ${rawPath}`, { path: fieldPath });
  }

  const normalized = rawPath.replaceAll('\\', '/');
  const segments: string[] = [];
  for (const segment of normalized.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) {
        throw new SchemaError(`${fieldPath} escapes root boundary via '..': ${rawPath}`, {
          path: fieldPath,
        });
      }
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  if (segments.length === 0) {
    throw new SchemaError(`${fieldPath} resolves to empty relative path: ${rawPath}`, {
      path: fieldPath,
    });
  }
  return segments.join('/');
}

/** 이미 정규화된 POSIX 상대 경로인지 검사한다 (`\`·선행 `./`·중복 `//`·후행 `/`·`.`/`..` 금지). */
export function isValidPosixRelativePath(value: string): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  if (value.includes('\\') || /[\u0000-\u001f]/.test(value)) return false;
  if (value.startsWith('/') || value.endsWith('/') || value.startsWith('./') || value.includes('//')) {
    return false;
  }
  if (/^[a-zA-Z]:/.test(value)) return false;
  const parts = value.split('/');
  if (parts.some(part => part === '' || part === '.' || part === '..')) return false;
  return true;
}

/** 정규화된 POSIX 상대 경로를 강제 검증한다. 위반 시 `SchemaError`를 던진다. */
export function validatePosixRelativePath(value: unknown, fieldPath = 'path'): string {
  if (typeof value !== 'string' || !isValidPosixRelativePath(value)) {
    throw new SchemaError(`${fieldPath} must be a normalized POSIX relative path without '..' escape: ${String(value)}`, {
      path: fieldPath,
    });
  }
  return value;
}

// ---------------------------------------------------------------------------
// 내부 기본 검증 헬퍼
// ---------------------------------------------------------------------------

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertObject(value: unknown, path: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new SchemaError(`${path} must be an object`, { path });
  }
  return value;
}

function assertString(value: unknown, path: string): string {
  if (typeof value !== 'string') {
    throw new SchemaError(`${path} must be a string`, { path });
  }
  return value;
}

function assertNonEmptyString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SchemaError(`${path} must be a non-empty string`, { path });
  }
  return value;
}

function assertBoolean(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') {
    throw new SchemaError(`${path} must be a boolean`, { path });
  }
  return value;
}

function assertFiniteNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new SchemaError(`${path} must be a finite number`, { path });
  }
  return value;
}

function assertStringArray(value: unknown, path: string, requireNonEmptyItems = false): readonly string[] {
  if (!Array.isArray(value)) {
    throw new SchemaError(`${path} must be an array`, { path });
  }
  for (let i = 0; i < value.length; i++) {
    if (requireNonEmptyItems) {
      assertNonEmptyString(value[i], `${path}[${i}]`);
    } else {
      assertString(value[i], `${path}[${i}]`);
    }
  }
  return value as readonly string[];
}

function assertStringRecord(value: unknown, path: string): Readonly<Record<string, string>> {
  const obj = assertObject(value, path);
  for (const [key, item] of Object.entries(obj)) {
    assertString(item, `${path}.${key}`);
  }
  return obj as Readonly<Record<string, string>>;
}

function assertLineRange(value: unknown, path: string): readonly [number, number] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new SchemaError(`${path} must be a [start, end] tuple`, { path });
  }
  const [start, end] = value;
  if (
    typeof start !== 'number' ||
    typeof end !== 'number' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  ) {
    throw new SchemaError(`${path} must satisfy 1 <= start <= end with integers`, { path });
  }
  return [start, end];
}

function assertRfc6901Pointer(value: unknown, path: string): string {
  const pointer = assertString(value, path);
  if (pointer === '') return pointer;
  if (!pointer.startsWith('/')) {
    throw new SchemaError(`${path} must be an RFC 6901 JSON Pointer (empty or starting with '/')`, {
      path,
    });
  }
  if (/~(?![01])/.test(pointer)) {
    throw new SchemaError(`${path} contains invalid RFC 6901 escape sequence`, { path });
  }
  return pointer;
}

function assertUtcIsoTimestamp(value: unknown, path: string): string {
  const text = assertNonEmptyString(value, path);
  if (!UTC_ISO_PATTERN.test(text) || Number.isNaN(Date.parse(text))) {
    throw new SchemaError(`${path} must be a valid UTC ISO 8601 timestamp: ${text}`, { path });
  }
  return text;
}

function assertCommitHash(value: unknown, path: string): string {
  const commit = assertNonEmptyString(value, path);
  if (!isValidCommitHash(commit)) {
    throw new SchemaError(`${path} must be a full lowercase hex commit hash (40 or 64 chars): ${commit}`, {
      path,
    });
  }
  return commit;
}

function assertExecutionEnvironment(value: unknown, path: string): ExecutionEnvironment {
  const env = assertObject(value, path);
  assertNonEmptyString(env.os, `${path}.os`);
  assertNonEmptyString(env.arch, `${path}.arch`);
  if (env.osVersion !== undefined) assertNonEmptyString(env.osVersion, `${path}.osVersion`);
  const runner = assertString(env.runner, `${path}.runner`);
  if (runner !== 'local' && runner !== 'container' && runner !== 'remote' && runner !== 'import') {
    throw new SchemaError(`${path}.runner must be one of local|container|remote|import`, {
      path: `${path}.runner`,
    });
  }
  assertBoolean(env.emulated, `${path}.emulated`);
  if (env.emulator !== undefined) assertNonEmptyString(env.emulator, `${path}.emulator`);
  if (env.containerImage !== undefined) assertNonEmptyString(env.containerImage, `${path}.containerImage`);
  if (env.toolchains !== undefined) assertStringRecord(env.toolchains, `${path}.toolchains`);
  if (env.lockfileHashes !== undefined) assertStringRecord(env.lockfileHashes, `${path}.lockfileHashes`);
  return env as unknown as ExecutionEnvironment;
}

function assertProducerAtBase(value: unknown, path: string): Record<string, unknown> {
  const at = assertObject(value, path);
  assertNonEmptyString(at.tool, `${path}.tool`);
  assertNonEmptyString(at.version, `${path}.version`);
  const command = assertStringArray(at.command, `${path}.command`);
  if (command.length === 0 || command[0].trim().length === 0) {
    throw new SchemaError(`${path}.command must be a non-empty argument array`, {
      path: `${path}.command`,
    });
  }
  if (at.exitCode !== null && (typeof at.exitCode !== 'number' || !Number.isSafeInteger(at.exitCode))) {
    throw new SchemaError(`${path}.exitCode must be an integer or null`, {
      path: `${path}.exitCode`,
    });
  }
  assertUtcIsoTimestamp(at.startedAt, `${path}.startedAt`);
  if (at.finishedAt !== undefined) assertUtcIsoTimestamp(at.finishedAt, `${path}.finishedAt`);
  if (at.timedOut !== undefined) assertBoolean(at.timedOut, `${path}.timedOut`);
  validatePosixRelativePath(at.directory, `${path}.directory`);
  assertExecutionEnvironment(at.environment, `${path}.environment`);
  return at;
}

// ---------------------------------------------------------------------------
// 8종 레코드 검증기
// ---------------------------------------------------------------------------

export interface ValidateRecordOptions {
  /** `true`이면 `recordId(record)` 재계산 불일치 시 `CorruptionError`를 던진다 (`UL-DATA-015`). */
  readonly verifyId?: boolean;
  /** `false`이면 합성 테스트용 ID/커밋 형식을 완화한다. 기본값 `true`. */
  readonly strictIds?: boolean;
}

/** `proof` 레코드의 `sorryAx` → `complete: false` 불변 조건 검증 (`UL-DATA-014`). */
export function assertProofAxiomInvariant(
  at: Readonly<Record<string, unknown>>,
  path = 'at',
  requireCompleteField = false,
): void {
  if (at.axioms !== undefined && !Array.isArray(at.axioms)) {
    throw new SchemaError(`${path}.axioms must be an array of strings`, { path: `${path}.axioms` });
  }
  const axioms = Array.isArray(at.axioms) ? at.axioms : [];
  for (let i = 0; i < axioms.length; i++) {
    assertNonEmptyString(axioms[i], `${path}.axioms[${i}]`);
  }
  if (requireCompleteField && typeof at.complete !== 'boolean') {
    throw new SchemaError(`${path}.complete must be a boolean`, { path: `${path}.complete` });
  }
  if (at.complete !== undefined && typeof at.complete !== 'boolean') {
    throw new SchemaError(`${path}.complete must be a boolean`, { path: `${path}.complete` });
  }
  if (axioms.includes('sorryAx') && at.complete !== false) {
    throw new SchemaError(`${path}.complete must be false when axioms includes 'sorryAx'`, {
      path: `${path}.complete`,
    });
  }
}

export function validateRecord(value: unknown, options: ValidateRecordOptions = {}): AnyRecord {
  const strictIds = options.strictIds ?? true;
  const obj = assertObject(value, 'record');

  if (obj.schemaVersion !== undefined) {
    assertNonEmptyString(obj.schemaVersion, 'record.schemaVersion');
  }
  const id = assertNonEmptyString(obj.id, 'record.id');
  if (strictIds && !isValidRecordId(id)) {
    throw new SchemaError(`record.id must match ev_<64-hex>: ${id}`, { path: 'record.id' });
  }
  const kind = assertString(obj.kind, 'record.kind');
  if (!RECORD_KINDS.includes(kind as RecordKind)) {
    throw new SchemaError(`Unsupported record kind: ${kind}`, { path: 'record.kind' });
  }
  if (strictIds) {
    assertCommitHash(obj.commit, 'record.commit');
  } else {
    assertNonEmptyString(obj.commit, 'record.commit');
  }
  if (obj.from !== undefined) {
    assertNonEmptyString(obj.from, 'record.from');
  }
  const limits = assertStringArray(obj.limits, 'record.limits');

  switch (kind as RecordKind) {
    case 'index': {
      const at = assertProducerAtBase(obj.at, 'record.at');
      assertNonEmptyString(at.platform, 'record.at.platform');
      break;
    }
    case 'build': {
      const at = assertProducerAtBase(obj.at, 'record.at');
      assertNonEmptyString(at.platform, 'record.at.platform');
      assertNonEmptyString(at.configuration, 'record.at.configuration');
      break;
    }
    case 'run': {
      const at = assertProducerAtBase(obj.at, 'record.at');
      assertNonEmptyString(at.scenario, 'record.at.scenario');
      assertStringRecord(at.env, 'record.at.env');
      break;
    }
    case 'code': {
      const at = assertObject(obj.at, 'record.at');
      validatePosixRelativePath(at.path, 'record.at.path');
      if (at.lines !== undefined) assertLineRange(at.lines, 'record.at.lines');
      if (at.symbol !== undefined) assertNonEmptyString(at.symbol, 'record.at.symbol');
      if (at.roles !== undefined) {
        if (!Array.isArray(at.roles)) {
          throw new SchemaError('record.at.roles must be an array', { path: 'record.at.roles' });
        }
        for (let i = 0; i < at.roles.length; i++) {
          const role = assertString(at.roles[i], `record.at.roles[${i}]`);
          if (!CODE_ROLES.includes(role as CodeRole)) {
            throw new SchemaError(`Invalid code role: ${role}`, { path: `record.at.roles[${i}]` });
          }
        }
      }
      if (at.url !== undefined) assertNonEmptyString(at.url, 'record.at.url');
      break;
    }
    case 'doc': {
      const at = assertObject(obj.at, 'record.at');
      const hasPath = at.path !== undefined;
      if (hasPath) {
        validatePosixRelativePath(at.path, 'record.at.path');
        if (at.lines !== undefined) assertLineRange(at.lines, 'record.at.lines');
        if (at.section !== undefined) assertNonEmptyString(at.section, 'record.at.section');
        if (at.url !== undefined) assertNonEmptyString(at.url, 'record.at.url');
      } else {
        assertNonEmptyString(at.url, 'record.at.url');
        assertNonEmptyString(at.version, 'record.at.version');
        assertNonEmptyString(at.section, 'record.at.section');
      }
      if (at.specId !== undefined) assertNonEmptyString(at.specId, 'record.at.specId');
      if (at.specRevision !== undefined) {
        if (
          typeof at.specRevision !== 'number' ||
          !Number.isSafeInteger(at.specRevision) ||
          at.specRevision < 1
        ) {
          throw new SchemaError('record.at.specRevision must be an integer >= 1', {
            path: 'record.at.specRevision',
          });
        }
      }
      break;
    }
    case 'observation': {
      assertNonEmptyString(obj.from, 'record.from');
      const at = assertObject(obj.at, 'record.at');
      validatePosixRelativePath(at.file, 'record.at.file');
      let hasLocator = false;
      if (at.lines !== undefined) {
        assertLineRange(at.lines, 'record.at.lines');
        hasLocator = true;
      }
      if (at.pointer !== undefined) {
        assertRfc6901Pointer(at.pointer, 'record.at.pointer');
        hasLocator = true;
      }
      if (at.eventId !== undefined) {
        if (typeof at.eventId !== 'number' || !Number.isSafeInteger(at.eventId) || at.eventId < 0) {
          throw new SchemaError('record.at.eventId must be a non-negative integer', {
            path: 'record.at.eventId',
          });
        }
        hasLocator = true;
      }
      if (at.eventIds !== undefined) {
        if (!Array.isArray(at.eventIds) || at.eventIds.length === 0) {
          throw new SchemaError('record.at.eventIds must be a non-empty integer array', {
            path: 'record.at.eventIds',
          });
        }
        for (let i = 0; i < at.eventIds.length; i++) {
          const item = at.eventIds[i];
          if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) {
            throw new SchemaError(`record.at.eventIds[${i}] must be a non-negative integer`, {
              path: `record.at.eventIds[${i}]`,
            });
          }
        }
        hasLocator = true;
      }
      if (at.signal !== undefined || at.timeRange !== undefined) {
        assertNonEmptyString(at.signal, 'record.at.signal');
        if (!Array.isArray(at.timeRange) || at.timeRange.length !== 2) {
          throw new SchemaError('record.at.timeRange must be a [start, end] tuple', {
            path: 'record.at.timeRange',
          });
        }
        const t0 = assertFiniteNumber(at.timeRange[0], 'record.at.timeRange[0]');
        const t1 = assertFiniteNumber(at.timeRange[1], 'record.at.timeRange[1]');
        if (t1 < t0) {
          throw new SchemaError('record.at.timeRange must satisfy start <= end', {
            path: 'record.at.timeRange',
          });
        }
        if (at.timeUnit !== undefined) assertNonEmptyString(at.timeUnit, 'record.at.timeUnit');
        hasLocator = true;
      }
      if (at.coveredPath !== undefined || at.coveredLines !== undefined) {
        validatePosixRelativePath(at.coveredPath, 'record.at.coveredPath');
        if (!Array.isArray(at.coveredLines) || at.coveredLines.length === 0) {
          throw new SchemaError('record.at.coveredLines must be a non-empty positive integer array', {
            path: 'record.at.coveredLines',
          });
        }
        for (let i = 0; i < at.coveredLines.length; i++) {
          const line = at.coveredLines[i];
          if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) {
            throw new SchemaError(`record.at.coveredLines[${i}] must be a positive integer`, {
              path: `record.at.coveredLines[${i}]`,
            });
          }
        }
        hasLocator = true;
      }
      if (!hasLocator) {
        throw new SchemaError(
          'observation record.at must specify at least one locator (lines, pointer, eventId, eventIds, signal+timeRange, or coveredPath+coveredLines)',
          { path: 'record.at' },
        );
      }
      break;
    }
    case 'proof': {
      const at = assertObject(obj.at, 'record.at');
      assertNonEmptyString(at.theorem, 'record.at.theorem');
      if (!Array.isArray(at.axioms)) {
        throw new SchemaError('record.at.axioms must be an array', { path: 'record.at.axioms' });
      }
      assertProofAxiomInvariant(at, 'record.at', true);
      if (at.path !== undefined) validatePosixRelativePath(at.path, 'record.at.path');
      if (at.lines !== undefined) assertLineRange(at.lines, 'record.at.lines');
      if (at.usesImplementedByOrExtern !== undefined) {
        const usesExtern = assertBoolean(
          at.usesImplementedByOrExtern,
          'record.at.usesImplementedByOrExtern',
        );
        if (usesExtern && limits.length === 0) {
          throw new SchemaError(
            'proof record with usesImplementedByOrExtern: true must document the limitation in limits',
            { path: 'record.limits' },
          );
        }
      }
      break;
    }
    case 'verdict': {
      if (obj.at !== undefined) {
        throw new SchemaError('verdict record must not have an at field', { path: 'record.at' });
      }
      const criterion = assertObject(obj.criterion, 'record.criterion');
      const criterionKind = assertString(criterion.kind, 'record.criterion.kind');
      if (criterionKind === 'test' || criterionKind === 'parity') {
        assertNonEmptyString(criterion.label, 'record.criterion.label');
      } else if (criterionKind === 'specification') {
        assertNonEmptyString(criterion.specificationId, 'record.criterion.specificationId');
      } else {
        throw new SchemaError(`Invalid verdict criterion kind: ${criterionKind}`, {
          path: 'record.criterion.kind',
        });
      }
      assertNonEmptyString(obj.condition, 'record.condition');
      const evidenceIds = assertStringArray(obj.evidenceIds, 'record.evidenceIds', true);
      if (evidenceIds.length === 0) {
        throw new SchemaError('verdict record.evidenceIds must contain at least one id', {
          path: 'record.evidenceIds',
        });
      }
      if (obj.definitionId !== undefined) {
        assertNonEmptyString(obj.definitionId, 'record.definitionId');
      }
      if (obj.platform !== undefined) {
        assertNonEmptyString(obj.platform, 'record.platform');
      }
      const outcome = assertString(obj.outcome, 'record.outcome');
      if (!VERDICT_OUTCOMES.includes(outcome as VerdictOutcome)) {
        throw new SchemaError(`Invalid verdict outcome: ${outcome}`, { path: 'record.outcome' });
      }
      break;
    }
  }

  if (options.verifyId) {
    verifyRecordId(obj);
  }

  return obj as unknown as AnyRecord;
}

// ---------------------------------------------------------------------------
// Behavior / Link / Search / ReviewInput 검증기
// ---------------------------------------------------------------------------

export function validateBehavior(value: unknown, path = 'behavior'): Behavior {
  const obj = assertObject(value, path);
  const id = assertNonEmptyString(obj.id, `${path}.id`);
  if (!isValidBehaviorId(id)) {
    throw new SchemaError(`${path}.id is not a valid behavior slug: ${id}`, { path: `${path}.id` });
  }
  assertNonEmptyString(obj.label, `${path}.label`);
  if (obj.condition !== undefined) {
    assertNonEmptyString(obj.condition, `${path}.condition`);
  }
  if (obj.origin !== undefined) {
    const origin = assertObject(obj.origin, `${path}.origin`);
    const kind = assertString(origin.kind, `${path}.origin.kind`);
    if (!BEHAVIOR_ORIGIN_KINDS.includes(kind as BehaviorOriginKind)) {
      throw new SchemaError(`${path}.origin.kind must be doc|code|test|manual: ${kind}`, {
        path: `${path}.origin.kind`,
      });
    }
    if (origin.recordId !== undefined) {
      assertNonEmptyString(origin.recordId, `${path}.origin.recordId`);
    }
    if (origin.note !== undefined) {
      assertString(origin.note, `${path}.origin.note`);
    }
  }
  return obj as unknown as Behavior;
}

export interface ValidateLinkOptions {
  /** `true`이면 `reviewBehaviors`가 `issues`로 분류할 빈 `evidenceIds`/`reason`을 허용한다. 기본값 `false`. */
  readonly allowReviewIssues?: boolean;
}

export function validateLink(value: unknown, path = 'link', options: ValidateLinkOptions = {}): Link {
  const obj = assertObject(value, path);
  const id = assertNonEmptyString(obj.id, `${path}.id`);
  if (!isValidLinkId(id)) {
    throw new SchemaError(`${path}.id is not a valid link slug: ${id}`, { path: `${path}.id` });
  }
  if (options.allowReviewIssues) {
    assertString(obj.behaviorId, `${path}.behaviorId`);
  } else {
    const behaviorId = assertNonEmptyString(obj.behaviorId, `${path}.behaviorId`);
    if (!isValidBehaviorId(behaviorId)) {
      throw new SchemaError(`${path}.behaviorId is not a valid behavior slug: ${behaviorId}`, {
        path: `${path}.behaviorId`,
      });
    }
  }
  const kind = assertString(obj.kind, `${path}.kind`);
  if (!LINK_KINDS.includes(kind as LinkKind)) {
    throw new SchemaError(`${path}.kind is invalid: ${kind}`, { path: `${path}.kind` });
  }
  assertNonEmptyString(obj.targetId, `${path}.targetId`);
  const confidence = assertString(obj.confidence, `${path}.confidence`);
  if (!LINK_CONFIDENCES.includes(confidence as LinkConfidence)) {
    throw new SchemaError(`${path}.confidence must be confirmed|inferred: ${confidence}`, {
      path: `${path}.confidence`,
    });
  }
  const evidenceIds = assertStringArray(obj.evidenceIds, `${path}.evidenceIds`, !options.allowReviewIssues);
  if (!options.allowReviewIssues && evidenceIds.length === 0) {
    throw new SchemaError(`${path}.evidenceIds must contain at least one id`, {
      path: `${path}.evidenceIds`,
    });
  }
  if (options.allowReviewIssues) {
    assertString(obj.reason, `${path}.reason`);
  } else {
    assertNonEmptyString(obj.reason, `${path}.reason`);
  }
  return obj as unknown as Link;
}

export function validateScopeSearch(value: unknown, path = 'search'): ScopeSearch {
  const obj = assertObject(value, path);
  const behaviorId = assertNonEmptyString(obj.behaviorId, `${path}.behaviorId`);
  if (!isValidBehaviorId(behaviorId)) {
    throw new SchemaError(`${path}.behaviorId is not a valid behavior slug: ${behaviorId}`, {
      path: `${path}.behaviorId`,
    });
  }
  assertStringArray(obj.planned, `${path}.planned`);
  assertStringArray(obj.inspected, `${path}.inspected`);
  const state = assertString(obj.state, `${path}.state`);
  if (!SEARCH_STATES.includes(state as SearchState)) {
    throw new SchemaError(`${path}.state must be complete|partial|failed: ${state}`, {
      path: `${path}.state`,
    });
  }
  return obj as unknown as ScopeSearch;
}

export function validateReviewInput(value: unknown): ReviewInput {
  const obj = assertObject(value, 'reviewInput');
  assertCommitHash(obj.commit, 'reviewInput.commit');

  if (!Array.isArray(obj.behaviors)) {
    throw new SchemaError('reviewInput.behaviors must be an array', { path: 'reviewInput.behaviors' });
  }
  const behaviorIds = new Set<string>();
  for (let i = 0; i < obj.behaviors.length; i++) {
    const behavior = validateBehavior(obj.behaviors[i], `reviewInput.behaviors[${i}]`);
    if (behaviorIds.has(behavior.id)) {
      throw new SchemaError(`Duplicate behavior id: ${behavior.id}`, {
        path: `reviewInput.behaviors[${i}].id`,
      });
    }
    behaviorIds.add(behavior.id);
  }

  if (!Array.isArray(obj.evidence)) {
    throw new SchemaError('reviewInput.evidence must be an array', { path: 'reviewInput.evidence' });
  }
  const evidenceIds = new Set<string>();
  for (let i = 0; i < obj.evidence.length; i++) {
    const item = assertObject(obj.evidence[i], `reviewInput.evidence[${i}]`);
    const id = assertNonEmptyString(item.id, `reviewInput.evidence[${i}].id`);
    if (evidenceIds.has(id)) {
      throw new SchemaError(`Duplicate evidence id: ${id}`, {
        path: `reviewInput.evidence[${i}].id`,
      });
    }
    evidenceIds.add(id);
    assertNonEmptyString(item.commit, `reviewInput.evidence[${i}].commit`);
    const kind = assertString(item.kind, `reviewInput.evidence[${i}].kind`);
    if (kind === 'verdict' || !RECORD_KINDS.includes(kind as RecordKind)) {
      throw new SchemaError(`Invalid evidence kind: ${kind}`, {
        path: `reviewInput.evidence[${i}].kind`,
      });
    }
    const at = assertObject(item.at, `reviewInput.evidence[${i}].at`);
    if (kind === 'proof') {
      assertProofAxiomInvariant(at, `reviewInput.evidence[${i}].at`, false);
    }
    assertStringArray(item.limits, `reviewInput.evidence[${i}].limits`);
    if (item.from !== undefined) assertNonEmptyString(item.from, `reviewInput.evidence[${i}].from`);
  }

  if (!Array.isArray(obj.verifications)) {
    throw new SchemaError('reviewInput.verifications must be an array', {
      path: 'reviewInput.verifications',
    });
  }
  const verificationIds = new Set<string>();
  for (let i = 0; i < obj.verifications.length; i++) {
    const item = assertObject(obj.verifications[i], `reviewInput.verifications[${i}]`);
    const id = assertNonEmptyString(item.id, `reviewInput.verifications[${i}].id`);
    if (verificationIds.has(id)) {
      throw new SchemaError(`Duplicate verification id: ${id}`, {
        path: `reviewInput.verifications[${i}].id`,
      });
    }
    verificationIds.add(id);
    if (item.kind !== 'verdict') {
      throw new SchemaError(`reviewInput.verifications[${i}].kind must be 'verdict'`, {
        path: `reviewInput.verifications[${i}].kind`,
      });
    }
    assertNonEmptyString(item.commit, `reviewInput.verifications[${i}].commit`);
    const criterion = assertObject(item.criterion, `reviewInput.verifications[${i}].criterion`);
    const cKind = assertString(criterion.kind, `reviewInput.verifications[${i}].criterion.kind`);
    if (cKind === 'test' || cKind === 'parity') {
      assertNonEmptyString(criterion.label, `reviewInput.verifications[${i}].criterion.label`);
    } else if (cKind === 'specification') {
      assertNonEmptyString(
        criterion.specificationId,
        `reviewInput.verifications[${i}].criterion.specificationId`,
      );
    } else {
      throw new SchemaError(`Invalid verdict criterion kind: ${cKind}`, {
        path: `reviewInput.verifications[${i}].criterion.kind`,
      });
    }
    assertString(item.condition, `reviewInput.verifications[${i}].condition`);
    assertStringArray(item.evidenceIds, `reviewInput.verifications[${i}].evidenceIds`);
    if (item.definitionId !== undefined) {
      assertNonEmptyString(item.definitionId, `reviewInput.verifications[${i}].definitionId`);
    }
    if (item.platform !== undefined) {
      assertNonEmptyString(item.platform, `reviewInput.verifications[${i}].platform`);
    }
    const outcome = assertString(item.outcome, `reviewInput.verifications[${i}].outcome`);
    if (!VERDICT_OUTCOMES.includes(outcome as VerdictOutcome)) {
      throw new SchemaError(`Invalid verdict outcome: ${outcome}`, {
        path: `reviewInput.verifications[${i}].outcome`,
      });
    }
    assertStringArray(item.limits, `reviewInput.verifications[${i}].limits`);
  }

  if (!Array.isArray(obj.links)) {
    throw new SchemaError('reviewInput.links must be an array', { path: 'reviewInput.links' });
  }
  const linkIds = new Set<string>();
  for (let i = 0; i < obj.links.length; i++) {
    const link = validateLink(obj.links[i], `reviewInput.links[${i}]`, { allowReviewIssues: true });
    if (linkIds.has(link.id)) {
      throw new SchemaError(`Duplicate link id: ${link.id}`, {
        path: `reviewInput.links[${i}].id`,
      });
    }
    linkIds.add(link.id);
  }

  if (!Array.isArray(obj.specificationSearches)) {
    throw new SchemaError('reviewInput.specificationSearches must be an array', {
      path: 'reviewInput.specificationSearches',
    });
  }
  for (let i = 0; i < obj.specificationSearches.length; i++) {
    validateScopeSearch(obj.specificationSearches[i], `reviewInput.specificationSearches[${i}]`);
  }

  if (obj.implementationSearches !== undefined) {
    if (!Array.isArray(obj.implementationSearches)) {
      throw new SchemaError('reviewInput.implementationSearches must be an array', {
        path: 'reviewInput.implementationSearches',
      });
    }
    for (let i = 0; i < obj.implementationSearches.length; i++) {
      validateScopeSearch(
        obj.implementationSearches[i],
        `reviewInput.implementationSearches[${i}]`,
      );
    }
  }

  return obj as unknown as ReviewInput;
}

// ---------------------------------------------------------------------------
// EnvConfigFile / ScenarioFile / ImportManifest / ExplanationFile 검증기
// ---------------------------------------------------------------------------

export function validateEnvConfigFile(value: unknown): EnvConfigFile {
  const obj = assertObject(value, 'envConfig');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.ENV_CONFIG) {
    throw new SchemaError(
      `envConfig.schemaVersion must be '${SCHEMA_VERSIONS.ENV_CONFIG}'`,
      { path: 'envConfig.schemaVersion' },
    );
  }
  if (obj.defaultProfile !== undefined) {
    assertNonEmptyString(obj.defaultProfile, 'envConfig.defaultProfile');
  }
  if (obj.allowedEnvKeys !== undefined) {
    assertStringArray(obj.allowedEnvKeys, 'envConfig.allowedEnvKeys', true);
  }
  if (obj.plugins !== undefined) {
    assertStringArray(obj.plugins, 'envConfig.plugins', true);
  }
  if (obj.cacheRoot !== undefined) {
    assertNonEmptyString(obj.cacheRoot, 'envConfig.cacheRoot');
  }

  const profiles = assertObject(obj.profiles, 'envConfig.profiles');
  for (const [name, rawProfile] of Object.entries(profiles)) {
    if (name.trim().length === 0) {
      throw new SchemaError('envConfig.profiles key must be non-empty', {
        path: 'envConfig.profiles',
      });
    }
    const profilePath = `envConfig.profiles.${name}`;
    const profile = assertObject(rawProfile, profilePath);
    const runner = assertString(profile.runner, `${profilePath}.runner`);
    if (runner !== 'local' && runner !== 'container' && runner !== 'remote') {
      throw new SchemaError(`${profilePath}.runner must be local|container|remote`, {
        path: `${profilePath}.runner`,
      });
    }
    if (profile.platform !== undefined) {
      assertNonEmptyString(profile.platform, `${profilePath}.platform`);
    }
    if (profile.toolchainProvider !== undefined) {
      const provider = assertString(profile.toolchainProvider, `${profilePath}.toolchainProvider`);
      if (
        provider !== 'auto' &&
        provider !== 'ambient' &&
        provider !== 'uv' &&
        provider !== 'mise'
      ) {
        throw new SchemaError(
          `${profilePath}.toolchainProvider must be auto|ambient|uv|mise`,
          { path: `${profilePath}.toolchainProvider` },
        );
      }
    }
    if (profile.image !== undefined) {
      assertNonEmptyString(profile.image, `${profilePath}.image`);
    }
    if (profile.timeoutMs !== undefined) {
      const ms = assertFiniteNumber(profile.timeoutMs, `${profilePath}.timeoutMs`);
      if (ms <= 0) {
        throw new SchemaError(`${profilePath}.timeoutMs must be > 0`, {
          path: `${profilePath}.timeoutMs`,
        });
      }
    }
    if (profile.env !== undefined) {
      assertStringRecord(profile.env, `${profilePath}.env`);
    }
  }

  if (
    typeof obj.defaultProfile === 'string' &&
    !Object.prototype.hasOwnProperty.call(profiles, obj.defaultProfile)
  ) {
    throw new SchemaError(
      `envConfig.defaultProfile '${obj.defaultProfile}' does not exist in profiles`,
      { path: 'envConfig.defaultProfile' },
    );
  }

  return obj as unknown as EnvConfigFile;
}

export function validateScenarioFile(value: unknown): ScenarioFile {
  const obj = assertObject(value, 'scenario');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.SCENARIO) {
    throw new SchemaError(
      `scenario.schemaVersion must be '${SCHEMA_VERSIONS.SCENARIO}'`,
      { path: 'scenario.schemaVersion' },
    );
  }
  const id = assertNonEmptyString(obj.id, 'scenario.id');
  if (!isValidScenarioId(id)) {
    throw new SchemaError(`scenario.id must be a lowercase hyphen slug: ${id}`, {
      path: 'scenario.id',
    });
  }
  assertNonEmptyString(obj.label, 'scenario.label');
  if (obj.description !== undefined) assertString(obj.description, 'scenario.description');
  if (obj.behaviorIds !== undefined) {
    const ids = assertStringArray(obj.behaviorIds, 'scenario.behaviorIds', true);
    for (let i = 0; i < ids.length; i++) {
      if (!isValidBehaviorId(ids[i])) {
        throw new SchemaError(`scenario.behaviorIds[${i}] is not a valid behavior slug: ${ids[i]}`, {
          path: `scenario.behaviorIds[${i}]`,
        });
      }
    }
  }
  if (obj.buildConfiguration !== undefined) {
    assertNonEmptyString(obj.buildConfiguration, 'scenario.buildConfiguration');
  }
  const command = assertStringArray(obj.command, 'scenario.command');
  if (command.length === 0 || command[0].trim().length === 0) {
    throw new SchemaError('scenario.command must be a non-empty argument array', {
      path: 'scenario.command',
    });
  }
  if (obj.inputs !== undefined) {
    const inputs = assertStringArray(obj.inputs, 'scenario.inputs', true);
    for (let i = 0; i < inputs.length; i++) {
      validatePosixRelativePath(inputs[i], `scenario.inputs[${i}]`);
    }
  }
  if (obj.env !== undefined) {
    assertStringRecord(obj.env, 'scenario.env');
  }
  if (obj.expected !== undefined) {
    const expected = assertStringArray(obj.expected, 'scenario.expected', true);
    for (let i = 0; i < expected.length; i++) {
      validatePosixRelativePath(expected[i], `scenario.expected[${i}]`);
    }
  }
  if (obj.timeoutMs !== undefined) {
    const ms = assertFiniteNumber(obj.timeoutMs, 'scenario.timeoutMs');
    if (ms <= 0) {
      throw new SchemaError('scenario.timeoutMs must be > 0', { path: 'scenario.timeoutMs' });
    }
  }

  return obj as unknown as ScenarioFile;
}

export function validateImportManifest(value: unknown): ImportManifest {
  const obj = assertObject(value, 'manifest');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.IMPORT_MANIFEST) {
    throw new SchemaError(
      `manifest.schemaVersion must be '${SCHEMA_VERSIONS.IMPORT_MANIFEST}'`,
      { path: 'manifest.schemaVersion' },
    );
  }
  assertCommitHash(obj.commit, 'manifest.commit');
  assertUtcIsoTimestamp(obj.createdAt, 'manifest.createdAt');
  assertStringArray(obj.platforms, 'manifest.platforms', true);

  if (!Array.isArray(obj.records)) {
    throw new SchemaError('manifest.records must be an array', { path: 'manifest.records' });
  }
  const recordIds = new Set<string>();
  const recordPaths = new Set<string>();
  for (let i = 0; i < obj.records.length; i++) {
    const entryPath = `manifest.records[${i}]`;
    const entry = assertObject(obj.records[i], entryPath);
    const id = assertNonEmptyString(entry.id, `${entryPath}.id`);
    if (!isValidRecordId(id)) {
      throw new SchemaError(`${entryPath}.id must match ev_<64-hex>: ${id}`, {
        path: `${entryPath}.id`,
      });
    }
    if (recordIds.has(id)) {
      throw new SchemaError(`Duplicate record id in manifest: ${id}`, { path: `${entryPath}.id` });
    }
    recordIds.add(id);

    const relPath = validatePosixRelativePath(entry.path, `${entryPath}.path`);
    if (recordPaths.has(relPath)) {
      throw new SchemaError(`Duplicate record path in manifest: ${relPath}`, {
        path: `${entryPath}.path`,
      });
    }
    recordPaths.add(relPath);

    const sha256 = assertNonEmptyString(entry.sha256, `${entryPath}.sha256`);
    if (!SHA256_HEX_PATTERN.test(sha256)) {
      throw new SchemaError(`${entryPath}.sha256 must be 64 lowercase hex chars`, {
        path: `${entryPath}.sha256`,
      });
    }
  }

  if (!Array.isArray(obj.artifacts)) {
    throw new SchemaError('manifest.artifacts must be an array', { path: 'manifest.artifacts' });
  }
  const artifactPaths = new Set<string>();
  for (let i = 0; i < obj.artifacts.length; i++) {
    const entryPath = `manifest.artifacts[${i}]`;
    const entry = assertObject(obj.artifacts[i], entryPath);
    const relPath = validatePosixRelativePath(entry.path, `${entryPath}.path`);
    if (artifactPaths.has(relPath)) {
      throw new SchemaError(`Duplicate artifact path in manifest: ${relPath}`, {
        path: `${entryPath}.path`,
      });
    }
    artifactPaths.add(relPath);

    const sha256 = assertNonEmptyString(entry.sha256, `${entryPath}.sha256`);
    if (!SHA256_HEX_PATTERN.test(sha256)) {
      throw new SchemaError(`${entryPath}.sha256 must be 64 lowercase hex chars`, {
        path: `${entryPath}.sha256`,
      });
    }
    if (
      typeof entry.byteLength !== 'number' ||
      !Number.isSafeInteger(entry.byteLength) ||
      entry.byteLength < 0
    ) {
      throw new SchemaError(`${entryPath}.byteLength must be a non-negative integer`, {
        path: `${entryPath}.byteLength`,
      });
    }
  }

  return obj as unknown as ImportManifest;
}

function assertEvidenceRef(value: unknown, path: string): EvidenceRef {
  const obj = assertObject(value, path);
  assertNonEmptyString(obj.id, `${path}.id`);
  const basis = assertString(obj.basis, `${path}.basis`);
  if (!EVIDENCE_BASES.includes(basis as EvidenceBasis)) {
    throw new SchemaError(`${path}.basis must be one of ${EVIDENCE_BASES.join('|')}: ${basis}`, {
      path: `${path}.basis`,
    });
  }
  return obj as unknown as EvidenceRef;
}

function assertEvidenceRefArray(value: unknown, path: string): readonly EvidenceRef[] {
  if (!Array.isArray(value)) {
    throw new SchemaError(`${path} must be an array`, { path });
  }
  for (let i = 0; i < value.length; i++) {
    assertEvidenceRef(value[i], `${path}[${i}]`);
  }
  return value as readonly EvidenceRef[];
}

export function validateExplanationFile(value: unknown): ExplanationFile {
  const obj = assertObject(value, 'explanation');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.EXPLANATION) {
    throw new SchemaError(
      `explanation.schemaVersion must be '${SCHEMA_VERSIONS.EXPLANATION}'`,
      { path: 'explanation.schemaVersion' },
    );
  }
  assertNonEmptyString(obj.title, 'explanation.title');
  assertCommitHash(obj.commit, 'explanation.commit');

  if (obj.behaviorIds !== undefined) {
    const ids = assertStringArray(obj.behaviorIds, 'explanation.behaviorIds', true);
    for (let i = 0; i < ids.length; i++) {
      if (!isValidBehaviorId(ids[i])) {
        throw new SchemaError(
          `explanation.behaviorIds[${i}] is not a valid behavior slug: ${ids[i]}`,
          { path: `explanation.behaviorIds[${i}]` },
        );
      }
    }
  }

  if (!Array.isArray(obj.sentences)) {
    throw new SchemaError('explanation.sentences must be an array', {
      path: 'explanation.sentences',
    });
  }
  for (let i = 0; i < obj.sentences.length; i++) {
    const sp = `explanation.sentences[${i}]`;
    const sentence = assertObject(obj.sentences[i], sp);
    assertNonEmptyString(sentence.text, `${sp}.text`);
    assertEvidenceRefArray(sentence.evidence, `${sp}.evidence`);
    if (sentence.against !== undefined) {
      assertEvidenceRefArray(sentence.against, `${sp}.against`);
    }
    if (sentence.unknown !== undefined) {
      assertString(sentence.unknown, `${sp}.unknown`);
    }
  }

  if (obj.comparisons !== undefined) {
    if (!Array.isArray(obj.comparisons)) {
      throw new SchemaError('explanation.comparisons must be an array', {
        path: 'explanation.comparisons',
      });
    }
    for (let ci = 0; ci < obj.comparisons.length; ci++) {
      const cp = `explanation.comparisons[${ci}]`;
      const table = assertObject(obj.comparisons[ci], cp);
      assertNonEmptyString(table.id, `${cp}.id`);
      assertNonEmptyString(table.title, `${cp}.title`);
      if (!Array.isArray(table.columns)) {
        throw new SchemaError(`${cp}.columns must be an array`, { path: `${cp}.columns` });
      }
      for (let colIdx = 0; colIdx < table.columns.length; colIdx++) {
        const colPath = `${cp}.columns[${colIdx}]`;
        const col = assertObject(table.columns[colIdx], colPath);
        assertNonEmptyString(col.id, `${colPath}.id`);
        assertNonEmptyString(col.label, `${colPath}.label`);
        if (col.runId !== undefined) assertNonEmptyString(col.runId, `${colPath}.runId`);
      }
      if (!Array.isArray(table.rows)) {
        throw new SchemaError(`${cp}.rows must be an array`, { path: `${cp}.rows` });
      }
      for (let ri = 0; ri < table.rows.length; ri++) {
        const rowPath = `${cp}.rows[${ri}]`;
        const row = assertObject(table.rows[ri], rowPath);
        assertNonEmptyString(row.label, `${rowPath}.label`);
        const cells = assertObject(row.cells, `${rowPath}.cells`);
        for (const [colKey, rawCell] of Object.entries(cells)) {
          const cellPath = `${rowPath}.cells.${colKey}`;
          const cell = assertObject(rawCell, cellPath);
          assertString(cell.text, `${cellPath}.text`);
          assertEvidenceRefArray(cell.evidence, `${cellPath}.evidence`);
          if (cell.unknown !== undefined) {
            assertString(cell.unknown, `${cellPath}.unknown`);
          }
        }
      }
    }
  }

  if (obj.diagrams !== undefined) {
    if (!Array.isArray(obj.diagrams)) {
      throw new SchemaError('explanation.diagrams must be an array', {
        path: 'explanation.diagrams',
      });
    }
    for (let di = 0; di < obj.diagrams.length; di++) {
      const dp = `explanation.diagrams[${di}]`;
      const diagram = assertObject(obj.diagrams[di], dp);
      assertNonEmptyString(diagram.id, `${dp}.id`);
      assertNonEmptyString(diagram.title, `${dp}.title`);
      const kind = assertString(diagram.kind, `${dp}.kind`);
      if (!DIAGRAM_KINDS.includes(kind as DiagramKind)) {
        throw new SchemaError(`${dp}.kind must be branch|sequence|state: ${kind}`, {
          path: `${dp}.kind`,
        });
      }
      if (!Array.isArray(diagram.nodes)) {
        throw new SchemaError(`${dp}.nodes must be an array`, { path: `${dp}.nodes` });
      }
      for (let ni = 0; ni < diagram.nodes.length; ni++) {
        const np = `${dp}.nodes[${ni}]`;
        const node = assertObject(diagram.nodes[ni], np);
        assertNonEmptyString(node.id, `${np}.id`);
        assertNonEmptyString(node.label, `${np}.label`);
        if (node.evidence !== undefined) {
          assertEvidenceRefArray(node.evidence, `${np}.evidence`);
        }
      }
      if (!Array.isArray(diagram.edges)) {
        throw new SchemaError(`${dp}.edges must be an array`, { path: `${dp}.edges` });
      }
      for (let ei = 0; ei < diagram.edges.length; ei++) {
        const ep = `${dp}.edges[${ei}]`;
        const edge = assertObject(diagram.edges[ei], ep);
        assertNonEmptyString(edge.from, `${ep}.from`);
        assertNonEmptyString(edge.to, `${ep}.to`);
        if (edge.label !== undefined) assertString(edge.label, `${ep}.label`);
        if (edge.diverged !== undefined) assertBoolean(edge.diverged, `${ep}.diverged`);
        if (edge.evidence !== undefined) {
          assertEvidenceRefArray(edge.evidence, `${ep}.evidence`);
        }
      }
    }
  }

  return obj as unknown as ExplanationFile;
}

export function validateBehaviorsFile(value: unknown): BehaviorsFile {
  const obj = assertObject(value, 'behaviorsFile');
  if (
    obj.schemaVersion !== SCHEMA_VERSIONS.BEHAVIORS &&
    obj.schemaVersion !== SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS
  ) {
    throw new SchemaError(
      `behaviorsFile.schemaVersion must be '${SCHEMA_VERSIONS.BEHAVIORS}' or '${SCHEMA_VERSIONS.SUGGESTED_BEHAVIORS}'`,
      { path: 'behaviorsFile.schemaVersion' },
    );
  }
  assertCommitHash(obj.commit, 'behaviorsFile.commit');
  if (!Array.isArray(obj.behaviors)) {
    throw new SchemaError('behaviorsFile.behaviors must be an array', {
      path: 'behaviorsFile.behaviors',
    });
  }
  const seen = new Set<string>();
  for (let i = 0; i < obj.behaviors.length; i++) {
    const behavior = validateBehavior(obj.behaviors[i], `behaviorsFile.behaviors[${i}]`);
    if (seen.has(behavior.id)) {
      throw new SchemaError(`Duplicate behavior id: ${behavior.id}`, {
        path: `behaviorsFile.behaviors[${i}].id`,
      });
    }
    seen.add(behavior.id);
  }
  return obj as unknown as BehaviorsFile;
}

export function validateLinksFile(value: unknown): LinksFile {
  const obj = assertObject(value, 'linksFile');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.LINKS) {
    throw new SchemaError(`linksFile.schemaVersion must be '${SCHEMA_VERSIONS.LINKS}'`, {
      path: 'linksFile.schemaVersion',
    });
  }
  assertCommitHash(obj.commit, 'linksFile.commit');
  if (!Array.isArray(obj.links)) {
    throw new SchemaError('linksFile.links must be an array', { path: 'linksFile.links' });
  }
  const seen = new Set<string>();
  for (let i = 0; i < obj.links.length; i++) {
    const link = validateLink(obj.links[i], `linksFile.links[${i}]`);
    if (seen.has(link.id)) {
      throw new SchemaError(`Duplicate link id: ${link.id}`, {
        path: `linksFile.links[${i}].id`,
      });
    }
    seen.add(link.id);
  }
  return obj as unknown as LinksFile;
}

export function validateSearchesFile(value: unknown): SearchesFile {
  const obj = assertObject(value, 'searchesFile');
  if (obj.schemaVersion !== SCHEMA_VERSIONS.SEARCHES) {
    throw new SchemaError(`searchesFile.schemaVersion must be '${SCHEMA_VERSIONS.SEARCHES}'`, {
      path: 'searchesFile.schemaVersion',
    });
  }
  assertCommitHash(obj.commit, 'searchesFile.commit');
  if (!Array.isArray(obj.specificationSearches)) {
    throw new SchemaError('searchesFile.specificationSearches must be an array', {
      path: 'searchesFile.specificationSearches',
    });
  }
  for (let i = 0; i < obj.specificationSearches.length; i++) {
    validateScopeSearch(
      obj.specificationSearches[i],
      `searchesFile.specificationSearches[${i}]`,
    );
  }
  if (!Array.isArray(obj.implementationSearches)) {
    throw new SchemaError('searchesFile.implementationSearches must be an array', {
      path: 'searchesFile.implementationSearches',
    });
  }
  for (let i = 0; i < obj.implementationSearches.length; i++) {
    validateScopeSearch(
      obj.implementationSearches[i],
      `searchesFile.implementationSearches[${i}]`,
    );
  }
  return obj as unknown as SearchesFile;
}
