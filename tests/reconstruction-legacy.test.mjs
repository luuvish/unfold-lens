import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { migrateAnalysis, queryAnalysis } from '@unfold-lens/app';
import { analysisId, canonicalJson, CorruptionError, recordId, reviewBehaviors, SchemaError } from '@unfold-lens/core';
import { acquireWriteLock, listAnalysisIds, readAnalysis } from '@unfold-lens/store';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

async function copyReviewInput(t) {
  const dir = await mkdtemp(join(tmpdir(), 'unfold-lens-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const raw = await readFile(new URL('../examples/elk-rs-layered/review-input.json', import.meta.url), 'utf8');
  const path = join(dir, 'review-input.json');
  await writeFile(path, raw);
  return { path, raw, input: JSON.parse(raw) };
}

test('AT-15 · 공개 검토 입력의 원본 대응, 직접 연결, 중복 반입과 1차 재조회', async t => {
  const { root } = await makeShipmentRepo(t);
  const { path, raw, input } = await copyReviewInput(t);
  const original = reviewBehaviors(input);
  const snapshot = await migrateAnalysis(root, path);
  assert.equal(snapshot.commit, input.commit);
  assert.equal(snapshot.legacy.sourceId, analysisId('legacy', input));
  assert.deepEqual(snapshot.legacy.input, input);
  const { mapping } = snapshot.legacy;
  const records = [...input.behaviors, ...input.evidence, ...input.verifications, ...input.links];
  const sources = [...records, ...input.specificationSearches];
  assert.equal(mapping.length, sources.length);
  assert.deepEqual(mapping.map(m => m.originalId), [
    ...records.map(r => r.id), ...input.specificationSearches.map((_, i) => 'specificationSearches/' + i),
  ]);
  assert.equal(mapping.filter(m => !m.itemIds.length && m.reason.startsWith('보류')).length, 41);
  assert.equal(snapshot.items.length, 8);
  assert.equal(snapshot.groups.filter(g => ['coffman', 'edge'].includes(g.name)).length, 0);
  for (const item of snapshot.items) {
    const source = sources[item.start - 1];
    assert.equal(source.id, item.externalId);
    assert.equal(item.evidence.digest, analysisId('range', canonicalJson(source)));
  }
  const byId = new Map(snapshot.items.map(i => [i.id, i]));
  assert.equal(snapshot.relations.length, 7);
  for (const relation of snapshot.relations) {
    const from = byId.get(relation.from);
    const to = byId.get(relation.to);
    assert.equal(from.kind, 'behavior');
    const link = input.links.find(l => l.behaviorId === from.externalId && l.targetId === to.externalId);
    assert.equal(relation.kind, 'legacy-' + link.kind);
    assert.equal(relation.state, link.confidence === 'confirmed' ? 'confirmed' : 'candidate');
    assert.equal(relation.reason, link.reason);
  }
  const first = input.behaviors[0];
  const view = await queryAnalysis(root, snapshot.id, first.id);
  assert.equal(byId.get(view.selected).name, first.label);
  assert.deepEqual([...new Set(view.items.map(i => i.area))].sort(), ['implementation', 'spec', 'verification']);
  assert.equal(view.evaluation.procedures[0].execution, 'unknown');
  assert.equal(view.runs.length, 0);

  assert.equal(await readFile(path, 'utf8'), raw);
  await writeFile(path, JSON.stringify(input));
  assert.equal(canonicalJson(await migrateAnalysis(root, path)), canonicalJson(snapshot));
  assert.deepEqual(await listAnalysisIds(root), [snapshot.id]);
  assert.deepEqual(reviewBehaviors((await readAnalysis(root, snapshot.id)).legacy.input), original);
});

test('AT-15 · 잘린 입력, 내용 ID·참조 손상, 민감 환경, 쓰기 충돌 시 게시하지 않는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const { path, raw, input } = await copyReviewInput(t);
  await writeFile(path, raw.slice(0, raw.lastIndexOf('}')));
  await assert.rejects(migrateAnalysis(root, path), CorruptionError);
  const invalid = async (change, error) => {
    const value = structuredClone(input);
    change(value);
    await writeFile(path, JSON.stringify(value));
    await assert.rejects(migrateAnalysis(root, path), error);
  };
  await invalid(v => { v.evidence[0].limits.push('changed'); }, CorruptionError);
  await invalid(v => { v.links[0].targetId = 'missing'; }, SchemaError);
  await invalid(v => { v.specificationSearches[0].behaviorId = 'missing'; }, SchemaError);
  await invalid(v => {
    const row = v.verifications[0];
    row.evidenceIds = ['missing'];
    row.id = recordId(row);
  }, /판정 근거/);
  await invalid(v => {
    const row = v.evidence[0];
    row.at.env.AUTH_TOKEN = 'unpublished';
    row.id = recordId(row);
  }, /민감한 키/);
  await writeFile(path, raw);
  const lock = await acquireWriteLock(root);
  try {
    await assert.rejects(migrateAnalysis(root, path));
  } finally {
    await lock.release();
  }
  assert.deepEqual(await listAnalysisIds(root), []);
  assert.equal(await readFile(path, 'utf8'), raw);
  const recovered = await migrateAnalysis(root, path);
  assert.deepEqual(await listAnalysisIds(root), [recovered.id]);
});

test('AT-15 · 같은 코드가 두 역할을 맡거나 연결이 중복되면 임의로 합치지 않는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const { path, input } = await copyReviewInput(t);
  const check = input.links.find(l => l.kind === 'check');
  input.links.push(
    { ...check, id: 'additional-role', kind: 'implementation' },
    { ...check, id: 'second-opinion', confidence: 'inferred' },
  );
  await writeFile(path, JSON.stringify(input));
  const result = await migrateAnalysis(root, path);
  const mapping = result.legacy.mapping;
  const row = id => mapping.find(m => m.originalId === id);
  assert.equal(row(check.targetId).itemIds.length, 2);
  assert.match(row(check.id).reason, /보류/);
  assert.match(row('second-opinion').reason, /보류/);
  assert.equal(row('additional-role').itemIds.length, 2);
  await assert.rejects(queryAnalysis(root, result.id, check.targetId), SchemaError);
});

