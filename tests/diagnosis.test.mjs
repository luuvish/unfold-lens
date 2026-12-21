import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { analysisView, buildAnalysis, applyAnalysisReview, sealAnalysis, SchemaError } from '@unfold-lens/core';
import { scanAnalysis, updateBranch, reviewAnalysisFile } from '@unfold-lens/app';
import { extractProgram } from '@unfold-lens/adapters';
import { compareAnalysis } from '@unfold-lens/incremental';
import { listAnalysisIds, readAnalysis, watchResult } from '@unfold-lens/store';
import { renderAnalysisHtml, renderAnalysisMarkdown } from '@unfold-lens/explorer';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

const hash = 'a'.repeat(40);
const document = [
  '| ID | 판본 | 상태 | 요구사항 |', '| --- | --- | --- | --- |',
  '| R-1 | 2 | 확정 | 음수이면 거절한다. |', '| R-2 | 1 | 채택 | 기록을 남긴다. |',
  '| R-3 | 1 | 제안 | 영수증을 보낸다. |', '| R-4 | 1 | 보류 | 상위 한도를 적용한다. |',
  '| R-5 | 1 | 대체됨 | 과거 규칙 |',
].join('\n');
const code = {
  'src/order.ts': '// @implements R-1\nexport function order(x: number) { if (x < 0) return false; return true }',
  'src/ui.ts': 'import {order} from "./order"; export function ui() { return order(1) }',
};
const files = {
  ...code, 'rules.md': document, 'README.md': '# 목차\nR-7 예시',
  'tests/unit/order.ts': [
    "import { test } from 'node:test';", "import { strictEqual as eq } from 'node:assert';",
    "import { assert as check, property as prop, integer } from 'fast-check';",
    "import { order } from '../../src/order';", '// @verifies R-1',
    "test('negative', () => { eq(order(-1), false); });",
    "test('integer', () => { check(prop(integer(), x => order(x) === (x >= 0))); });",
    "test('shadow', () => { const check = () => {}; check(prop(integer(), x => true)) });",
    "test('golden', () => { expect(order(1)).toMatchSnapshot() });",
  ].join('\n'),
  '.github/workflows/ci.yml': 'on: [push]\njobs:\n  verify:\n    if: always()\n    steps:\n      - run: node --test tests/unit/order.ts\n',
  '.github/workflows/bad.yaml': 'jobs: [',
  'fuzz/fuzz_targets/run.rs': '#![no_main]\nuse libfuzzer_sys::fuzz_target;\nfuzz_target!(|bytes: &[u8]| { consume(bytes); });',
};

function build(input, commit = hash) {
  const sources = Object.entries(input).map(([path, text]) => ({ path, text }));
  return buildAnalysis(commit, sources, extractProgram(sources));
}

test('DG-01~03 · 코드만 있는 저장소와 문서 후보, 중복 ID, 명시적 대응의 근거를 구분한다', () => {
  const raw = analysisView(build(code));
  assert.equal(raw.diagnosis.overview.components, 2);
  assert.equal(raw.diagnosis.overview.interfaces, 2);
  assert.equal(raw.diagnosis.overview.dependencies, 1);
  assert.equal(raw.diagnosis.overview.applicable, 0);
  assert.equal(raw.evaluation.coverage.tasks.denominator, null);
  const historical = analysisView(build({ 'old.md': '# 설계 (1차 기록)\n' + document }));
  assert.equal(historical.diagnosis.overview.applicable, 0);
  assert.ok(historical.diagnosis.conditions[0].reason.includes('당시 확정'));
  const source = build(files);
  const { overview, conditions, unresolved } = analysisView(source).diagnosis;
  assert.deepEqual(overview.states, { accepted: 2, proposed: 1, deferred: 1, superseded: 1, reference: 1, unknown: 0 });
  assert.equal(overview.applicable, 2);
  assert.equal(overview.implemented, 0);
  const first = conditions.find(c => c.candidateIds.length);
  assert.equal(first.candidateIds.length, 2);
  assert.ok(unresolved.some(u => first.candidateIds.includes(u.itemId)));
  const duplicate = build({ ...files, 'old.md': 'R-1 다른 설명' });
  assert.ok(duplicate.scope.limits.some(l => l.includes('참조 R-1')));
  assert.equal(duplicate.relations.filter(r => r.kind === 'verifies').length, 0);
  assert.throws(() => applyAnalysisReview(source, { reason: '잘못된 등록', items: [{
    sourceId: first.candidateIds[0], key: 'manual', area: 'spec', kind: 'requirement',
    name: '새 요구', reason: '추측', group: '추정',
  }] }), SchemaError);
});

