import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { extractProgram, supportsAnalysisFile } from '@unfold-lens/adapters';
import { buildAnalysis } from '@unfold-lens/core';

test('AT-04 출고 소스에서 동작, 기능, 접점, 시험과 단언을 각 위치로 구별한다', async () => {
  const files = await Promise.all([
    'docs/rules.md', 'docs/verification.md', 'src/order.ts', 'src/stock.ts', 'tests/order.test.ts',
  ].map(async path => ({
    path,
    text: await readFile(new URL('./fixtures/reconstruction/shipment/' + path, import.meta.url), 'utf8'),
  })));
  const result = extractProgram(files);
  assert.deepEqual(result, extractProgram(files.toReversed()));
  const { items, relations } = result;
  const find = (kind, name) => items.find(i => i.kind === kind && i.name === name);
  const linked = (from, to, kind) => relations.find(r => r.from === from.key && r.to === to.key && r.kind === kind);
  const rules = items.filter(i => i.path === 'docs/rules.md');
  assert.deepEqual(rules.map(({ start, kind }) => [start, kind]), [
    [4, 'definition'], [7, 'requirement'], [8, 'constraint'], [9, 'requirement'], [12, 'contract'],
  ]);
  const shortage = find('test', 'reject shortage');
  assert.deepEqual([shortage.start, shortage.end], [6, 8]);
  const assertion = items.find(i => i.kind === 'assertion' && i.start === 7);
  assert.match(assertion.name, /rejected/);
  assert.ok(linked(shortage, assertion, 'contains'));
  assert.ok(linked(shortage, find('interface', 'ship'), 'calls'));
  const fn = find('function', 'ship');
  const port = find('interface', 'getAvailableStock');
  assert.equal(linked(fn, port, 'calls').state, 'candidate');
  assert.ok(linked(port, find('function', 'getAvailableStock'), 'entry'));
  assert.ok(find('algorithm', 'onHand - reserved'));
  assert.deepEqual(items.filter(i => i.path === 'src/order.ts' && i.kind === 'behavior')
    .map(i => [i.condition, i.start, i.end]), [
    ['available < requested', 7, 7], ['!(available < requested)', 8, 9],
  ]);
  assert.equal(buildAnalysis('a'.repeat(40), files, result).runs.length, 0);
});

test('AT-02·05 Markdown 문장·표·목록, 문서별 중복 번호, 절 제목 변경, 코드 블록 제외', () => {
  const files = [
    { path: 'docs/issue/plan.md', text: [
      '## 규칙', '- [x] WH-001: 값은 `A. B`다. 거절하면 기록하지 않는다.',
      '<!-- WH-888: 주석 -->', '~~~ts', 'WH-888: 예시', '~~~',
      '1. 번호가 없는 문장', '## REQ-5 다른 규칙',
    ].join('\r\n') },
    { path: 'docs/spec.md', text: [
      '| ID | 판본 | 요구사항 |', '|---|---:|---|', '| `WH-001` | 1 | `a | b`를 보존한다. |',
      '| `WH-001` | 2 | c를 보존한다. |',
    ].join('\n') },
  ];
  const result = extractProgram(files);
  assert.deepEqual(result.items.map(i => [i.externalId, i.start, i.name]), [
    ['WH-001', 2, '값은 `A. B`다.'], ['WH-001', 2, '거절하면 기록하지 않는다.'],
    [undefined, 7, '번호가 없는 문장'], ['REQ-5', 8, '다른 규칙'],
    ['WH-001', 3, '`a | b`를 보존한다.'], ['WH-001', 4, 'c를 보존한다.'],
  ]);
  assert.equal(new Set(result.items.map(i => i.key)).size, result.items.length);
  assert.deepEqual(result.items.slice(-2).map(i => i.externalRevision), ['1', '2']);
  assert.deepEqual(result.relations, []);
  const moved = extractProgram([{ ...files[0], text: '\n' + files[0].text.replace('규칙', '규정') }]);
  assert.equal(moved.items[0].key, result.items[0].key);
  assert.notEqual(moved.items[0].group, result.items[0].group);
});

test('AT-05 · 인수 조건의 참고 링크를 독립 요구사항으로 집계하지 않는다', () => {
  const text = '| ID | 판본 | 작업 | 요구와 근거 |\n| --- | --- | --- | --- |\n' +
    '| WH-004 | 3 | 검토 | 누락 여부를 표시한다. [근거](rules.md) |';
  const { items } = extractProgram([{ path: 'test.md', text }]);
  assert.deepEqual(items.map(i => [i.externalId, i.externalRevision, i.name]),
    [['WH-004', '3', '누락 여부를 표시한다.']]);
});

test('AT-05 모드와 제공자가 다른 같은 이름의 접점과 처리 코드를 연결하고 실행은 추정하지 않는다', () => {
  const files = [
    { path: 'docs/contract.md', text: '# MCP 및 LSP 규약\n조회 요청은 심볼 이름을 받는다.' },
    { path: 'server.ts', text: [
      "if (mode === 'editor') {",
      "  mcp.registerTool('lookup', {}, query);",
      '} else {',
      "  standalone.tool('lookup', () => query());",
      '}',
      'function query() { return 42; }',
      "lsp.onRequest('textDocument/definition', query);",
    ].join('\n') },
  ];
  const { items, relations } = extractProgram(files);
  const ports = items.filter(i => i.kind === 'interface');
  assert.deepEqual(ports.map(i => i.name), ['lookup', 'lookup', 'textDocument/definition']);
  assert.notEqual(ports[0].group, ports[1].group);
  assert.deepEqual(ports.map(i => i.condition), ["mode === 'editor'", "!(mode === 'editor')", undefined]);
  for (const port of ports) {
    assert.ok(relations.some(r => r.to === port.key && r.kind === 'provides' && r.state === 'candidate'));
    assert.ok(relations.some(r => r.from === port.key && r.kind === 'entry'));
  }
  assert.equal(items.filter(i => i.kind === 'contract').length, 1);
  assert.deepEqual(buildAnalysis('b'.repeat(40), files, { items, relations, limits: [] }).runs, []);
});

test('별칭을 이용한 정적 참조와 지역의 동명 선언, 구문 오류와 미지원 경로를 구별한다', () => {
  const files = [
    { path: 'a.ts', text: 'export const read = () => 1;' },
    { path: 'b.mjs', text: [
      "import { read as fetch } from './a.js';",
      "import { test as check } from 'node:test';",
      "check('read', () => fetch());",
      "function f(fetch, test) { test('shadow', () => fetch()); }",
      'const s = "test(\'fake\')";',
      "throw Error('대상 코드를 실행하면 안 됨');",
    ].join('\n') },
    { path: 'bad.ts', text: 'function invalid( {' },
    { path: 'notes.unknown', text: '' },
  ];
  const { items, relations, limits } = extractProgram(files);
  assert.ok(supportsAnalysisFile('a.ts'));
  assert.ok(!supportsAnalysisFile('notes.unknown'));
  assert.deepEqual(items.filter(i => i.kind === 'test').map(i => i.name), ['read']);
  assert.equal(relations.filter(r => r.kind === 'calls').length, 1);
  assert.ok(limits.some(l => l.startsWith('bad.ts:')));
  assert.ok(limits.some(l => l.startsWith('notes.unknown')));
});
