import {
  SchemaError,
  isValidCommitHash,
  reviewBehaviors,
  type AnyRecord,
  type BehaviorReview,
  type CheckSummary,
  type Conformance,
  type ConformanceConflict,
  type DocRecord,
  type RepoDocAt,
  type ReviewOutput,
  type Verification,
} from '@unfold-lens/core';
import type { CommitRecordSet, LensStore } from '@unfold-lens/store';
import {
  analyzeCommitStaleness,
  type CommitStalenessResult,
} from './staleness.js';

export const DIFF_SCHEMA_VERSION = 'unfold-lens/diff/1' as const;

export type StatusTransitionAxis = 'specification' | 'implementation' | 'check' | 'conformance';

export interface StatusTransition {
  readonly behaviorId: string;
  readonly axis: StatusTransitionAxis;
  readonly before: string;
  readonly after: string;
}

export type ConformanceOutcomeOrNone = 'pass' | 'fail' | 'none';

export interface ConformanceRegression {
  readonly behaviorId: string;
  readonly specificationId: string;
  readonly condition: string;
  readonly platform?: string;
  readonly before: ConformanceOutcomeOrNone;
  readonly after: ConformanceOutcomeOrNone;
}

export interface CommitDiffLinkStaleness {
  readonly linkId: string;
  readonly behaviorId: string;
  readonly state: 'reusable' | 'outdated' | 'orphaned';
  readonly reason: string;
}

export interface CommitDiffResult {
  readonly schemaVersion: typeof DIFF_SCHEMA_VERSION;
  readonly mode: 'commit';
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly addedBehaviors: readonly string[];
  readonly removedBehaviors: readonly string[];
  readonly statusTransitions: readonly StatusTransition[];
  readonly conformanceRegressions: readonly ConformanceRegression[];
  readonly linkStaleness: readonly CommitDiffLinkStaleness[];
}

export interface PlatformVerdictSummary {
  readonly id: string;
  readonly criterionKind: string;
  readonly condition: string;
  readonly outcome: string;
}

export interface PlatformConformanceSummary {
  readonly specificationId: string;
  readonly condition: string;
  readonly outcome: 'pass' | 'fail';
}

export interface PlatformBehaviorSummary {
  readonly verdicts: readonly PlatformVerdictSummary[];
  readonly conformance: readonly PlatformConformanceSummary[];
}

export interface PlatformBehaviorDiff {
  readonly behaviorId: string;
  readonly byPlatform: Readonly<Record<string, PlatformBehaviorSummary>>;
  readonly divergent: boolean;
}

export interface PlatformDiffResult {
  readonly schemaVersion: typeof DIFF_SCHEMA_VERSION;
  readonly mode: 'platform';
  readonly commit: string;
  readonly platforms: readonly string[];
  readonly behaviors: readonly PlatformBehaviorDiff[];
  readonly divergentBehaviorIds: readonly string[];
}

export type DiffResult = CommitDiffResult | PlatformDiffResult;

