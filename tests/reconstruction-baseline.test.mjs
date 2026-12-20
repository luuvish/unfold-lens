import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { collectSpecDocRecords } from '@unfold-lens/app';
import { reviewBehaviors } from '@unfold-lens/core';
import { scaffoldExplanation } from '@unfold-lens/explainer';
import { buildViewModel, startExplorerServer } from '@unfold-lens/explorer';
import { openLensStore } from '@unfold-lens/store';
import { runCli } from 'unfold-lens';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

// 362d738의 결함 자체를 재현하는 단언은 당시 코드로 명시적으로 재실행할 때만 적용한다.
const replay = process.env.UNFOLD_LENS_REPLAY_BASELINE === '1';
const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('AT-01 A~D · 동작 ID와 연결만 바꾸고 문서·판정 원본을 고정한다', async t => {
  const source = JSON.parse(await read('../examples/elk-rs-layered/review-input.json'));
  const rename = ({ behaviorId, ...rest }) => ({ ...rest, behaviorId: 'layout/' + behaviorId });
  const cases = {
    A: source,
    B: {
      ...source,
      behaviors: source.behaviors.map(b => ({ ...b, id: 'layout/' + b.id })),
      links: source.links.map(rename),
      specificationSearches: source.specificationSearches.map(rename),
      implementationSearches: (source.implementationSearches ?? []).map(rename),
    },
    C: { ...source, behaviors: [], links: [], specificationSearches: [], implementationSearches: [] },
    D: {
      ...source,
      links: source.links.filter(link => ['specification', 'implementation', 'check'].includes(link.kind)),
    },
  };
  const outputs = {};
  for (const [name, input] of Object.entries(cases)) {
    const review = reviewBehaviors(input);
    const { entries } = buildViewModel(review);
    const explanation = scaffoldExplanation(review);
    assert.equal(review.evidence.length, 29);
    assert.equal(review.evidence.filter(item => item.kind === 'doc').length, 2);
    assert.equal(review.issues.length, 0);
    assert.equal(review.behaviors.length, input.behaviors.length);
    assert.ok(explanation.sentences.length > 0);
    outputs[name] = {
      features: entries.byFeature.map(group => group.id),
      specs: entries.bySpecification.length,
      checks: review.behaviors.flatMap(b => b.checks.map(check => check.state)),
    };
    if (name === 'C') outputs.C.message = explanation.sentences[0].text;
    if (name === 'D') outputs.D.scenarios = entries.byScenario.map(group => group.label);
  }
  assert.equal(outputs.A.specs, 2);
  assert.equal(outputs.B.specs, outputs.A.specs);
  assert.deepEqual(outputs.A.checks, ['executed', 'executed', 'executed']);
  assert.deepEqual(outputs.B.checks, outputs.A.checks);
  assert.deepEqual(outputs.D.checks, ['unknown', 'unknown', 'unknown']);
  if (replay) {
    t.diagnostic(JSON.stringify(outputs));
    assert.deepEqual(outputs.A.features, ['coffman', 'edge']);
    assert.deepEqual(outputs.B.features, ['layout']);
    assert.deepEqual(outputs.C, {
      features: [], specs: 0, checks: [], message: '이 커밋에 등록되거나 선택된 동작이 아직 없다.',
    });
    assert.deepEqual(outputs.D.scenarios, ['실행 시나리오 없음 (미실행)']);
  }
});

test('AT-01 · 같은 규칙을 일반 문장, 프로젝트 번호와 1차 명세 번호로 수집한다', async t => {
  const rule = '재고가 부족하면 출고하지 않는다.';
  const files = new Map([
    ['README.md', '# 출고\n' + rule + '\n'],
    ['docs/spec.md', [
      '| ID | 판본 | 규정 |', '| --- | --- | --- |',
      '| WH-001 | 1 | ' + rule + ' |',
      '| UL-ABC-001 | 1 | ' + rule + ' |', '',
    ].join('\n')],
  ]);
  const records = await collectSpecDocRecords({
    gitListCommitFiles: async () => [...files.keys()],
    readCommitFile: async (_, path) => ({ encoding: 'utf8', text: files.get(path) }),
  }, '1'.repeat(40));
  const locations = records.map(record => record.at);
  for (const path of files.keys()) {
    assert.ok(locations.some(at => at.path === path && at.lines[0] === 1 &&
      at.lines[1] === files.get(path).trimEnd().split('\n').length));
  }
  const clause = locations.find(at => at.specId === 'UL-ABC-001');
  assert.deepEqual(clause?.lines, [4, 4]);
  assert.equal(clause.specRevision, 1);
  if (replay) {
    t.diagnostic(JSON.stringify(locations));
    assert.equal(locations.length, 3);
    assert.equal(locations.some(at => at.specId === 'WH-001'), false);
  }
});

