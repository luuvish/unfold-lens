import {
  analysisId, assertAnalysis, buildAnalysis, canonicalJson, reviewBehaviors, sealAnalysis,
  validateRecord, validateReviewInput, verifyRecordId,
  type AnalysisSnapshot, type CodeRecord, type DocRecord, type ItemDraft, type ProofRecord,
  type RelationDraft, type ReviewInput,
} from '@unfold-lens/core';
import {
  assertSafeRelativePosixPath, isSensitiveEnvKey, readExternalJsonFile,
  rejectSensitiveAnalysis, saveMigratedAnalysis,
} from '@unfold-lens/store';

function validateReferences(input: ReviewInput) {
  const evidence = new Map(input.evidence.map(e => [e.id, e]));
  const convertible = new Map<string, CodeRecord | DocRecord | ProofRecord>();
  const behaviors = new Set(input.behaviors.map(b => b.id));
  for (const b of input.behaviors) {
    if (b.origin?.recordId) assertAnalysis(evidence.has(b.origin.recordId), '동작 출처가 없습니다.');
  }
  for (const search of [...input.specificationSearches, ...(input.implementationSearches ?? [])]) {
    assertAnalysis(behaviors.has(search.behaviorId), '탐색 범위가 가리키는 동작이 없습니다.');
  }
  for (const record of [...input.evidence, ...input.verifications]) {
    assertAnalysis(record.commit === input.commit, '반입 자료에 다른 커밋이 섞여 있습니다.');
    verifyRecordId({ ...record });
    if (record.from) {
      const parent = evidence.get(record.from);
      assertAnalysis(parent && ['build', 'index', 'run'].includes(parent.kind), '원본 자료의 생성 기록이 없습니다.');
      if (record.kind === 'observation') {
        assertAnalysis(parent.kind === 'run', '관찰에 대응하는 수행 기록이 없습니다.');
      }
    }
    // 초기 실행 자료는 시각 표기와 환경 필드가 다르다. 외부 경로에 접근하거나
    // 환경을 보충하지 않고 내용 ID와 참조를 확인한 이후 원본으로만 보관한다.
    if (record.kind === 'run' || record.kind === 'build' || record.kind === 'index') {
      assertAnalysis(typeof record.at.directory === 'string', '산출물 디렉터리가 없습니다.');
      assertSafeRelativePosixPath(record.at.directory);
      assertAnalysis(!Object.keys(record.at.env ?? {}).some(isSensitiveEnvKey),
        '실행 환경에 민감한 키가 있습니다.');
      continue;
    }
    const checked = validateRecord(record);
    if (checked.kind === 'doc' || checked.kind === 'proof' || checked.kind === 'code') {
      convertible.set(checked.id, checked);
    }
    if (record.kind === 'verdict') {
      assertAnalysis(record.evidenceIds.every(id => evidence.has(id)), '판정 근거가 없습니다.');
      if (record.definitionId) {
        assertAnalysis(evidence.get(record.definitionId)?.kind === 'code', '판정의 검증 정의가 없습니다.');
      }
      if (record.criterion.kind === 'specification') {
        assertAnalysis(evidence.get(record.criterion.specificationId)?.kind === 'doc', '판정의 명세가 없습니다.');
      }
    }
  }
  assertAnalysis(!reviewBehaviors(input).issues.length, '기존 연결의 대상, 근거 또는 사유가 잘못되었습니다.');
  return convertible;
}

