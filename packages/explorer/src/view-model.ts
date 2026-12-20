import {
  reviewBehaviors,
  type AnyRecord,
  type BehaviorReview,
  type EvidenceAddress,
  type ExplanationFile,
  type ImplementationStatus,
  type Link,
  type RecordKind,
  type ReviewInput,
  type ReviewIssue,
  type ReviewOutput,
  type SpecificationStatus,
  type Verification,
} from '@unfold-lens/core';

export const VIEW_MODEL_SCHEMA_VERSION = 'unfold-lens/view-model/1' as const;

export type ConformanceSummaryState = 'pass' | 'fail' | 'conflict' | 'none';

export interface ExplorerStatusCounts {
  readonly behaviorsTotal: number;
  readonly specification: Readonly<Record<SpecificationStatus, number>>;
  readonly implementation: Readonly<Record<ImplementationStatus, number>>;
  readonly conformance: {
    readonly pass: number;
    readonly fail: number;
    readonly conflict: number;
    readonly none: number;
  };
  readonly issuesCount: number;
}

export interface EntryGroup {
  readonly id: string;
  readonly label: string;
  readonly kind: 'feature' | 'scenario' | 'outcome';
  readonly behaviorIds: readonly string[];
  readonly description?: string;
  readonly runIds?: readonly string[];
}

export interface SpecConformanceEntry {
  readonly behaviorId: string;
  readonly verificationId: string;
  readonly condition: string;
  readonly platform?: string;
  readonly outcome: 'pass' | 'fail';
}

export interface SpecEntry {
  readonly specificationId: string;
  readonly label: string;
  readonly path?: string;
  readonly lines?: readonly [number, number];
  readonly section?: string;
  readonly specId?: string;
  readonly specRevision?: number;
  readonly url?: string;
  readonly behaviorIds: readonly string[];
  readonly links: readonly Link[];
  readonly conformance: readonly SpecConformanceEntry[];
  readonly hasConflict: boolean;
}

export interface EvidenceSummary {
  readonly id: string;
  readonly kind: RecordKind;
  readonly commit: string;
  readonly from?: string;
  readonly label: string;
  readonly location: string;
  readonly path?: string;
  readonly file?: string;
  readonly lines?: readonly [number, number];
  readonly pointer?: string;
  readonly symbol?: string;
  readonly scenario?: string;
  readonly platform?: string;
  readonly url?: string;
  readonly limits: readonly string[];
  readonly isSharedCode: boolean;
  readonly referencedByBehaviorIds: readonly string[];
  readonly referencedByExplanationTitles: readonly string[];
}

export interface BehaviorView extends BehaviorReview {
  readonly scenarios: readonly string[];
  readonly uniqueCodeIds: readonly string[];
  readonly sharedCodeIds: readonly string[];
  readonly explanationTitles: readonly string[];
  readonly conformanceSummary: ConformanceSummaryState;
}

export interface ExplorerViewModel {
  readonly schemaVersion: typeof VIEW_MODEL_SCHEMA_VERSION;
  readonly commit: string;
  readonly generatedAt: string;
  readonly statusCounts: ExplorerStatusCounts;
  readonly entries: {
    readonly byFeature: readonly EntryGroup[];
    readonly byScenario: readonly EntryGroup[];
    readonly bySpecification: readonly SpecEntry[];
    readonly byQuestionOrOutcome: readonly EntryGroup[];
  };
  readonly behaviors: readonly BehaviorView[];
  readonly explanations: readonly ExplanationFile[];
  readonly evidenceIndex: Readonly<Record<string, EvidenceSummary>>;
  readonly sharedCodeIds: readonly string[];
  readonly issues: readonly ReviewIssue[];
}

export type ViewModelInput =
  | ReviewOutput
  | {
      readonly review: ReviewOutput;
      readonly explanations?: readonly ExplanationFile[];
      readonly generatedAt?: string;
      readonly extraRecords?: readonly AnyRecord[];
    }
  | {
      readonly reviewInput: ReviewInput;
      readonly explanations?: readonly ExplanationFile[];
      readonly generatedAt?: string;
      readonly extraRecords?: readonly AnyRecord[];
    };

export interface ReportSnippet {
  readonly recordId?: string;
  readonly encoding: 'utf8' | 'binary';
  readonly text?: string;
  readonly byteLength?: number;
  readonly sha256?: string;
  readonly locator?: string;
  readonly lines?: readonly [number, number];
  readonly truncated?: boolean;
}

