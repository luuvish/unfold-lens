import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractProgram, supportsAnalysisFile } from '@unfold-lens/adapters';
import { analysisView, buildAnalysis } from '@unfold-lens/core';

function inspect(files) {
  const result = extractProgram(files);
  const { items, relations } = result;
  return {
    ...result,
    item: (kind, name) => items.find(i => i.kind === kind && i.name === name),
    linked: (from, to, kind) => relations.find(r => r.from === from.key && r.to === to.key && r.kind === kind),
    refs: from => relations.filter(r => r.from === from.key && r.kind === 'references'),
    view: analysisView(buildAnalysis('a'.repeat(40), files, result)),
  };
}

test('Lean · 한 모듈의 구조체, 별칭, 함수, 명제와 증명을 구분하고 검사·평가의 수행을 미확인으로 둔다', () => {
  assert.ok(supportsAnalysisFile('Lib/Stock.lean'));
  const files = [
    { path: 'Lib/Stock.lean', text: [
      'namespace 수량',
      'structure 재고 where',
      '  보유 : Nat',
      '  예약 : Nat',
      'abbrev 수 := Nat',
      "private def helper' (x : Nat) := x",
      '',
      'def 가용량 (값 : 재고) : 수 :=',
      "  helper' (값.보유 - 값.예약)",
      '',
      'theorem 감소',
      '    (값 : 재고) : 가용량 값 ≤ 값.보유 :=',
      '  by',
      '    apply Nat.sub_le',
      'lemma 같음 (x : Nat) : x = x := rfl',
      'example : 1 = 1 := by',
      '  exact 같음 1',
      'end 수량',
    ].join('\r\n') },
    { path: 'Check.lean', text: [
      'import Lib.Stock',
      'open 수량',
      '#check 가용량',
      '#eval 수량.가용량 ⟨72, 12⟩',
      "#check 수량.helper'",
    ].join('\n') },
  ];
  assert.deepEqual(extractProgram(files), extractProgram(files.toReversed()));
  const { item, linked, refs, items, view } = inspect(files);
  const module = item('component', 'Stock.lean');
  const namespace = item('component', '수량');
  const stock = item('structure', '수량.재고');
  const alias = item('abbreviation', '수량.수');
  const fn = item('function', '수량.가용량');
  const port = item('interface', '수량.가용량');
  assert.ok(linked(module, namespace, 'contains'));
  assert.ok(linked(namespace, stock, 'contains'));
  assert.deepEqual([stock.start, stock.end, fn.start, fn.end], [2, 4, 8, 9]);
  assert.equal(linked(namespace, port, 'provides').state, 'candidate');
  assert.ok(linked(port, fn, 'entry'));
  assert.ok(linked(fn, alias, 'references'));
  assert.equal(linked(fn, item('function', "수량.helper'"), 'references').state, 'candidate');
  assert.equal(item('interface', "수량.helper'"), undefined);
  const proposition = item('proposition', '수량.감소');
  const proof = item('proof', '수량.감소');
  assert.deepEqual([proposition.area, proposition.start, proposition.end], ['spec', 11, 12]);
  assert.deepEqual([proof.area, proof.start, proof.end], ['verification', 13, 14]);
  assert.ok(linked(proof, proposition, 'targets'));
  assert.equal(linked(proposition, fn, 'references').state, 'candidate');
  assert.ok(linked(items.find(i => i.kind === 'proof' && i.start === 16),
    item('proposition', '수량.같음'), 'references'));
  assert.equal(items.filter(i => i.kind === 'proof').length, 3);
  assert.ok(linked(item('check', '#check 가용량'), port, 'references'));
  assert.ok(linked(item('test', '#eval 수량.가용량 ⟨ 72 , 12 ⟩'), port, 'references'));
  assert.deepEqual(refs(item('check', "#check 수량.helper'")), []);
  assert.deepEqual(view.runs, []);
  assert.equal(view.evaluation.procedures.length, 6);
  assert.ok(view.evaluation.procedures.every(p => p.execution === 'unknown'));
});

