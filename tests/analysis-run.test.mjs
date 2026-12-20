import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { executeAnalysis, scanAnalysis, listAnalysisIds } from '@unfold-lens/app';
import { IntegrityError, SchemaError } from '@unfold-lens/core';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

// 사건 식별·실패 처리를 고립시킨다. 실제 언어별 도구의 성공을 가정하지 않는다.
async function fixture(t, files) {
  const { root } = await makeShipmentRepo(t);
  for (const [file, source] of Object.entries(files)) await writeFile(join(root, file), source);
  execFileSync('git', ['add', '-f', ...Object.keys(files)], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'Verification subjects'], { cwd: root });
  const base = await scanAnalysis(root);
  const report = (format, output, code = 0, stream = 'stdout') => executeAnalysis(root, base.id, format, [
    process.execPath, '-e', 'process.' + stream + '.write(process.argv[1]); process.exitCode = ' + code, output,
  ]);
  return { root, base, report };
}

test('Rust · 같은 함수 이름, 다른 모듈, 여러 크레이트의 모호한 이름과 명령 실패를 구별한다', async t => {
  const { report, base } = await fixture(t, {
    'src/lib.rs': 'mod left { #[test] fn check() {} }\nmod right { #[test] fn check() {} }\n#[test] fn same() {}\n',
    'src/main.rs': '#[test]\nfn same() {}\n',
  });
  const result = await report('rust', [
    'test left::check ... ok', 'test right::check ... FAILED', 'test same ... ok', 'test unknown::check ... ok',
  ].join('\n'), 1);
  const cases = result.runs.map(r => [base.items.find(i => i.id === r.itemId).externalId, r.status]);
  assert.deepEqual(cases.sort(), [['left::check', 'error'], ['right::check', 'failed']]);
  assert.ok(result.scope.limits.some(s => s.includes('사건 2개')));
  await assert.rejects(report('rust', 'test same ... ok'), SchemaError);
  const skipped = await report('rust', 'test left::check ... ignored');
  assert.equal(skipped.runs[0].status, 'skipped');
});

test('Python · unittest의 stderr와 pytest 매개변수, 다른 파일의 동명 시험을 구별한다', async t => {
  const source = 'import unittest\nclass Checks(unittest.TestCase):\n    def test_zero(self):\n        self.assertEqual(0, 0)\n';
  const { report, base } = await fixture(t, { 'tests/test_a.py': source, 'tests/test_b.py': source });
  const toFile = result => base.items.find(i => i.id === result.runs[0].itemId).path;
  const unit = await report('python', 'test_zero (tests.test_b.Checks.test_zero) ... ok\n', 0, 'stderr');
  assert.equal(toFile(unit), 'tests/test_b.py');
  assert.equal(unit.runs[0].event, 'stderr:1');
  const param = await report('python', 'tests/test_a.py::Checks::test_zero[1] PASSED [100%]');
  assert.equal(toFile(param), 'tests/test_a.py');
  await assert.rejects(report('python', 'test_zero (tests.test_z.Checks.test_zero) ... ok'), SchemaError);
  await assert.rejects(report('python', 'tests/test_a.py::Other::test_zero PASSED [100%]'), SchemaError);
});

test('Lean · 증명 본문의 한계와 미완성·잘린 공리 목록을 성공으로 기록하지 않는다', async t => {
  const { root, base, report } = await fixture(t, {
    'Proof.lean': 'namespace A\ntheorem partialProof : True := by sorry\nend A\n',
  });
  await assert.rejects(report('lean', "'A.partialProof' depends on axioms: [propext,"), SchemaError);
  await assert.rejects(report('lean', "'B.partialProof' does not depend on any axioms"), SchemaError);
  assert.deepEqual(await listAnalysisIds(root), [base.id]);
  const partial = await report('lean', "'A.partialProof' depends on axioms: [propext,\n sorryAx]\n");
  assert.equal(partial.runs[0].status, 'error');
  assert.match(partial.runs[0].output, /sorryAx/);
  assert.equal(partial.runs[0].observed, undefined);
});

test('실행이 중단되면 결과와 임시 파일을 남기지 않고 대상 변경은 자동 복구하지 않는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const base = await scanAnalysis(root);
  const run = (script, timeout) => executeAnalysis(root, base.id, 'tap', [process.execPath, '-e', script], timeout);
  await assert.rejects(run('setTimeout(() => {}, 30000)', 100), /시간 초과/);
  await assert.rejects(run('process.stdout.write("x".repeat(8 * 1024 * 1024 + 1))'), /8 MiB/);
  await assert.rejects(run('require("fs").writeFileSync("evidence.txt", "keep")'), IntegrityError);
  assert.equal(await readFile(join(root, 'evidence.txt'), 'utf8'), 'keep');
  assert.deepEqual(await listAnalysisIds(root), [base.id]);
  assert.deepEqual(await readdir(join(root, '.unfold-lens')), ['analysis']);
  assert.deepEqual((await readdir(join(root, '.unfold-lens/analysis'))).sort(), ['.gitignore', base.id + '.json']);
});
