import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('RW-01 · 1차 검토표와 신규 조항에 담당 작업 및 인수 시험이 연결된다', async () => {
  const source = await read('../docs/decisions/18-requirements-review.md');
  const plan = await read('../docs/milestones/reconstruction.md');
  const checks = await read('../docs/milestones/reconstruction-checks.md');
  const mapping = await read('../docs/spec/reconstruction-requirements.md');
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
