/** 이미 정규화된 근거를 검토한다. 저장소 탐색이나 테스트 실행은 하지 않는다. */
export interface EvidenceAddress {
  readonly id: string;
  readonly commit: string;
  readonly kind: 'index' | 'build' | 'run' | 'doc' | 'code' | 'observation' | 'proof';
  readonly at: Readonly<Record<string, unknown>>;
  readonly from?: string;
  readonly limits: readonly string[];
}

export interface Behavior {
  readonly id: string;
  readonly label: string;
}

/** 검증 판정 레코드다. `not-run`은 그 조건의 실행이 없었다는 기록이다. */
export interface Verification {
  readonly id: string;
  readonly kind: 'verdict';
  readonly commit: string;
  readonly criterion:
    | { readonly kind: 'test' | 'parity'; readonly label: string }
    | { readonly kind: 'specification'; readonly specificationId: string };
  readonly condition: string;
  readonly evidenceIds: readonly string[];
  /** 이 판정이 따른 검증 정의의 `code` 레코드. 정의 없이 내린 판정에는 없다. */
  readonly definitionId?: string;
  readonly outcome: 'pass' | 'fail' | 'not-run';
  readonly from?: string;
  readonly limits: readonly string[];
}

export interface Link {
  readonly id: string;
  readonly behaviorId: string;
  /** `check`는 검증 정의를, `verification`은 판정이나 증명을 가리킨다. */
  readonly kind: 'specification' | 'implementation' | 'observation' | 'check' | 'verification';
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
export type ImplementationStatus = 'linked' | 'unconfirmed' | 'unknown';
/** 검증 정의가 실행됐는지다. `unknown`은 실행 기록을 찾지 못했을 뿐이라는 뜻이다. */
export type CheckState = 'executed' | 'not-run' | 'unknown';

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
    case 'implementation': case 'check': return record.kind === 'code';
    case 'observation': return record.kind === 'observation' || record.kind === 'run';
    case 'verification': return record.kind === 'proof';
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
  const usable = (verdict: Verification | undefined) => verdict !== undefined
    && verdict.commit === input.commit && verdict.condition.trim().length > 0 && cited(verdict.evidenceIds)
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

  const rows = input.behaviors.map(behavior => {
    const outgoing = links.filter(link => link.behaviorId === behavior.id);
    const confirmed = (kind: Link['kind']) => outgoing
      .filter(link => link.kind === kind && link.confidence === 'confirmed').map(link => link.targetId);
    // 추론한 연결과 문제로 걸러진 연결은 후보로만 남고 빈칸을 닫지 않는다.
    const candidate = (kind: Link['kind']) => input.links
      .some(link => link.behaviorId === behavior.id && link.kind === kind);

    const specified = new Set(confirmed('specification'));
    const searches = input.specificationSearches.filter(search => search.behaviorId === behavior.id);
    const complete = searches.length > 0 && searches.every(search =>
      search.state === 'complete' && search.planned.length > 0 &&
      search.planned.every(location => search.inspected.includes(location)));
    const specification: SpecificationStatus = specified.size ? 'linked'
      : candidate('specification') ? 'unconfirmed'
      : complete ? 'not-found-in-scope' : 'unknown';
    const implementation: ImplementationStatus = confirmed('implementation').length ? 'linked'
      : candidate('implementation') ? 'unconfirmed' : 'unknown';

    const verified = confirmed('verification');
    const verdicts = verified.flatMap(id => verifications.get(id) ?? []);
    const proofs = verified.flatMap(id => evidence.get(id) ?? []);
    const checks = confirmed('check').map(definitionId => {
      const ran = verdicts.filter(verdict => verdict.definitionId === definitionId);
      const state: CheckState = ran.some(verdict => verdict.outcome !== 'not-run') ? 'executed'
        : ran.length ? 'not-run' : 'unknown';
      return { definitionId, state, verificationIds: ran.map(verdict => verdict.id) };
    });
    const conformance: Conformance[] = verdicts.flatMap(verdict => {
      if (verdict.outcome === 'not-run' || verdict.criterion.kind !== 'specification' ||
          !specified.has(verdict.criterion.specificationId)) return [];
      return [{ verificationId: verdict.id, specificationId: verdict.criterion.specificationId,
        condition: verdict.condition, outcome: verdict.outcome }];
    });
    return { ...behavior, specification, implementation, specificationSearches: searches,
      links: outgoing, verifications: verdicts, proofs, checks, conformance };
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
