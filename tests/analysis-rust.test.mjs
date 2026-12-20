import test from 'node:test';
import assert from 'node:assert/strict';
import { supportsAnalysisFile, extractProgram } from '@unfold-lens/adapters';
import { buildAnalysis } from '@unfold-lens/core';

function inspect(files) {
  const data = extractProgram(files);
  assert.deepEqual(data, extractProgram(files.toReversed()));
  const snapshot = buildAnalysis('a'.repeat(40), files, data);
  assert.deepEqual(snapshot.runs, []);
  const { items, relations, limits } = data;
  const find = (kind, name, path) => items.find(i => i.kind === kind && i.name === name && (!path || path === i.path));
  const edge = (from, kind, to) => relations.find(r => r.from === from.key && r.to === to.key && r.kind === kind);
  return { items, relations, limits, find, edge };
}

test('Rust · 모듈, use 별칭, 조건부 처리, 일반·비동기 시험과 단언의 근거를 분리한다', () => {
  assert.ok(supportsAnalysisFile('src/lib.rs'));
  const { items, find, edge } = inspect([
    { path: 'src/lib.rs', text: [
      'mod stock;',
      'use crate::stock::{available as amount, save};',
      'pub fn ship(q: u32) -> bool {',
      '  if q > amount() { return false; }',
      '  save();',
      '  true',
      '}',
      '#[cfg(test)]',
      'mod tests {',
      '  use super::*;',
      '  #[test]',
      '  fn low() {',
      '    assert_eq!(ship(5), false);',
      '    assert!(!super::ship(8));',
      '  }',
      '  #[tokio::test(flavor = "current_thread")]',
      '  async fn flush() {',
      '    let x = super::ship(1);',
      '    assert!(x);',
      '  }',
      '}',
    ].join('\r\n') },
    { path: 'src/stock/mod.rs', text: 'pub fn available() -> u32 { 2 }\npub fn save() {}' },
    { path: 'other/src/stock.rs', text: 'pub fn available() -> u32 { 9 }' },
  ]);
  const ship = find('function', 'ship');
  assert.ok(edge(find('interface', 'ship'), 'entry', ship));
  assert.ok(edge(find('component', 'stock'), 'contains', find('component', 'mod.rs')));
  assert.equal(edge(ship, 'calls', find('interface', 'available', 'src/stock/mod.rs')).state, 'candidate');
  assert.equal(edge(ship, 'calls', find('interface', 'save')).condition, '!(q > amount())');
  assert.deepEqual(items.filter(i => i.kind === 'behavior').map(i => [i.start, i.end, i.condition]), [
    [4, 4, 'q > amount()'], [5, 6, '!(q > amount())'],
  ]);
  assert.deepEqual(items.filter(i => i.kind === 'test').map(i => [i.name, i.start, i.end, i.condition]), [
    ['low', 12, 15, 'cfg(test)'], ['flush', 17, 20, 'cfg(test)'],
  ]);
  const assertions = items.filter(i => i.kind === 'assertion');
  assert.deepEqual(assertions.map(i => i.start), [13, 14, 19]);
  assert.ok(edge(find('test', 'low'), 'contains', assertions[0]));
  for (const name of ['low', 'flush']) assert.equal(edge(find('test', name), 'calls', ship).state, 'candidate');
});

test('Rust · trait 선언과 impl 본문, self 호출과 match 각 분기를 별도 항목으로 남긴다', () => {
  const { items, find, edge } = inspect([{ path: 'src/lib.rs', text: [
    '/// @contract 같은 입력에는 같은 응답을 돌려준다.',
    'pub struct Repo;',
    'pub enum Status { Busy, Ready }',
    'pub trait Read { fn get(&self) -> u32; }',
    'impl Read for Repo { fn get(&self) -> u32 { self.raw() } }',
    'impl Repo {',
    '  fn raw(&self) -> u32 { 0 }',
    '  pub(crate) fn can(n: u32) -> bool {',
    '    match n { x if x > 0 => true, _ => false }',
    '  }',
    '}',
  ].join('\n') }]);
  assert.equal(find('contract', '같은 입력에는 같은 응답을 돌려준다.').area, 'spec');
  for (const name of ['Repo', 'Status', 'Read', 'impl Read for Repo', 'impl Repo']) assert.ok(find('component', name));
  assert.equal(edge(find('function', 'get'), 'implements', find('interface', 'get')).state, 'candidate');
  assert.ok(edge(find('function', 'get'), 'calls', find('function', 'raw')));
  assert.ok(!find('interface', 'raw'));
  assert.ok(find('interface', 'can'));
  assert.deepEqual(items.filter(i => i.kind === 'behavior').map(i => i.condition), ['match n → x if x > 0', 'match n → _']);
});

test('Rust · cfg 중복, 이름 가림, 주석·매크로·문자열 및 구문 오류의 조사 한계를 보존한다', () => {
  const { items, relations, limits, find } = inspect([{ path: 'src/lib.rs', text: [
    '// #[test] fn fake() {}',
    '/* pub fn fake() {} */',
    '#[cfg(target_os = "macos")] fn load() {}',
    '#[cfg(target_os = "linux")] fn load() {}',
    'fn caller() { load(); }',
    'fn broken( {}',
    'fn after() {}',
    'fn local(after: fn()) { after(); }',
    'fn shadow() { let after = || 1; after(); }',
    'macro_rules! emit { () => { fn fake() {} } }',
    '#[test] fn quoted() { assert_eq!("after()", "after()"); }',
  ].join('\n') }]);
  assert.ok(find('function', 'after'));
  assert.ok(!find('function', 'broken'));
  assert.ok(!items.some(i => i.name === 'fake'));
  assert.deepEqual(items.filter(i => i.name === 'load').map(i => i.condition),
    ['cfg(target_os = "macos")', 'cfg(target_os = "linux")']);
  assert.ok(limits.some(l => l.includes('구문 오류') && l.includes('6행')));
  assert.ok(limits.some(l => l.includes('load') && l.includes('여러 개')));
  assert.ok(!relations.some(r => r.kind === 'calls'));
});
