import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scanAnalysis } from '@unfold-lens/app';
import { applyAnalysisReview, evaluateAnalysis } from '@unfold-lens/core';
import { readAnalysis, saveAnalysis } from '@unfold-lens/store';
import { compareAnalysis } from '@unfold-lens/incremental';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReview } from './fixtures/reconstruction/shipment-review.mjs';

function sameMeaning(result) {
  const items = new Map(result.items.map(i => [i.id,i]));
  const groups = new Map(result.groups.map(g => [g.id,g]));
  return {
    items: result.items.map(i => [i.key,i.revision,i.path,i.start,i.end,i.evidence.id]).sort(),
    groups: result.memberships.map(m => [groups.get(m.groupId).name,items.get(m.itemId).key]).sort(),
    relations: result.relations.map(r => [items.get(r.from).key,items.get(r.to).key,r.kind,r.state]).sort(),
    runs: result.runs,
  };
}

test('AT-06·08 · 문서 이동·계약 수정·삭제·실행 판본 변경 후 증분 조사와 전체 조사를 대조한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const commit = () => { git('add','-A'); git('commit','-m','revise shipment'); };
  const a0 = await scanAnalysis(root);
  const patch = shipmentReview(a0);
  const a1 = applyAnalysisReview(a0,patch);
  await saveAnalysis(root,a1);
  const clause = a0.items.find(i => i.path === 'docs/rules.md' && i.start === 7);
  git('mv','docs/rules.md','docs/policy.md');
  commit();
  const moved = await scanAnalysis(root,'HEAD',a0.id);
  assert.ok(compareAnalysis(a0,moved).moved.includes(clause.id));
  assert.equal(moved.items.find(i => i.id === clause.id).path,'docs/policy.md');
  assert.deepEqual(sameMeaning(moved), sameMeaning(await scanAnalysis(root)));
  const order = join(root,'src/order.ts');
  // S9 · 함수의 주석만 변경해도 기존 실행을 새 커밋에서 수행한 것으로 해석하지 않는다.
  await writeFile(order,(await readFile(order,'utf8')) + '\n// changed\n');
  commit();
  const a3 = await scanAnalysis(root,'HEAD',a1.id);
  assert.equal(a3.runs.length,0);
  assert.equal(a3.plan,undefined);
  assert.deepEqual(compareAnalysis(a1,a3).runsAbsent,['E1']);
  assert.equal((await readAnalysis(root,a1.id)).runs.length,1);
  const before = evaluateAnalysis(a1);
  const after = evaluateAnalysis({ ...a3, runs: a1.runs, plan: {
    obligations:[{ ...patch.plan.obligations[0], specId: a3.items.find(i => i.name === clause.name).id }],
  } });
  assert.equal(before.obligations[0].status,'met');
  assert.equal(after.obligations[0].status,'unknown');
  assert.deepEqual(after.obligations[0].excluded,[{runId:'E1',reason:'commit'}]);
  const path = join(root,'docs/policy.md');
  await writeFile(path,(await readFile(path,'utf8')).replace('적으면','같거나 적으면'));
  git('rm','docs/verification.md');
  commit();
  const next = await scanAnalysis(root,'HEAD',moved.id);
  assert.ok(compareAnalysis(moved,next).removed.includes(clause.id));
  assert.deepEqual(sameMeaning(next),sameMeaning(await scanAnalysis(root)));
  assert.equal(git('status','--porcelain'),'');
});
