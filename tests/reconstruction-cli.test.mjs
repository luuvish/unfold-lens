import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile } from 'node:fs/promises';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReview, shipmentReport2 } from './fixtures/reconstruction/shipment-review.mjs';

const bin = fileURLToPath(new URL('../packages/cli/dist/bin.js', import.meta.url));
const args = (root, ...rest) => [bin,'analysis','--target',root,...rest];
const cli = (root, ...rest) => execFileSync(process.execPath, args(root,...rest), { encoding: 'utf8', maxBuffer: 16e6 });
const json = (root,...rest) => JSON.parse(cli(root,'--json',...rest));
const ratios = ({ evaluation: { coverage: c } }) =>
  [c.tasks, c.implementation, c.linked, c.satisfied, c.tests].map(v => [v.numerator, v.denominator]);

test('AT-04·09·10·13 · Git 분석, 두 차례 반입, 별도 프로세스의 원문·의무·진척 조회', async t => {
  const { root, commit } = await makeShipmentRepo(t);
  const input = join(root,'.unfold-lens','review.json');
  const source = json(root,'scan');
  assert.equal(source.commit, commit);
  assert.equal(source.runs.length, 0);
  const patch = shipmentReview(source);
  const s2 = patch.relations[0].to;
  const s3 = patch.relations[1].to;
  const v1 = patch.runs[0].itemId;
  await writeFile(input, JSON.stringify(patch));
  const a1 = json(root,'apply','--result',source.id,'--input',input);
  assert.equal(a1.parent, source.id);
  const show = (...opts) => json(root,'show','--result',a1.id,...opts);
  const rule = show('--item',s2);
  assert.deepEqual(show('--find','reject shortage').items.map(i => i.id), [v1]);
  assert.deepEqual(show('--find','대상에 없는 이름').items, []);
  assert.equal(rule.selected, s2);
  const verify = rule.relations.find(r => r.from === v1);
  assert.equal(verify.to,s2);
  assert.ok(show('--item',v1).relations.some(r => r.id === verify.id));
  assert.equal(rule.runs[0].event, '12');
  assert.equal(rule.items.find(i => i.id === s2).start, 7);
  assert.match(rule.items.find(i => i.id === v1).evidence.excerpt, /assert.equal/);
  const guard = show('--item',s3);
  assert.equal(guard.relations[0].state,'candidate');
  assert.deepEqual(guard.runs,[]);
  assert.equal(guard.evaluation.obligations.find(o => o.id === 'O2').reason, 'unlinked');
  const output = cli(root,'show','--result',a1.id,'--item',s2);
  assert.match(output,/보고서 8번 사건 12/);
  assert.match(output,/절차 미연결/);
  assert.match(output,/수행 미확인/);
  assert.deepEqual(ratios(rule),[[0,2],[2,3],[2,3],[1,3],[1,1]]);
  await writeFile(input, JSON.stringify(shipmentReport2(a1)));
  const a2 = json(root,'apply','--result',a1.id,'--input',input);
  assert.equal(a2.commit,a1.commit);
  assert.deepEqual(ratios(a2),[[1,2],[2,3],[2,3],[2,3],[2,2]]);
  assert.equal(json(root,'apply','--result',a2.id,'--input',input).id, a2.id);
  assert.deepEqual(show(),a1);
  assert.deepEqual(json(root,'list').results, [source.id,a1.id,a2.id].sort());
  const diff = json(root,'diff','--base',a1.id,'--result',a2.id);
  assert.deepEqual(diff.changed,[]);
  assert.deepEqual(diff.runsAdded,['E2']);
  for (const format of ['html','markdown']) {
    const report = cli(root,'show','--result',a2.id,'--format',format);
    assert.ok(report.includes(a2.id));
    assert.ok(report.includes('reject shortage'));
  }
});

test('AT-08·14 · 원문 밖 경로·잘못된 반입·민감정보의 사용을 거부한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const source = json(root, 'scan');
  const file = join(root,'.unfold-lens','bad.json');
  const secret = 'ghp_' + 'X'.repeat(35);
  const invalid = shipmentReview(source);
  invalid.runs[0].itemId = 'missing';
  for (const patch of [invalid,{ reason: secret },{ reason:'잘못된 참조', relations:[null] }]) {
    await writeFile(file,JSON.stringify(patch));
    const result = spawnSync(process.execPath,args(root,'apply','--result',source.id,'--input',file,'--json'),{ encoding:'utf8' });
    assert.equal(result.status,3);
    assert.equal(result.stdout,'');
    assert.ok(!result.stderr.includes(secret));
  }
  assert.deepEqual(json(root,'list').results,[source.id]);
  const bad = spawnSync(process.execPath,args(root,'show','--result','../outside','--json'),{ encoding:'utf8' });
  assert.equal(bad.status,3);
  assert.equal(bad.stdout,'');
});

test('AT-15·16 · 공개 예제의 원본 ID와 변환 보류 내역을 재조회한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const file = fileURLToPath(new URL('../examples/elk-rs-layered/review-input.json',import.meta.url));
  const original = JSON.parse(await readFile(file,'utf8'));
  const imported = json(root,'migrate','--input',file);
  assert.equal(imported.commit, original.commit);
  assert.equal(imported.runs.length,0);
  assert.ok(imported.legacy.mapping.some(row => !row.itemIds.length));
  const view = json(root,'show','--result',imported.id,'--item',original.behaviors[0].id);
  assert.ok(view.relations.length > 0);
});

test('AT-07 · collect로 실행한 시험을 판본·정의·관찰 ID 대조 후 새 결과에 연결한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const base = json(root,'scan');
  const output = execFileSync(process.execPath, [bin,'collect','--target',root,'--json','--level','L4',
    '--',process.execPath,'--test','--test-reporter=tap','tests/order.test.ts'], {encoding:'utf8'});
  const file = join(root,'.unfold-lens','collected.json');
  await writeFile(file,output);
  const result = json(root,'attach','--result',base.id,'--input',file);
  assert.equal(result.runs.length,3);
  assert.ok(result.runs.every(r => r.status === 'passed' && r.event.startsWith('ev_') && r.observed === undefined));
  assert.equal(result.evaluation.obligations.length,0);
  assert.equal(result.evaluation.coverage.satisfied.denominator,null);
  assert.equal(json(root,'attach','--result',result.id,'--input',file).id,result.id);
  await writeFile(file,JSON.stringify({ ...JSON.parse(output), commit: '2'.repeat(40) }));
  const invalid = spawnSync(process.execPath,args(root,'attach','--result',base.id,'--input',file),{encoding:'utf8'});
  assert.equal(invalid.status,3);
  assert.match(invalid.stderr,/커밋/);
});
