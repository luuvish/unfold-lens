import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordId } from '../src/record.ts';

test('식별자는 id를 뺀 정규 JSON의 SHA-256이다', () => {
  const record = { kind: 'code', commit: 'c', limits: [], at: { path: 'a.rs', lines: [1, 2] } };
  // printf '{"at":{"lines":[1,2],"path":"a.rs"},"commit":"c","kind":"code","limits":[]}' | shasum -a 256
  const id = 'ev_32f95ad1a45f12f6d31bef545860c858b09487e4515612cd99194516bbd4a7d5';
  assert.equal(recordId(record), id);
  assert.equal(recordId({ id, at: { lines: [1, 2], path: 'a.rs' }, limits: [], kind: 'code', commit: 'c' }), id);
  assert.notEqual(recordId({ ...record, at: { path: 'a.rs', lines: [2, 1] } }), id);
});
