import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CorruptionError,
  SchemaError,
  canonicalJson,
  recordId,
  verifyRecordId,
} from '@unfold-lens/core';

test('식별자는 id를 뺀 정규 JSON의 SHA-256이다', () => {
  const record = { kind: 'code', commit: 'c', limits: [], at: { path: 'a.rs', lines: [1, 2] } };
  // printf '{"at":{"lines":[1,2],"path":"a.rs"},"commit":"c","kind":"code","limits":[]}' | shasum -a 256
  const id = 'ev_32f95ad1a45f12f6d31bef545860c858b09487e4515612cd99194516bbd4a7d5';
  assert.equal(recordId(record), id);
  assert.equal(recordId({ id, at: { lines: [1, 2], path: 'a.rs' }, limits: [], kind: 'code', commit: 'c' }), id);
  assert.notEqual(recordId({ ...record, at: { path: 'a.rs', lines: [2, 1] } }), id);
});

test('정규 JSON은 undefined 속성을 제거하고 키 순서를 코드 유닛 오름차순으로 정렬한다', () => {
  const value = { z: 1, a: undefined, b: { y: 2, x: undefined, a: [3, 1, 2] } };
  assert.equal(canonicalJson(value), '{"b":{"a":[3,1,2],"y":2},"z":1}');
  assert.equal(recordId({ kind: 'code', commit: 'c', from: undefined, limits: [], at: { path: 'a.rs' } }),
    recordId({ kind: 'code', commit: 'c', limits: [], at: { path: 'a.rs' } }));
});

test('NaN, Infinity, -Infinity 등 비유한 숫자를 거부한다', () => {
  const base = { kind: 'code', commit: 'c', limits: [] };
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(() => recordId({ ...base, at: { value: bad } }), err =>
      err instanceof SchemaError && err.exitCode === 3);
    assert.throws(() => recordId({ ...base, at: { nested: [1, bad] } }), SchemaError);
  }
  assert.throws(() => canonicalJson([1, undefined]), SchemaError);
  // 희소 배열([1, , 3])의 빈 슬롯도 유효하지 않은 JSON이 되지 않도록 SchemaError로 거부한다.
  // eslint-disable-next-line no-sparse-arrays
  const sparse = [1, , 3];
  assert.throws(() => canonicalJson(sparse), SchemaError);
  assert.throws(() => recordId({ ...base, at: { sparse } }), SchemaError);
  assert.throws(() => recordId(/** @type {any} */ (null)), SchemaError);
  assert.throws(() => recordId(/** @type {any} */ ([])), SchemaError);
});

test('verifyRecordId는 일치 시 ID를 반환하고 불일치 시 CorruptionError(종료 코드 3)를 던진다', () => {
  const body = { kind: 'code', commit: 'c', limits: [], at: { path: 'a.rs', lines: [1, 2] } };
  const id = recordId(body);
  assert.equal(verifyRecordId({ id, ...body }), id);

  assert.throws(
    () => verifyRecordId({ id: 'ev_' + '0'.repeat(64), ...body }, 'records/c/fake.json'),
    err => err instanceof CorruptionError
      && err.exitCode === 3
      && err.expectedId === id
      && err.actualId === 'ev_' + '0'.repeat(64)
      && err.path === 'records/c/fake.json',
  );
  assert.throws(() => verifyRecordId(body), CorruptionError);
});