test('Lean · 중첩 주석, 문자열, 문자 리터럴, 유니코드 이름과 외부 구현 속성을 구분한다', () => {
  const text = [
    '/- def inside := 2',
    '  /- example : False := by sorry -/',
    '  theorem hidden : True := by trivial',
    '-/',
    'def «한 칸» := "escaped \\" /- theorem fake -- sorry"',
    "def quote := '\"'",
    'def raw := r##" /-',
    'lemma notHere : False := by admit',
    '"##',
    '-- @[implemented_by ghost]',
    '@[extern "native_fn"]',
    'opaque foreignFunc : Nat → Nat',
    'private def 빠름 (α₁ : Nat) := α₁',
    '@[inline, implemented_by 빠름] def 느림 (α₁ : Nat) := α₁',
    'attribute [extern "runtime"] 빠름',
    'def use := «한 칸»',
    '/- 미종료',
    'def omitted := 0',
  ].join('\n');
  const { items, limits, item, linked } = inspect([{ path: 'Hooks.lean', text }]);
  assert.deepEqual(items.filter(i => i.kind === 'function').map(i => i.name),
    ['«한 칸»', 'quote', 'raw', '빠름', '느림', 'use']);
  assert.equal(item('interface', 'foreignFunc').start, 11);
  assert.equal(item('function', 'raw').end, 9);
  assert.ok(linked(item('function', 'use'), item('function', '«한 칸»'), 'references'));
  assert.equal(limits.filter(l => l.includes('implemented_by')).length, 1);
  assert.equal(limits.filter(l => l.includes('extern')).length, 2);
  assert.equal(linked(item('function', '느림'), item('function', '빠름'), 'references').state, 'candidate');
  assert.ok(limits.some(l => l.includes('닫히지 않은')));
  assert.ok(!limits.some(l => l.includes('sorry')));
  assert.ok(!items.some(i => i.area === 'verification'));
});

test('Lean · 공리와 미완성 증명을 명제로 추적하고 본문이 없는 선언에는 증명을 추가하지 않는다', () => {
  const text = [
    'axiom 전제 : True',
    'theorem 연습 : True := 전제',
    'lemma 미완성₁ : True := by sorry',
    'lemma 미완성₂ : True := by admit',
    'example (n : Nat := 1) : n = n := by rfl',
    'theorem 누락 : True :=',
  ].join('\n');
  const { item, linked, limits, view } = inspect([{ path: 'Partial.lean', text }]);
  const premise = item('axiom', '전제');
  assert.equal(premise.area, 'spec');
  assert.equal(linked(item('proof', '연습'), premise, 'references').state, 'candidate');
  assert.equal(limits.filter(l => l.includes('sorry')).length, 2);
  assert.ok(limits.some(l => l.includes('axiom 전제')));
  assert.ok(item('proposition', '누락'));
  assert.equal(item('proof', '누락'), undefined);
  assert.ok(limits.some(l => l.includes('증명 본문')));
  assert.equal(view.evaluation.procedures.length, 4);
  assert.deepEqual(view.runs, []);
});

test('Lean · 동명 선언과 지역 인자, 직접 가져오지 않은 파일은 참조를 단정하지 않는다', () => {
  const text = [
    'namespace A', 'def 읽기 := 1', 'end A',
    'namespace B', 'def 읽기 := 2', 'end B',
    'section', 'open A B',
    'def 불명 := 읽기', 'def 명확 := A.읽기', 'end',
    'open B',
    'def 매개 (읽기 : Nat) := 읽기',
    'section', 'variable (읽기 : Nat)', 'def 인자 := 읽기', 'end',
    'def 다시 := 읽기',
    'def 누가 := 비공유',
  ].join('\n');
  const { item, linked, refs, limits } = inspect([
    { path: 'Main.lean', text }, { path: 'Other.lean', text: 'def 비공유 := 3' },
  ]);
  for (const name of ['불명', '매개', '인자', '누가']) assert.deepEqual(refs(item('function', name)), []);
  assert.ok(limits.some(l => l.includes('Main.lean:9') && l.includes('여럿')));
  assert.ok(linked(item('function', '명확'), item('function', 'A.읽기'), 'references'));
  assert.ok(linked(item('function', '다시'), item('function', 'B.읽기'), 'references'));
});
