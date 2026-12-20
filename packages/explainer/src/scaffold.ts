import {
  SCHEMA_VERSIONS,
  SchemaError,
  validateExplanationFile,
  type BehaviorReview,
  type ComparisonCell,
  type ComparisonColumn,
  type ComparisonRow,
  type ComparisonTable,
  type EvidenceAddress,
  type EvidenceBasis,
  type EvidenceRef,
  type ExplanationFile,
  type ExplanationSentence,
  type FlowDiagram,
  type FlowDiagramEdge,
  type FlowDiagramNode,
  type ReviewOutput,
  type ScopeSearch,
  type Verification,
} from '@unfold-lens/core';

export interface ScaffoldExplanationOptions {
  /** 설명 파일 제목. 생략 시 선택 동작을 바탕으로 자동 생성한다. */
  readonly title?: string;
  /** 설명에 포함할 동작 ID 목록. 생략 시 `reviewOutput.behaviors` 전체를 포함한다. */
  readonly behaviorIds?: readonly string[];
  /** 비교표(`comparisons`) 생성 여부. 생략 시 복수 동작 또는 복수 실행이 있으면 생성한다. */
  readonly includeComparison?: boolean;
  /** 흐름도(`diagrams`) 생성 여부. 기본값 `true`. */
  readonly includeDiagram?: boolean;
}