export type ReportSnippetsMap =
  | Readonly<Record<string, string | ReportSnippet>>
  | ReadonlyMap<string, string | ReportSnippet>;

export interface RenderReportOptions {
  /** 스니펫 최대 문자 길이 (대용량 원본 인라인 방지, 기본 2048). */
  readonly maxSnippetChars?: number;
  /** HTML에 안전한 JSON 뷰 모델을 내장할지 여부 (기본 `true`). */
  readonly embedViewModelJson?: boolean;
  /**
   * 미연결 대량 정적 `code`/`index` 레코드까지 모두 정적 리포트에 인라인 출력할지 여부 (기본 `false`).
   * `false`일 때 미연결 `code`/`index` 레코드가 `maxUnreferencedEvidence`(기본 200)건을 초과하면 요약만 표시한다.
   */
  readonly includeUnreferencedEvidence?: boolean;
  /** 미연결 `code`/`index` 레코드 인라인 표시 상한 (기본 200). */
  readonly maxUnreferencedEvidence?: number;
}

/**
 * 정적 리포트(HTML/Markdown)에 표시할 근거 레코드와 생략된 대량 미연결 정적 레코드 수를 분리한다.
 * - 동작·설명·명세에서 참조된 모든 레코드와 `doc`/`run`/`observation`/`verdict`/`proof`/`build` 레코드는 항상 포함한다.
 * - 미연결 `code`/`index` 레코드가 `maxUnreferencedEvidence` 이하이거나 `includeUnreferencedEvidence=true`면 전부 포함한다.
 */
export function selectReportEvidence(
  viewModel: ExplorerViewModel,
  specIdSet: ReadonlySet<string>,
  options: RenderReportOptions = {},
): {
  readonly displayed: readonly EvidenceSummary[];
  readonly omittedUnreferencedCount: number;
  readonly totalCount: number;
} {
  const all = Object.values(viewModel.evidenceIndex);
  if (options.includeUnreferencedEvidence === true) {
    return { displayed: all, omittedUnreferencedCount: 0, totalCount: all.length };
  }
  const threshold = options.maxUnreferencedEvidence ?? 200;

  const isReferencedOrNonStatic = (ev: EvidenceSummary): boolean =>
    ev.referencedByBehaviorIds.length > 0 ||
    ev.referencedByExplanationTitles.length > 0 ||
    specIdSet.has(ev.id) ||
    (ev.kind !== 'code' && ev.kind !== 'index');

  const unreferencedBulk: EvidenceSummary[] = [];
  const primary: EvidenceSummary[] = [];
  for (const ev of all) {
    if (isReferencedOrNonStatic(ev)) {
      primary.push(ev);
    } else {
      unreferencedBulk.push(ev);
    }
  }

  if (unreferencedBulk.length <= threshold) {
    return { displayed: all, omittedUnreferencedCount: 0, totalCount: all.length };
  }

  return {
    displayed: primary,
    omittedUnreferencedCount: unreferencedBulk.length,
    totalCount: all.length,
  };
}

/** HTML/Markdown 앵커용 결정적 안전 ID 인코딩 (`[A-Za-z0-9_-]`만 허용). */
export function sanitizeAnchorSegment(rawId: string): string {
  let out = '';
  for (const ch of rawId) {
    if (/[A-Za-z0-9_-]/.test(ch)) {
      out += ch;
    } else {
      const hex = (ch.codePointAt(0) ?? 0).toString(16);
      out += `_${hex}_`;
    }
  }
  return out.length > 0 ? out : 'empty';
}

export function behaviorAnchorId(behaviorId: string): string {
  return `behavior-${sanitizeAnchorSegment(behaviorId)}`;
}

export function specAnchorId(specificationId: string): string {
  return `spec-${sanitizeAnchorSegment(specificationId)}`;
}

export function evidenceAnchorId(recordId: string): string {
  return `evidence-${sanitizeAnchorSegment(recordId)}`;
}