function isRepoDocAt(at: DocRecord['at']): at is RepoDocAt {
  return 'path' in at;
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

async function computeCommitReview(
  store: LensStore,
  commit: string,
): Promise<{ readonly records: CommitRecordSet; readonly review: ReviewOutput }> {
  const [records, reviews] = await Promise.all([
    store.loadCommitRecords(commit),
    store.loadReviews(commit),
  ]);
  const review = reviewBehaviors({
    commit,
    behaviors: reviews.behaviors,
    evidence: records.evidence,
    verifications: records.verifications,
    links: reviews.links,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
  });
  return { records, review };
}

function summarizeCheckState(checks: readonly CheckSummary[]): string {
  if (checks.length === 0) return 'none';
  if (checks.every(c => c.state === 'executed')) return 'executed';
  if (checks.some(c => c.state === 'executed')) return 'partial';
  if (checks.some(c => c.state === 'not-run')) return 'not-run';
  return 'unknown';
}

function summarizeConformanceState(
  conformance: readonly Conformance[],
  conflicts: readonly ConformanceConflict[],
): string {
  if (conformance.length === 0) return 'none';
  if (conflicts.length > 0) return 'conflict';
  if (conformance.some(c => c.outcome === 'fail')) return 'fail';
  return 'pass';
}

/**
 * `baseCommit`의 명세 문서(`doc`) ID를 `headCommit`의 대응 `doc` ID로 의미 매칭한다.
 * (`recordId()`에 `commit`이 포함되므로 동일 명세라도 커밋이 바뀌면 레코드 ID가 달라진다.)
 */
function matchBaseSpecToHead(
  baseSpecId: string,
  baseRecords: CommitRecordSet,
  headRecords: CommitRecordSet,
  staleness: CommitStalenessResult,
): string | null {
  const mappedFromStaleness = staleness.carryover.idMap[baseSpecId];
  if (mappedFromStaleness !== undefined && headRecords.byId.has(mappedFromStaleness)) {
    return mappedFromStaleness;
  }
  if (headRecords.byId.has(baseSpecId)) {
    return baseSpecId;
  }

  const baseRecord = baseRecords.byId.get(baseSpecId);
  if (!baseRecord || baseRecord.kind !== 'doc') {
    return null;
  }

  const headDocs = headRecords.records.filter(
    (rec): rec is DocRecord => rec.kind === 'doc',
  );

  // 1순위: 동일 `specId` (저장소 경로가 같은 문서 우선)
  if (baseRecord.at.specId !== undefined) {
    const bySpecId = headDocs.filter(d => d.at.specId === baseRecord.at.specId);
    if (bySpecId.length > 0) {
      if (isRepoDocAt(baseRecord.at)) {
        const basePath = baseRecord.at.path;
        const samePath = bySpecId.find(d => isRepoDocAt(d.at) && d.at.path === basePath);
        if (samePath) return samePath.id;
      }
      return bySpecId[0].id;
    }
  }

  // 2순위: 저장소 내부 문서의 동일 `path`(또는 이름 변경된 `headPath`) + `section` / `lines` / 유일 `path`
  if (isRepoDocAt(baseRecord.at)) {
    const baseAt = baseRecord.at;
    const stalenessEntry = staleness.records.find(entry => entry.recordId === baseSpecId);
    const targetPath = stalenessEntry?.headPath ?? baseAt.path;
    const samePathDocs = headDocs.filter(
      (d): d is DocRecord & { readonly at: RepoDocAt } =>
        isRepoDocAt(d.at) && (d.at.path === targetPath || d.at.path === baseAt.path),
    );
    if (samePathDocs.length > 0) {
      if (baseAt.section !== undefined) {
        const sameSection = samePathDocs.find(d => d.at.section === baseAt.section);
        if (sameSection) return sameSection.id;
      }
      if (baseAt.lines !== undefined) {
        const [start, end] = baseAt.lines;
        const sameLines = samePathDocs.find(
          d => d.at.lines !== undefined && d.at.lines[0] === start && d.at.lines[1] === end,
        );
        if (sameLines) return sameLines.id;
      }
      if (samePathDocs.length === 1) {
        return samePathDocs[0].id;
      }
    }
    return null;
  }

  // 3순위: 외부 문서의 동일 `url` + `section`
  const baseExt = baseRecord.at;
  const sameExternal = headDocs.find(
    d => !isRepoDocAt(d.at) && d.at.url === baseExt.url && d.at.section === baseExt.section,
  );
  return sameExternal ? sameExternal.id : null;
}

interface AggregatedConformanceEntry {
  readonly specificationId: string;
  readonly condition: string;
  readonly platform?: string;
  readonly outcome: 'pass' | 'fail';
}

function aggregateConformanceByKey(
  conformance: readonly Conformance[],
): readonly AggregatedConformanceEntry[] {
  interface Bucket {
    readonly specificationId: string;
    readonly condition: string;
    readonly platform?: string;
    hasFail: boolean;
  }
  const buckets = new Map<string, Bucket>();
  for (const item of conformance) {
    const key = JSON.stringify([item.specificationId, item.condition, item.platform ?? '']);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        specificationId: item.specificationId,
        condition: item.condition,
        ...(item.platform !== undefined ? { platform: item.platform } : {}),
        hasFail: false,
      };
      buckets.set(key, bucket);
    }
    if (item.outcome === 'fail') {
      bucket.hasFail = true;
    }
  }
  return Array.from(buckets.values(), b => ({
    specificationId: b.specificationId,
    condition: b.condition,
    ...(b.platform !== undefined ? { platform: b.platform } : {}),
    outcome: b.hasFail ? 'fail' : 'pass',
  }));
}

