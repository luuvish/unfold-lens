import {
  SchemaError,
  canonicalJson,
  defaultLinkId,
  isValidCommitHash,
  recordId,
  type AnyRecord,
  type Behavior,
  type CodeRecord,
  type DocRecord,
  type Link,
  type LinkKind,
  type ProofRecord,
  type RecordKind,
  type RepoDocAt,
  type VerificationRecord,
} from '@unfold-lens/core';
import {
  splitTextLines,
  type CommitFileContent,
  type GitDiffNameStatusEntry,
  type LensStore,
} from '@unfold-lens/store';

export type LinkStalenessState = 'current' | 'reusable' | 'outdated' | 'orphaned';

export type StaticRecord = CodeRecord | DocRecord;
export type StaticLinkKind = 'specification' | 'implementation' | 'check';

export interface UnifiedDiffHunk {
  readonly oldStart: number;
  readonly oldCount: number;
  readonly newStart: number;
  readonly newCount: number;
}

export interface RecordStalenessEntry {
  readonly recordId: string;
  readonly kind: RecordKind;
  readonly state: LinkStalenessState;
  readonly reason: string;
  readonly path?: string;
  readonly headPath?: string;
  readonly specId?: string;
  readonly baseSpecRevision?: number;
  readonly headSpecRevision?: number;
  readonly headRecordId?: string;
  readonly requiresReexecution: boolean;
}

export interface LinkStalenessDetail {
  readonly linkId: string;
  readonly behaviorId: string;
  readonly kind: LinkKind;
  readonly targetId: string;
  readonly targetKind?: RecordKind;
  readonly state: LinkStalenessState;
  readonly reason: string;
  readonly requiresReexecution: boolean;
  readonly headTargetId?: string;
  readonly headLinkId?: string;
}

export interface CarryoverRecordCandidate {
  readonly baseRecordId: string;
  readonly headRecordId: string;
  readonly kind: 'code' | 'doc';
  readonly record: StaticRecord;
  readonly alreadyPresentOnHead: boolean;
}

export interface CarryoverLinkCandidate {
  readonly baseLinkId: string;
  readonly link: Link;
}

export interface CarryoverCandidates {
  readonly baseCommit: string;
  readonly headCommit: string;
  /** `headCommit`에 새로 재발행해야 하는 미변경 정적 `code`·`doc` 레코드 목록 (`UL-INC-003`). */
  readonly records: readonly StaticRecord[];
  readonly recordCandidates: readonly CarryoverRecordCandidate[];
  /** `headCommit` 레코드 ID를 가리키도록 갱신된 정적 연결(`specification`/`implementation`/`check`) 승계 후보 목록. */
  readonly links: readonly Link[];
  readonly linkCandidates: readonly CarryoverLinkCandidate[];
  /** 승계 대상 연결이 참조하지만 `headCommit`의 `behaviors.json`에 아직 없는 동작 목록. */
  readonly missingBehaviors: readonly Behavior[];
  /** `baseCommit` 정적 레코드 ID → `headCommit` 정적 레코드 ID 매핑. */
  readonly idMap: Readonly<Record<string, string>>;
  /** 승계에서 명시적으로 제외된 `baseCommit` 연결 ID 목록 (`UL-INC-005` 실행/판정 비승계 포함). */
  readonly excludedLinkIds: readonly string[];
}

export interface CommitStalenessResult {
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly fileChanges: readonly GitDiffNameStatusEntry[];
  readonly records: readonly RecordStalenessEntry[];
  readonly links: readonly LinkStalenessDetail[];
  readonly carryover: CarryoverCandidates;
}

export interface BuildCarryoverInput {
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly baseRecords: readonly AnyRecord[];
  readonly baseLinks: readonly Link[];
  readonly baseBehaviors?: readonly Behavior[];
  readonly headRecords?: readonly AnyRecord[];
  readonly headLinks?: readonly Link[];
  readonly headBehaviors?: readonly Behavior[];
  readonly recordStaleness: readonly RecordStalenessEntry[];
  readonly linkStaleness: readonly LinkStalenessDetail[];
}

const STATIC_RECORD_KINDS = new Set<RecordKind>(['code', 'doc']);
const STATIC_LINK_KINDS = new Set<LinkKind>(['specification', 'implementation', 'check']);
const HUNK_HEADER_PATTERN = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function isStaticRecord(record: AnyRecord): record is StaticRecord {
  return STATIC_RECORD_KINDS.has(record.kind);
}

export function isStaticLinkKind(kind: LinkKind): kind is StaticLinkKind {
  return STATIC_LINK_KINDS.has(kind);
}