function dedupRefs(refs: readonly EvidenceRef[]): readonly EvidenceRef[] {
  const seen = new Set<string>();
  const result: EvidenceRef[] = [];
  for (const ref of refs) {
    const key = `${ref.basis}:${ref.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(ref);
  }
  return result;
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function isCompleteSearch(searches: readonly ScopeSearch[]): boolean {
  return (
    searches.length > 0 &&
    searches.every(
      search =>
        search.state === 'complete' &&
        search.planned.length > 0 &&
        search.planned.every(item => search.inspected.includes(item)),
    )
  );
}

function formatSearchUnknown(axisLabel: '명세' | '구현', searches: readonly ScopeSearch[]): string {
  if (searches.length === 0) {
    return `${axisLabel} 탐색 범위가 아직 기록되지 않아 확인되지 않았다.`;
  }
  const inspected = uniqueStrings(searches.flatMap(s => s.inspected));
  const planned = uniqueStrings(searches.flatMap(s => s.planned));
  if (isCompleteSearch(searches)) {
    return `선언한 ${axisLabel} 탐색 범위(${inspected.join(', ')})를 완료(complete)했으나 일치하는 근거를 찾지 못했다. 선언 범위 밖은 확인하지 않았다.`;
  }
  const states = uniqueStrings(searches.map(s => s.state)).join(', ');
  const inspectedSummary = inspected.length > 0 ? inspected.join(', ') : '없음';
  const plannedSummary = planned.length > 0 ? planned.join(', ') : '미지정';
  return `${axisLabel} 탐색이 미완료 상태(${states})다. 예정 범위: [${plannedSummary}], 확인 범위: [${inspectedSummary}].`;
}

function joinUnknownParts(parts: readonly (string | undefined)[]): string | undefined {
  const cleaned = uniqueStrings(parts.filter((part): part is string => typeof part === 'string'));
  return cleaned.length > 0 ? cleaned.join(' ') : undefined;
}

function formatLimitsNote(limits: readonly string[]): string | undefined {
  const cleaned = uniqueStrings(limits);
  if (cleaned.length === 0) return undefined;
  return `관측 한계: ${cleaned.join(' / ')}`;
}

interface RecordLookup {
  readonly commit: string;
  readonly evidenceById: ReadonlyMap<string, EvidenceAddress>;
  readonly verdictById: ReadonlyMap<string, Verification>;
}

function buildRecordLookup(reviewOutput: ReviewOutput): RecordLookup {
  const evidenceById = new Map<string, EvidenceAddress>();
  for (const item of reviewOutput.evidence) {
    if (item.commit === reviewOutput.commit) {
      evidenceById.set(item.id, item);
    }
  }
  const verdictById = new Map<string, Verification>();
  for (const behavior of reviewOutput.behaviors) {
    for (const verdict of behavior.verifications) {
      if (verdict.commit === reviewOutput.commit) {
        verdictById.set(verdict.id, verdict);
      }
    }
  }
  return { commit: reviewOutput.commit, evidenceById, verdictById };
}

function limitsForIds(lookup: RecordLookup, ids: readonly string[]): readonly string[] {
  const limits: string[] = [];
  for (const id of ids) {
    const ev = lookup.evidenceById.get(id);
    if (ev) limits.push(...ev.limits);
    const verdict = lookup.verdictById.get(id);
    if (verdict) limits.push(...verdict.limits);
  }
  return uniqueStrings(limits);
}

function refIfValid(lookup: RecordLookup, id: string, basis: EvidenceBasis): EvidenceRef | null {
  switch (basis) {
    case 'run': {
      const rec = lookup.evidenceById.get(id);
      return rec && (rec.kind === 'observation' || rec.kind === 'run') ? { id, basis } : null;
    }
    case 'proof': {
      const rec = lookup.evidenceById.get(id);
      return rec && rec.kind === 'proof' ? { id, basis } : null;
    }
    case 'code':
    case 'inference': {
      const rec = lookup.evidenceById.get(id);
      return rec && rec.kind === 'code' ? { id, basis } : null;
    }
    case 'spec': {
      const rec = lookup.evidenceById.get(id);
      return rec && rec.kind === 'doc' ? { id, basis } : null;
    }
    case 'verdict': {
      return lookup.verdictById.has(id) ? { id, basis } : null;
    }
  }
}

function findBehaviorRunIds(behavior: BehaviorReview, lookup: RecordLookup): readonly string[] {
  const runIds = new Set<string>();
  const inspectEvidenceId = (id: string): void => {
    const rec = lookup.evidenceById.get(id);
    if (!rec) return;
    if (rec.kind === 'run') {
      runIds.add(rec.id);
    } else if (rec.kind === 'observation' && rec.from !== undefined) {
      const parent = lookup.evidenceById.get(rec.from);
      if (parent && parent.kind === 'run') {
        runIds.add(parent.id);
      }
    }
  };

  for (const link of behavior.links) {
    inspectEvidenceId(link.targetId);
    for (const evId of link.evidenceIds) {
      inspectEvidenceId(evId);
    }
  }
  for (const verdict of behavior.verifications) {
    if (verdict.from !== undefined) {
      inspectEvidenceId(verdict.from);
    }
    for (const evId of verdict.evidenceIds) {
      inspectEvidenceId(evId);
    }
  }
  return Array.from(runIds);
}

function buildBehaviorSentences(
  behavior: BehaviorReview,
  lookup: RecordLookup,
): readonly ExplanationSentence[] {
  const sentences: ExplanationSentence[] = [];

  const confirmedObsRefs = dedupRefs(
    behavior.links
      .filter(link => link.kind === 'observation' && link.confidence === 'confirmed')
      .map(link => refIfValid(lookup, link.targetId, 'run'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );
  const confirmedSpecRefs = dedupRefs(
    behavior.links
      .filter(link => link.kind === 'specification' && link.confidence === 'confirmed')
      .map(link => refIfValid(lookup, link.targetId, 'spec'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );
  const candidateSpecRefs = dedupRefs(
    behavior.links
      .filter(link => link.kind === 'specification' && link.confidence === 'inferred')
      .map(link => refIfValid(lookup, link.targetId, 'spec'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );
  const confirmedCodeRefs = dedupRefs(
    behavior.links
      .filter(link => link.kind === 'implementation' && link.confidence === 'confirmed')
      .map(link => refIfValid(lookup, link.targetId, 'code'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );
  const inferredCodeRefs = dedupRefs(
    behavior.links
      .filter(link => link.kind === 'implementation' && link.confidence === 'inferred')
      .map(link => refIfValid(lookup, link.targetId, 'inference'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );
  const proofRefs = dedupRefs(
    behavior.proofs
      .map(proof => refIfValid(lookup, proof.id, 'proof'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );

  const nonSpecVerdicts = behavior.verifications.filter(
    verdict => verdict.criterion.kind !== 'specification',
  );
  const nonSpecVerdictRefs = dedupRefs(
    nonSpecVerdicts
      .map(v => refIfValid(lookup, v.id, 'verdict'))
      .filter((ref): ref is EvidenceRef => ref !== null),
  );

  // 1. 결과 우선 요약 문장 (관찰·명세 부합·판정·충돌)
  if (behavior.conformanceConflicts.length > 0) {
    for (const conflict of behavior.conformanceConflicts) {
      const passRefs = dedupRefs(
        conflict.passVerificationIds
          .map(id => refIfValid(lookup, id, 'verdict'))
          .filter((ref): ref is EvidenceRef => ref !== null),
      );
      const failRefs = dedupRefs(
        conflict.failVerificationIds
          .map(id => refIfValid(lookup, id, 'verdict'))
          .filter((ref): ref is EvidenceRef => ref !== null),
      );
      const specRef = refIfValid(lookup, conflict.specificationId, 'spec');
      const evidence = dedupRefs([...passRefs, ...(specRef ? [specRef] : [])]);
      const allIds = [...evidence.map(r => r.id), ...failRefs.map(r => r.id)];
      const platformLabel = conflict.platform ? ` (플랫폼 ${conflict.platform})` : '';
      const unknown = joinUnknownParts([
        '동일 조건에서 pass와 fail 판정이 공존하므로 단일 부합 여부로 단정할 수 없다.',
        formatLimitsNote(limitsForIds(lookup, allIds)),
      ]);
      sentences.push({
        text: `${behavior.label}(${behavior.id})은 조건 '${conflict.condition}'${platformLabel}에서 명세 부합 판정이 pass(${conflict.passVerificationIds.length}건)와 fail(${conflict.failVerificationIds.length}건)로 상충한다.`,
        evidence,
        ...(failRefs.length > 0 ? { against: failRefs } : {}),
        ...(unknown !== undefined ? { unknown } : {}),
      });
    }
  } else if (behavior.conformance.length > 0) {
    const confVerdictRefs = dedupRefs(
      behavior.conformance
        .map(item => refIfValid(lookup, item.verificationId, 'verdict'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const confSpecRefs = dedupRefs(
      behavior.conformance
        .map(item => refIfValid(lookup, item.specificationId, 'spec'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const evidence = dedupRefs([...confirmedObsRefs, ...confVerdictRefs, ...confSpecRefs]);
    const passCount = behavior.conformance.filter(c => c.outcome === 'pass').length;
    const failCount = behavior.conformance.filter(c => c.outcome === 'fail').length;
    const platforms = uniqueStrings(
      behavior.conformance.map(c => c.platform).filter((p): p is string => p !== undefined),
    );
    const platformSuffix = platforms.length > 0 ? ` (플랫폼: ${platforms.join(', ')})` : '';
    const limitsNote = formatLimitsNote(limitsForIds(lookup, evidence.map(r => r.id)));
    sentences.push({
      text: `${behavior.label}(${behavior.id})은 확인된 명세 기준 검증에서 pass ${passCount}건, fail ${failCount}건이 확인됐다${platformSuffix}.`,
      evidence,
      ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
    });
  } else if (confirmedObsRefs.length > 0 || nonSpecVerdictRefs.length > 0 || proofRefs.length > 0) {
    const evidence = dedupRefs([...confirmedObsRefs, ...nonSpecVerdictRefs, ...proofRefs]);
    const summaryBits: string[] = [];
    if (confirmedObsRefs.length > 0) {
      summaryBits.push(`실행 관찰 ${confirmedObsRefs.length}건`);
    }
    if (nonSpecVerdictRefs.length > 0) {
      const passCount = nonSpecVerdicts.filter(v => v.outcome === 'pass').length;
      const failCount = nonSpecVerdicts.filter(v => v.outcome === 'fail').length;
      const notRunCount = nonSpecVerdicts.filter(v => v.outcome === 'not-run').length;
      const kinds = uniqueStrings(nonSpecVerdicts.map(v => v.criterion.kind)).join('/');
      summaryBits.push(
        `${kinds} 검증 판정 ${nonSpecVerdicts.length}건(pass ${passCount}, fail ${failCount}${notRunCount > 0 ? `, not-run ${notRunCount}` : ''})`,
      );
    }
    if (proofRefs.length > 0) {
      summaryBits.push(`형식 증명 ${proofRefs.length}건`);
    }
    const unknown = joinUnknownParts([
      nonSpecVerdictRefs.length > 0
        ? 'test/parity 판정 결과는 명세 부합(conformance)과 별개이며, 확인된 명세 부합 판정은 아직 없다.'
        : '확인된 명세 부합(conformance) 판정은 아직 없다.',
      formatLimitsNote(limitsForIds(lookup, evidence.map(r => r.id))),
    ]);
    sentences.push({
      text: `${behavior.label}(${behavior.id})에서 ${summaryBits.join(', ')}이 기록됐다.`,
      evidence,
      ...(unknown !== undefined ? { unknown } : {}),
    });
  } else {
    const fallbackRefs = dedupRefs([...confirmedSpecRefs, ...confirmedCodeRefs, ...inferredCodeRefs]);
    const unknown = joinUnknownParts([
      '확인된 실행 관찰과 검증 판정이 아직 연결되지 않았다.',
      formatLimitsNote(limitsForIds(lookup, fallbackRefs.map(r => r.id))),
    ]);
    sentences.push({
      text: `${behavior.label}(${behavior.id})은 아직 실행 관찰이나 검증 판정이 연결되지 않은 상태다.`,
      evidence: fallbackRefs,
      ...(unknown !== undefined ? { unknown } : {}),
    });
  }

  // 별도 test/parity 판정 문장 (conformance 문장이 이미 출력된 경우 구분 제시)
  if (
    (behavior.conformance.length > 0 || behavior.conformanceConflicts.length > 0) &&
    nonSpecVerdictRefs.length > 0
  ) {
    const passCount = nonSpecVerdicts.filter(v => v.outcome === 'pass').length;
    const failCount = nonSpecVerdicts.filter(v => v.outcome === 'fail').length;
    const kinds = uniqueStrings(nonSpecVerdicts.map(v => v.criterion.kind)).join('/');
    const limitsNote = formatLimitsNote(limitsForIds(lookup, nonSpecVerdictRefs.map(r => r.id)));
    sentences.push({
      text: `${behavior.label}(${behavior.id})에는 명세 부합과 별도로 ${kinds} 검증 판정 ${nonSpecVerdicts.length}건(pass ${passCount}, fail ${failCount})이 기록돼 있다.`,
      evidence: nonSpecVerdictRefs,
      ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
    });
  }

  // 2. 명세 연결 상태 문장
  if (behavior.specification === 'linked' && confirmedSpecRefs.length > 0) {
    const limitsNote = formatLimitsNote(limitsForIds(lookup, confirmedSpecRefs.map(r => r.id)));
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 기대 동작은 확인된 명세 근거 ${confirmedSpecRefs.length}건에 연결돼 있다.`,
      evidence: confirmedSpecRefs,
      ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
    });
  } else if (behavior.specification === 'unconfirmed') {
    const unknown = joinUnknownParts([
      '명세 연결 후보가 추론/미확인 상태이므로 확인된 명세로 단정할 수 없다.',
      behavior.specificationSearches.length > 0
        ? formatSearchUnknown('명세', behavior.specificationSearches)
        : undefined,
      formatLimitsNote(limitsForIds(lookup, candidateSpecRefs.map(r => r.id))),
    ]);
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 명세 연결은 후보 단계(unconfirmed)로 남아 있다.`,
      evidence: candidateSpecRefs,
      unknown,
    });
  } else if (behavior.specification === 'not-found-in-scope') {
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 명세는 선언한 탐색 범위 안에서 찾지 못했다(not-found-in-scope).`,
      evidence: [],
      unknown: formatSearchUnknown('명세', behavior.specificationSearches),
    });
  } else {
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 명세 연결은 아직 미확인(unknown)이다.`,
      evidence: [],
      unknown: formatSearchUnknown('명세', behavior.specificationSearches),
    });
  }

  // 3. 구현 연결 상태 문장
  if (behavior.implementation === 'linked' && confirmedCodeRefs.length > 0) {
    const limitsNote = formatLimitsNote(limitsForIds(lookup, confirmedCodeRefs.map(r => r.id)));
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 구현은 확인된 코드 근거 ${confirmedCodeRefs.length}건에 연결돼 있다.`,
      evidence: confirmedCodeRefs,
      ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
    });
  } else if (behavior.implementation === 'unconfirmed') {
    const unknown = joinUnknownParts([
      '구현 연결이 추론/미확인(unconfirmed) 상태이며 실행 계측으로 확정되지 않았다.',
      behavior.implementationSearches.length > 0
        ? formatSearchUnknown('구현', behavior.implementationSearches)
        : undefined,
      formatLimitsNote(limitsForIds(lookup, inferredCodeRefs.map(r => r.id))),
    ]);
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 구현 위치는 코드 추론 후보(unconfirmed)로 연결돼 있다.`,
      evidence: inferredCodeRefs,
      unknown,
    });
  } else if (behavior.implementation === 'not-found-in-scope') {
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 구현 코드는 선언한 탐색 범위 안에서 찾지 못했다(not-found-in-scope).`,
      evidence: [],
      unknown: formatSearchUnknown('구현', behavior.implementationSearches),
    });
  } else {
    sentences.push({
      text: `${behavior.label}(${behavior.id})의 구현 연결은 아직 미확인(unknown)이다.`,
      evidence: [],
      unknown: formatSearchUnknown('구현', behavior.implementationSearches),
    });
  }

  return sentences;
}