export function lookupReportSnippet(
  snippets: ReportSnippetsMap | undefined,
  recordId: string,
  maxSnippetChars = 2048,
): ReportSnippet | null {
  if (!snippets) return null;
  const raw =
    snippets instanceof Map
      ? snippets.get(recordId)
      : Object.hasOwn(snippets, recordId)
        ? (snippets as Readonly<Record<string, string | ReportSnippet>>)[recordId]
        : undefined;
  if (raw === undefined) return null;

  if (typeof raw === 'string') {
    if (raw.length > maxSnippetChars) {
      return {
        recordId,
        encoding: 'utf8',
        text: raw.slice(0, maxSnippetChars),
        truncated: true,
      };
    }
    return {
      recordId,
      encoding: 'utf8',
      text: raw,
      truncated: false,
    };
  }

  if (raw.encoding === 'binary') {
    return {
      recordId: raw.recordId ?? recordId,
      encoding: 'binary',
      byteLength: raw.byteLength ?? 0,
      sha256: raw.sha256 ?? '',
      ...(raw.locator !== undefined ? { locator: raw.locator } : {}),
    };
  }

  const text = raw.text ?? '';
  if (text.length > maxSnippetChars) {
    return {
      ...raw,
      recordId: raw.recordId ?? recordId,
      encoding: 'utf8',
      text: text.slice(0, maxSnippetChars),
      truncated: true,
    };
  }
  return {
    ...raw,
    recordId: raw.recordId ?? recordId,
    encoding: 'utf8',
    text,
  };
}

function isReviewOutputDirect(input: ViewModelInput): input is ReviewOutput {
  return (
    'commit' in input &&
    'behaviors' in input &&
    'bySpecification' in input &&
    !('review' in input) &&
    !('reviewInput' in input)
  );
}

function deriveFeatureKey(behaviorId: string): string {
  if (behaviorId.includes('/')) {
    return behaviorId.split('/')[0];
  }
  const match = /^([a-z0-9]+)[_-]/.exec(behaviorId);
  return match ? match[1] : behaviorId;
}

