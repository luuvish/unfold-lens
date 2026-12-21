import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir, writeFile, readFile } from 'node:fs/promises';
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
  const scenario = a1.diagnosis.groups.find(g => g.aspect === 'scenario' && g.name === '응답 처리');
  const focused = show('--group', scenario.id);
  assert.equal(focused.group, scenario.id);
  assert.deepEqual(ratios(focused), ratios(a1));
  assert.ok(focused.items.some(i => i.id === s2));
  assert.ok(!focused.items.some(i => i.id === s3));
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

test('VT-00 · 대상 명령을 거부하고 기존 TAP 사건만 반입한다', async t => {
  const { root, commit } = await makeShipmentRepo(t);
  const base = json(root, 'scan');
  const marker = join(root, 'sentinel');
  await writeFile(marker, 'keep');
  const old = spawnSync(process.execPath, args(root, 'run', '--result', base.id, '--format', 'tap', '--',
    process.execPath, '-e', 'require("fs").writeFileSync(' + JSON.stringify(marker) + ',"modified")'), { encoding: 'utf8' });
  assert.notEqual(old.status, 0);
  assert.match(old.stderr, /analysis apply/);
  assert.equal(await readFile(marker, 'utf8'), 'keep');
  const file = join(root, 'synthetic-report.json');
  await writeFile(file, JSON.stringify({ reason: '합성 TAP 보고서', report: {
    format: 'tap', id: 'ci-8', environment: 'H', commit, exitCode: 0,
    stdout: 'TAP version 13\nok 1 - approve equal\nok 2 - read stock\nok 3 - reject shortage\n1..3\n',
  } }));
  const command = ['apply', '--result', base.id, '--input', file];
  const result = json(root, ...command);
  assert.equal(result.parent, base.id);
  assert.equal(result.commit, commit);
  const tests = new Map(base.items.filter(item => item.kind === 'test').map(item => [item.id, item.name]));
  assert.deepEqual(result.runs.map(run => tests.get(run.itemId)).sort(), ['approve equal', 'read stock', 'reject shortage']);
  assert.equal(new Set(result.runs.map(run => run.event)).size, 3);
  for (const run of result.runs) {
    assert.equal(run.status, 'passed');
    assert.equal(run.commit, commit);
    assert.match(run.event, /^stdout:[1-9]\d*$/);
    assert.ok(run.output.includes(tests.get(run.itemId)));
    assert.equal(run.observed, undefined);
    assert.match(run.report, /^tap .*종료 코드 0/);
  }
  assert.deepEqual(result.evaluation.obligations, []);
  assert.equal(result.evaluation.coverage.satisfied.denominator, null);
  assert.deepEqual(json(root, 'show', '--result', base.id), base);
  assert.deepEqual(json(root, 'show', '--result', result.id), result);

  const repeated = cli(root, ...command.map(arg => arg === base.id ? result.id : arg));
  const latest = repeated.match(/^분석 결과 (result_[a-f0-9]{64})/)[1];
  assert.equal(latest, result.id);
  assert.equal(json(root, 'show', '--result', latest).runs.length, 3);
  assert.equal(execFileSync('git', ['diff','--stat'], { cwd: root, encoding: 'utf8' }), '');
  const ids = [base.id, result.id].sort();
  assert.deepEqual(json(root, 'list').results, ids);
  assert.deepEqual(await readdir(join(root, '.unfold-lens')), ['analysis']);
  assert.deepEqual((await readdir(join(root, '.unfold-lens', 'analysis'))).sort(), ['.gitignore', ...ids.map(id => id + '.json')]);
});
