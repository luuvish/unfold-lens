import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAnalysisReview, buildAnalysis, sealAnalysis, selectAnalysis, SchemaError } from '@unfold-lens/core';
import { extractProgram } from '@unfold-lens/adapters';

function build(texts) {
  const files = Object.entries(texts).map(([path, text]) => ({ path, text }));
  return buildAnalysis('1'.repeat(40), files, extractProgram(files));
}

test('AT-02 · 문서, 그룹, 항목, 관계와 원문 판본을 독립적으로 보존한다', () => {
  const first = build({ 'a.md': '# 정책\nWH-001 거절한다.\nWH-002 기록하지 않는다.', 'b.md': 'WH-001 허용한다.' });
  const [a,b,c] = first.items;
  assert.equal(a.externalId, c.externalId);
  assert.notEqual(a.id, c.id);
  assert.equal(first.relations.length, 0);
  const second = build({ 'a.md': '# 정책\n\nWH-001 거절한다.\nWH-002 기록한다.' });
  assert.equal(a.id, second.items[0].id);
  assert.equal(a.revision, second.items[0].revision);
  assert.notEqual(a.evidence.id, second.items[0].evidence.id);
  assert.notEqual(b.revision, second.items[1].revision);
  const draft = {
    reason: '그룹 이름 정정', renameGroups: [{ id: first.groups[0].id, name: '입고 규정' }],
    relations: [{ from: b.id, to: a.id, kind: 'depends', state: 'candidate', reason: '조건 대조 필요' }],
  };
  const changed = applyAnalysisReview(first, draft);
  assert.equal(changed.groups[0].name, '입고 규정');
  assert.deepEqual(changed.memberships, first.memberships);
  assert.deepEqual(changed.items, first.items);
  assert.equal(changed.relations.length, 1);
  assert.deepEqual(selectAnalysis(changed,a.id).relations, selectAnalysis(changed,b.id).relations);
  assert.equal(selectAnalysis(changed,c.id).relations.length, 0);
  assert.equal(applyAnalysisReview(changed, draft).id, changed.id);
  assert.throws(() => applyAnalysisReview(first, { ...draft, relations: [{...draft.relations[0], to: 'unknown'}] }), SchemaError);
  assert.throws(() => sealAnalysis({ ...changed, groups: [] }), SchemaError);
  assert.throws(() => sealAnalysis({ ...changed, items: [a, a] }), SchemaError);
});

test('AT-02 · 변경의 근거와 원문 미리보기 이후의 변경도 추적한다', () => {
  const first = build({ 'x.md': 'WH-001 ' + 'A'.repeat(700) + 'B' });
  const second = build({ 'x.md': 'WH-001 ' + 'A'.repeat(700) + 'C' });
  assert.equal(first.items[0].evidence.excerpt, second.items[0].evidence.excerpt);
  assert.notEqual(first.items[0].revision, second.items[0].revision);
});

test('AT-02 · 한 근거에서 서로 다른 검사·감사를 분리하고 계보와 사유를 보존한다', () => {
  const source = build({ 'evidence.md': '원장 검사와 감사 표본 검토를 수행한다.' });
  const sourceId = source.items[0].id;
  const patch = {
    reason: '검증 방법 분리',
    items: ['check','audit'].map(kind => ({
      area:'verification', kind, name:kind, group:'원장', sourceId, key:kind, reason:'검증 계획',
    })),
  };
  const result = applyAnalysisReview(source,patch);
  assert.equal(result.items.length,3);
  assert.deepEqual(result.lineage.map(l => l.previousId),[sourceId,sourceId]);
  assert.equal(new Set(result.lineage.map(l => l.itemId)).size,2);
  assert.equal(result.relations.length,0);
  assert.equal(applyAnalysisReview(result,patch).id, result.id);
});
