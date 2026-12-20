import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProgram, supportsAnalysisFile } from '@unfold-lens/adapters';
import { buildAnalysis } from '@unfold-lens/core';
import { startExplorerServer } from '@unfold-lens/explorer';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

const bin = fileURLToPath(new URL('../packages/cli/dist/bin.js', import.meta.url));

// 네 언어가 같은 함수 이름을 사용해도 언어별 호출과 증명 대상이 섞이지 않아야 한다.
const files = [
  { path: 'docs/interface.md', text: '# 요구사항\n가용 재고가 부족하면 출고를 거절한다.\n' },
  { path: 'engine.rs', text: 'pub fn available() -> u32 { 5 }\n#[test]\nfn number() { assert_eq!(available(), 5); }\n' },
  { path: 'Proof.lean', text: 'def available : Nat := 5\ntheorem stock_ok : available = 5 := by rfl\n#check available\n' },
  { path: 'bridge.pyi', text: 'def lookup() -> int: ...\n' },
  { path: 'test_worker.py', text: 'from bridge import lookup\ndef available(): return lookup()\ndef test_count():\n    assert available() == 5\n' },
  { path: 'client.js', text: 'export function available() { return 5; }\nexport function read(){ return available(); }\n' },
];

test('다중 언어 · 입력 순서가 달라도 같은 항목을 뽑고 같은 언어의 호출·참조만 연결한다', () => {
  for (const { path } of files) assert.ok(supportsAnalysisFile(path), path);
  const extracted = extractProgram(files);
  assert.deepEqual(extractProgram(files.toReversed()), extracted);
  const { items, relations, runs } = buildAnalysis('1'.repeat(40), files, extracted);
  const id = (path, kind, name) => {
    const matches = items.filter(item => item.path === path && item.kind === kind && item.name === name);
    assert.equal(matches.length, 1, [path, kind, name].join(' '));
    return matches[0].id;
  };
  const edge = (from, kind, to, state) => {
    const matches = relations.filter(r => r.from === from && r.kind === kind);
    assert.deepEqual(matches.map(r => [r.to, r.state]), [[to, state]], [from, kind].join(' '));
  };
  const functions = new Set();
  for (const [path, kind, name] of [
    ['client.js', 'function', 'read'], ['engine.rs', 'test', 'number'],
    ['test_worker.py', 'test', 'test_count'], ['Proof.lean', 'proposition', 'stock_ok'],
  ]) {
    const fn = id(path, 'function', 'available');
    functions.add(fn);
    edge(id(path, 'interface', 'available'), 'entry', fn, 'confirmed');
    edge(id(path, kind, name), kind === 'proposition' ? 'references' : 'calls', fn, 'candidate');
  }
  assert.equal(functions.size, 4);
  const lookup = id('bridge.pyi', 'interface', 'lookup');
  assert.ok(!items.some(i => i.path === 'bridge.pyi' && i.kind === 'function'));
  edge(id('test_worker.py', 'function', 'available'), 'calls', lookup, 'candidate');
  edge(id('Proof.lean', 'proof', 'stock_ok'), 'targets', id('Proof.lean', 'proposition', 'stock_ok'), 'confirmed');
  const rule = id('docs/interface.md', 'requirement', '가용 재고가 부족하면 출고를 거절한다.');
  assert.ok(!relations.some(r => r.from === rule || r.to === rule));
  assert.deepEqual(runs, []);
});

test('다중 언어 · Git에서 함께 추출한 원문과 관계를 CLI와 조회 API로 동일하게 읽는다', async t => {
  const { root } = await makeShipmentRepo(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [bin, 'analysis', '--json', ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 16e6,
  }));
  for (const file of files) await writeFile(join(root, file.path), file.text);
  const paths = new Set(files.map(file => file.path));
  git('add', '--force', '--', ...paths);
  git('commit', '-m', 'Inventory examples in multiple languages');
  const commit = git('rev-parse', 'HEAD');
  const expected = buildAnalysis(commit, files, extractProgram(files));
  const scan = cli('scan', '--commit', commit);
  assert.equal(scan.commit, commit);
  assert.deepEqual(scan.runs, []);
  const items = scan.items.filter(i => paths.has(i.path));
  const ids = new Set(items.map(i => i.id));
  assert.deepEqual(items, expected.items);
  assert.deepEqual(scan.relations.filter(r => ids.has(r.from) || ids.has(r.to)), expected.relations);

  const server = await startExplorerServer({ analysisRoot: root });
  t.after(() => server.close());
  const api = server.url + '/api/v1/results/' + scan.id;
  const show = (...args) => cli('show', '--result', scan.id, ...args);
  assert.deepEqual(show(), scan);
  assert.deepEqual(await (await fetch(api)).json(), scan);
  const proof = items.find(i => i.kind === 'proof');
  const view = show('--item', proof.id);
  assert.deepEqual(await (await fetch(api + '/items/' + proof.id)).json(), view);
  assert.equal(view.selected, proof.id);
  assert.ok(view.items.some(i => i.kind === 'proposition' && i.name === 'stock_ok'));
  assert.match(proof.evidence.excerpt, /by rfl/);
  assert.deepEqual(view.runs, []);
});