function asLineRange(value: unknown): readonly [number, number] | undefined {
  if (
    Array.isArray(value) &&
    value.length === 2 &&
    typeof value[0] === 'number' &&
    typeof value[1] === 'number'
  ) {
    return [value[0], value[1]];
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function summarizeEvidenceLocation(
  record: EvidenceAddress | Verification,
): {
  readonly label: string;
  readonly location: string;
  readonly path?: string;
  readonly file?: string;
  readonly lines?: readonly [number, number];
  readonly pointer?: string;
  readonly symbol?: string;
  readonly scenario?: string;
  readonly platform?: string;
  readonly url?: string;
} {
  if (record.kind === 'verdict') {
    const criterionText =
      record.criterion.kind === 'specification'
        ? `specification:${record.criterion.specificationId.slice(0, 15)}`
        : `${record.criterion.kind}:${record.criterion.label}`;
    const platformSuffix = record.platform ? ` [${record.platform}]` : '';
    return {
      label: `verdict (${record.criterion.kind}: ${record.outcome})`,
      location: `${criterionText} | ${record.condition}${platformSuffix} => ${record.outcome}`,
      ...(record.platform !== undefined ? { platform: record.platform } : {}),
    };
  }

  const at = record.at;
  const pathVal = asNonEmptyString(at.path);
  const fileVal = asNonEmptyString(at.file);
  const linesVal = asLineRange(at.lines);
  const pointerVal = typeof at.pointer === 'string' ? at.pointer : undefined;
  const symbolVal = asNonEmptyString(at.symbol);
  const scenarioVal = asNonEmptyString(at.scenario);
  const urlVal = asNonEmptyString(at.url);
  const lineSuffix = linesVal ? `#L${linesVal[0]}-L${linesVal[1]}` : '';

  let platformVal = asNonEmptyString(at.platform);
  if (
    platformVal === undefined &&
    at.environment !== null &&
    typeof at.environment === 'object' &&
    !Array.isArray(at.environment)
  ) {
    const env = at.environment as Record<string, unknown>;
    if (typeof env.os === 'string' && typeof env.arch === 'string') {
      platformVal = `${env.os}-${env.arch}`;
    }
  }

  switch (record.kind) {
    case 'code': {
      const loc = `${pathVal ?? record.id}${lineSuffix}${symbolVal ? ` (${symbolVal})` : ''}`;
      return {
        label: symbolVal ? `${pathVal ?? ''}::${symbolVal}` : loc,
        location: loc,
        ...(pathVal !== undefined ? { path: pathVal } : {}),
        ...(linesVal !== undefined ? { lines: linesVal } : {}),
        ...(symbolVal !== undefined ? { symbol: symbolVal } : {}),
        ...(urlVal !== undefined ? { url: urlVal } : {}),
      };
    }
    case 'doc': {
      const specId = asNonEmptyString(at.specId);
      const section = asNonEmptyString(at.section);
      const version = asNonEmptyString(at.version);
      const loc = pathVal
        ? `${pathVal}${lineSuffix}${section ? ` §${section}` : ''}`
        : `${urlVal ?? record.id}${version ? ` (${version})` : ''}${section ? ` §${section}` : ''}`;
      const label = specId ?? section ?? loc;
      return {
        label,
        location: loc,
        ...(pathVal !== undefined ? { path: pathVal } : {}),
        ...(linesVal !== undefined ? { lines: linesVal } : {}),
        ...(urlVal !== undefined ? { url: urlVal } : {}),
      };
    }
    case 'observation': {
      const parts: string[] = [fileVal ?? 'artifact'];
      if (linesVal) parts.push(`#L${linesVal[0]}-L${linesVal[1]}`);
      if (pointerVal !== undefined) parts.push(`pointer:${pointerVal === '' ? '/' : pointerVal}`);
      if (typeof at.eventId === 'number') parts.push(`event#${at.eventId}`);
      if (Array.isArray(at.eventIds)) parts.push(`events[${at.eventIds.join(',')}]`);
      if (typeof at.signal === 'string') {
        const range = asLineRange(at.timeRange);
        parts.push(`signal:${at.signal}${range ? `[${range[0]}..${range[1]}]` : ''}`);
      }
      if (typeof at.coveredPath === 'string') parts.push(`coverage:${at.coveredPath}`);
      const loc = parts.join(' ');
      return {
        label: loc,
        location: loc,
        ...(fileVal !== undefined ? { file: fileVal } : {}),
        ...(linesVal !== undefined ? { lines: linesVal } : {}),
        ...(pointerVal !== undefined ? { pointer: pointerVal } : {}),
      };
    }
    case 'run': {
      const tool = asNonEmptyString(at.tool) ?? 'run';
      const exitCode = typeof at.exitCode === 'number' ? `exit=${at.exitCode}` : 'exit=null';
      const loc = `${scenarioVal ?? 'run'} (${tool}, ${exitCode})${platformVal ? ` [${platformVal}]` : ''}`;
      return {
        label: loc,
        location: loc,
        ...(scenarioVal !== undefined ? { scenario: scenarioVal } : {}),
        ...(platformVal !== undefined ? { platform: platformVal } : {}),
      };
    }
    case 'build': {
      const tool = asNonEmptyString(at.tool) ?? 'build';
      const cfg = asNonEmptyString(at.configuration) ?? 'default';
      const loc = `${tool} build (${cfg})${platformVal ? ` [${platformVal}]` : ''}`;
      return {
        label: loc,
        location: loc,
        ...(platformVal !== undefined ? { platform: platformVal } : {}),
      };
    }
    case 'index': {
      const tool = asNonEmptyString(at.tool) ?? 'index';
      const loc = `${tool} index${platformVal ? ` [${platformVal}]` : ''}`;
      return {
        label: loc,
        location: loc,
        ...(platformVal !== undefined ? { platform: platformVal } : {}),
      };
    }
    case 'proof': {
      const theorem = asNonEmptyString(at.theorem) ?? record.id;
      const complete = at.complete === true ? 'complete' : 'incomplete';
      const loc = `${theorem} (${complete})${pathVal ? ` @ ${pathVal}${lineSuffix}` : ''}`;
      return {
        label: theorem,
        location: loc,
        ...(pathVal !== undefined ? { path: pathVal } : {}),
        ...(linesVal !== undefined ? { lines: linesVal } : {}),
      };
    }
  }
}

function collectExplanationRecordIds(explanation: ExplanationFile): readonly string[] {
  const ids = new Set<string>();
  for (const sentence of explanation.sentences) {
    for (const ref of sentence.evidence) ids.add(ref.id);
    for (const ref of sentence.against ?? []) ids.add(ref.id);
  }
  for (const table of explanation.comparisons ?? []) {
    for (const col of table.columns) {
      if (col.runId !== undefined) ids.add(col.runId);
    }
    for (const row of table.rows) {
      for (const cell of Object.values(row.cells)) {
        for (const ref of cell.evidence) ids.add(ref.id);
      }
    }
  }
  for (const diagram of explanation.diagrams ?? []) {
    for (const node of diagram.nodes) {
      for (const ref of node.evidence ?? []) ids.add(ref.id);
    }
    for (const edge of diagram.edges) {
      for (const ref of edge.evidence ?? []) ids.add(ref.id);
    }
  }
  return Array.from(ids);
}

function computeConformanceSummary(behavior: BehaviorReview): ConformanceSummaryState {
  if (behavior.conformanceConflicts.length > 0) return 'conflict';
  if (behavior.conformance.length === 0) return 'none';
  if (behavior.conformance.some(item => item.outcome === 'fail')) return 'fail';
  return 'pass';
}

/**
 * 검토 결과(`ReviewOutput` 또는 `ReviewInput`)와 설명 목록으로부터
 * 정적 리포트와 읽기 전용 HTTP API가 공유하는 `ExplorerViewModel`을 생성한다 (`UL-UI-001`, `UL-UI-002`, `UL-UI-003`, `UL-UI-004`).
 * - 4개 상태 축과 `conformanceConflicts`를 단일 점수로 합치지 않는다.
 * - 2개 이상 동작에서 참조되는 `code` 레코드 ID를 `sharedCodeIds`로 분류한다.
 */
export function buildViewModel(input: ViewModelInput): ExplorerViewModel {
  let review: ReviewOutput;
  let explanationsInput: readonly ExplanationFile[];
  let generatedAt: string;
  let extraRecords: readonly (EvidenceAddress | Verification)[];

  if (isReviewOutputDirect(input)) {
    review = input;
    explanationsInput = [];
    generatedAt = new Date().toISOString();
    extraRecords = [];
  } else if ('reviewInput' in input) {
    review = reviewBehaviors(input.reviewInput);
    explanationsInput = input.explanations ?? [];
    generatedAt = input.generatedAt ?? new Date().toISOString();
    extraRecords = [
      ...input.reviewInput.verifications.filter(v => v.commit === review.commit),
      ...(input.extraRecords ?? []),
    ];
  } else {
    review = input.review;
    explanationsInput = input.explanations ?? [];
    generatedAt = input.generatedAt ?? new Date().toISOString();
    extraRecords = input.extraRecords ?? [];
  }

  const explanations = explanationsInput.filter(exp => exp.commit === review.commit);

  // 모든 동일 커밋 레코드 색인 구축 (evidence + verifications + extraRecords)
  const allRecordsById = new Map<string, EvidenceAddress | Verification>();
  for (const ev of review.evidence) {
    if (ev.commit === review.commit) {
      allRecordsById.set(ev.id, ev);
    }
  }
  for (const behavior of review.behaviors) {
    for (const verdict of behavior.verifications) {
      if (verdict.commit === review.commit) {
        allRecordsById.set(verdict.id, verdict);
      }
    }
  }
  for (const extra of extraRecords) {
    if (extra.commit === review.commit && !allRecordsById.has(extra.id)) {
      allRecordsById.set(extra.id, extra as EvidenceAddress | Verification);
    }
  }

  // 동작별 참조 레코드, 코드 레코드, 실행 시나리오 수집
  const recordToBehaviors = new Map<string, Set<string>>();
  const codeRefCountByBehavior = new Map<string, Set<string>>();
  const behaviorCodeIds = new Map<string, Set<string>>();
  const behaviorScenarios = new Map<string, Set<string>>();
  const scenarioToBehaviors = new Map<string, Set<string>>();
  const scenarioToRunIds = new Map<string, Set<string>>();

  const recordBehaviorRef = (
    behaviorId: string,
    recordId: string,
    visited: Set<string> = new Set(),
  ): void => {
    if (visited.has(recordId)) return;
    visited.add(recordId);
    const rec = allRecordsById.get(recordId);
    if (!rec) return;
    let bSet = recordToBehaviors.get(recordId);
    if (!bSet) {
      bSet = new Set<string>();
      recordToBehaviors.set(recordId, bSet);
    }
    bSet.add(behaviorId);

    if (rec.kind === 'code') {
      let cBehaviors = codeRefCountByBehavior.get(recordId);
      if (!cBehaviors) {
        cBehaviors = new Set<string>();
        codeRefCountByBehavior.set(recordId, cBehaviors);
      }
      cBehaviors.add(behaviorId);
      behaviorCodeIds.get(behaviorId)?.add(recordId);
    }

    if (rec.kind === 'run') {
      const scenario = asNonEmptyString(rec.at.scenario);
      if (scenario) {
        behaviorScenarios.get(behaviorId)?.add(scenario);
        let sBehaviors = scenarioToBehaviors.get(scenario);
        if (!sBehaviors) {
          sBehaviors = new Set<string>();
          scenarioToBehaviors.set(scenario, sBehaviors);
        }
        sBehaviors.add(behaviorId);
        let sRuns = scenarioToRunIds.get(scenario);
        if (!sRuns) {
          sRuns = new Set<string>();
          scenarioToRunIds.set(scenario, sRuns);
        }
        sRuns.add(rec.id);
      }
    } else if (rec.kind === 'observation' && rec.from !== undefined) {
      recordBehaviorRef(behaviorId, rec.from, visited);
    }
  };

  for (const behavior of review.behaviors) {
    behaviorCodeIds.set(behavior.id, new Set<string>());
    behaviorScenarios.set(behavior.id, new Set<string>());

    if (behavior.origin?.recordId !== undefined) {
      recordBehaviorRef(behavior.id, behavior.origin.recordId);
    }
    for (const link of behavior.links) {
      recordBehaviorRef(behavior.id, link.targetId);
      for (const evId of link.evidenceIds) {
        recordBehaviorRef(behavior.id, evId);
      }
    }
    for (const check of behavior.checks) {
      recordBehaviorRef(behavior.id, check.definitionId);
      for (const vid of check.verificationIds) {
        recordBehaviorRef(behavior.id, vid);
      }
    }
    for (const proof of behavior.proofs) {
      recordBehaviorRef(behavior.id, proof.id);
    }
    for (const verdict of behavior.verifications) {
      recordBehaviorRef(behavior.id, verdict.id);
      if (verdict.from !== undefined) {
        recordBehaviorRef(behavior.id, verdict.from);
      }
      if (verdict.definitionId !== undefined) {
        recordBehaviorRef(behavior.id, verdict.definitionId);
      }
      for (const evId of verdict.evidenceIds) {
        recordBehaviorRef(behavior.id, evId);
      }
    }
  }

  // 2개 이상 동작에서 참조되는 code 레코드 ID -> sharedCodeIds (UL-UI-004)
  const sharedCodeIds = Array.from(codeRefCountByBehavior.entries())
    .filter(([, behaviors]) => behaviors.size >= 2)
    .map(([codeId]) => codeId)
    .sort();
  const sharedCodeSet = new Set<string>(sharedCodeIds);

  // 설명 파일 역방향 색인 (레코드 -> 설명 제목, 동작 -> 설명 제목)
  const recordToExplanationTitles = new Map<string, Set<string>>();
  const behaviorToExplanationTitles = new Map<string, Set<string>>();
  for (const exp of explanations) {
    for (const bId of exp.behaviorIds ?? []) {
      let titles = behaviorToExplanationTitles.get(bId);
      if (!titles) {
        titles = new Set<string>();
        behaviorToExplanationTitles.set(bId, titles);
      }
      titles.add(exp.title);
    }
    for (const recId of collectExplanationRecordIds(exp)) {
      let titles = recordToExplanationTitles.get(recId);
      if (!titles) {
        titles = new Set<string>();
        recordToExplanationTitles.set(recId, titles);
      }
      titles.add(exp.title);
    }
  }

  // 비병합 statusCounts 계산 (UL-UI-003)
  const specCounts: Record<SpecificationStatus, number> = {
    linked: 0,
    unconfirmed: 0,
    'not-found-in-scope': 0,
    unknown: 0,
  };
  const implCounts: Record<ImplementationStatus, number> = {
    linked: 0,
    unconfirmed: 0,
    'not-found-in-scope': 0,
    unknown: 0,
  };
  const confCounts = { pass: 0, fail: 0, conflict: 0, none: 0 };

  const behaviors: BehaviorView[] = review.behaviors.map(behavior => {
    specCounts[behavior.specification] += 1;
    implCounts[behavior.implementation] += 1;
    const conformanceSummary = computeConformanceSummary(behavior);
    confCounts[conformanceSummary] += 1;

    const allCodes = Array.from(behaviorCodeIds.get(behavior.id) ?? []).sort();
    const uniqueCodes = allCodes.filter(id => !sharedCodeSet.has(id));
    const sharedCodes = allCodes.filter(id => sharedCodeSet.has(id));
    const scenarios = Array.from(behaviorScenarios.get(behavior.id) ?? []).sort();
    const explanationTitles = Array.from(behaviorToExplanationTitles.get(behavior.id) ?? []).sort();

    return {
      ...behavior,
      scenarios,
      uniqueCodeIds: uniqueCodes,
      sharedCodeIds: sharedCodes,
      explanationTitles,
      conformanceSummary,
    };
  });

  // 4대 진입점 생성 (UL-UI-002)
  // 1. byFeature (behaviorId 접두사/계층 기준)
  const featureMap = new Map<string, string[]>();
  for (const behavior of behaviors) {
    const key = deriveFeatureKey(behavior.id);
    const list = featureMap.get(key) ?? [];
    list.push(behavior.id);
    featureMap.set(key, list);
  }
  const byFeature: EntryGroup[] = Array.from(featureMap.entries()).map(([key, behaviorIds]) => ({
    id: key,
    label: key,
    kind: 'feature',
    behaviorIds,
  }));

  // 2. byScenario (run.at.scenario 기준)
  const byScenario: EntryGroup[] = Array.from(scenarioToBehaviors.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([scenario, bSet]) => ({
      id: scenario,
      label: scenario,
      kind: 'scenario',
      behaviorIds: Array.from(bSet),
      runIds: Array.from(scenarioToRunIds.get(scenario) ?? []).sort(),
    }));
  const unexecutedIds = behaviors
    .filter(b => b.scenarios.length === 0)
    .map(b => b.id);
  if (unexecutedIds.length > 0) {
    byScenario.push({
      id: 'unexecuted',
      label: '실행 시나리오 없음 (미실행)',
      kind: 'scenario',
      behaviorIds: unexecutedIds,
    });
  }

  // 3. bySpecification (ReviewOutput.bySpecification 역방향 색인)
  const bySpecification: SpecEntry[] = review.bySpecification.map(specIdx => {
    const docRec = allRecordsById.get(specIdx.specificationId);
    const docAt = docRec && docRec.kind === 'doc' ? docRec.at : undefined;
    const summary = docRec ? summarizeEvidenceLocation(docRec) : null;
    const behaviorIds = Array.from(new Set(specIdx.links.map(link => link.behaviorId)));
    const conformance: SpecConformanceEntry[] = [];
    let hasConflict = false;
    for (const behavior of behaviors) {
      for (const item of behavior.conformance) {
        if (item.specificationId === specIdx.specificationId) {
          conformance.push({
            behaviorId: behavior.id,
            verificationId: item.verificationId,
            condition: item.condition,
            ...(item.platform !== undefined ? { platform: item.platform } : {}),
            outcome: item.outcome,
          });
        }
      }
      if (behavior.conformanceConflicts.some(c => c.specificationId === specIdx.specificationId)) {
        hasConflict = true;
      }
    }
    const specId = docAt ? asNonEmptyString(docAt.specId) : undefined;
    const specRevision =
      docAt && typeof docAt.specRevision === 'number' ? docAt.specRevision : undefined;
    const section = docAt ? asNonEmptyString(docAt.section) : undefined;

    return {
      specificationId: specIdx.specificationId,
      label: summary?.label ?? specIdx.specificationId,
      ...(summary?.path !== undefined ? { path: summary.path } : {}),
      ...(summary?.lines !== undefined ? { lines: summary.lines } : {}),
      ...(section !== undefined ? { section } : {}),
      ...(specId !== undefined ? { specId } : {}),
      ...(specRevision !== undefined ? { specRevision } : {}),
      ...(summary?.url !== undefined ? { url: summary.url } : {}),
      behaviorIds,
      links: specIdx.links,
      conformance,
      hasConflict,
    };
  });

  // 4. byQuestionOrOutcome (결과·충돌·미확인·범위 내 미발견별 진입)
  const outcomeCandidates: readonly {
    readonly id: string;
    readonly label: string;
    readonly description: string;
    readonly predicate: (b: BehaviorView) => boolean;
  }[] = [
    {
      id: 'conformance-conflict',
      label: '명세 부합 판정 충돌 (conflict)',
      description: '동일 조건·플랫폼에서 pass와 fail 판정이 공존하는 동작',
      predicate: b => b.conformanceConflicts.length > 0,
    },
    {
      id: 'conformance-fail',
      label: '명세 불일치 (conformance fail)',
      description: '확인된 명세 기준 검증에서 실패한 동작',
      predicate: b => b.conformance.some(c => c.outcome === 'fail'),
    },
    {
      id: 'verification-fail',
      label: '테스트·기준 판정 실패 (verdict fail)',
      description: 'test/parity 검증 판정에 실패가 포함된 동작',
      predicate: b => b.verifications.some(v => v.criterion.kind !== 'specification' && v.outcome === 'fail'),
    },
    {
      id: 'conformance-pass',
      label: '명세 부합 확인 (conformance pass)',
      description: '충돌 없이 확인된 명세 부합 판정이 통과한 동작',
      predicate: b => b.conformanceSummary === 'pass',
    },
    {
      id: 'parity-or-test-only',
      label: '테스트·기준 일치만 확인 (명세 부합 없음)',
      description: 'test/parity 판정은 있으나 명세 부합 판정은 아직 없는 동작',
      predicate: b =>
        b.verifications.some(v => v.criterion.kind !== 'specification' && v.outcome === 'pass') &&
        b.conformance.length === 0,
    },
    {
      id: 'spec-unconfirmed',
      label: '명세 연결 미확인 (unconfirmed)',
      description: '명세 연결 후보가 추론/미확인 상태인 동작',
      predicate: b => b.specification === 'unconfirmed',
    },
    {
      id: 'spec-not-found-in-scope',
      label: '범위 내 명세 미발견 (not-found-in-scope)',
      description: '선언한 명세 탐색 범위를 끝까지 확인했으나 명세를 찾지 못한 동작',
      predicate: b => b.specification === 'not-found-in-scope',
    },
    {
      id: 'spec-unknown',
      label: '명세 미확인 (unknown)',
      description: '명세 탐색이 완료되지 않았거나 기록이 없는 동작',
      predicate: b => b.specification === 'unknown',
    },
    {
      id: 'impl-unconfirmed',
      label: '구현 연결 미확인 (unconfirmed)',
      description: '구현 연결이 추론/미확인 후보 상태인 동작',
      predicate: b => b.implementation === 'unconfirmed',
    },
    {
      id: 'impl-not-found-in-scope',
      label: '범위 내 구현 미발견 (not-found-in-scope)',
      description: '선언한 구현 탐색 범위를 끝까지 확인했으나 구현을 찾지 못한 동작',
      predicate: b => b.implementation === 'not-found-in-scope',
    },
    {
      id: 'impl-unknown',
      label: '구현 미확인 (unknown)',
      description: '구현 탐색이 완료되지 않았거나 기록이 없는 동작',
      predicate: b => b.implementation === 'unknown',
    },
    {
      id: 'check-not-executed',
      label: '검증 정의 미실행·실행 여부 미확인',
      description: '연결된 검증 정의 중 not-run 또는 unknown 상태가 있는 동작',
      predicate: b => b.checks.some(c => c.state !== 'executed'),
    },
  ];

  const byQuestionOrOutcome: EntryGroup[] = [];
  for (const candidate of outcomeCandidates) {
    const matched = behaviors.filter(candidate.predicate).map(b => b.id);
    if (matched.length > 0) {
      byQuestionOrOutcome.push({
        id: candidate.id,
        label: candidate.label,
        kind: 'outcome',
        description: candidate.description,
        behaviorIds: matched,
      });
    }
  }

  // evidenceIndex 구축 (양방향 역참조 포함)
  const evidenceIndex: Record<string, EvidenceSummary> = {};
  const sortedRecordIds = Array.from(allRecordsById.keys()).sort();
  for (const id of sortedRecordIds) {
    const rec = allRecordsById.get(id)!;
    const summary = summarizeEvidenceLocation(rec);
    evidenceIndex[id] = {
      id: rec.id,
      kind: rec.kind,
      commit: rec.commit,
      ...(rec.from !== undefined ? { from: rec.from } : {}),
      label: summary.label,
      location: summary.location,
      ...(summary.path !== undefined ? { path: summary.path } : {}),
      ...(summary.file !== undefined ? { file: summary.file } : {}),
      ...(summary.lines !== undefined ? { lines: summary.lines } : {}),
      ...(summary.pointer !== undefined ? { pointer: summary.pointer } : {}),
      ...(summary.symbol !== undefined ? { symbol: summary.symbol } : {}),
      ...(summary.scenario !== undefined ? { scenario: summary.scenario } : {}),
      ...(summary.platform !== undefined ? { platform: summary.platform } : {}),
      ...(summary.url !== undefined ? { url: summary.url } : {}),
      limits: rec.limits,
      isSharedCode: sharedCodeSet.has(rec.id),
      referencedByBehaviorIds: Array.from(recordToBehaviors.get(rec.id) ?? []).sort(),
      referencedByExplanationTitles: Array.from(recordToExplanationTitles.get(rec.id) ?? []).sort(),
    };
  }

  return {
    schemaVersion: VIEW_MODEL_SCHEMA_VERSION,
    commit: review.commit,
    generatedAt,
    statusCounts: {
      behaviorsTotal: behaviors.length,
      specification: specCounts,
      implementation: implCounts,
      conformance: confCounts,
      issuesCount: review.issues.length,
    },
    entries: {
      byFeature,
      byScenario,
      bySpecification,
      byQuestionOrOutcome,
    },
    behaviors,
    explanations,
    evidenceIndex,
    sharedCodeIds,
    issues: review.issues,
  };
}
