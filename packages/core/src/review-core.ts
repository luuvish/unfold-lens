import { SchemaError } from './errors.js';
import {
  assertProofAxiomInvariant,
  defaultLinkId,
  isValidLinkId,
  validateBehavior,
  type Behavior,
  type BehaviorOrigin,
  type EvidenceAddress,
  type ImplementationSearch,
  type Link,
  type LinkConfidence,
  type LinkKind,
  type ReviewInput,
  type ScopeSearch,
  type SpecificationSearch,
  type Verification,
} from './schema.js';

export {
  defaultLinkId,
  type Behavior,
  type BehaviorOrigin,
  type EvidenceAddress,
  type ImplementationSearch,
  type Link,
  type LinkConfidence,
  type LinkKind,
  type ReviewInput,
  type ScopeSearch,
  type SpecificationSearch,
  type Verification,
};

export type SpecificationStatus = 'linked' | 'unconfirmed' | 'not-found-in-scope' | 'unknown';
export type ImplementationStatus = 'linked' | 'unconfirmed' | 'not-found-in-scope' | 'unknown';
/** 검증 정의가 실행됐는지다. `unknown`은 실행 기록을 찾지 못했을 뿐이라는 뜻이다. */
export type CheckState = 'executed' | 'not-run' | 'unknown';

export interface ReviewIssue {
  readonly linkId: string;
  readonly problem: 'unknown-behavior' | 'invalid-target' | 'invalid-evidence' | 'missing-reason';
}

export interface CheckSummary {
  readonly definitionId: string;
  readonly state: CheckState;
  readonly verificationIds: readonly string[];
}

export interface Conformance {
  readonly verificationId: string;
  readonly specificationId: string;
  readonly condition: string;
  readonly platform?: string;
  readonly outcome: 'pass' | 'fail';
}

export interface ConformanceConflict {
  readonly specificationId: string;
  readonly condition: string;
  readonly platform?: string;
  readonly passVerificationIds: readonly string[];
  readonly failVerificationIds: readonly string[];
}

export interface BehaviorReview extends Behavior {
  readonly specification: SpecificationStatus;
  readonly implementation: ImplementationStatus;
  readonly specificationSearches: readonly SpecificationSearch[];
  readonly implementationSearches: readonly ImplementationSearch[];
  readonly links: readonly Link[];
  readonly verifications: readonly Verification[];
  readonly proofs: readonly EvidenceAddress[];
  readonly checks: readonly CheckSummary[];
  readonly conformance: readonly Conformance[];
  readonly conformanceConflicts: readonly ConformanceConflict[];
}

export interface SpecificationReverseIndex {
  readonly specificationId: string;
  readonly links: readonly Link[];
}

export interface ReviewOutput {
  readonly commit: string;
  readonly behaviors: readonly BehaviorReview[];
  readonly bySpecification: readonly SpecificationReverseIndex[];
  readonly evidence: readonly EvidenceAddress[];
  readonly issues: readonly ReviewIssue[];
}

function targetMatches(kind: Link['kind'], record: EvidenceAddress): boolean {
  switch (kind) {
    case 'specification': return record.kind === 'doc';
    case 'implementation': case 'check': return record.kind === 'code';
    case 'observation': return record.kind === 'observation' || record.kind === 'run';
    case 'verification': return record.kind === 'proof';
  }
}

function uniqueIndex<T extends { readonly id: string }>(records: readonly T[], label: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const record of records) {
    if (result.has(record.id)) {
      throw new SchemaError(`Duplicate ${label} id: ${record.id}`, { path: `${label}.id` });
    }
    result.set(record.id, record);
  }
  return result;
}

function isCompleteScopeSearch(searches: readonly ScopeSearch[]): boolean {
  return searches.length > 0 && searches.every(search =>
    search.state === 'complete'
    && search.planned.length > 0
    && search.planned.every(location => search.inspected.includes(location)));
}

function computeConformanceConflicts(conformance: readonly Conformance[]): readonly ConformanceConflict[] {
  interface Group {
    readonly specificationId: string;
    readonly condition: string;
    readonly platform?: string;
    readonly passVerificationIds: string[];
    readonly failVerificationIds: string[];
  }
  const groups = new Map<string, Group>();
  for (const item of conformance) {
    const key = JSON.stringify([item.specificationId, item.condition, item.platform ?? '']);
    let group = groups.get(key);
    if (!group) {
      group = {
        specificationId: item.specificationId,
        condition: item.condition,
        ...(item.platform !== undefined ? { platform: item.platform } : {}),
        passVerificationIds: [],
        failVerificationIds: [],
      };
      groups.set(key, group);
    }
    if (item.outcome === 'pass') {
      group.passVerificationIds.push(item.verificationId);
    } else {
      group.failVerificationIds.push(item.verificationId);
    }
  }
  const conflicts: ConformanceConflict[] = [];
  for (const group of groups.values()) {
    if (group.passVerificationIds.length > 0 && group.failVerificationIds.length > 0) {
      conflicts.push({
        specificationId: group.specificationId,
        condition: group.condition,
        ...(group.platform !== undefined ? { platform: group.platform } : {}),
        passVerificationIds: group.passVerificationIds,
        failVerificationIds: group.failVerificationIds,
      });
    }
  }
  return conflicts;
}