test('AT-01 · 출고 원본의 1차 CLI와 저장소, HTTP가 같은 커밋의 근거를 제공한다', async t => {
  const { root, commit } = await makeShipmentRepo(t);
  async function cli(args, expectedCode = 0) {
    let stdout = '';
    let stderr = '';
    const code = await runCli([...args, '--target', root], {
      stdout: chunk => { stdout += chunk; },
      stderr: chunk => { stderr += chunk; },
    });
    assert.equal(code, expectedCode, stderr);
    return { stdout, stderr };
  }
  assert.equal(JSON.parse((await cli(['init', '--json'])).stdout).commit, commit);
  const collected = JSON.parse((await cli(['collect', '--level', 'L1', '--json'])).stdout);
  assert.deepEqual(collected.scenariosExecuted, []);
  const review = JSON.parse((await cli(['review', '--json'])).stdout);
  assert.equal(review.commit, commit);
  const human = (await cli(['review'])).stdout;
  assert.match(human, new RegExp(commit.slice(0, 12)));
  const bad = await cli(['review', '--badflag', '--json'], 1);
  assert.equal(bad.stdout, '');
  assert.match(bad.stderr, /CLI_USAGE_ERROR/);

  const store = await openLensStore(root);
  const saved = await store.loadCommitRecords(commit);
  assert.deepEqual([...saved.byId.keys()].sort(), collected.recordIds.toSorted());
  assert.deepEqual(saved.evidence, review.evidence);
  const rules = saved.evidence.find(e => e.kind === 'doc' && e.at.path === 'docs/rules.md');
  assert.ok(rules);
  const server = await startExplorerServer({ store });
  t.after(() => server.close());
  const commits = server.url + '/api/v1/commits';
  const url = commits + '/' + commit;
  const vm = await fetch(url + '/view-model');
  assert.equal(vm.status, 200);
  const body = await vm.json();
  assert.equal(body.commit, commit);
  assert.deepEqual(Object.keys(body.evidenceIndex).sort(), [...saved.byId.keys()].sort());
  const detail = await fetch(url + '/specifications/' + rules.id);
  assert.equal(detail.status, 200);
  assert.equal((await detail.json()).specification.specificationId, rules.id);
  const forbidden = await fetch(commits, { method: 'POST' });
  assert.equal(forbidden.status, 405);
  assert.equal((await forbidden.json()).error.code, 'METHOD_NOT_ALLOWED');

  if (replay) {
    t.diagnostic(JSON.stringify({ commit, human, records: saved.records.map(r => r.at) }));
    assert.deepEqual(collected.recordsByKind, { code: 3, doc: 2 });
    assert.equal(collected.suggestedBehaviorsCount, 3);
    assert.match(human, /표시할 동작이 없다/);
    assert.deepEqual(review.bySpecification, []);
    assert.deepEqual(body.entries.bySpecification, []);
  }
});

test('RW-01 · 1차 검토표와 신규 조항에 담당 작업 및 인수 시험이 연결된다', async () => {
  const source = await read('../doc/decisions/18-requirements-review.md');
  const plan = await read('../doc/milestones/reconstruction.md');
  const checks = await read('../doc/milestones/reconstruction-checks.md');
  const mapping = await read('../doc/spec/reconstruction-requirements.md');
  const pairs = new Map();
  for (const line of plan.split('\n').filter(l => l.startsWith('| RW-'))) {
    for (const [at] of line.matchAll(/AT-\d+/g)) {
      assert.ok(checks.includes('| ' + at + ' |'), at);
      pairs.set(at, line.split('|')[1].trim());
    }
  }
  const first = new Map();
  for (const [n, line] of source.split('\n').entries()) {
    const row = line.match(/^\| \[(UL-[A-Z]+-\d+)\].+? \| (\d+) \| (\S+) \|/);
    if (row) first.set(row[1], { line: n + 1, revision: row[2], action: row[3] });
  }
  assert.equal(first.size, 102);
  const ids = new Set();
  for (const line of mapping.split('\n').filter(l => /^\| (?:UL2-|\[UL-)/.test(l))) {
    const [, label, revision, ...rest] = line.split('|').map(v => v.trim());
    const id = label.match(/UL2?-[A-Z]+-\d+/)[0];
    assert.ok(!ids.has(id), id);
    ids.add(id);
    if (id.startsWith('UL-')) {
      const [action, planned] = rest.splice(0, 2);
      assert.deepEqual(first.get(id), { line: Number(label.match(/#L(\d+)/)[1]), revision, action }, id);
      assert.equal(planned, action === '보류' ? '보류' :
        String(Number(revision) + (action === '유지' ? 0 : 1)), id);
      first.delete(id);
    }
    const [work, at, condition] = rest;
    assert.equal(pairs.get(at), work, id);
    assert.ok(condition, id);
  }
  assert.deepEqual([...first.keys()], []);
  assert.ok(ids.size > 102);
});