function buildBehaviorComparisonTable(
  behaviors: readonly BehaviorReview[],
  lookup: RecordLookup,
): ComparisonTable {
  const columns: ComparisonColumn[] = behaviors.map(behavior => {
    const runIds = findBehaviorRunIds(behavior, lookup);
    return {
      id: behavior.id,
      label: behavior.label,
      ...(runIds.length === 1 ? { runId: runIds[0] } : {}),
    };
  });

  const obsCells: Record<string, ComparisonCell> = {};
  const implCells: Record<string, ComparisonCell> = {};
  const specCells: Record<string, ComparisonCell> = {};
  const verdictCells: Record<string, ComparisonCell> = {};

  for (const behavior of behaviors) {
    const obsRefs = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'observation' && link.confidence === 'confirmed')
        .map(link => refIfValid(lookup, link.targetId, 'run'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    if (obsRefs.length > 0) {
      const limitsNote = formatLimitsNote(limitsForIds(lookup, obsRefs.map(r => r.id)));
      obsCells[behavior.id] = {
        text: `실행 관찰 ${obsRefs.length}건 확인`,
        evidence: obsRefs,
        ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
      };
    } else {
      obsCells[behavior.id] = {
        text: '미확인',
        evidence: [],
        unknown: '확인된 실행 관찰 레코드가 연결되지 않았다.',
      };
    }

    const confirmedCode = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'implementation' && link.confidence === 'confirmed')
        .map(link => refIfValid(lookup, link.targetId, 'code'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const inferredCode = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'implementation' && link.confidence === 'inferred')
        .map(link => refIfValid(lookup, link.targetId, 'inference'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    if (behavior.implementation === 'linked' && confirmedCode.length > 0) {
      const limitsNote = formatLimitsNote(limitsForIds(lookup, confirmedCode.map(r => r.id)));
      implCells[behavior.id] = {
        text: `구현 확인 (${confirmedCode.length}건)`,
        evidence: confirmedCode,
        ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
      };
    } else if (behavior.implementation === 'unconfirmed') {
      implCells[behavior.id] = {
        text: '구현 추론 후보 (unconfirmed)',
        evidence: inferredCode,
        unknown: joinUnknownParts([
          '구현 연결이 추론 상태이며 실행 계측으로 확정되지 않았다.',
          formatLimitsNote(limitsForIds(lookup, inferredCode.map(r => r.id))),
        ]),
      };
    } else {
      implCells[behavior.id] = {
        text: behavior.implementation === 'not-found-in-scope' ? '범위 내 미발견' : '미확인',
        evidence: [],
        unknown: formatSearchUnknown('구현', behavior.implementationSearches),
      };
    }

    const confRefs = dedupRefs(
      behavior.conformance
        .map(c => refIfValid(lookup, c.verificationId, 'verdict'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const specRefs = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'specification' && link.confidence === 'confirmed')
        .map(link => refIfValid(lookup, link.targetId, 'spec'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    if (behavior.conformanceConflicts.length > 0 && confRefs.length > 0) {
      const limitsNote = formatLimitsNote(limitsForIds(lookup, confRefs.map(r => r.id)));
      specCells[behavior.id] = {
        text: `명세 부합 충돌 (${behavior.conformanceConflicts.length}건)`,
        evidence: confRefs,
        unknown: joinUnknownParts([
          '동일 조건에서 pass와 fail이 공존한다.',
          limitsNote,
        ]),
      };
    } else if (behavior.conformance.length > 0 && confRefs.length > 0) {
      const pass = behavior.conformance.filter(c => c.outcome === 'pass').length;
      const fail = behavior.conformance.filter(c => c.outcome === 'fail').length;
      const evidence = dedupRefs([...confRefs, ...specRefs]);
      const limitsNote = formatLimitsNote(limitsForIds(lookup, evidence.map(r => r.id)));
      specCells[behavior.id] = {
        text: `명세 부합 pass ${pass} / fail ${fail}`,
        evidence,
        ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
      };
    } else if (behavior.specification === 'linked' && specRefs.length > 0) {
      const limitsNote = formatLimitsNote(limitsForIds(lookup, specRefs.map(r => r.id)));
      specCells[behavior.id] = {
        text: '명세 연결됨 (부합 판정 없음)',
        evidence: specRefs,
        unknown: joinUnknownParts(['명세 부합(conformance) 판정은 아직 없다.', limitsNote]),
      };
    } else if (behavior.specification === 'unconfirmed') {
      const candSpec = dedupRefs(
        behavior.links
          .filter(link => link.kind === 'specification' && link.confidence === 'inferred')
          .map(link => refIfValid(lookup, link.targetId, 'spec'))
          .filter((ref): ref is EvidenceRef => ref !== null),
      );
      specCells[behavior.id] = {
        text: '명세 후보 (unconfirmed)',
        evidence: candSpec,
        unknown: joinUnknownParts([
          '명세 연결이 미확인(unconfirmed) 상태다.',
          formatLimitsNote(limitsForIds(lookup, candSpec.map(r => r.id))),
        ]),
      };
    } else {
      specCells[behavior.id] = {
        text: behavior.specification === 'not-found-in-scope' ? '범위 내 명세 미발견' : '명세 미확인',
        evidence: [],
        unknown: formatSearchUnknown('명세', behavior.specificationSearches),
      };
    }

    const nonSpec = behavior.verifications.filter(v => v.criterion.kind !== 'specification');
    const nonSpecRefs = dedupRefs(
      nonSpec
        .map(v => refIfValid(lookup, v.id, 'verdict'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    if (nonSpecRefs.length > 0) {
      const pass = nonSpec.filter(v => v.outcome === 'pass').length;
      const fail = nonSpec.filter(v => v.outcome === 'fail').length;
      const kinds = uniqueStrings(nonSpec.map(v => v.criterion.kind)).join('/');
      const limitsNote = formatLimitsNote(limitsForIds(lookup, nonSpecRefs.map(r => r.id)));
      verdictCells[behavior.id] = {
        text: `${kinds}: pass ${pass} / fail ${fail}`,
        evidence: nonSpecRefs,
        ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
      };
    } else {
      verdictCells[behavior.id] = {
        text: '판정 없음',
        evidence: [],
        unknown: '연결된 test/parity 검증 판정이 없다.',
      };
    }
  }

  const rows: ComparisonRow[] = [
    { label: '실행 관찰', cells: obsCells },
    { label: '구현 연결', cells: implCells },
    { label: '명세 연결 및 부합', cells: specCells },
    { label: '테스트·기준 판정 (test/parity)', cells: verdictCells },
  ];

  return {
    id: 'cmp-behaviors',
    title: '동작별 근거·검증 상태 비교',
    columns,
    rows,
  };
}

function buildRunComparisonTable(
  behavior: BehaviorReview,
  runIds: readonly string[],
  lookup: RecordLookup,
): ComparisonTable {
  const columns: ComparisonColumn[] = runIds.map((runId, idx) => {
    const runRec = lookup.evidenceById.get(runId);
    const scenario =
      runRec && typeof runRec.at.scenario === 'string' ? runRec.at.scenario : `run-${idx + 1}`;
    const tool = runRec && typeof runRec.at.tool === 'string' ? runRec.at.tool : 'run';
    return {
      id: `run-${idx + 1}`,
      label: `${scenario} (${tool})`,
      runId,
    };
  });

  const runCells: Record<string, ComparisonCell> = {};
  const verdictCells: Record<string, ComparisonCell> = {};

  for (let i = 0; i < runIds.length; i++) {
    const colId = columns[i].id;
    const runId = runIds[i];
    const runRef = refIfValid(lookup, runId, 'run');
    const obsForRun = behavior.links
      .filter(link => link.kind === 'observation' && link.confidence === 'confirmed')
      .map(link => lookup.evidenceById.get(link.targetId))
      .filter(
        (rec): rec is EvidenceAddress =>
          rec !== undefined && (rec.id === runId || rec.from === runId),
      )
      .map(rec => refIfValid(lookup, rec.id, 'run'))
      .filter((ref): ref is EvidenceRef => ref !== null);
    const cellRefs = dedupRefs([...(runRef ? [runRef] : []), ...obsForRun]);
    const limitsNote = formatLimitsNote(limitsForIds(lookup, cellRefs.map(r => r.id)));
    runCells[colId] =
      cellRefs.length > 0
        ? {
            text: `실행 기록 및 관찰 ${obsForRun.length}건`,
            evidence: cellRefs,
            ...(limitsNote !== undefined ? { unknown: limitsNote } : {}),
          }
        : {
            text: '미확인',
            evidence: [],
            unknown: '해당 실행에 연결된 관찰이 없다.',
          };

    const verdictsForRun = behavior.verifications.filter(
      v => v.from === runId || v.evidenceIds.some(id => id === runId || lookup.evidenceById.get(id)?.from === runId),
    );
    const vRefs = dedupRefs(
      verdictsForRun
        .map(v => refIfValid(lookup, v.id, 'verdict'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    if (vRefs.length > 0) {
      const outcomes = uniqueStrings(verdictsForRun.map(v => `${v.criterion.kind}:${v.outcome}`)).join(', ');
      const vLimits = formatLimitsNote(limitsForIds(lookup, vRefs.map(r => r.id)));
      verdictCells[colId] = {
        text: outcomes,
        evidence: vRefs,
        ...(vLimits !== undefined ? { unknown: vLimits } : {}),
      };
    } else {
      verdictCells[colId] = {
        text: '판정 없음',
        evidence: [],
        unknown: '이 실행에서 도출된 검증 판정이 없다.',
      };
    }
  }

  return {
    id: `cmp-runs-${behavior.id}`,
    title: `${behavior.label} 실행별 비교`,
    columns,
    rows: [
      { label: '실행·관찰', cells: runCells },
      { label: '검증 판정', cells: verdictCells },
    ],
  };
}

function buildFlowDiagram(
  behaviors: readonly BehaviorReview[],
  lookup: RecordLookup,
): FlowDiagram {
  const nodes: FlowDiagramNode[] = [
    {
      id: 'entry',
      label: `검토 진입 (${behaviors.length}개 동작)`,
    },
  ];
  const edges: FlowDiagramEdge[] = [];
  const hasDivergence =
    behaviors.length > 1 ||
    behaviors.some(
      b =>
        b.conformanceConflicts.length > 0 ||
        b.conformance.some(c => c.outcome === 'fail') ||
        b.verifications.some(v => v.outcome === 'fail'),
    );

  for (let i = 0; i < behaviors.length; i++) {
    const behavior = behaviors[i];
    const behaviorNodeId = `b-${i}`;
    const outcomeNodeId = `b-${i}-outcome`;

    const codeRefs = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'implementation')
        .map(link =>
          refIfValid(lookup, link.targetId, link.confidence === 'confirmed' ? 'code' : 'inference'),
        )
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const obsRefs = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'observation' && link.confidence === 'confirmed')
        .map(link => refIfValid(lookup, link.targetId, 'run'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const verdictRefs = dedupRefs(
      behavior.verifications
        .map(v => refIfValid(lookup, v.id, 'verdict'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const specRefs = dedupRefs(
      behavior.links
        .filter(link => link.kind === 'specification' && link.confidence === 'confirmed')
        .map(link => refIfValid(lookup, link.targetId, 'spec'))
        .filter((ref): ref is EvidenceRef => ref !== null),
    );
    const outcomeRefs = dedupRefs([...obsRefs, ...verdictRefs, ...specRefs]);

    nodes.push({
      id: behaviorNodeId,
      label: `${behavior.label} [${behavior.id}]`,
      ...(codeRefs.length > 0 ? { evidence: codeRefs } : {}),
    });

    const outcomeLabel =
      behavior.conformanceConflicts.length > 0
        ? `명세 부합 충돌 (${behavior.conformanceConflicts.length}건)`
        : behavior.conformance.length > 0
          ? `명세 부합 ${behavior.conformance.every(c => c.outcome === 'pass') ? 'pass' : 'fail 포함'}`
          : behavior.verifications.length > 0
            ? `판정 ${behavior.verifications.length}건 (명세 부합 없음)`
            : '실행·판정 미확인';

    nodes.push({
      id: outcomeNodeId,
      label: outcomeLabel,
      ...(outcomeRefs.length > 0 ? { evidence: outcomeRefs } : {}),
    });

    edges.push({
      from: 'entry',
      to: behaviorNodeId,
      label: behavior.condition ?? behavior.id,
      ...(behaviors.length > 1 ? { diverged: true } : {}),
    });

    const edgeDiverged =
      behavior.conformanceConflicts.length > 0 ||
      behavior.conformance.some(c => c.outcome === 'fail') ||
      behavior.verifications.some(v => v.outcome === 'fail');

    edges.push({
      from: behaviorNodeId,
      to: outcomeNodeId,
      label: `spec:${behavior.specification} / impl:${behavior.implementation}`,
      ...(edgeDiverged ? { diverged: true } : {}),
      ...(outcomeRefs.length > 0 ? { evidence: outcomeRefs } : {}),
    });
  }

  return {
    id: 'flow-review-overview',
    title: hasDivergence ? '동작별 분기 및 검증 결과 흐름' : '동작 검증 흐름',
    kind: hasDivergence ? 'branch' : 'sequence',
    nodes,
    edges,
  };
}

function collectCitedIds(explanation: {
  readonly sentences: readonly ExplanationSentence[];
  readonly comparisons?: readonly ComparisonTable[];
  readonly diagrams?: readonly FlowDiagram[];
}): readonly string[] {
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

/**
 * 검토 결과(`ReviewOutput`)로부터 하이브리드 설명 JSON(`unfold-lens/explanation/1`) 초안을 스캐폴딩한다 (`UL-EXP-001`, `UL-EXP-004`, `UL-EXP-006`, `UL-EXP-007`).
 * 생성 결과는 항상 `validateExplanationFile()` 및 `validateExplanation()` 위반 0건을 만족한다.
 */
export function scaffoldExplanation(
  reviewOutput: ReviewOutput,
  options: ScaffoldExplanationOptions = {},
): ExplanationFile {
  const lookup = buildRecordLookup(reviewOutput);
  const byId = new Map(reviewOutput.behaviors.map(b => [b.id, b]));

  let selectedBehaviors: readonly BehaviorReview[];
  if (options.behaviorIds !== undefined) {
    const resolved: BehaviorReview[] = [];
    const seen = new Set<string>();
    for (const id of options.behaviorIds) {
      if (seen.has(id)) continue;
      seen.add(id);
      const found = byId.get(id);
      if (!found) {
        throw new SchemaError(`Behavior '${id}' was not found in ReviewOutput`, {
          path: 'behaviorIds',
        });
      }
      resolved.push(found);
    }
    selectedBehaviors = resolved;
  } else {
    selectedBehaviors = reviewOutput.behaviors;
  }

  const title =
    options.title?.trim() ||
    (selectedBehaviors.length === 1
      ? `${selectedBehaviors[0].label} 동작 설명`
      : selectedBehaviors.length > 1
        ? `${selectedBehaviors.map(b => b.label).slice(0, 3).join(', ')} 동작 비교 설명`
        : `커밋 ${reviewOutput.commit.slice(0, 12)} 동작 설명`);

  const sentences: ExplanationSentence[] = [];
  if (selectedBehaviors.length === 0) {
    sentences.push({
      text: '이 커밋에 등록되거나 선택된 동작이 아직 없다.',
      evidence: [],
      unknown: '동작 후보 수집 및 등록(annotate)이 수행되지 않아 검토할 동작이 없다.',
    });
  } else {
    for (const behavior of selectedBehaviors) {
      sentences.push(...buildBehaviorSentences(behavior, lookup));
    }
  }

  const singleBehaviorRuns =
    selectedBehaviors.length === 1 ? findBehaviorRunIds(selectedBehaviors[0], lookup) : [];
  const shouldIncludeComparison =
    options.includeComparison ??
    (selectedBehaviors.length >= 2 || singleBehaviorRuns.length >= 2);

  let comparisons: ComparisonTable[] | undefined;
  if (shouldIncludeComparison && selectedBehaviors.length > 0) {
    if (selectedBehaviors.length === 1 && singleBehaviorRuns.length >= 2) {
      comparisons = [buildRunComparisonTable(selectedBehaviors[0], singleBehaviorRuns, lookup)];
    } else {
      comparisons = [buildBehaviorComparisonTable(selectedBehaviors, lookup)];
    }
  }

  const shouldIncludeDiagram = options.includeDiagram ?? selectedBehaviors.length > 0;
  const diagrams: FlowDiagram[] | undefined =
    shouldIncludeDiagram && selectedBehaviors.length > 0
      ? [buildFlowDiagram(selectedBehaviors, lookup)]
      : undefined;

  // 비교표·흐름도에서 인용된 레코드 중 limits가 문장 unknown에 아직 반영되지 않았으면 보강 문장을 추가한다 (UL-EXP-007).
  const allUnknownText = [
    ...sentences.map(s => s.unknown ?? ''),
    ...(comparisons ?? []).flatMap(t =>
      t.rows.flatMap(r => Object.values(r.cells).map(c => c.unknown ?? '')),
    ),
  ]
    .join('\n')
    .toLowerCase();

  const citedIds = collectCitedIds({ sentences, comparisons, diagrams });
  const missingLimits = limitsForIds(lookup, citedIds).filter(
    limit => !allUnknownText.includes(limit.toLowerCase()),
  );
  if (missingLimits.length > 0) {
    sentences.push({
      text: '인용된 실행·근거 레코드에는 추가 관측 한계가 기록돼 있다.',
      evidence: [],
      unknown: formatLimitsNote(missingLimits),
    });
  }

  const explanation: ExplanationFile = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title,
    commit: reviewOutput.commit,
    ...(selectedBehaviors.length > 0
      ? { behaviorIds: selectedBehaviors.map(b => b.id) }
      : {}),
    sentences,
    ...(comparisons !== undefined ? { comparisons } : {}),
    ...(diagrams !== undefined ? { diagrams } : {}),
  };

  return validateExplanationFile(explanation);
}