/**
 * 두 커밋(`baseCommit` → `headCommit`)의 검토 결과와 연결 노후화를 통합 `CommitDiffResult`로 계산한다
 * (`UL-FEAT-007`, `UL-INC-001`, `UL-INC-003`, `UL-INC-004`, `UL-INC-005`).
 *
 * - 어느 한쪽 커밋에 검토 입력(`reviews/`)이 없어도 오류 없이 안전하게 비교한다.
 * - `store`를 읽기 전용으로만 접근한다 (`UL-INC-002`).
 */
export async function diffCommits(
  store: LensStore,
  baseCommitInput: string,
  headCommitInput: string,
): Promise<CommitDiffResult> {
  const baseCommit = await normalizeCommitHash(store, baseCommitInput, 'baseCommit');
  const headCommit = await normalizeCommitHash(store, headCommitInput, 'headCommit');

  const [baseData, headData, staleness] = await Promise.all([
    computeCommitReview(store, baseCommit),
    computeCommitReview(store, headCommit),
    analyzeCommitStaleness(store, baseCommit, headCommit),
  ]);

  const baseBehaviorMap = new Map<string, BehaviorReview>(
    baseData.review.behaviors.map(b => [b.id, b]),
  );
  const headBehaviorMap = new Map<string, BehaviorReview>(
    headData.review.behaviors.map(b => [b.id, b]),
  );

  const addedBehaviors = Array.from(headBehaviorMap.keys())
    .filter(id => !baseBehaviorMap.has(id))
    .sort();
  const removedBehaviors = Array.from(baseBehaviorMap.keys())
    .filter(id => !headBehaviorMap.has(id))
    .sort();
  const commonBehaviorIds = Array.from(baseBehaviorMap.keys())
    .filter(id => headBehaviorMap.has(id))
    .sort();

  const statusTransitions: StatusTransition[] = [];
  for (const behaviorId of commonBehaviorIds) {
    const baseB = baseBehaviorMap.get(behaviorId)!;
    const headB = headBehaviorMap.get(behaviorId)!;

    if (baseB.specification !== headB.specification) {
      statusTransitions.push({
        behaviorId,
        axis: 'specification',
        before: baseB.specification,
        after: headB.specification,
      });
    }
    if (baseB.implementation !== headB.implementation) {
      statusTransitions.push({
        behaviorId,
        axis: 'implementation',
        before: baseB.implementation,
        after: headB.implementation,
      });
    }

    const baseCheck = summarizeCheckState(baseB.checks);
    const headCheck = summarizeCheckState(headB.checks);
    if (baseCheck !== headCheck) {
      statusTransitions.push({
        behaviorId,
        axis: 'check',
        before: baseCheck,
        after: headCheck,
      });
    }

    const baseConf = summarizeConformanceState(baseB.conformance, baseB.conformanceConflicts);
    const headConf = summarizeConformanceState(headB.conformance, headB.conformanceConflicts);
    if (baseConf !== headConf) {
      statusTransitions.push({
        behaviorId,
        axis: 'conformance',
        before: baseConf,
        after: headConf,
      });
    }
  }

  // conformanceRegressions: base에서 `pass`였던 (behaviorId, specification, condition, platform)이
  // head에서 `fail` 또는 `none`으로 후퇴한 항목을 `platform`과 함께 수집한다.
  const conformanceRegressions: ConformanceRegression[] = [];
  const baseBehaviorIdsSorted = Array.from(baseBehaviorMap.keys()).sort();

  for (const behaviorId of baseBehaviorIdsSorted) {
    const baseB = baseBehaviorMap.get(behaviorId)!;
    const headB = headBehaviorMap.get(behaviorId);
    const baseAggregated = aggregateConformanceByKey(baseB.conformance);
    const headAggregated = headB ? aggregateConformanceByKey(headB.conformance) : [];

    for (const baseEntry of baseAggregated) {
      if (baseEntry.outcome !== 'pass') continue;

      const matchedHeadSpecId = matchBaseSpecToHead(
        baseEntry.specificationId,
        baseData.records,
        headData.records,
        staleness,
      );
      const targetSpecIdForHead = matchedHeadSpecId ?? baseEntry.specificationId;

      const matchingHeadEntry = headAggregated.find(
        he =>
          he.specificationId === targetSpecIdForHead &&
          he.condition === baseEntry.condition &&
          he.platform === baseEntry.platform,
      );

      const after: ConformanceOutcomeOrNone = matchingHeadEntry
        ? matchingHeadEntry.outcome
        : 'none';

      if (after !== 'pass') {
        conformanceRegressions.push({
          behaviorId,
          specificationId: targetSpecIdForHead,
          condition: baseEntry.condition,
          ...(baseEntry.platform !== undefined ? { platform: baseEntry.platform } : {}),
          before: 'pass',
          after,
        });
      }
    }
  }

  // linkStaleness: current를 제외한 reusable / outdated / orphaned 연결 목록
  const linkStaleness: CommitDiffLinkStaleness[] = staleness.links
    .filter(
      (entry): entry is typeof entry & { readonly state: 'reusable' | 'outdated' | 'orphaned' } =>
        entry.state !== 'current',
    )
    .map(entry => ({
      linkId: entry.linkId,
      behaviorId: entry.behaviorId,
      state: entry.state,
      reason: entry.reason,
    }));

  return {
    schemaVersion: DIFF_SCHEMA_VERSION,
    mode: 'commit',
    baseCommit,
    headCommit,
    addedBehaviors,
    removedBehaviors,
    statusTransitions,
    conformanceRegressions,
    linkStaleness,
  };
}