/** 기존 검토자가 직접 연결한 두 항목만 옮긴다. 동작을 경유한 추론은 하지 않는다. */
export async function migrateAnalysis(root: string, filePath: string): Promise<AnalysisSnapshot> {
  const raw = await readExternalJsonFile(filePath);
  rejectSensitiveAnalysis(raw);
  const input = validateReviewInput(raw);
  const convertible = validateReferences(input);

  const sourceId = analysisId('legacy', input);
  const path = 'legacy/' + sourceId + '/review-input.jsonl';
  const records = [
    ...input.behaviors, ...input.evidence, ...input.verifications, ...input.links,
    ...input.specificationSearches, ...(input.implementationSearches ?? []),
  ];
  const positions = new Map<object, number>(records.map((value, i) => [value, i + 1]));
  const items: ItemDraft[] = [];
  const relations: RelationDraft[] = [];
  const correspondence: { originalId: string; keys: string[]; reason: string }[] = [];
  // 근거 위치는 반입한 JSON 배열의 원본 행을 가리킨다.
  function add(value: { id: string }, draft: Pick<ItemDraft, 'area' | 'kind' | 'group' | 'name' | 'condition'>) {
    const originalId = value.id;
    const line = positions.get(value)!;
    const key = 'legacy/' + draft.kind + '/' + originalId;
    items.push({ ...draft, externalId: originalId, key, path, start: line, end: line });
    return key;
  }
  function track(originalId: string, keys: string[], reason: string) {
    correspondence.push({ originalId, keys, reason });
  }

  const behaviorKeys = new Map<string, string>();
  for (const b of input.behaviors) {
    const key = add(b, {
      area: 'implementation', kind: 'behavior', group: '등록 동작', name: b.label,
      ...(b.condition ? { condition: b.condition } : {}),
    });
    behaviorKeys.set(b.id, key);
    track(b.id, [key], '1차 등록 동작과 원래 이름을 보존했습니다.');
  }

  const checks = new Set(input.links.filter(l => l.kind === 'check').map(l => l.targetId));
  for (const verdict of input.verifications) if (verdict.definitionId) checks.add(verdict.definitionId);
  const implementations = new Set(input.links.filter(l => l.kind === 'implementation').map(l => l.targetId));
  const targetKeys = new Map<string, string>();
  for (const e of input.evidence) {
    const record = convertible.get(e.id);
    if (!record) {
      track(e.id, [], '보류 · ' + e.kind + ' 원본을 보존하고 새로운 수행으로 계산하지 않습니다.');
      continue;
    }
    const keys: string[] = [];
    if (record.kind === 'doc') {
      const at = record.at;
      const name = at.specId ?? at.section ?? ('path' in at ? at.path : at.url);
      const key = add(e, { area: 'spec', kind: 'document', group: '명세 위치', name });
      targetKeys.set('specification/' + e.id, key);
      keys.push(key);
    } else if (record.kind === 'proof') {
      const key = add(e, { area: 'verification', kind: 'proof', group: '증명', name: record.at.theorem });
      targetKeys.set('verification/' + e.id, key);
      keys.push(key);
    } else if (record.kind === 'code') {
      const at = record.at;
      const name = at.symbol ?? at.path;
      if (checks.has(e.id) || at.roles?.includes('test')) {
        const key = add(e, { area: 'verification', kind: 'check', group: '검증 정의', name });
        targetKeys.set('check/' + e.id, key);
        keys.push(key);
      }
      if (implementations.has(e.id) || (!keys.length && at.roles?.includes('definition'))) {
        const key = add(e, { area: 'implementation', kind: 'code', group: '구현 위치', name });
        targetKeys.set('implementation/' + e.id, key);
        keys.push(key);
      }
    }
    track(e.id, keys, keys.length ? '자료의 위치와 기존 역할을 옮겼습니다.' : '보류 · 코드가 담당하는 역할이 불분명합니다.');
  }

  for (const verdict of input.verifications) {
    track(verdict.id, [], '보류 · 1차 판정의 근거와 조건을 보존하고 재판정은 보류합니다.');
  }
  // 기존 연결은 ID가 달라도 두 끝점과 관계 종류가 같을 수 있다.
  // 새 관계 한 건으로 임의 병합하지 않고 해당 원본들을 검토 대상으로 남긴다.
  const signatures = input.links.map(l => canonicalJson([l.behaviorId, l.kind, l.targetId]));
  const counts = new Map<string, number>();
  for (const signature of signatures) counts.set(signature, (counts.get(signature) ?? 0) + 1);
  for (const [index, link] of input.links.entries()) {
    if (counts.get(signatures[index]) !== 1) {
      track(link.id, [], '보류 · 같은 항목에 같은 종류의 연결이 여러 건이라 검토가 필요합니다.');
      continue;
    }
    const from = behaviorKeys.get(link.behaviorId)!;
    const to = targetKeys.get(link.kind + '/' + link.targetId);
    if (!to) {
      track(link.id, [], '보류 · 연결 대상이 원본 기록으로만 보존되어 있습니다.');
      continue;
    }
    relations.push({
      from, to, kind: 'legacy-' + link.kind, reason: link.reason,
      state: link.confidence === 'confirmed' ? 'confirmed' : 'candidate',
    });
    track(link.id, [from, to], '1차 연결의 양 끝입니다. 원래의 근거 ID와 사유는 검토 입력에 남습니다.');
  }
  for (const axis of ['specificationSearches', 'implementationSearches'] as const) {
    input[axis]?.forEach((s, i) => track(axis + '/' + i, [behaviorKeys.get(s.behaviorId)!],
      '기존 동작별 탐색 범위를 보존했습니다. 조사 상태 ' + s.state));
  }

  const base = buildAnalysis(input.commit, [{ path, text: records.map(canonicalJson).join('\n') }], {
    items, relations, limits: [
      '반입한 검토 입력에서 확인한 항목입니다. Git 소스와 실행 산출물은 다시 조사하지 않았습니다.',
      '기존 관찰과 판정은 원본에 남습니다. 변환을 보류한 이유는 legacy.mapping에서 확인할 수 있습니다.',
    ],
  });
  const byKey = new Map(base.items.map(item => [item.key, item.id]));
  const mapping = correspondence.map(({ originalId, keys, reason }) => ({
    originalId, itemIds: keys.map(key => byKey.get(key)!), reason,
  }));
  return saveMigratedAnalysis(root, sealAnalysis({
    ...base, reason: '1차 검토 입력 변환', legacy: { sourceId, input, mapping },
  }));
}