function isRepoDocAt(at: DocRecord['at']): at is RepoDocAt {
  return 'path' in at;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function recordKindLabelKo(kind: RecordKind): string {
  switch (kind) {
    case 'observation':
      return '실행 관찰(observation)';
    case 'run':
      return '실행(run)';
    case 'build':
      return '빌드(build)';
    case 'verdict':
      return '검증 판정(verdict)';
    case 'proof':
      return '증명(proof)';
    case 'index':
      return '정적 색인(index)';
    case 'code':
      return '코드(code)';
    case 'doc':
      return '명세 문서(doc)';
  }
}

/**
 * `git diff --unified=0` 출력에서 모든 헝크(`@@ -a,b +c,d @@`)를 파싱한다.
 */
export function parseUnifiedDiffHunks(diffText: string): readonly UnifiedDiffHunk[] {
  if (!diffText) return [];
  const hunks: UnifiedDiffHunk[] = [];
  for (const line of diffText.split(/\r?\n/)) {
    const match = HUNK_HEADER_PATTERN.exec(line);
    if (!match) continue;
    const oldStart = Number.parseInt(match[1], 10);
    const oldCount = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
    const newStart = Number.parseInt(match[3], 10);
    const newCount = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
    hunks.push({ oldStart, oldCount, newStart, newCount });
  }
  return hunks;
}

/**
 * 단일 unified diff 헝크가 1-indexed 양끝 포함 줄 범위 `[start, end]`와 겹치는지 판별한다.
 */
export function hunkOverlapsLineRange(
  hunk: UnifiedDiffHunk,
  lines: readonly [number, number],
): boolean {
  const [start, end] = lines;
  if (hunk.oldCount > 0) {
    const oldEnd = hunk.oldStart + hunk.oldCount - 1;
    return hunk.oldStart <= end && oldEnd >= start;
  }
  // 순수 삽입(`oldCount === 0`): `oldStart` 줄 바로 뒤에 새 줄이 삽입됨.
  return hunk.newCount > 0 && hunk.oldStart >= start && hunk.oldStart < end;
}

/**
 * `start` 이전 줄들의 삽입·삭제로 인해 `start` 줄 번호 자체가 이동했는지 순변화량을 계산한다.
 */
function lineDeltaBeforeStart(hunks: readonly UnifiedDiffHunk[], start: number): number {
  let delta = 0;
  for (const hunk of hunks) {
    if (hunk.oldCount > 0) {
      const oldEnd = hunk.oldStart + hunk.oldCount - 1;
      if (oldEnd < start) {
        delta += hunk.newCount - hunk.oldCount;
      }
    } else if (hunk.oldStart < start) {
      delta += hunk.newCount;
    }
  }
  return delta;
}

function safeSliceText(text: string, lines: readonly [number, number]): string | null {
  const [start, end] = lines;
  const all = splitTextLines(text);
  if (start < 1 || end < start || end > all.length) {
    return null;
  }
  return all.slice(start - 1, end).join('\n');
}

function fileContainsSpecId(text: string, specId: string): boolean {
  const escaped = escapeRegExp(specId);
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
  return pattern.test(text);
}

interface SpecLineMatch {
  readonly lineNumber: number;
  readonly text: string;
}

function findSpecLines(text: string, specId: string): readonly SpecLineMatch[] {
  const escaped = escapeRegExp(specId);
  const pattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
  const all = splitTextLines(text);
  const matches: SpecLineMatch[] = [];
  for (let i = 0; i < all.length; i++) {
    if (pattern.test(all[i])) {
      matches.push({ lineNumber: i + 1, text: all[i] });
    }
  }
  return matches;
}

/**
 * 문서 원문에서 특정 `specId`의 판본 번호(`specRevision`)를 추출한다.
 * - Markdown 명세 표: `| \`UL-INC-001\` | 2 | ... |`
 * - OpenFastTrace 형식: `UL-INC-001~2`
 * - 동일 줄 태그: `UL-INC-001 (rev 2)`, `UL-INC-001 [specRevision: 2]`, `UL-INC-001 판본 2`
 * - 인접 키-값 블록(최대 3줄 이내): `specId: UL-INC-001` 다음의 `specRevision: 2`
 */
function extractSpecRevisionFromText(text: string, specId: string): number | null {
  const escaped = escapeRegExp(specId);
  const all = splitTextLines(text);
  const tableRowPattern = new RegExp(
    `^\\s*\\|\\s*\`?${escaped}\`?\\s*\\|\\s*(?:판본\\s*|rev\\.?\\s*|v)?(\\d+)\\s*\\|`,
    'i',
  );
  const oftPattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}~(\\d+)(?!\\d)`);
  const inlineRevPattern = new RegExp(
    `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])[^\\n]*?(?:specRevision|revision|rev\\.?|판본)\\s*[:=\\s]\\s*(\\d+)`,
    'i',
  );
  const inlineVersionParenPattern = new RegExp(
    `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])\\s*\\(\\s*v(\\d+)\\s*\\)`,
    'i',
  );
  const specIdLinePattern = new RegExp(`(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`);
  const nearbyRevLinePattern = /^\s*(?:-\s*)?(?:["']?specRevision["']?|["']?revision["']?)\s*[:=]\s*(\d+)/i;
  const blockBoundaryPattern = /^\s*(?:#|\||(?:-\s*)?["']?specId["']?\s*[:=])/i;

  for (let i = 0; i < all.length; i++) {
    const line = all[i];
    const tableMatch = tableRowPattern.exec(line);
    if (tableMatch) return Number.parseInt(tableMatch[1], 10);

    const oftMatch = oftPattern.exec(line);
    if (oftMatch) return Number.parseInt(oftMatch[1], 10);

    const inlineMatch = inlineRevPattern.exec(line) ?? inlineVersionParenPattern.exec(line);
    if (inlineMatch) return Number.parseInt(inlineMatch[1], 10);

    if (specIdLinePattern.test(line)) {
      const limit = Math.min(all.length, i + 4);
      for (let j = i + 1; j < limit; j++) {
        if (blockBoundaryPattern.test(all[j])) break;
        const nearbyMatch = nearbyRevLinePattern.exec(all[j]);
        if (nearbyMatch) return Number.parseInt(nearbyMatch[1], 10);
      }
    }
  }
  return null;
}

function extractSymbolIdentifier(symbol: string): string {
  const trimmed = symbol.trim();
  const spaceParts = trimmed.split(/\s+/);
  // SCIP 심볼 문자열(`<scheme> <manager> <pkg> <version> <descriptor>`)에서 말단 식별자를 추출한다.
  const descriptor = spaceParts.length >= 4 ? spaceParts[spaceParts.length - 1] : trimmed;
  const cleaned = descriptor.replace(/[().#:`]+$/g, '');
  const segments = cleaned.split(/[/.#:`]+/).filter(seg => seg.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : trimmed;
}

function textContainsSymbol(text: string, symbol: string): boolean {
  const identifier = extractSymbolIdentifier(symbol);
  if (!identifier) return false;
  const escaped = escapeRegExp(identifier);
  const pattern = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
  return pattern.test(text);
}

/**
 * 미변경 정적 `code`·`doc` 레코드를 `headCommit` 기준으로 재발행한다 (`UL-INC-003`, copy-on-verify).
 * - 이전 커밋의 `from` 참조는 제거해 커밋 간 교차 참조를 차단한다.
 * - `id`는 `commit: headCommit`으로 갱신된 본문에 대해 `recordId()`로 새로 계산한다.
 */
export function remintStaticRecord<T extends StaticRecord>(record: T, headCommit: string): T {
  if (!isValidCommitHash(headCommit)) {
    throw new SchemaError(
      `headCommit must be a full lowercase hex commit hash (40 or 64 chars): ${String(headCommit)}`,
      { path: 'headCommit' },
    );
  }
  if (!isStaticRecord(record)) {
    throw new SchemaError(
      `Only static 'code' or 'doc' records can be re-minted for carryover (UL-INC-005); got '${String((record as AnyRecord).kind)}'`,
      { path: 'record.kind' },
    );
  }
  const clonedAt = structuredClone(record.at);
  const body = {
    ...(record.schemaVersion !== undefined ? { schemaVersion: record.schemaVersion } : {}),
    kind: record.kind,
    commit: headCommit,
    limits: [...record.limits],
    at: clonedAt,
  };
  const newId = recordId(body);
  return {
    id: newId,
    ...body,
  } as unknown as T;
}

async function normalizeCommitHash(store: LensStore, commit: string, fieldPath: string): Promise<string> {
  if (typeof commit !== 'string' || commit.trim().length === 0) {
    throw new SchemaError(`${fieldPath} must be a non-empty git commit specifier`, {
      path: fieldPath,
    });
  }
  const trimmed = commit.trim();
  if (isValidCommitHash(trimmed)) {
    return trimmed;
  }
  return store.resolveCommit(trimmed);
}

function findMatchingHeadStaticRecord(
  baseRecord: StaticRecord,
  headRecords: readonly AnyRecord[],
  headRecordsById: ReadonlyMap<string, AnyRecord>,
  headCommit: string,
): StaticRecord | null {
  const reminted = remintStaticRecord(baseRecord, headCommit);
  const byRemintedId = headRecordsById.get(reminted.id);
  if (byRemintedId && byRemintedId.kind === baseRecord.kind) {
    return byRemintedId as StaticRecord;
  }
  const baseAtCanonical = canonicalJson(baseRecord.at);
  for (const candidate of headRecords) {
    if (candidate.kind !== baseRecord.kind) continue;
    if (canonicalJson(candidate.at) === baseAtCanonical) {
      return candidate as StaticRecord;
    }
  }
  return null;
}

function findHeadDocsBySpecId(
  headRecords: readonly AnyRecord[],
  specId: string,
  preferredPath?: string,
): readonly DocRecord[] {
  const matches = headRecords.filter(
    (rec): rec is DocRecord => rec.kind === 'doc' && rec.at.specId === specId,
  );
  if (preferredPath !== undefined) {
    const samePath = matches.filter(rec => isRepoDocAt(rec.at) && rec.at.path === preferredPath);
    if (samePath.length > 0) return samePath;
  }
  return matches;
}

function headRecordMatchesLinkKind(kind: LinkKind, record: AnyRecord): boolean {
  switch (kind) {
    case 'specification':
      return record.kind === 'doc';
    case 'implementation':
    case 'check':
      return record.kind === 'code';
    case 'observation':
      return record.kind === 'observation' || record.kind === 'run';
    case 'verification':
      return record.kind === 'verdict' || record.kind === 'proof';
  }
}

function findMatchingHeadLinkForStatic(
  baseLink: Link,
  headTargetId: string | undefined,
  headLinks: readonly Link[],
  headRecordsById: ReadonlyMap<string, AnyRecord>,
): Link | null {
  // 1. 동일 link.id가 이미 head 커밋의 유효한 동종 대상 레코드를 가리키는 경우(사용자가 head에서 갱신 완료)
  const byId = headLinks.find(hl => {
    if (hl.id !== baseLink.id || hl.behaviorId !== baseLink.behaviorId || hl.kind !== baseLink.kind) {
      return false;
    }
    const target = headRecordsById.get(hl.targetId);
    return target !== undefined && headRecordMatchesLinkKind(hl.kind, target);
  });
  if (byId) return byId;

  // 2. 동일 (behaviorId, kind, headTargetId)로 head에 이미 연결된 경우(대상 레코드가 head에 존재해야 함)
  if (headTargetId !== undefined && headRecordsById.has(headTargetId)) {
    const byTarget = headLinks.find(
      hl =>
        hl.behaviorId === baseLink.behaviorId &&
        hl.kind === baseLink.kind &&
        hl.targetId === headTargetId,
    );
    if (byTarget) return byTarget;
  }
  return null;
}

function findMatchingHeadLinkForDynamic(
  baseLink: Link,
  baseTarget: AnyRecord | undefined,
  headLinks: readonly Link[],
  headRecordsById: ReadonlyMap<string, AnyRecord>,
  staticIdMap: ReadonlyMap<string, string>,
  baseRecordsById: ReadonlyMap<string, AnyRecord>,
): Link | null {
  // 1. 동일 ID 연결이 이미 head 커밋의 유효 레코드를 가리키는 경우
  const sameId = headLinks.find(
    hl => hl.id === baseLink.id && hl.behaviorId === baseLink.behaviorId && hl.kind === baseLink.kind,
  );
  if (sameId && headRecordsById.has(sameId.targetId)) {
    return sameId;
  }
  if (!baseTarget) return null;

  // 2. verdict: 동일 (behaviorId, criterion, condition, platform) 판정이 head에서 이미 재실행·연결된 경우
  if (baseLink.kind === 'verification' && baseTarget.kind === 'verdict') {
    for (const hl of headLinks) {
      if (hl.behaviorId !== baseLink.behaviorId || hl.kind !== 'verification') continue;
      const headTarget = headRecordsById.get(hl.targetId);
      if (!headTarget || headTarget.kind !== 'verdict') continue;
      if (verdictsMatchSemantically(baseTarget, headTarget, staticIdMap, baseRecordsById, headRecordsById)) {
        return hl;
      }
    }
    return null;
  }

  // 3. proof: 동일 (behaviorId, theorem, path) 증명이 head에서 이미 재검증·연결된 경우
  if (baseLink.kind === 'verification' && baseTarget.kind === 'proof') {
    for (const hl of headLinks) {
      if (hl.behaviorId !== baseLink.behaviorId || hl.kind !== 'verification') continue;
      const headTarget = headRecordsById.get(hl.targetId);
      if (!headTarget || headTarget.kind !== 'proof') continue;
      if (
        headTarget.at.theorem === baseTarget.at.theorem &&
        headTarget.at.path === baseTarget.at.path
      ) {
        return hl;
      }
    }
    return null;
  }

  // 4. observation/run: 동일 시나리오·파일·위치 관찰이 head에서 이미 재실행·연결된 경우
  if (baseLink.kind === 'observation') {
    for (const hl of headLinks) {
      if (hl.behaviorId !== baseLink.behaviorId || hl.kind !== 'observation') continue;
      const headTarget = headRecordsById.get(hl.targetId);
      if (!headTarget || headTarget.kind !== baseTarget.kind) continue;
      if (baseTarget.kind === 'run' && headTarget.kind === 'run') {
        if (
          headTarget.at.scenario === baseTarget.at.scenario &&
          headTarget.at.environment.os === baseTarget.at.environment.os &&
          headTarget.at.environment.arch === baseTarget.at.environment.arch
        ) {
          return hl;
        }
      } else if (baseTarget.kind === 'observation' && headTarget.kind === 'observation') {
        const baseRun = baseRecordsById.get(baseTarget.from);
        const headRun = headRecordsById.get(headTarget.from);
        const sameScenario =
          baseRun?.kind === 'run' &&
          headRun?.kind === 'run' &&
          baseRun.at.scenario === headRun.at.scenario;
        if (sameScenario && canonicalJson(baseTarget.at) === canonicalJson(headTarget.at)) {
          return hl;
        }
      }
    }
  }

  return null;
}

function verdictsMatchSemantically(
  baseVerdict: VerificationRecord,
  headVerdict: VerificationRecord,
  staticIdMap: ReadonlyMap<string, string>,
  baseRecordsById: ReadonlyMap<string, AnyRecord>,
  headRecordsById: ReadonlyMap<string, AnyRecord>,
): boolean {
  if (baseVerdict.condition !== headVerdict.condition) return false;
  if (baseVerdict.platform !== headVerdict.platform) return false;
  if (baseVerdict.criterion.kind !== headVerdict.criterion.kind) return false;

  if (baseVerdict.criterion.kind === 'specification' && headVerdict.criterion.kind === 'specification') {
    const mappedSpec = staticIdMap.get(baseVerdict.criterion.specificationId);
    if (mappedSpec !== undefined && mappedSpec === headVerdict.criterion.specificationId) {
      return true;
    }
    if (baseVerdict.criterion.specificationId === headVerdict.criterion.specificationId) {
      return true;
    }
    const baseDoc = baseRecordsById.get(baseVerdict.criterion.specificationId);
    const headDoc = headRecordsById.get(headVerdict.criterion.specificationId);
    if (baseDoc?.kind === 'doc' && headDoc?.kind === 'doc') {
      if (baseDoc.at.specId !== undefined && baseDoc.at.specId === headDoc.at.specId) {
        return true;
      }
      if (isRepoDocAt(baseDoc.at) && isRepoDocAt(headDoc.at) && baseDoc.at.path === headDoc.at.path) {
        return true;
      }
    }
    return false;
  }

  if (
    (baseVerdict.criterion.kind === 'test' || baseVerdict.criterion.kind === 'parity') &&
    (headVerdict.criterion.kind === 'test' || headVerdict.criterion.kind === 'parity')
  ) {
    return baseVerdict.criterion.label === headVerdict.criterion.label;
  }

  return false;
}

/**
 * 미변경 정적 `code`·`doc` 레코드와 정적 연결(`specification`/`implementation`/`check`)의
 * copy-on-verify 승계 후보를 생성한다 (`UL-INC-003`, `UL-INC-005`).
 *
 * **안전선 (`UL-INC-005`):** `observation`, `run`, `build`, `verdict`, `proof`, `index` 레코드와
 * `observation`/`verification` 연결은 파일이 전혀 바뀌지 않았더라도 절대 승계 후보에 포함하지 않는다.
 */
export function buildCarryoverCandidates(input: BuildCarryoverInput): CarryoverCandidates {
  const { baseCommit, headCommit } = input;
  if (!isValidCommitHash(baseCommit)) {
    throw new SchemaError(`Invalid baseCommit hash: ${String(baseCommit)}`, { path: 'baseCommit' });
  }
  if (!isValidCommitHash(headCommit)) {
    throw new SchemaError(`Invalid headCommit hash: ${String(headCommit)}`, { path: 'headCommit' });
  }

  const baseRecordsById = new Map<string, AnyRecord>(input.baseRecords.map(r => [r.id, r]));
  const headRecordsById = new Map<string, AnyRecord>((input.headRecords ?? []).map(r => [r.id, r]));
  const headLinkIds = new Set<string>((input.headLinks ?? []).map(l => l.id));
  const headBehaviorIds = new Set<string>((input.headBehaviors ?? []).map(b => b.id));
  const baseBehaviorById = new Map<string, Behavior>((input.baseBehaviors ?? []).map(b => [b.id, b]));
  const recordStalenessById = new Map<string, RecordStalenessEntry>(
    input.recordStaleness.map(entry => [entry.recordId, entry]),
  );

  const idMap: Record<string, string> = {};
  const recordCandidates: CarryoverRecordCandidate[] = [];
  const mintedRecordsById = new Map<string, StaticRecord>();

  // 1. 정적 `code`/`doc` 레코드만 copy-on-verify 후보로 재발행 (`UL-INC-003`, `UL-INC-005`)
  for (const entry of input.recordStaleness) {
    const baseRecord = baseRecordsById.get(entry.recordId);
    if (!baseRecord || !isStaticRecord(baseRecord)) {
      continue;
    }
    if (entry.requiresReexecution) {
      continue;
    }
    if (entry.state === 'current' && entry.headRecordId !== undefined) {
      idMap[baseRecord.id] = entry.headRecordId;
      const headRec = headRecordsById.get(entry.headRecordId);
      if (headRec && isStaticRecord(headRec)) {
        recordCandidates.push({
          baseRecordId: baseRecord.id,
          headRecordId: headRec.id,
          kind: headRec.kind,
          record: headRec,
          alreadyPresentOnHead: true,
        });
      }
      continue;
    }
    if (entry.state !== 'reusable') {
      continue;
    }

    const reminted = remintStaticRecord(baseRecord, headCommit);
    idMap[baseRecord.id] = reminted.id;
    const alreadyOnHead = headRecordsById.has(reminted.id);
    if (!alreadyOnHead && !mintedRecordsById.has(reminted.id)) {
      mintedRecordsById.set(reminted.id, reminted);
    }
    recordCandidates.push({
      baseRecordId: baseRecord.id,
      headRecordId: reminted.id,
      kind: reminted.kind,
      record: reminted,
      alreadyPresentOnHead: alreadyOnHead,
    });
  }

  // 2. 정적 연결(`specification`/`implementation`/`check`)만 갱신된 head 레코드 ID로 승계 후보 생성
  const linkStalenessById = new Map<string, LinkStalenessDetail>(
    input.linkStaleness.map(entry => [entry.linkId, entry]),
  );
  const linkCandidates: CarryoverLinkCandidate[] = [];
  const emittedLinkIds = new Set<string>(headLinkIds);
  const excludedLinkIds: string[] = [];

  for (const baseLink of input.baseLinks) {
    const detail = linkStalenessById.get(baseLink.id);
    // UL-INC-005 안전선: 실행/검증 연결은 어떤 경우에도 승계하지 않는다.
    if (!isStaticLinkKind(baseLink.kind)) {
      if (detail?.state !== 'current') {
        excludedLinkIds.push(baseLink.id);
      }
      continue;
    }
    if (!detail || detail.state !== 'reusable' || detail.requiresReexecution) {
      if (detail?.state !== 'current') {
        excludedLinkIds.push(baseLink.id);
      }
      continue;
    }

    const mappedTargetId = idMap[baseLink.targetId];
    if (mappedTargetId === undefined) {
      excludedLinkIds.push(baseLink.id);
      continue;
    }

    // 모든 evidenceIds도 정적 레코드로 안전하게 매핑되어야 한다.
    const mappedEvidenceIds: string[] = [];
    let allEvidenceStaticAndMapped = baseLink.evidenceIds.length > 0;
    for (const evId of baseLink.evidenceIds) {
      const evRec = baseRecordsById.get(evId);
      const evStale = recordStalenessById.get(evId);
      const mappedEvId = idMap[evId];
      if (!evRec || !isStaticRecord(evRec) || evStale?.requiresReexecution || mappedEvId === undefined) {
        allEvidenceStaticAndMapped = false;
        break;
      }
      mappedEvidenceIds.push(mappedEvId);
    }
    if (!allEvidenceStaticAndMapped) {
      excludedLinkIds.push(baseLink.id);
      continue;
    }

    const wasDefaultId =
      baseLink.id === defaultLinkId(baseLink.behaviorId, baseLink.kind, baseLink.targetId);
    let nextLinkId = wasDefaultId
      ? defaultLinkId(baseLink.behaviorId, baseLink.kind, mappedTargetId)
      : baseLink.id;
    if (emittedLinkIds.has(nextLinkId)) {
      const fallback = defaultLinkId(baseLink.behaviorId, baseLink.kind, mappedTargetId);
      if (emittedLinkIds.has(fallback)) {
        excludedLinkIds.push(baseLink.id);
        continue;
      }
      nextLinkId = fallback;
    }
    emittedLinkIds.add(nextLinkId);

    const carriedLink: Link = {
      id: nextLinkId,
      behaviorId: baseLink.behaviorId,
      kind: baseLink.kind,
      targetId: mappedTargetId,
      confidence: baseLink.confidence,
      evidenceIds: mappedEvidenceIds,
      reason: baseLink.reason,
    };

    linkCandidates.push({
      baseLinkId: baseLink.id,
      link: carriedLink,
    });
  }

  // 3. 승계 연결이 참조하지만 headCommit에 아직 등록되지 않은 Behavior 목록 정리
  const referencedBehaviorIds = new Set(linkCandidates.map(item => item.link.behaviorId));
  const missingBehaviors: Behavior[] = [];
  for (const behaviorId of Array.from(referencedBehaviorIds).sort()) {
    if (headBehaviorIds.has(behaviorId)) continue;
    const baseBehavior = baseBehaviorById.get(behaviorId);
    if (!baseBehavior) continue;
    if (baseBehavior.origin?.recordId !== undefined) {
      const remappedOriginRecord = idMap[baseBehavior.origin.recordId];
      missingBehaviors.push({
        ...baseBehavior,
        origin: {
          kind: baseBehavior.origin.kind,
          ...(remappedOriginRecord !== undefined ? { recordId: remappedOriginRecord } : {}),
          ...(baseBehavior.origin.note !== undefined ? { note: baseBehavior.origin.note } : {}),
        },
      });
    } else {
      missingBehaviors.push({ ...baseBehavior });
    }
  }

  const records = Array.from(mintedRecordsById.values()).sort((a, b) => a.id.localeCompare(b.id));
  const links = linkCandidates.map(c => c.link);

  return {
    baseCommit,
    headCommit,
    records,
    recordCandidates,
    links,
    linkCandidates,
    missingBehaviors,
    idMap,
    excludedLinkIds,
  };
}

/**
 * `baseCommit`의 레코드와 연결을 `headCommit`과 대조해 노후화 4상태(`current`/`reusable`/`outdated`/`orphaned`)와
 * 정적 승계 후보(copy-on-verify)를 계산한다 (`UL-INC-001`, `UL-INC-002`, `UL-INC-003`, `UL-INC-005`).
 *
 * - `@unfold-lens/store`를 읽기 전용으로만 사용하며 `baseCommit` 데이터를 절대 수정하지 않는다 (`UL-INC-002`).
 * - 실행 관찰(`observation`, `run`, `build`)과 검증 판정(`verdict`, `proof`)은 파일이 미변경이어도
 *   절대 `reusable`로 분류하거나 자동 `confirmed` 승계하지 않는다 (`UL-INC-005`).
 */
export async function analyzeCommitStaleness(
  store: LensStore,
  baseCommitInput: string,
  headCommitInput: string,
): Promise<CommitStalenessResult> {
  const baseCommit = await normalizeCommitHash(store, baseCommitInput, 'baseCommit');
  const headCommit = await normalizeCommitHash(store, headCommitInput, 'headCommit');

  const [fileChanges, baseRecordSet, headRecordSet, baseReviews, headReviews] = await Promise.all([
    store.gitDiffNameStatus(baseCommit, headCommit),
    store.loadCommitRecords(baseCommit),
    store.loadCommitRecords(headCommit),
    store.loadReviews(baseCommit),
    store.loadReviews(headCommit),
  ]);

  // base 경로 기준 변경 인덱스 구성
  const changeByBasePath = new Map<string, GitDiffNameStatusEntry>();
  for (const entry of fileChanges) {
    if (entry.status === 'R') {
      if (entry.previousPath !== undefined) {
        changeByBasePath.set(entry.previousPath, entry);
      }
    } else if (entry.status !== 'A' && entry.status !== 'C') {
      changeByBasePath.set(entry.path, entry);
    }
  }

  // 반복 I/O 방지를 위한 커밋별 파일/blob/diff 캐시
  const blobCache = new Map<string, Promise<string | null>>();
  const fileCache = new Map<string, Promise<CommitFileContent | null>>();
  const hunksCache = new Map<string, Promise<readonly UnifiedDiffHunk[]>>();

  const getBlobHash = (commit: string, posixPath: string): Promise<string | null> => {
    const key = `${commit}:${posixPath}`;
    let pending = blobCache.get(key);
    if (!pending) {
      pending = store.gitBlobHash(commit, posixPath);
      blobCache.set(key, pending);
    }
    return pending;
  };

  const getCommitFile = (commit: string, posixPath: string): Promise<CommitFileContent | null> => {
    const key = `${commit}:${posixPath}`;
    let pending = fileCache.get(key);
    if (!pending) {
      pending = store.readCommitFile(commit, posixPath).catch(() => null);
      fileCache.set(key, pending);
    }
    return pending;
  };

  const getDiffHunks = (posixPath: string): Promise<readonly UnifiedDiffHunk[]> => {
    let pending = hunksCache.get(posixPath);
    if (!pending) {
      pending = store
        .gitDiffUnified(baseCommit, headCommit, posixPath, { contextLines: 0 })
        .then(parseUnifiedDiffHunks);
      hunksCache.set(posixPath, pending);
    }
    return pending;
  };

  const evaluateCodeRecord = async (
    record: CodeRecord,
  ): Promise<{ readonly entry: RecordStalenessEntry; readonly headMatchId?: string }> => {
    const posixPath = record.at.path;
    const headMatch = findMatchingHeadStaticRecord(
      record,
      headRecordSet.records,
      headRecordSet.byId,
      headCommit,
    );
    const headMatchId = headMatch?.id;

    const finalizeUnchanged = (reusableReason: string): { readonly entry: RecordStalenessEntry; readonly headMatchId?: string } => {
      if (headMatch !== null) {
        return {
          entry: {
            recordId: record.id,
            kind: 'code',
            state: 'current',
            reason: `코드 레코드('${posixPath}')가 head 커밋에 이미 수집되어 있습니다.`,
            path: posixPath,
            headRecordId: headMatch.id,
            requiresReexecution: false,
          },
          headMatchId: headMatch.id,
        };
      }
      const reminted = remintStaticRecord(record, headCommit);
      return {
        entry: {
          recordId: record.id,
          kind: 'code',
          state: 'reusable',
          reason: reusableReason,
          path: posixPath,
          headRecordId: reminted.id,
          requiresReexecution: false,
        },
      };
    };

    const [baseBlob, headBlob] = await Promise.all([
      getBlobHash(baseCommit, posixPath),
      getBlobHash(headCommit, posixPath),
    ]);

    if (headBlob === null) {
      const change = changeByBasePath.get(posixPath);
      if (change?.status === 'R') {
        return {
          entry: {
            recordId: record.id,
            kind: 'code',
            state: 'outdated',
            reason: `코드 파일 '${posixPath}'이(가) '${change.path}'(으)로 이름 변경되어 재검토가 필요합니다.`,
            path: posixPath,
            headPath: change.path,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
      return {
        entry: {
          recordId: record.id,
          kind: 'code',
          state: 'orphaned',
          reason: `코드 파일 '${posixPath}'이(가) head 커밋에서 삭제되었습니다.`,
          path: posixPath,
          requiresReexecution: false,
        },
        ...(headMatchId !== undefined ? { headMatchId } : {}),
      };
    }

    if (baseBlob !== null && baseBlob === headBlob) {
      return finalizeUnchanged(
        `코드 파일 '${posixPath}'의 git blob 해시가 동일해 승계(copy-on-verify) 가능합니다.`,
      );
    }

    // 파일이 수정됨: 줄 범위·심볼·diff 겹침 검사
    const [baseContent, headContent, hunks] = await Promise.all([
      getCommitFile(baseCommit, posixPath),
      getCommitFile(headCommit, posixPath),
      getDiffHunks(posixPath),
    ]);

    if (!headContent || headContent.encoding === 'binary' || !baseContent || baseContent.encoding === 'binary') {
      return {
        entry: {
          recordId: record.id,
          kind: 'code',
          state: 'outdated',
          reason: `코드 파일 '${posixPath}'이(가) 수정되어 재검토가 필요합니다.`,
          path: posixPath,
          requiresReexecution: false,
        },
        ...(headMatchId !== undefined ? { headMatchId } : {}),
      };
    }

    if (record.at.lines !== undefined) {
      const [start, end] = record.at.lines;
      if (end > headContent.lineCount) {
        return {
          entry: {
            recordId: record.id,
            kind: 'code',
            state: 'orphaned',
            reason: `코드 파일 '${posixPath}'의 줄 범위 [${start}, ${end}]가 head 커밋 줄 수(${headContent.lineCount})를 벗어났습니다.`,
            path: posixPath,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }

      const overlaps = hunks.some(h => hunkOverlapsLineRange(h, record.at.lines!));
      const shifted = lineDeltaBeforeStart(hunks, start) !== 0;
      const baseSlice = safeSliceText(baseContent.text, record.at.lines);
      const headSlice = safeSliceText(headContent.text, record.at.lines);
      const sliceChanged = baseSlice === null || headSlice === null || baseSlice !== headSlice;

      if (overlaps || shifted || sliceChanged) {
        const symbolMissing =
          record.at.symbol !== undefined &&
          textContainsSymbol(baseContent.text, record.at.symbol) &&
          !textContainsSymbol(headSlice ?? '', record.at.symbol);
        const detailReason = symbolMissing
          ? `코드 파일 '${posixPath}'의 줄 범위 [${start}, ${end}]와 심볼 '${record.at.symbol}'이(가) 변경되었습니다.`
          : `코드 파일 '${posixPath}'의 줄 범위 [${start}, ${end}]가 수정되었습니다.`;
        return {
          entry: {
            recordId: record.id,
            kind: 'code',
            state: 'outdated',
            reason: detailReason,
            path: posixPath,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }

      if (record.at.symbol !== undefined) {
        const headSameRangeSymbols = headRecordSet.records.filter(
          (r): r is CodeRecord =>
            r.kind === 'code' &&
            r.at.path === posixPath &&
            r.at.lines !== undefined &&
            r.at.lines[0] === start &&
            r.at.lines[1] === end &&
            r.at.symbol !== undefined,
        );
        if (
          headSameRangeSymbols.length > 0 &&
          !headSameRangeSymbols.some(r => r.at.symbol === record.at.symbol)
        ) {
          return {
            entry: {
              recordId: record.id,
              kind: 'code',
              state: 'outdated',
              reason: `코드 파일 '${posixPath}'의 줄 범위 [${start}, ${end}]에서 심볼 '${record.at.symbol}'이(가) 변경되었습니다.`,
              path: posixPath,
              requiresReexecution: false,
            },
            ...(headMatchId !== undefined ? { headMatchId } : {}),
          };
        }
      }

      return finalizeUnchanged(
        `코드 파일 '${posixPath}'은(는) 다른 구간만 수정되었고 줄 범위 [${start}, ${end}]는 동일합니다.`,
      );
    }

    if (record.at.symbol !== undefined) {
      const symbolPresentInBase = textContainsSymbol(baseContent.text, record.at.symbol);
      const symbolPresentInHead = textContainsSymbol(headContent.text, record.at.symbol);
      if (symbolPresentInBase && !symbolPresentInHead) {
        return {
          entry: {
            recordId: record.id,
            kind: 'code',
            state: 'outdated',
            reason: `코드 파일 '${posixPath}'에서 심볼 '${record.at.symbol}'이(가) 변경되었거나 제거되었습니다.`,
            path: posixPath,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
      return {
        entry: {
          recordId: record.id,
          kind: 'code',
          state: 'outdated',
          reason: `코드 파일 '${posixPath}'이(가) 수정되어 심볼 '${record.at.symbol}'의 재검토가 필요합니다.`,
          path: posixPath,
          requiresReexecution: false,
        },
        ...(headMatchId !== undefined ? { headMatchId } : {}),
      };
    }

    return {
      entry: {
        recordId: record.id,
        kind: 'code',
        state: 'outdated',
        reason: `코드 파일 '${posixPath}'이(가) 수정되었습니다.`,
        path: posixPath,
        requiresReexecution: false,
      },
      ...(headMatchId !== undefined ? { headMatchId } : {}),
    };
  };

  const evaluateDocRecord = async (
    record: DocRecord,
  ): Promise<{ readonly entry: RecordStalenessEntry; readonly headMatchId?: string }> => {
    const specId = record.at.specId;
    const baseSpecRev = record.at.specRevision;
    const headMatch = findMatchingHeadStaticRecord(
      record,
      headRecordSet.records,
      headRecordSet.byId,
      headCommit,
    );
    const headMatchId = headMatch?.id;

    // 1. 외부 문서(`ExternalDocAt`)
    if (!isRepoDocAt(record.at)) {
      if (specId !== undefined && baseSpecRev !== undefined) {
        const headDocs = findHeadDocsBySpecId(headRecordSet.records, specId);
        const bumped = headDocs.find(
          d => d.at.specRevision !== undefined && d.at.specRevision !== baseSpecRev,
        );
        if (bumped) {
          return {
            entry: {
              recordId: record.id,
              kind: 'doc',
              state: 'outdated',
              reason: `외부 명세 조항 '${specId}'의 판본(specRevision)이 ${baseSpecRev}에서 ${bumped.at.specRevision}(으)로 변경되었습니다.`,
              specId,
              baseSpecRevision: baseSpecRev,
              headSpecRevision: bumped.at.specRevision,
              requiresReexecution: false,
            },
            ...(headMatchId !== undefined ? { headMatchId } : {}),
          };
        }
      }

      if (headMatch !== null) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'current',
            reason: `외부 명세 문서('${record.at.url}')가 head 커밋에 이미 수집되어 있습니다.`,
            ...(specId !== undefined ? { specId } : {}),
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            headRecordId: headMatch.id,
            requiresReexecution: false,
          },
          headMatchId: headMatch.id,
        };
      }

      const reminted = remintStaticRecord(record, headCommit);
      return {
        entry: {
          recordId: record.id,
          kind: 'doc',
          state: 'reusable',
          reason: `외부 명세 문서('${record.at.url}', 버전 ${record.at.version})는 저장소 변경의 영향을 받지 않아 승계 가능합니다.`,
          ...(specId !== undefined ? { specId } : {}),
          ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
          headRecordId: reminted.id,
          requiresReexecution: false,
        },
      };
    }

    // 2. 저장소 내부 문서(`RepoDocAt`)
    const posixPath = record.at.path;

    const finalizeUnchangedDoc = (
      reusableReason: string,
    ): { readonly entry: RecordStalenessEntry; readonly headMatchId?: string } => {
      if (headMatch !== null) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'current',
            reason: `명세 문서 레코드('${posixPath}')가 head 커밋에 이미 수집되어 있습니다.`,
            path: posixPath,
            ...(specId !== undefined ? { specId } : {}),
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            headRecordId: headMatch.id,
            requiresReexecution: false,
          },
          headMatchId: headMatch.id,
        };
      }
      const reminted = remintStaticRecord(record, headCommit);
      return {
        entry: {
          recordId: record.id,
          kind: 'doc',
          state: 'reusable',
          reason: reusableReason,
          path: posixPath,
          ...(specId !== undefined ? { specId } : {}),
          ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
          headRecordId: reminted.id,
          requiresReexecution: false,
        },
      };
    };

    // headRecords에 동일 specId의 상향/변경된 specRevision이 이미 존재하는지 선확인
    if (specId !== undefined && baseSpecRev !== undefined) {
      const headDocs = findHeadDocsBySpecId(headRecordSet.records, specId, posixPath);
      const bumped = headDocs.find(
        d => d.at.specRevision !== undefined && d.at.specRevision !== baseSpecRev,
      );
      if (bumped) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'outdated',
            reason: `명세 조항 '${specId}'의 판본(specRevision)이 ${baseSpecRev}에서 ${bumped.at.specRevision}(으)로 변경되었습니다.`,
            path: posixPath,
            specId,
            baseSpecRevision: baseSpecRev,
            headSpecRevision: bumped.at.specRevision,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
    }

    const [baseBlob, headBlob] = await Promise.all([
      getBlobHash(baseCommit, posixPath),
      getBlobHash(headCommit, posixPath),
    ]);

    if (headBlob === null) {
      const change = changeByBasePath.get(posixPath);
      if (change?.status === 'R') {
        if (specId !== undefined) {
          const renamedHead = await getCommitFile(headCommit, change.path);
          if (renamedHead?.encoding === 'utf8' && !fileContainsSpecId(renamedHead.text, specId)) {
            return {
              entry: {
                recordId: record.id,
                kind: 'doc',
                state: 'orphaned',
                reason: `명세 조항 '${specId}'이(가) 이름 변경된 문서 '${change.path}'에서 삭제되었습니다.`,
                path: posixPath,
                headPath: change.path,
                specId,
                ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
                requiresReexecution: false,
              },
              ...(headMatchId !== undefined ? { headMatchId } : {}),
            };
          }
        }
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'outdated',
            reason: `명세 문서 '${posixPath}'이(가) '${change.path}'(으)로 이름 변경되어 재검토가 필요합니다.`,
            path: posixPath,
            headPath: change.path,
            ...(specId !== undefined ? { specId } : {}),
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
      return {
        entry: {
          recordId: record.id,
          kind: 'doc',
          state: 'orphaned',
          reason: `명세 문서 '${posixPath}'이(가) head 커밋에서 삭제되었습니다.`,
          path: posixPath,
          ...(specId !== undefined ? { specId } : {}),
          ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
          requiresReexecution: false,
        },
        ...(headMatchId !== undefined ? { headMatchId } : {}),
      };
    }

    if (baseBlob !== null && baseBlob === headBlob) {
      return finalizeUnchangedDoc(
        `명세 문서 '${posixPath}'의 git blob 해시가 동일해 승계(copy-on-verify) 가능합니다.`,
      );
    }

    // 문서 파일이 수정됨: specId / specRevision / 줄 범위 대조
    const [baseContent, headContent, hunks] = await Promise.all([
      getCommitFile(baseCommit, posixPath),
      getCommitFile(headCommit, posixPath),
      getDiffHunks(posixPath),
    ]);

    if (!headContent || headContent.encoding === 'binary' || !baseContent || baseContent.encoding === 'binary') {
      return {
        entry: {
          recordId: record.id,
          kind: 'doc',
          state: 'outdated',
          reason: `명세 문서 '${posixPath}'이(가) 수정되었습니다.`,
          path: posixPath,
          ...(specId !== undefined ? { specId } : {}),
          ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
          requiresReexecution: false,
        },
        ...(headMatchId !== undefined ? { headMatchId } : {}),
      };
    }

    // specId 존재 및 specRevision 변화 대조
    if (specId !== undefined) {
      const baseHasSpec = fileContainsSpecId(baseContent.text, specId);
      const headHasSpec = fileContainsSpecId(headContent.text, specId);
      if (baseHasSpec && !headHasSpec) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'orphaned',
            reason: `명세 조항 '${specId}'이(가) '${posixPath}'에서 삭제되었습니다.`,
            path: posixPath,
            specId,
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }

      const detectedHeadRev = extractSpecRevisionFromText(headContent.text, specId);
      const detectedBaseRev = baseSpecRev ?? extractSpecRevisionFromText(baseContent.text, specId);
      if (
        detectedBaseRev !== null &&
        detectedBaseRev !== undefined &&
        detectedHeadRev !== null &&
        detectedHeadRev !== detectedBaseRev
      ) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'outdated',
            reason: `명세 조항 '${specId}'의 판본(specRevision)이 ${detectedBaseRev}에서 ${detectedHeadRev}(으)로 변경되었습니다.`,
            path: posixPath,
            specId,
            baseSpecRevision: detectedBaseRev,
            headSpecRevision: detectedHeadRev,
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
    }

    // 줄 범위 대조
    if (record.at.lines !== undefined) {
      const docLines = record.at.lines;
      const [start, end] = docLines;
      if (end > headContent.lineCount) {
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'orphaned',
            reason: `명세 문서 '${posixPath}'의 줄 범위 [${start}, ${end}]가 head 커밋 줄 수(${headContent.lineCount})를 벗어났습니다.`,
            path: posixPath,
            ...(specId !== undefined ? { specId } : {}),
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }

      const overlaps = hunks.some(h => hunkOverlapsLineRange(h, docLines));
      const shifted = lineDeltaBeforeStart(hunks, start) !== 0;
      const baseSlice = safeSliceText(baseContent.text, docLines);
      const headSlice = safeSliceText(headContent.text, docLines);
      const sliceChanged = baseSlice === null || headSlice === null || baseSlice !== headSlice;

      if (overlaps || shifted || sliceChanged) {
        const label =
          specId !== undefined
            ? `명세 조항 '${specId}'(${posixPath} [${start}, ${end}])`
            : `명세 문서 '${posixPath}'의 줄 범위 [${start}, ${end}]`;
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'outdated',
            reason: `${label}가 수정되었습니다.`,
            path: posixPath,
            ...(specId !== undefined ? { specId } : {}),
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }

      return finalizeUnchangedDoc(
        specId !== undefined
          ? `명세 조항 '${specId}'(${posixPath} [${start}, ${end}])의 판본과 원문 줄 범위가 동일해 승계 가능합니다.`
          : `명세 문서 '${posixPath}'의 줄 범위 [${start}, ${end}]가 변경되지 않아 승계 가능합니다.`,
      );
    }

    // 줄 범위 없이 specId만 지정된 경우: 해당 specId가 등장한 줄들이 변경됐는지 검사
    if (specId !== undefined) {
      const baseSpecLines = findSpecLines(baseContent.text, specId);
      const headSpecLines = findSpecLines(headContent.text, specId);
      if (baseSpecLines.length > 0 && headSpecLines.length > 0) {
        const anyOverlapped = baseSpecLines.some(m =>
          hunks.some(h => hunkOverlapsLineRange(h, [m.lineNumber, m.lineNumber])),
        );
        const sameTexts =
          baseSpecLines.length === headSpecLines.length &&
          baseSpecLines.every((m, idx) => m.text === headSpecLines[idx]?.text);
        if (!anyOverlapped && sameTexts) {
          return finalizeUnchangedDoc(
            `명세 조항 '${specId}'(${posixPath})의 판본과 조항 원문이 동일해 승계 가능합니다.`,
          );
        }
        return {
          entry: {
            recordId: record.id,
            kind: 'doc',
            state: 'outdated',
            reason: `명세 조항 '${specId}'(${posixPath})의 본문이 수정되었습니다.`,
            path: posixPath,
            specId,
            ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
            requiresReexecution: false,
          },
          ...(headMatchId !== undefined ? { headMatchId } : {}),
        };
      }
    }

    return {
      entry: {
        recordId: record.id,
        kind: 'doc',
        state: 'outdated',
        reason: `명세 문서 '${posixPath}'이(가) 수정되었습니다.`,
        path: posixPath,
        ...(specId !== undefined ? { specId } : {}),
        ...(baseSpecRev !== undefined ? { baseSpecRevision: baseSpecRev } : {}),
        requiresReexecution: false,
      },
      ...(headMatchId !== undefined ? { headMatchId } : {}),
    };
  };

  // 1단계: 정적 레코드(`code`, `doc`) 먼저 평가
  const recordStalenessMap = new Map<string, RecordStalenessEntry>();
  const staticIdMap = new Map<string, string>();
  const staticHeadMatchMap = new Map<string, string>();

  for (const record of baseRecordSet.records) {
    if (record.kind === 'code') {
      const { entry, headMatchId } = await evaluateCodeRecord(record);
      recordStalenessMap.set(record.id, entry);
      if (headMatchId !== undefined) {
        staticHeadMatchMap.set(record.id, headMatchId);
      }
      if ((entry.state === 'current' || entry.state === 'reusable') && entry.headRecordId !== undefined) {
        staticIdMap.set(record.id, entry.headRecordId);
      }
    } else if (record.kind === 'doc') {
      const { entry, headMatchId } = await evaluateDocRecord(record);
      recordStalenessMap.set(record.id, entry);
      if (headMatchId !== undefined) {
        staticHeadMatchMap.set(record.id, headMatchId);
      }
      if ((entry.state === 'current' || entry.state === 'reusable') && entry.headRecordId !== undefined) {
        staticIdMap.set(record.id, entry.headRecordId);
      }
    }
  }

  // 2단계: 비정적 레코드(`index`, `build`, `run`, `observation`, `proof`, `verdict`) 평가 (`UL-INC-005`)
  const evaluateNonStaticRecord = async (record: AnyRecord): Promise<RecordStalenessEntry> => {
    if (baseCommit === headCommit && headRecordSet.byId.has(record.id)) {
      return {
        recordId: record.id,
        kind: record.kind,
        state: 'current',
        reason: `${recordKindLabelKo(record.kind)} 레코드가 동일 커밋에 존재합니다.`,
        headRecordId: record.id,
        requiresReexecution: false,
      };
    }

    // proof 레코드: 원본 파일이 삭제된 경우 orphaned, 그 외에는 UL-INC-005 비승계(outdated)
    if (record.kind === 'proof') {
      const proof = record as ProofRecord;
      if (proof.at.path !== undefined) {
        const headBlob = await getBlobHash(headCommit, proof.at.path);
        if (headBlob === null && changeByBasePath.get(proof.at.path)?.status !== 'R') {
          return {
            recordId: record.id,
            kind: 'proof',
            state: 'orphaned',
            reason: `증명 원본 파일 '${proof.at.path}'이(가) 삭제되었으며, 증명 레코드는 새 커밋에서 재검증이 필요합니다(UL-INC-005).`,
            path: proof.at.path,
            requiresReexecution: true,
          };
        }
      }
      return {
        recordId: record.id,
        kind: 'proof',
        state: 'outdated',
        reason: `증명(proof) 레코드는 파일이 변경되지 않았더라도 새 커밋으로 자동 승계하지 않으며 재검증이 필요합니다(UL-INC-005).`,
        ...(proof.at.path !== undefined ? { path: proof.at.path } : {}),
        requiresReexecution: true,
      };
    }

    // verdict 레코드: 참조 명세나 검증 정의 파일이 삭제된 경우 orphaned, 그 외에는 UL-INC-005 비승계(outdated)
    if (record.kind === 'verdict') {
      const verdict = record as VerificationRecord;
      const specOrphaned =
        verdict.criterion.kind === 'specification' &&
        recordStalenessMap.get(verdict.criterion.specificationId)?.state === 'orphaned';
      const defOrphaned =
        verdict.definitionId !== undefined &&
        recordStalenessMap.get(verdict.definitionId)?.state === 'orphaned';

      if (specOrphaned || defOrphaned) {
        return {
          recordId: record.id,
          kind: 'verdict',
          state: 'orphaned',
          reason: `검증 판정(verdict)이 참조하는 명세 또는 검증 정의 원본이 삭제되어 고아 상태이며, 새 커밋에서 재검증이 필요합니다(UL-INC-005).`,
          requiresReexecution: true,
        };
      }
      return {
        recordId: record.id,
        kind: 'verdict',
        state: 'outdated',
        reason: `검증 판정(verdict)은 파일이 변경되지 않았더라도 새 커밋의 확인 판정(confirmed)으로 자동 승계하지 않으며 재실행·재검증이 필요합니다(UL-INC-005).`,
        requiresReexecution: true,
      };
    }

    // observation 레코드: coveredPath가 삭제된 경우 orphaned, 그 외에는 UL-INC-005 비승계(outdated)
    if (record.kind === 'observation') {
      if (record.at.coveredPath !== undefined) {
        const headBlob = await getBlobHash(headCommit, record.at.coveredPath);
        if (headBlob === null && changeByBasePath.get(record.at.coveredPath)?.status !== 'R') {
          return {
            recordId: record.id,
            kind: 'observation',
            state: 'orphaned',
            reason: `관찰 대상 파일 '${record.at.coveredPath}'이(가) 삭제되었으며, 실행 관찰(observation)은 새 커밋에서 재실행이 필요합니다(UL-INC-005).`,
            path: record.at.coveredPath,
            requiresReexecution: true,
          };
        }
      }
      return {
        recordId: record.id,
        kind: 'observation',
        state: 'outdated',
        reason: `실행 관찰(observation)은 파일이 변경되지 않았더라도 새 커밋으로 자동 승계하지 않으며 재실행이 필요합니다(UL-INC-005).`,
        ...(record.at.coveredPath !== undefined ? { path: record.at.coveredPath } : {}),
        requiresReexecution: true,
      };
    }

    // run / build / index 레코드: 항상 비승계 (`UL-INC-005`)
    return {
      recordId: record.id,
      kind: record.kind,
      state: 'outdated',
      reason: `${recordKindLabelKo(record.kind)} 레코드는 커밋에 귀속된 실행·산출 사실이므로 새 커밋으로 자동 승계하지 않으며 재수집이 필요합니다(UL-INC-005).`,
      requiresReexecution: true,
    };
  };

  for (const record of baseRecordSet.records) {
    if (!recordStalenessMap.has(record.id)) {
      recordStalenessMap.set(record.id, await evaluateNonStaticRecord(record));
    }
  }

  const recordEntries = baseRecordSet.records.map(r => recordStalenessMap.get(r.id)!);

  // 3단계: 기준 커밋의 각 연결(Link) 노후화 분류
  const linkDetails: LinkStalenessDetail[] = [];

  for (const link of baseReviews.links) {
    const targetRecord = baseRecordSet.byId.get(link.targetId);
    const targetStaleness = recordStalenessMap.get(link.targetId);

    if (!targetRecord || !targetStaleness) {
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        state: 'orphaned',
        reason: `기준 커밋(${baseCommit.slice(0, 7)})에서 연결 대상 레코드 '${link.targetId}'을(를) 찾을 수 없습니다.`,
        requiresReexecution: !isStaticLinkKind(link.kind),
      });
      continue;
    }

    // UL-INC-005: 실행 관찰(`observation`) 및 검증(`verification`) 연결은 절대 `reusable`로 분류하지 않는다.
    if (!isStaticLinkKind(link.kind)) {
      const matchedHeadLink = findMatchingHeadLinkForDynamic(
        link,
        targetRecord,
        headReviews.links,
        headRecordSet.byId,
        staticIdMap,
        baseRecordSet.byId,
      );
      if (matchedHeadLink !== null) {
        linkDetails.push({
          linkId: link.id,
          behaviorId: link.behaviorId,
          kind: link.kind,
          targetId: link.targetId,
          targetKind: targetRecord.kind,
          state: 'current',
          reason: `${recordKindLabelKo(targetRecord.kind)} 연결이 head 커밋에서 이미 재수집·연결되어 있습니다.`,
          requiresReexecution: false,
          headTargetId: matchedHeadLink.targetId,
          headLinkId: matchedHeadLink.id,
        });
        continue;
      }

      const state: LinkStalenessState = targetStaleness.state === 'orphaned' ? 'orphaned' : 'outdated';
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        targetKind: targetRecord.kind,
        state,
        reason: targetStaleness.reason,
        requiresReexecution: true,
      });
      continue;
    }

    // 정적 연결(`specification`, `implementation`, `check`):
    // 사용자가 head 커밋에서 이미 동일 ID 또는 동일 head 대상으로 연결을 재등록했으면 `current`다.
    const existingHeadTargetId = staticHeadMatchMap.get(link.targetId) ?? targetStaleness.headRecordId;
    const existingHeadLink = findMatchingHeadLinkForStatic(
      link,
      existingHeadTargetId,
      headReviews.links,
      headRecordSet.byId,
    );
    if (existingHeadLink !== null) {
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        targetKind: targetRecord.kind,
        state: 'current',
        reason: `정적 ${link.kind} 연결이 head 커밋에 이미 등록되어 있습니다.`,
        requiresReexecution: false,
        headTargetId: existingHeadLink.targetId,
        headLinkId: existingHeadLink.id,
      });
      continue;
    }

    if (targetStaleness.state === 'orphaned') {
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        targetKind: targetRecord.kind,
        state: 'orphaned',
        reason: targetStaleness.reason,
        requiresReexecution: false,
      });
      continue;
    }

    if (targetStaleness.state === 'outdated') {
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        targetKind: targetRecord.kind,
        state: 'outdated',
        reason: targetStaleness.reason,
        requiresReexecution: false,
      });
      continue;
    }

    // 대상 정적 레코드는 변경되지 않음(`current` 또는 `reusable`)
    const resolvedHeadTargetId = targetStaleness.headRecordId;

    // 연결의 뒷받침 근거(`evidenceIds`)에 비정적 실행 레코드나 노후화/고아 레코드가 섞여 있는지 검증
    let evidenceBlockState: 'orphaned' | 'outdated' | null = null;
    let evidenceBlockReason = '';
    let evidenceNeedsReexec = false;

    for (const evId of link.evidenceIds) {
      const evRecord = baseRecordSet.byId.get(evId);
      const evStale = recordStalenessMap.get(evId);
      if (!evRecord || !evStale) {
        evidenceBlockState = 'orphaned';
        evidenceBlockReason = `연결 근거 레코드 '${evId}'을(를) 기준 커밋에서 찾을 수 없습니다.`;
        break;
      }
      if (!isStaticRecord(evRecord)) {
        evidenceBlockState = 'outdated';
        evidenceBlockReason = `연결의 근거 '${evId}'가 ${recordKindLabelKo(evRecord.kind)}에 의존하므로 새 커밋에서 재실행 후 재확인해야 합니다(UL-INC-005).`;
        evidenceNeedsReexec = true;
        break;
      }
      if (evStale.state === 'orphaned') {
        evidenceBlockState = 'orphaned';
        evidenceBlockReason = `연결 근거 레코드 '${evId}'가 고아 상태입니다: ${evStale.reason}`;
        break;
      }
      if (evStale.state === 'outdated') {
        evidenceBlockState = 'outdated';
        evidenceBlockReason = `연결 근거 레코드 '${evId}'가 변경되었습니다: ${evStale.reason}`;
      }
    }

    if (evidenceBlockState !== null) {
      linkDetails.push({
        linkId: link.id,
        behaviorId: link.behaviorId,
        kind: link.kind,
        targetId: link.targetId,
        targetKind: targetRecord.kind,
        state: evidenceBlockState,
        reason: evidenceBlockReason,
        requiresReexecution: evidenceNeedsReexec,
      });
      continue;
    }

    linkDetails.push({
      linkId: link.id,
      behaviorId: link.behaviorId,
      kind: link.kind,
      targetId: link.targetId,
      targetKind: targetRecord.kind,
      state: 'reusable',
      reason: targetStaleness.reason,
      requiresReexecution: false,
      ...(resolvedHeadTargetId !== undefined ? { headTargetId: resolvedHeadTargetId } : {}),
    });
  }

  const carryover = buildCarryoverCandidates({
    baseCommit,
    headCommit,
    baseRecords: baseRecordSet.records,
    baseLinks: baseReviews.links,
    baseBehaviors: baseReviews.behaviors,
    headRecords: headRecordSet.records,
    headLinks: headReviews.links,
    headBehaviors: headReviews.behaviors,
    recordStaleness: recordEntries,
    linkStaleness: linkDetails,
  });

  return {
    baseCommit,
    headCommit,
    fileChanges,
    records: recordEntries,
    links: linkDetails,
    carryover,
  };
}
