import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { recordId } from '../../src/record.ts';
import { reviewBehaviors } from '../../src/review-core.ts';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const input = JSON.parse(read('review-input.json'));
const result = reviewBehaviors(input);
const [bound, south, order] = result.behaviors;
const record = id => result.evidence.find(item => item.id === id);

/** 관찰 레코드가 가리키는 값을 저장된 실행 산출물에서 읽는다. */
function observed(id) {
  const { at, from } = record(id);
  const text = read(`${record(from).at.directory}/${at.file}`);
  return at.pointer === undefined ? text.split('\n').slice(at.lines[0] - 1, at.lines[1]).join('\n')
    : at.pointer.split('/').slice(1).reduce((value, key) => value[key], JSON.parse(text));
}

test('세 실제 모델에서 명세 연결, 연결 미확인, 범위 내 미발견이 각각 나온다', () => {
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.behaviors.map(row => [row.id, row.specification, row.implementation]), [
    ['coffman_graham_layer_bound', 'unconfirmed', 'unconfirmed'],
    ['edge_section_end_point_source_south', 'linked', 'unconfirmed'],
    ['coffman_graham_in_layer_order', 'not-found-in-scope', 'unknown'],
  ]);
});

test('Java 기준값 일치와 명세 부합을 분리한다', () => {
  for (const row of result.behaviors) {
    const parity = row.verifications.filter(verdict => verdict.criterion.kind === 'parity');
    assert.deepEqual(parity.map(verdict => verdict.outcome), ['pass', 'pass']);
    assert.deepEqual(row.checks.map(check => check.state), ['executed']);
  }
  assert.deepEqual(bound.conformance, []);
  assert.deepEqual(order.conformance, []);
  assert.deepEqual(south.conformance.map(item => [record(item.specificationId).at.lines, item.outcome]),
    [[[24, 25], 'pass']]);

  // 명세 연결을 빼면 parity 판정은 남고 명세 부합은 사라진다.
  const withoutSpecification = reviewBehaviors({ ...input,
    links: input.links.filter(link => link.kind !== 'specification') }).behaviors;
  assert.equal(withoutSpecification[0].specification, 'unknown');
  assert.deepEqual(withoutSpecification[0].verifications, bound.verifications);
  assert.deepEqual(withoutSpecification[1].conformance, []);
});

test('레코드의 식별자와 주소가 저장된 실행 산출물과 맞는다', () => {
  for (const item of [...input.evidence, ...input.verifications]) assert.equal(item.id, recordId(item));
  const seen = row => observed(row.links.find(link => link.kind === 'observation').targetId);
  assert.deepEqual(seen(bound).map(node => [node.id, node.x]), [['n1', 111], ['n2', 12], ['n3', 111]]);
  assert.deepEqual(seen(south), { x: 42, y: 52 });
  assert.deepEqual(seen(order).map(node => [node.id, node.x, node.y]), [['n1', 62, 12], ['n2', 12, 17], ['n12', 62, 62]]);
  for (const row of result.behaviors) {
    const [, rust] = row.verifications;
    assert.match(observed(rust.evidenceIds[0]), new RegExp(`${row.id} \\.\\.\\. ok$`));
  }
});
