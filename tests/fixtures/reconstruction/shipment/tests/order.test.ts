import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ship } from '../src/order.ts';
import { getAvailableStock } from '../src/stock.ts';

test('reject shortage', () => {
  assert.equal(ship('widget', 6), 'rejected');
});

test('approve equal', () => {
  assert.equal(ship('widget', 5), 'approved');
});

test('read stock', () => {
  assert.equal(getAvailableStock('widget'), 5);
});
