/** 이미 정규화된 근거를 검토한다. 저장소 탐색이나 테스트 실행은 하지 않는다. */
export interface EvidenceAddress {
  readonly id: string;
  readonly commit: string;
  readonly kind: 'doc' | 'code' | 'observation' | 'run' | 'proof';
  readonly at: Readonly<Record<string, unknown>>;
}

export interface Behavior {
  readonly id: string;
  readonly label: string;
}

export interface Verification {
  readonly id: string;
  readonly commit: string;
  readonly criterion:
    | { readonly kind: 'test' | 'parity'; readonly label: string }
    | { readonly kind: 'specification'; readonly specificationId: string };
  readonly condition: string;
  readonly evidenceIds: readonly string[];
  readonly outcome: 'pass' | 'fail';
}

export interface Link {
  readonly id: string;
  readonly behaviorId: string;
  readonly kind: 'specification' | 'implementation' | 'observation' | 'verification';
  readonly targetId: string;
  readonly confidence: 'confirmed' | 'inferred';
  readonly evidenceIds: readonly string[];
  readonly reason: string;
}

/** 한 동작의 예정 범위와 실제로 살펴본 범위다. 생략하면 미확인으로 둔다. */
export interface SpecificationSearch {
  readonly behaviorId: string;
  readonly planned: readonly string[];
  readonly inspected: readonly string[];
  readonly state: 'complete' | 'partial' | 'failed';
}

export interface ReviewInput {
  readonly commit: string;
  readonly behaviors: readonly Behavior[];
  readonly evidence: readonly EvidenceAddress[];
  readonly verifications: readonly Verification[];
  readonly links: readonly Link[];
  readonly specificationSearches: readonly SpecificationSearch[];
}

export type SpecificationStatus = 'linked' | 'unconfirmed' | 'not-found-in-scope' | 'unknown';

export interface ReviewIssue {
  readonly linkId: string;
  readonly problem: 'unknown-behavior' | 'invalid-target' | 'invalid-evidence' | 'missing-reason';
}

export interface Conformance {
  readonly verificationId: string;
  readonly specificationId: string;
  readonly condition: string;
  readonly outcome: 'pass' | 'fail';
}

function targetMatches(kind: Link['kind'], record: EvidenceAddress): boolean {
  switch (kind) {
    case 'specification': return record.kind === 'doc';
    case 'implementation': return record.kind === 'code';
    case 'observation': return record.kind === 'observation' || record.kind === 'run';
    default: return false;
  }
}

function uniqueIndex<T extends { readonly id: string }>(records: readonly T[], label: string): Map<string, T> {
  const result = new Map<string, T>();
  for (const record of records) {
    if (result.has(record.id)) throw new Error(`Duplicate ${label} id: ${record.id}`);
    result.set(record.id, record);
  }
  return result;
}

/** 동일한 입력에서는 동일한 JSON 직렬화 가능 결과를 반환한다. */
export function reviewBehaviors(input: ReviewInput) {
  const evidence = uniqueIndex(input.evidence, 'evidence');
  const verifications = uniqueIndex(input.verifications, 'verification');
  const behaviors = uniqueIndex(input.behaviors, 'behavior');
  uniqueIndex(input.links, 'link');
  const issues: ReviewIssue[] = [];
  const links: Link[] = [];
  const sameCommitEvidence = (id: string) => evidence.get(id)?.commit === input.commit;
  const cited = (ids: readonly string[]) => ids.length > 0 && ids.every(sameCommitEvidence);

  for (const link of input.links) {
    const record = evidence.get(link.targetId);
    const verdict = verifications.get(link.targetId);
    const validTarget = link.kind === 'verification'
      ? verdict?.commit === input.commit && verdict.condition.trim().length > 0
        && cited(verdict.evidenceIds)
      : record?.commit === input.commit && targetMatches(link.kind, record);
    let problem: ReviewIssue['problem'] | undefined;
    if (!behaviors.has(link.behaviorId)) problem = 'unknown-behavior';
    else if (!validTarget) problem = 'invalid-target';
    else if (!cited(link.evidenceIds)) problem = 'invalid-evidence';
    else if (!link.reason.trim()) problem = 'missing-reason';
    if (problem) issues.push({ linkId: link.id, problem });
    else links.push(link);
  }

  const rows = input.behaviors.map(behavior => {
    const outgoing = links.filter(link => link.behaviorId === behavior.id);
    const candidates = outgoing.filter(link => link.kind === 'specification');
    const specified = new Set(candidates.filter(link => link.confidence === 'confirmed').map(link => link.targetId));
    const searches = input.specificationSearches.filter(search => search.behaviorId === behavior.id);
    const complete = searches.length > 0 && searches.every(search =>
      search.state === 'complete' && search.planned.length > 0 &&
      search.planned.every(location => search.inspected.includes(location)));
    const rejectedSpecLink = input.links.some(link =>
      link.behaviorId === behavior.id && link.kind === 'specification' && !links.includes(link));
    const specification: SpecificationStatus = specified.size ? 'linked'
      : candidates.length || rejectedSpecLink ? 'unconfirmed'
      : complete ? 'not-found-in-scope' : 'unknown';

    const checks = outgoing.flatMap(link => {
      if (link.kind !== 'verification' || link.confidence !== 'confirmed') return [];
      const verdict = verifications.get(link.targetId);
      return verdict ? [verdict] : [];
    });
    const conformance: Conformance[] = checks.flatMap(verdict => {
      if (verdict.criterion.kind !== 'specification' ||
          !specified.has(verdict.criterion.specificationId)) return [];
      return [{ verificationId: verdict.id, specificationId: verdict.criterion.specificationId,
        condition: verdict.condition, outcome: verdict.outcome }];
    });
    return { ...behavior, specification, specificationSearches: searches,
      links: outgoing, verifications: checks, conformance };
  });

  // 두 방향 모두 동일한 링크를 참조한다. 배열 표현은 JSON에서 바로 쓸 수 있다.
  const bySpecification = Array.from(new Set(links.filter(link => link.kind === 'specification')
    .map(link => link.targetId)), specificationId => ({
    specificationId,
    links: links.filter(link => link.kind === 'specification' && link.targetId === specificationId),
  }));

  return { commit: input.commit, behaviors: rows, bySpecification,
    evidence: input.evidence.filter(item => item.commit === input.commit), issues };
}