function resolvePlatformList(
  requestedPlatforms: readonly string[] | undefined,
  review: ReviewOutput,
  records: readonly AnyRecord[],
): readonly string[] {
  if (requestedPlatforms !== undefined && requestedPlatforms.length > 0) {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (let i = 0; i < requestedPlatforms.length; i++) {
      const raw = requestedPlatforms[i];
      if (typeof raw !== 'string' || raw.trim().length === 0) {
        throw new SchemaError(`platforms[${i}] must be a non-empty string`, {
          path: `platforms[${i}]`,
        });
      }
      const trimmed = raw.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        normalized.push(trimmed);
      }
    }
    return normalized;
  }

  // 미지정 시 커밋의 verdict/conformance 플랫폼을 우선 자동 수집하고, 없으면 run/build 플랫폼을 수집한다.
  const discovered = new Set<string>();
  for (const behavior of review.behaviors) {
    for (const v of behavior.verifications) {
      if (v.platform !== undefined) discovered.add(v.platform);
    }
    for (const c of behavior.conformance) {
      if (c.platform !== undefined) discovered.add(c.platform);
    }
  }
  for (const record of records) {
    if (record.kind === 'verdict' && record.platform !== undefined) {
      discovered.add(record.platform);
    }
  }
  if (discovered.size === 0) {
    for (const record of records) {
      if (record.kind === 'run') {
        discovered.add(`${record.at.environment.os}-${record.at.environment.arch}`);
      } else if (record.kind === 'build' && record.at.platform !== 'any') {
        discovered.add(record.at.platform);
      }
    }
  }
  return Array.from(discovered).sort();
}

function verdictCriterionKey(verdict: Verification): string {
  if (verdict.criterion.kind === 'specification') {
    return JSON.stringify(['specification', verdict.criterion.specificationId, verdict.condition]);
  }
  return JSON.stringify([verdict.criterion.kind, verdict.criterion.label, verdict.condition]);
}

