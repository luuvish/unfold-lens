import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractProgram, extractPythonTestBehaviorsFromSource, supportsAnalysisFile } from '@unfold-lens/adapters';
import { buildAnalysis } from '@unfold-lens/core';

const commit = 'a'.repeat(40);

function analyze(files) {
  const data = extractProgram(files);
  const snapshot = buildAnalysis(commit, files, data);
  const lookup = new Map(snapshot.items.map(i => [i.id, i]));
  const items = kind => snapshot.items.filter(i => i.kind === kind);
  const links = kind => snapshot.relations.filter(r => r.kind === kind)
    .map(r => ({ ...r, from: lookup.get(r.from), to: lookup.get(r.to) }));
  return { items, links, snapshot };
}

test('Python · 공개 접점과 구현, 모듈 별칭, 조기 반환 뒤의 조건을 근거 줄과 함께 구별한다', () => {
  const files = [
    { path: 'src/shop/order.py', text: [
      'from .stock import available as count',
      'from . import records as history',
      'def ship(item, requested):',
      '    if count(item) < requested:',
      '        return "rejected"',
      '    history.record(item)',
      '    return "approved"',
    ].join('\r\n') },
    { path: 'src/shop/stock.py', text: [
      '__all__ = ["available"]',
      'def _stock(item): return 10',
      'def available(item): return _stock(item) - reserved(item)',
      'def reserved(item): return 5',
    ].join('\n') },
    { path: 'src/shop/records.py', text: 'def record(item): pass' },
    { path: 'client.py', text: [
      'import shop.order as orders',
      'import shop.stock',
      'orders.ship("item", 6)',
      'shop.stock.available("item")',
    ].join('\n') },
  ];
  assert.ok(supportsAnalysisFile('app.py'));
  const { items, links, snapshot } = analyze(files);
  assert.deepEqual(extractProgram(files), extractProgram([...files].reverse()));
  assert.deepEqual(snapshot.runs, []);
  assert.equal(items('component').length, 4);
  assert.deepEqual(items('algorithm').map(i => i.name), ['_stock(item) - reserved(item)']);
  assert.deepEqual(items('interface').map(i => i.name).sort(), ['available', 'record', 'ship']);
  const explicit = links('provides').find(r => r.to.name === 'available');
  assert.equal(explicit.state, 'confirmed');
  assert.ok(links('entry').some(r => r.from.id === explicit.to.id && r.to.kind === 'function'));
  assert.deepEqual(items('behavior').map(i => [i.start, i.end, i.condition]), [
    [4, 5, 'count(item) < requested'], [6, 7, 'not (count(item) < requested)'],
  ]);
  const calls = links('calls');
  assert.equal(calls.length, 6);
  assert.ok(calls.every(r => r.state === 'candidate'));
  assert.ok(calls.some(r => r.from.name === 'ship' && r.to.id === explicit.to.id));
  assert.ok(calls.some(r => r.to.name === '_stock' && r.to.kind === 'function'));
  assert.ok(calls.some(r => r.to.name === 'record' && r.condition === 'not (count(item) < requested)'));
  assert.equal(calls.filter(r => r.from.path === 'client.py').length, 2);
});

