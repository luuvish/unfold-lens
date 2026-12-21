import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CorruptionError, SchemaError } from '@unfold-lens/core';
import { readExternalJsonFile } from '@unfold-lens/store';
import { writeStaticReport } from '@unfold-lens/explorer';
import {
  diffAnalysis, listAnalysisIds, queryAnalysis, reviewAnalysisFile, scanAnalysis,
} from '@unfold-lens/app';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReport2, shipmentReview } from './fixtures/reconstruction/shipment-review.mjs';

test('readExternalJsonFile & writeStaticReport: 정상 읽기/쓰기, 비밀 패턴 경고, 오류 매핑', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-helpers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const validPath = join(dir, 'batch.json');
  writeFileSync(validPath, JSON.stringify({ hello: 'world', count: 3 }));
  const parsed = await readExternalJsonFile(validPath);
  assert.deepEqual(parsed, { hello: 'world', count: 3 });

  await assert.rejects(
    () => readExternalJsonFile(join(dir, 'missing.json')),
    err => err instanceof SchemaError,
  );

  const brokenPath = join(dir, 'broken.json');
  writeFileSync(brokenPath, '{not-json');
  await assert.rejects(
    () => readExternalJsonFile(brokenPath),
    err => err instanceof CorruptionError,
  );

  // writeStaticReport: 디렉터리 지정(html -> index.html, md -> report.md) + 비밀 경고 탐지
  const outHtmlDir = join(dir, 'html-out');
  const htmlRes = await writeStaticReport(
    outHtmlDir,
    'html',
    '<!DOCTYPE html><html><body>token=ghp_1234567890abcdefghij1234567890</body></html>',
  );
  assert.equal(htmlRes.reportPath, join(outHtmlDir, 'index.html'));
  assert.equal(existsSync(htmlRes.reportPath), true);
  assert.ok(htmlRes.warnings.some(w => w.kind === 'github-pat'));

  const explicitMd = join(dir, 'custom', 'summary.md');
  const mdRes = await writeStaticReport(explicitMd, 'md', '# Report\nClean content\n');
  assert.equal(mdRes.reportPath, explicitMd);
  assert.equal(mdRes.warnings.length, 0);
  assert.equal(readFileSync(explicitMd, 'utf8'), '# Report\nClean content\n');
});

test('앱에서 같은 판본의 검토·반입 전후를 결과 ID로 조회하고 비교한다', async t => {
  const { root, commit } = await makeShipmentRepo(t);
  const source = await scanAnalysis(root);
  assert.equal(source.commit, commit);
  const path = join(root, '.unfold-lens', 'review.json');
  const apply = (base, patch) => {
    writeFileSync(path, JSON.stringify(patch));
    return reviewAnalysisFile(root, base.id, path);
  };
  const first = await apply(source, shipmentReview(source));
  const second = await apply(first, shipmentReport2(first));
  const replay = await apply(second, shipmentReport2(second));
  assert.equal(replay.id, second.id);
  assert.equal(second.parent, first.id);
  assert.deepEqual(await listAnalysisIds(root), [source.id, first.id, second.id].sort());

  // 저장한 결과의 조회는 작업 트리에 남은 수정과 독립적이다.
  const modified = join(root, 'src', 'order.ts');
  writeFileSync(modified, 'throw new Error("아직 커밋하지 않은 내용");');
  const search = await queryAnalysis(root, first.id, undefined, 'approve equal');
  const match = search.items.find(i => i.name === 'approve equal');
  assert.equal(match.kind, 'test');
  assert.equal(search.runs.length, 0);
  const detail = await queryAnalysis(root, second.id, match.id);
  assert.equal(detail.selected, match.id);
  assert.equal(detail.runs[0].event, '4');
  assert.match(detail.items.find(i => i.id === match.id).evidence.excerpt, /assert.equal/);
  const delta = await diffAnalysis(root, first.id, second.id);
  assert.deepEqual(delta.runsAdded, ['E2']);
  assert.deepEqual(delta.changed, []);
  assert.equal(delta.before.coverage.tasks.numerator, 0);
  assert.equal(delta.after.coverage.tasks.numerator, 1);
  assert.match(readFileSync(modified, 'utf8'), /아직 커밋하지 않은 내용/);
});

test('잘못된 검토·검색 요청이 원래 결과를 바꾸지 않는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const source = await scanAnalysis(root);
  const path = join(root, '.unfold-lens', 'invalid.json');
  const patch = shipmentReview(source);
  patch.relations[0].to = 'missing';
  writeFileSync(path, JSON.stringify(patch));
  await assert.rejects(reviewAnalysisFile(root, source.id, path), SchemaError);
  await assert.rejects(queryAnalysis(root, source.id, 'missing'), SchemaError);
  await assert.rejects(queryAnalysis(root, source.id, undefined, ' '), SchemaError);
  assert.deepEqual(await listAnalysisIds(root), [source.id]);
  assert.deepEqual((await queryAnalysis(root, source.id)).runs, []);
});

test('Rust·Python·Lean 정적 정의와 합성 보고서를 연결하고 실제 관찰값과 구별한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const files = {
    'src/lib.rs': '#[test]\nfn zero() { assert_eq!(0, 0); }\n',
    'tests/test_check.py': 'def test_zero():\n    assert 0 >= 0\n',
    'Numbers.lean': 'theorem zero_valid : 0 ≥ (0 : Nat) := Nat.le_refl 0\n',
  };
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  execFileSync('git', ['add', '--force', ...Object.keys(files)], { cwd: root });
  execFileSync('git', ['commit', '-m', 'Analysis report samples'], { cwd: root });
  const base = await scanAnalysis(root);
  const report = (format, stdout) => {
    const file = join(root, '.unfold-lens', 'fixture.json');
    writeFileSync(file, JSON.stringify({ reason: '합성 보고서 반입',
      report: { format, id: 'fixture', commit: base.commit, environment: 'H', exitCode: 0, stdout } }));
    return reviewAnalysisFile(root, base.id, file);
  };
  for (const [format, name, output] of [
    ['rust', 'zero', 'test zero ... ok'],
    ['python', 'test_zero', 'tests/test_check.py::test_zero PASSED [100%]'],
    ['lean', 'zero_valid', "'zero_valid' does not depend on any axioms"],
  ]) {
    const result = await report(format, output);
    assert.equal(result.parent, base.id);
    assert.equal(result.runs.length, 1);
    const [event] = result.runs;
    const item = result.items.find(i => i.id === event.itemId);
    assert.equal(item.name, name);
    assert.equal(item.kind, format === 'lean' ? 'proof' : 'test');
    assert.equal(event.status, 'passed');
    assert.equal(event.event, 'stdout:1');
    assert.equal(event.output, format === 'lean' ? 'zero_valid · 공리 목록 []' : output);
    assert.equal(event.observed, undefined);
  }
  assert.deepEqual((await queryAnalysis(root, base.id)).runs, []);
});