/** 이미 정규화된 근거를 검토한다. 저장소 탐색이나 테스트 실행은 하지 않는다. 동일한 입력에서는 동일한 JSON 직렬화 가능 결과를 반환한다. */
export function reviewBehaviors(input: ReviewInput): ReviewOutput {
  for (let i = 0; i < input.behaviors.length; i++) {
    validateBehavior(input.behaviors[i], `behaviors[${i}]`);
  }
  for (let i = 0; i < input.links.length; i++) {
    const link = input.links[i];
    if (typeof link.id !== 'string' || !isValidLinkId(link.id)) {
      throw new SchemaError(`Invalid link id slug: ${String(link.id)}`, { path: `links[${i}].id` });
    }
  }
  for (let i = 0; i < input.evidence.length; i++) {
    const item = input.evidence[i];
    if (item.kind === 'proof') {
      assertProofAxiomInvariant(item.at, `evidence[${i}].at`, false);
    }
  }
  for (let i = 0; i < input.verifications.length; i++) {
    const verdict = input.verifications[i];
    if (
      verdict.platform !== undefined &&
      (typeof verdict.platform !== 'string' || verdict.platform.trim().length === 0)
    ) {
      throw new SchemaError(`verifications[${i}].platform must be a non-empty string when present`, {
        path: `verifications[${i}].platform`,
      });
    }
  }

  const evidence = uniqueIndex(input.evidence, 'evidence');
  const verifications = uniqueIndex(input.verifications, 'verification');
  const behaviors = uniqueIndex(input.behaviors, 'behavior');
  uniqueIndex(input.links, 'link');

  const implSearchList = input.implementationSearches ?? [];
  const issues: ReviewIssue[] = [];
  const links: Link[] = [];
  const sameCommitEvidence = (id: string) => evidence.get(id)?.commit === input.commit;
  const cited = (ids: readonly string[]) => ids.length > 0 && ids.every(sameCommitEvidence);
  const usable = (verdict: Verification | undefined) => verdict !== undefined
    && verdict.commit === input.commit
    && verdict.condition.trim().length > 0
    && cited(verdict.evidenceIds)
    && (verdict.definitionId === undefined
      || (sameCommitEvidence(verdict.definitionId) && evidence.get(verdict.definitionId)?.kind === 'code'));

  for (const link of input.links) {
    const record = evidence.get(link.targetId);
    const validTarget = (link.kind === 'verification' && usable(verifications.get(link.targetId)))
      || (record?.commit === input.commit && targetMatches(link.kind, record));
    let problem: ReviewIssue['problem'] | undefined;
    if (!behaviors.has(link.behaviorId)) problem = 'unknown-behavior';
    else if (!validTarget) problem = 'invalid-target';
    else if (!cited(link.evidenceIds)) problem = 'invalid-evidence';
    else if (!link.reason.trim()) problem = 'missing-reason';
    if (problem) issues.push({ linkId: link.id, problem });
    else links.push(link);
  }

  const rows: BehaviorReview[] = input.behaviors.map(behavior => {
    const outgoing = links.filter(link => link.behaviorId === behavior.id);
    const confirmed = (kind: Link['kind']) => outgoing
      .filter(link => link.kind === kind && link.confidence === 'confirmed')
      .map(link => link.targetId);
    // 추론한 연결과 문제로 걸러진 연결은 후보로만 남고 빈칸을 닫지 않는다.
    const candidate = (kind: Link['kind']) => input.links
      .some(link => link.behaviorId === behavior.id && link.kind === kind);

    const specified = new Set(confirmed('specification'));
    const specSearches = input.specificationSearches.filter(search => search.behaviorId === behavior.id);
    const implSearches = implSearchList.filter(search => search.behaviorId === behavior.id);

    const specification: SpecificationStatus = specified.size ? 'linked'
      : candidate('specification') ? 'unconfirmed'
      : isCompleteScopeSearch(specSearches) ? 'not-found-in-scope' : 'unknown';

    const implementation: ImplementationStatus = confirmed('implementation').length ? 'linked'
      : candidate('implementation') ? 'unconfirmed'
      : isCompleteScopeSearch(implSearches) ? 'not-found-in-scope' : 'unknown';

    const verified = confirmed('verification');
    const verdicts = verified.flatMap(id => verifications.get(id) ?? []);
    const proofs = verified.flatMap(id => evidence.get(id) ?? []);
    const checks: CheckSummary[] = confirmed('check').map(definitionId => {
      const ran = verdicts.filter(verdict => verdict.definitionId === definitionId);
      const state: CheckState = ran.some(verdict => verdict.outcome !== 'not-run') ? 'executed'
        : ran.length ? 'not-run' : 'unknown';
      return { definitionId, state, verificationIds: ran.map(verdict => verdict.id) };
    });
    const conformance: Conformance[] = verdicts.flatMap(verdict => {
      if (verdict.outcome === 'not-run' || verdict.criterion.kind !== 'specification' ||
          !specified.has(verdict.criterion.specificationId)) return [];
      return [{
        verificationId: verdict.id,
        specificationId: verdict.criterion.specificationId,
        condition: verdict.condition,
        ...(verdict.platform !== undefined ? { platform: verdict.platform } : {}),
        outcome: verdict.outcome,
      }];
    });
    const conformanceConflicts = computeConformanceConflicts(conformance);

    return {
      ...behavior,
      specification,
      implementation,
      specificationSearches: specSearches,
      implementationSearches: implSearches,
      links: outgoing,
      verifications: verdicts,
      proofs,
      checks,
      conformance,
      conformanceConflicts,
    };
  });

  // 두 방향 모두 동일한 링크를 참조한다. 배열 표현은 JSON에서 바로 쓸 수 있다.
  const bySpecification: SpecificationReverseIndex[] = Array.from(
    new Set(links.filter(link => link.kind === 'specification').map(link => link.targetId)),
    specificationId => ({
      specificationId,
      links: links.filter(link => link.kind === 'specification' && link.targetId === specificationId),
    }),
  );

  return {
    commit: input.commit,
    behaviors: rows,
    bySpecification,
    evidence: input.evidence.filter(item => item.commit === input.commit),
    issues,
  };
}