function detectBehaviorPlatformDivergence(
  behavior: BehaviorReview,
  platformSet: ReadonlySet<string>,
): boolean {
  // 1. 대상 플랫폼 중 어느 하나라도 동일 조건 내 pass/fail 모순 판정(`conformanceConflicts`)이 있으면 divergent
  for (const conflict of behavior.conformanceConflicts) {
    if (conflict.platform !== undefined && platformSet.has(conflict.platform)) {
      return true;
    }
  }

  // 2. 동일 `(specificationId, condition)`에 대해 플랫폼 간 conformance outcome이 갈리면 divergent
  const conformanceOutcomes = new Map<string, Set<string>>();
  for (const item of behavior.conformance) {
    if (item.platform === undefined || !platformSet.has(item.platform)) continue;
    const key = JSON.stringify([item.specificationId, item.condition]);
    let outcomes = conformanceOutcomes.get(key);
    if (!outcomes) {
      outcomes = new Set<string>();
      conformanceOutcomes.set(key, outcomes);
    }
    outcomes.add(item.outcome);
    if (outcomes.size > 1) {
      return true;
    }
  }

  // 3. 동일 `(criterion, condition)`에 대해 플랫폼 간 verdict outcome이 갈리면 divergent
  const verdictOutcomes = new Map<string, Set<string>>();
  for (const verdict of behavior.verifications) {
    if (verdict.platform === undefined || !platformSet.has(verdict.platform)) continue;
    const key = verdictCriterionKey(verdict);
    let outcomes = verdictOutcomes.get(key);
    if (!outcomes) {
      outcomes = new Set<string>();
      verdictOutcomes.set(key, outcomes);
    }
    outcomes.add(verdict.outcome);
    if (outcomes.size > 1) {
      return true;
    }
  }

  return false;
}

/**
 * 동일 커밋에서 서로 다른 플랫폼의 검증 판정(`verifications`)과 명세 부합(`conformance`)을 비교해
 * 통합 `PlatformDiffResult`를 계산한다 (`UL-FEAT-007`, `UL-INC-004`).
 *
 * - `platforms`를 생략하거나 빈 배열로 전달하면 해당 커밋에 기록된 플랫폼을 자동 탐색한다.
 * - 동일 `(criterion/specificationId, condition)`에서 두 플랫폼의 outcome이 다르거나
 *   특정 플랫폼에 `conformanceConflicts`가 존재하면 `divergent: true`로 표시하고 `divergentBehaviorIds`에 포함한다.
 */
export async function diffPlatforms(
  store: LensStore,
  commitInput: string,
  platforms?: readonly string[],
): Promise<PlatformDiffResult> {
  const commit = await normalizeCommitHash(store, commitInput, 'commit');
  const { records, review } = await computeCommitReview(store, commit);

  const resolvedPlatforms = resolvePlatformList(platforms, review, records.records);
  const platformSet = new Set<string>(resolvedPlatforms);

  const behaviors: PlatformBehaviorDiff[] = [];
  const divergentBehaviorIds: string[] = [];

  for (const behavior of review.behaviors) {
    const byPlatform: Record<string, PlatformBehaviorSummary> = {};
    for (const platform of resolvedPlatforms) {
      const verdicts: PlatformVerdictSummary[] = behavior.verifications
        .filter(v => v.platform === platform)
        .map(v => ({
          id: v.id,
          criterionKind: v.criterion.kind,
          condition: v.condition,
          outcome: v.outcome,
        }));
      const conformance: PlatformConformanceSummary[] = behavior.conformance
        .filter(c => c.platform === platform)
        .map(c => ({
          specificationId: c.specificationId,
          condition: c.condition,
          outcome: c.outcome,
        }));
      byPlatform[platform] = { verdicts, conformance };
    }

    const divergent = detectBehaviorPlatformDivergence(behavior, platformSet);
    if (divergent) {
      divergentBehaviorIds.push(behavior.id);
    }

    behaviors.push({
      behaviorId: behavior.id,
      byPlatform,
      divergent,
    });
  }

  return {
    schemaVersion: DIFF_SCHEMA_VERSION,
    mode: 'platform',
    commit,
    platforms: resolvedPlatforms,
    behaviors,
    divergentBehaviorIds,
  };
}
