import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractProgram } from '@unfold-lens/adapters';
import {
  analysisId, analysisView, applyAnalysisReview, buildAnalysis,
} from '@unfold-lens/core';

const SPEC_FILES = [
  { path: 'docs/spec/01-system-architecture.md', expectedCount: 16 },
  { path: 'docs/spec/02-features-and-cli.md', expectedCount: 19 },
  { path: 'docs/spec/03-data-and-schema.md', expectedCount: 19 },
  { path: 'docs/spec/04-collectors-and-runners.md', expectedCount: 19 },
  { path: 'docs/spec/05-explanation-and-explorer.md', expectedCount: 14 },
  { path: 'docs/spec/06-incremental-and-safety.md', expectedCount: 15 },
];

const EXPECTED_PREFIX_COUNTS = {
  'UL-ARCH': 16,
  'UL-FEAT': 10,
  'UL-CLI': 9,
  'UL-DATA': 19,
  'UL-RUN': 7,
  'UL-TOOL': 5,
  'UL-COL': 7,
  'UL-EXP': 7,
  'UL-UI': 7,
  'UL-INC': 5,
  'UL-SAFE': 5,
  'UL-ACC': 5,
};

const EXPECTED_TOTAL_SPECS = 102;

// 검사하는 작업 사본은 아직 커밋되지 않았을 수 있다. 메모리 입력의 내용 해시를 판본으로 사용한다.
function analyzeWorkspace() {
  const files = [
    ...SPEC_FILES.map(file => file.path),
    'packages/adapters/src/analysis.ts',
    'packages/adapters/src/analysis-markdown.ts',
    'packages/core/src/analysis.ts',
    'packages/core/src/analysis-review.ts',
    'packages/core/src/analysis-view.ts',
    'tests/reconstruction-extract.test.mjs',
    'tests/dogfood.test.mjs',
  ].map(path => ({ path, text: readFileSync(new URL('../' + path, import.meta.url), 'utf8') }));
  const version = analysisId('files', files).slice(-64);
  return buildAnalysis(version, files, extractProgram(files));
}

test('AT-16 · 자체 명세 102개 조항을 판본과 원문 위치로 추적하고 기능·시험과 대조한다', () => {
  const source = analyzeWorkspace();
  const specs = new Map();
  const counts = {};
  for (const { path, expectedCount } of SPEC_FILES) {
    const rows = source.items.filter(i => i.path === path && i.externalRevision && /^UL-[A-Z]+-\d+$/.test(i.externalId));
    const ids = new Set(rows.map(i => i.externalId));
    assert.equal(ids.size, expectedCount, path);
    for (const item of rows) {
      assert.equal(item.area, 'spec');
      assert.equal(item.start, item.end);
      assert.ok(item.evidence.excerpt.includes(item.externalId));
      if (specs.has(item.externalId)) {
        // 같은 표 행에서 여러 문장을 추출해도 원본 조항 수는 늘지 않는다.
        const previous = specs.get(item.externalId);
        assert.equal(previous.evidence.id, item.evidence.id);
        assert.equal(previous.externalRevision, item.externalRevision);
      } else {
        specs.set(item.externalId, item);
        const prefix = item.externalId.slice(0, -4);
        counts[prefix] = (counts[prefix] ?? 0) + 1;
      }
    }
  }
  assert.equal(specs.size, EXPECTED_TOTAL_SPECS);
  assert.deepEqual(counts, EXPECTED_PREFIX_COUNTS);
  assert.equal(specs.get('UL-ACC-001').externalRevision, '3');

  const spec = specs.get('UL-ACC-003');
  const impl = source.items.find(i => i.kind === 'function' && i.name === 'extractProgram');
  const clause = source.items.find(i => i.kind === 'interface' && i.name === 'extractMarkdown');
  const check = source.items.find(i => i.kind === 'test' && i.path === 'tests/dogfood.test.mjs');
  assert.ok(impl && clause && check);
  assert.ok(source.relations.some(link =>
    link.from === impl.id && link.to === clause.id && link.kind === 'calls' && link.state === 'candidate'));
  assert.equal(analysisView(source, spec.id).relations.length, 0);
  assert.equal(source.runs.length, 0);

  // 테스트 정의가 있다는 사실만으로 실제 수행이나 전체 요구 충족을 확정하지 않는다.
  const reviewed = applyAnalysisReview(source, {
    reason: '자체 적용 범위에서 조항 추출 코드와 원문 대조 시험을 검토했다.',
    relations: [
      { from: impl.id, to: spec.id, kind: 'implements', state: 'candidate', reason: '명세·구현·검증의 추출을 담당한다.' },
      { from: check.id, to: spec.id, kind: 'verifies', state: 'candidate', reason: '조항 수와 원문 참조를 검사한다.' },
    ],
  });
  const view = analysisView(reviewed, spec.id);
  assert.equal(view.relations.length, 2);
  for (const relation of view.relations) {
    const reverse = analysisView(reviewed, relation.from);
    assert.ok(reverse.relations.some(r => r.id === relation.id && r.to === spec.id));
    assert.ok(relation.evidenceIds.includes(spec.evidence.id));
  }
  assert.equal(view.evaluation.procedures.find(p => p.itemId === check.id).execution, 'unknown');
  assert.deepEqual(view.runs, []);
  assert.equal(analysisView(reviewed, specs.get('UL-ACC-001').id).relations.length, 0);
});
