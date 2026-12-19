import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { reviewBehaviors } from '../../src/review-core.ts';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const input = read('review-input.json');
const run = read('native-run.json');

test('두 실제 Layered 모델의 Java 기준값 일치와 명세 부합을 분리한다', () => {
  const result = reviewBehaviors(input);
  assert.equal(run.commit, result.commit);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.behaviors.map(row => [row.id, row.specification]), [
    ['coffman_graham_layer_bound', 'unconfirmed'],
    ['edge_section_end_point_source_south', 'unknown'],
  ]);
  for (const row of result.behaviors) {
    assert.deepEqual(row.verifications.map(v => [v.criterion.kind, v.outcome]), [['parity', 'pass'], ['parity', 'pass']]);
    assert.equal(run.rustTests.cases[row.id].passed, 1);
    assert.equal(run.cases[row.id].parsedJsonMatches, true);
    assert.deepEqual(row.conformance, []);
    const observation = row.links.find(link => link.kind === 'observation');
    const address = result.evidence.find(record => record.id === observation.targetId).at;
    assert.equal(address.pointer, `/cases/${row.id}`);
  }
  const [coffman, south] = result.behaviors;
  assert.deepEqual(run.cases[coffman.id].actual.children.map(node => [node.id, node.x]),
    [['n1', 111], ['n2', 12], ['n3', 111]]);
  assert.deepEqual(run.cases[south.id].actual.edges[0].sections[0].startPoint, { x: 42, y: 52 });

  // 후보 명세를 제거해도 실제 실행에서 얻은 parity 판정은 유지된다.
  const withoutCandidate = reviewBehaviors({ ...input,
    links: input.links.filter(link => link.kind !== 'specification') });
  assert.equal(withoutCandidate.behaviors[0].specification, 'unknown');
  assert.deepEqual(withoutCandidate.behaviors[0].verifications, coffman.verifications);
});