test('VT-02·03·14 · 방식별 원문과 설정을 읽고 별칭과 동명 함수를 구분한다', () => {
  const view = analysisView(build(files));
  const method = name => view.diagnosis.methods.find(m => m.itemId === view.items.find(i => i.name === name).id);
  assert.equal(method('negative').practices[0].kind, 'example');
  assert.equal(method('integer').practices[0].kind, 'property');
  assert.deepEqual(method('shadow').practices, []);
  assert.equal(method('golden').practices[0].kind, 'snapshot');
  assert.equal(method('fuzz_target! run.rs').practices[0].kind, 'fuzz');
  assert.equal(method('negative').scopeCandidate, 'unit');
  const step = view.items.find(i => i.id === method('negative').configurationIds[0]);
  assert.equal(step.start, 6);
  assert.equal(step.kind, 'workflow');
  assert.ok(view.scope.limits.some(l => l.includes('bad.yaml')));
  assert.equal(view.runs.length, 0);
  assert.equal(view.diagnosis.overview.executed, 0);
  assert.equal(view.diagnosis.byPractice.find(p => p.kind === 'property').procedureIds.length, 1);
});

function review(base) {
  const procedure = base.items.find(i => i.name === 'negative');
  const assertionId = base.relations.find(r => r.from === procedure.id && r.kind === 'contains').to;
  const check = { procedureId: procedure.id, assertionId, reason: '거절 여부를 직접 대조한 단언' };
  const run = { id: 'CI-1', itemId: procedure.id, commit: base.commit, environment: 'ci', condition: 'negative',
    report: '합성 CI 보고서', event: '12', status: 'passed', performedAt: '2026-10-30T00:00:00Z' };
  const obligations = ['R-1', 'R-2'].map((id, n) => ({
    id: 'D' + n, specId: base.items.find(i => i.externalId === id).id, source: '검토한 원문 ' + id,
    procedureIds: [procedure.id], method: 'test', condition: 'negative', environment: 'ci',
    ...(n ? {} : { checks: [check] }),
  }));
  const relations = base.relations.filter(r => r.kind === 'implements' || r.kind === 'verifies')
    .map(({ from, to, kind }) => ({ from, to, kind, reason: '원문 대조', state: 'confirmed' }));
  return { reason: '외부 근거', runs: [run], relations, plan: { scope: { complete: true, source: '조건 2개' }, obligations } };
}

test('VT-01·04~08 · 한 사건에서 실제 단언을 채택한 의무만 충족하고 원래 분모를 보존한다', () => {
  const base = build(files);
  const patch = review(base);
  const next = applyAnalysisReview(base, patch);
  const view = analysisView(next);
  const { coverage, obligations } = view.evaluation;
  assert.deepEqual([coverage.tests.numerator, coverage.tests.denominator], [1, 1]);
  assert.deepEqual([coverage.satisfied.numerator, coverage.satisfied.denominator], [1, 2]);
  assert.equal(obligations[1].assessments[0].reason, 'missing-check');
  assert.equal(view.diagnosis.overview.implemented, 1);
  assert.ok(next.runs[0].importedAt);
  assert.equal(applyAnalysisReview(next, patch).id, next.id);
  assert.throws(() => applyAnalysisReview(next, { ...patch, runs: [{ ...patch.runs[0], status: 'failed' }] }), SchemaError);
  const group = view.diagnosis.groups.find(g => g.aspect === 'feature' && g.name === 'order');
  const filtered = analysisView(next, undefined, undefined, group.id);
  assert.deepEqual(filtered.evaluation.coverage, coverage);
  assert.deepEqual(filtered.diagnosis.overview, view.diagnosis.overview);
  assert.ok(filtered.items.some(i => i.externalId === 'R-1'));
  for (const text of [renderAnalysisHtml(view, true), renderAnalysisMarkdown(view)]) {
    assert.match(text, /단언 채택 근거 필요/);
    assert.match(text, /속성 기반/);
    assert.ok(text.includes(group.id));
  }
  const old = sealAnalysis({ ...next, schema: 'unfold-lens/analysis/1' });
  assert.equal(analysisView(old).evaluation.coverage.satisfied.numerator, 2);
  const bad = structuredClone(patch);
  bad.plan.obligations[0].checks[0].assertionId = base.items.find(i => i.practice === 'property').id;
  assert.throws(() => analysisView(applyAnalysisReview(base, bad)), SchemaError);
  const proposal = structuredClone(patch);
  proposal.plan.obligations[0].specId = base.items.find(i => i.externalId === 'R-3').id;
  assert.throws(() => analysisView(applyAnalysisReview(base, proposal)), SchemaError);
});

