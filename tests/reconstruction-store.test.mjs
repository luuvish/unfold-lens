import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, symlink, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { applyAnalysisReview, sealAnalysis, SchemaError } from '@unfold-lens/core';
import { saveAnalysis, acquireWriteLock, listAnalysisIds, readAnalysis } from '@unfold-lens/store';
import { scanAnalysis } from '@unfold-lens/app';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReview, shipmentReport2 } from './fixtures/reconstruction/shipment-review.mjs';

test('AT-03 · 잠금 충돌·중단된 쓰기·오류 시 결과를 공개하지 않으며 같은 커밋의 결과를 각각 복원한다', async t => {
  const { root } = await makeShipmentRepo(t);
  assert.deepEqual(await listAnalysisIds(root), []);
  assert.ok(!(await readdir(root)).includes('.unfold-lens'));
  const source = await scanAnalysis(root);
  const a1 = applyAnalysisReview(source, shipmentReview(source));
  const a2 = applyAnalysisReview(a1, shipmentReport2(a1));
  const dir = join(root, '.unfold-lens', 'analysis');
  const lock = await acquireWriteLock(root);
  try {
    await assert.rejects(saveAnalysis(root, a1));
    await writeFile(join(dir,'.unfinished.tmp'), '{"id":');
  } finally {
    await lock.release();
  }
  assert.deepEqual(await listAnalysisIds(root), [source.id]);
  await assert.rejects(saveAnalysis(root, a2), SchemaError);
  const invalid = sealAnalysis({ ...a1, plan: { tasks: [{ id: 'missing' }] } });
  await assert.rejects(saveAnalysis(root, invalid), SchemaError);
  await saveAnalysis(root, a1);
  await saveAnalysis(root, a2);
  await saveAnalysis(root, a2);
  assert.equal((await listAnalysisIds(root)).length, 3);
  assert.equal((await readAnalysis(root, a1.id)).runs.length, 1);
  assert.equal((await readAnalysis(root, a2.id)).runs.length, 2);
  await assert.rejects(readAnalysis(root, '../unsafe'), SchemaError);
  const target = join(dir,a2.id + '.json');
  const raw = await readFile(target,'utf8');
  await writeFile(target, raw.replace('보고서 9번','가짜 보고서'));
  await assert.rejects(readAnalysis(root, a2.id), SchemaError);
  await assert.rejects(saveAnalysis(root, a2), SchemaError);
  assert.equal((await readAnalysis(root, a1.id)).id, a1.id);
});

test('AT-03 · 저장 경로의 심볼릭 링크를 따라 쓰지 않는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const dst = join(root,'outside');
  await mkdir(dst);
  await symlink(dst, join(root,'.unfold-lens'), 'junction');
  await assert.rejects(scanAnalysis(root), /디렉터리/);
  assert.deepEqual(await readdir(dst), []);
});