test('Python · pytest와 unittest 정의의 이름과 def 줄을 1차 어댑터와 대조한다', () => {
  const path = 'tests/test_stock.py';
  const text = [
    'import pytest as pt',
    'from unittest import TestCase as Base',
    'from shop.stock import (',
    '    available as get,',
    ')',
    '@pt.mark.parametrize("n", [1])',
    'async def test_read(n):',
    '    assert get(n) == 2',
    '    with pt.raises(KeyError): get(0)',
    '',
    'class TestStock(Base):',
    '    def test_value(self):',
    '        self.assertEqual(get("widget"), 2)',
    '',
    'class Receipt(Base):',
    '    def test_total(self):',
    '        self.assertTrue(get("widget"))',
    '',
    'class TestCart:',
    '    def test_count(self):',
    '        assert get("widget")',
  ].join('\r\n');
  const files = [{ path, text }, { path: 'shop/stock.py', text: 'def available(item): return 2' }];
  const previous = extractPythonTestBehaviorsFromSource(commit, path, text, new Set());
  const { items, links } = analyze(files);
  assert.deepEqual(items('test').map(i => [i.name, i.start]),
    previous.codeRecords.map(r => [r.at.symbol, r.at.lines[0]]));
  assert.deepEqual(items('test').map(i => i.start), [7, 12, 16, 20]);
  assert.deepEqual(items('assertion').map(i => i.start), [8, 9, 13, 17, 21]);
  assert.equal(links('contains').filter(r => r.from.kind === 'test' && r.to.kind === 'assertion').length, 5);
  assert.equal(links('calls').filter(r => r.from.kind === 'test' && r.to.name === 'available').length, 4);
});

test('Python · 클래스 내부 호출과 elif·else 경로, 스텁의 접점 선언을 구분한다', () => {
  const files = [
    { path: 'service.py', text: [
      'class Handler:',
      '    def _fallback(self): return 0',
      '    def run(self, value):',
      '        if value < 0: return 1',
      '        elif value > 0: return 2',
      '        else: return self._fallback()',
    ].join('\n') },
    { path: 'api.pyi', text: 'def query(item: int) -> str: ...\n' },
    { path: 'main.py', text: 'from api import query\nquery(42)\n' },
  ];
  assert.ok(supportsAnalysisFile('api.pyi'));
  const { items, links } = analyze(files);
  assert.ok(items('component').some(i => i.name === 'Handler'));
  assert.deepEqual(items('behavior').map(i => i.condition), [
    'value < 0', '(not (value < 0)) and (value > 0)', '(not (value < 0)) and (not (value > 0))',
  ]);
  assert.ok(links('calls').some(r => r.from.name === 'run' && r.to.name === '_fallback'
    && r.condition === items('behavior')[2].condition));
  assert.ok(!items('function').some(i => i.path === 'api.pyi'));
  assert.ok(!items('interface').some(i => i.name === '_fallback'));
  assert.ok(links('calls').some(r => r.to.kind === 'interface' && r.to.name === 'query'));
});

test('Python · 문자열, 주석, fixture, 가려진 이름과 중복 모듈, 구문 오류를 구별한다', () => {
  const files = [
    { path: 'tests/test_fixture.py', text: [
      'from pytest import fixture',
      'from external import get',
      'from lib import run',
      'from .local import *',
      '"""',
      'def test_fake(): assert get(0)',
      '"""',
      '# def test_no(): assert run()',
      '@fixture',
      'def test_fixture(): return 1',
      'def test_real(get):',
      '    assert get() == "pass"',
      '    run()',
    ].join('\n') },
    { path: 'external.py', text: 'def get(): pass' },
    { path: 'lib.py', text: 'def run(): pass' },
    { path: 'src/lib.py', text: 'def run(): pass' },
    { path: 'bad.py', text: 'def broken(:\n    pass\n\ndef ok(): return True' },
    { path: 'prod.py', text: 'def test_utility(): return False' },
  ];
  const { items, links, snapshot } = analyze(files);
  assert.deepEqual(items('test').map(i => i.name), ['test_real']);
  assert.deepEqual(items('assertion').map(i => i.start), [12]);
  assert.ok(items('function').some(i => i.name === 'test_utility'));
  assert.ok(items('function').some(i => i.name === 'ok'));
  assert.ok(items('function').every(i => i.name !== 'broken'));
  assert.deepEqual(links('calls'), []);
  const limits = snapshot.scope.limits.join('\n');
  for (const reason of [/bad\.py.*구문 오류/, /와일드카드/, /모듈이 여러 개/, /지역 이름/]) {
    assert.match(limits, reason);
  }
});