test('VT-09~11 · 위치 이동, 직접 바뀐 검토 근거와 늦게 반입한 사건을 구분한다', () => {
  const a = build(files);
  const patch = review(a);
  patch.plan.criteria = [{ id: 'C', source: '조건', obligationIds: ['D1'] }];
  patch.plan.stages = [{ id: 'G', source: '단계', criterionIds: ['C'] }];
  patch.plan.tasks = [{ id: 'T', source: '작업', title: '저장', scope: 'included', stageIds: ['G'] }];
  const b = applyAnalysisReview(a, patch);
  assert.equal(compareAnalysis(a, b).evidence[0].reason, '이전 수행 기록 반입');
  const moved = build({ ...files, 'rules.md': '\n' + document }, 'b'.repeat(40));
  assert.equal(compareAnalysis(b, moved).reviews.length, 0);
  const c = build({ ...files, 'rules.md': document.replace('기록을 남긴다', '원장에 기록한다') }, 'c'.repeat(40));
  const diff = compareAnalysis(b, c);
  assert.deepEqual(diff.relationsToReview, ['D1']);
  assert.deepEqual(diff.impact, { obligations: ['D1'], criteria: ['C'], stages: ['G'], tasks: ['T'], metrics: [] });
  assert.ok(diff.reviews[0].before.includes('rules.md:4-4'));
  assert.ok(diff.reviews[0].after.includes('rules.md:4-4'));
  assert.equal(c.runs.length, 0);
  assert.equal(analysisView(c).evaluation.coverage.satisfied.denominator, null);
});

test('VT-12·13 · 브랜치의 여러 커밋, 재시작, 경합, 단절과 작업 트리 보호', async t => {
  const { root } = await makeShipmentRepo(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const initial = await updateBranch(root, 'main');
  assert.equal(initial.updates.length, 1);
  const original = await readAnalysis(root, initial.result);
  const bin = fileURLToPath(new URL('../packages/cli/dist/bin.js', import.meta.url));
  const once = () => JSON.parse(execFileSync(process.execPath, [bin, 'analysis', 'watch',
    '--target', root, '--branch', 'main', '--once', '--json'], { encoding: 'utf8' }));
  assert.equal(once().updates.length, 0);
  for (const n of [1, 2]) {
    await writeFile(join(root, 'docs', 'note.md'), '문서 ' + n);
    git('add', 'docs/note.md');
    git('commit', '-qm', 'doc ' + n);
  }
  const updates = once().updates;
  assert.equal(updates.length, 2);
  assert.deepEqual(updates.map(r => r.base), [original.id, updates[0].id]);
  const latest = await readAnalysis(root, updates[1].id);
  assert.deepEqual(analysisView(latest).diagnosis, analysisView(await scanAnalysis(root)).diagnosis);
  const file = join(root, '.unfold-lens', 'external.json');
  await writeFile(file, JSON.stringify({ reason: '실행 자료 반입', report: {
    id: 'CI-12', commit: latest.commit, environment: 'ci', exitCode: 0, format: 'tap', stdout: 'ok 1 - reject shortage',
  } }));
  const applied = await reviewAnalysisFile(root, latest.id, file);
  assert.equal((await updateBranch(root, 'main', applied.id)).result, applied.id);
  assert.equal(applied.comparison.evidence[0].reason, '기록 추가, 수행 시점 미확인');
  git('commit', '--allow-empty', '-qm', 'next');
  await writeFile(join(root, 'keep'), 'untouched');
  const dirty = join(root, 'src', 'order.ts');
  await writeFile(dirty, 'dirty');
  const count = (await listAnalysisIds(root)).length;
  const pair = await Promise.allSettled([updateBranch(root, 'main'), updateBranch(root, 'main')]);
  assert.ok(pair.some(r => r.status === 'fulfilled'));
  assert.equal((await listAnalysisIds(root)).length, count + 1);
  const saved = await watchResult(root, 'main');
  assert.deepEqual(saved.runs, []);
  const dir = join(root, '.unfold-lens', 'analysis');
  const path = join(dir, (await readdir(dir)).find(f => f.startsWith('.watch_')));
  await writeFile(path, JSON.stringify({ branch: 'main', previous: saved.id, next: 'result_' + 'f'.repeat(64) }));
  assert.equal(once().updates.length, 0);
  assert.equal(await readFile(dirty, 'utf8'), 'dirty');
  assert.equal(await readFile(join(root, 'keep'), 'utf8'), 'untouched');
  git('branch', 'alternate', original.commit);
  await assert.rejects(updateBranch(root, 'alternate', saved.id), /이력/);
  await assert.rejects(updateBranch(root, 'main~1'), SchemaError);
  await assert.rejects(updateBranch(root, 'main', original.id), SchemaError);
  assert.equal((await updateBranch(root, 'alternate', original.id)).result, original.id);
  git('branch', '-f', 'alternate', latest.commit);
  assert.equal((await updateBranch(root, 'alternate')).updates.length, 2);
  git('branch', '-f', 'alternate', original.commit);
  await assert.rejects(updateBranch(root, 'alternate'), /이력/);
  assert.equal((await updateBranch(root, 'alternate', original.id)).result, original.id);
  assert.equal((await watchResult(root, 'main')).id, saved.id);
});