test('AT-16 · 1차 실험 A~D를 반입하면 접두사·동작 등록과 관계없이 원래 자료를 찾는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const { path, input } = await copyReviewInput(t);
  const original = await migrateAnalysis(root, path);
  const migrate = async changes => {
    await writeFile(path, JSON.stringify({ ...input, ...changes }));
    return migrateAnalysis(root, path);
  };
  const prefix = row => ({ ...row, behaviorId: 'layout/' + row.behaviorId });
  const renamed = await migrate({
    behaviors: input.behaviors.map(b => ({ ...b, id: 'layout/' + b.id })),
    links: input.links.map(prefix),
    specificationSearches: input.specificationSearches.map(prefix),
  });
  assert.deepEqual(renamed.groups, original.groups);
  const groupOf = result => result.items.map(i =>
    [i.name, result.memberships.find(m => m.itemId === i.id).groupId]);
  assert.deepEqual(groupOf(renamed), groupOf(original));

  const unlinked = await migrate({
    behaviors: [], links: [], specificationSearches: [], implementationSearches: [],
  });
  assert.equal(unlinked.relations.length, 0);
  assert.equal(unlinked.items.filter(i => i.area === 'spec').length, 2);
  const partial = await migrate({
    links: input.links.filter(l => ['specification', 'implementation', 'check'].includes(l.kind)),
  });
  const { evaluation } = await queryAnalysis(root, partial.id);
  // 1차의 세 동작이 동일한 검증 정의 한 개를 참조한다.
  assert.equal(evaluation.procedures.length, 1);
  assert.equal(evaluation.procedures[0].execution, 'unknown');
});
