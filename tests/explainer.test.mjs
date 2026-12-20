import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCHEMA_VERSIONS,
  SchemaError,
  recordId,
  reviewBehaviors,
  validateExplanation,
} from '@unfold-lens/core';
import { openLensStore } from '@unfold-lens/store';
import {
  EXPLAINER_PACKAGE,
  checkExplanationConsistency,
  scaffoldExplanation,
  validateCommitExplanation,
} from '@unfold-lens/explainer';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-explainer-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens Test');
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, ...relPath.split('/'));
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content);
  }
  runGit(dir, 'add', '.');
  runGit(dir, 'commit', '-m', 'initial commit');
  const commit = runGit(dir, 'rev-parse', 'HEAD');
  return { dir, commit };
}

function makeRecord(body) {
  return { id: recordId(body), ...body };
}

const SAMPLE_ENV = {
  os: 'darwin',
  arch: 'arm64',
  runner: 'local',
  emulated: false,
  toolchains: { node: 'v24.0.0' },
};

const elkReviewInput = JSON.parse(
  readFileSync(new URL('../examples/elk-rs-layered/review-input.json', import.meta.url), 'utf8'),
);

test('scaffoldExplanation: elk-rs-layered 검토 결과에서 유효한 하이브리드 설명 JSON 초안을 생성한다 (UL-EXP-001, UL-EXP-004, UL-EXP-006, UL-EXP-007)', () => {
  assert.equal(EXPLAINER_PACKAGE, '@unfold-lens/explainer');

  const reviewOutput = reviewBehaviors(elkReviewInput);
  const explanation = scaffoldExplanation(reviewOutput);

  assert.equal(explanation.schemaVersion, SCHEMA_VERSIONS.EXPLANATION);
  assert.equal(explanation.commit, reviewOutput.commit);
  assert.deepEqual(explanation.behaviorIds, [
    'coffman_graham_layer_bound',
    'edge_section_end_point_source_south',
    'coffman_graham_in_layer_order',
  ]);
  assert.ok(explanation.sentences.length >= 6);
  assert.ok(Array.isArray(explanation.comparisons) && explanation.comparisons.length === 1);
  assert.ok(Array.isArray(explanation.diagrams) && explanation.diagrams.length === 1);

  // ComparisonCell.unknown: 범위 내 명세 미발견·구현 미확인 동작에 빈 evidence와 구체적 unknown이 채워진다.
  const table = explanation.comparisons[0];
  const specRow = table.rows.find(r => r.label.includes('명세'));
  assert.ok(specRow);
  const orderSpecCell = specRow.cells.coffman_graham_in_layer_order;
  assert.deepEqual(orderSpecCell.evidence, []);
  assert.ok(typeof orderSpecCell.unknown === 'string' && orderSpecCell.unknown.includes('완료(complete)'));

  const implRow = table.rows.find(r => r.label.includes('구현'));
  assert.ok(implRow);
  assert.deepEqual(implRow.cells.coffman_graham_in_layer_order.evidence, []);
  assert.ok(implRow.cells.coffman_graham_in_layer_order.unknown.length > 0);

  // FlowDiagram은 branch 종류이고 노드·간선 근거를 포함한다.
  assert.equal(explanation.diagrams[0].kind, 'branch');
  assert.ok(explanation.diagrams[0].edges.some(edge => edge.diverged === true));

  // 코어 기계 검증 위반 0건
  const allRecords = [...elkReviewInput.evidence, ...elkReviewInput.verifications];
  const violations = validateExplanation({ explanation, records: allRecords });
  assert.deepEqual(violations, []);

  // UL-EXP-007 일관성 경고 0건 (인용 레코드 limits 반영 + complete 탐색 모순 없음)
  const recordMap = new Map(allRecords.map(r => [r.id, r]));
  const warnings = checkExplanationConsistency({
    explanation,
    recordsById: recordMap,
    specificationSearches: elkReviewInput.specificationSearches,
    implementationSearches: [],
    links: elkReviewInput.links,
  });
  assert.deepEqual(warnings, []);
});

test('scaffoldExplanation: 단일 동작 선택, conformanceConflicts(against 포함), 빈 동작 및 미존재 behaviorId 오류를 처리한다', () => {
  const commit = 'c'.repeat(40);
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'docs/spec.md', lines: [1, 5], specId: 'SPEC-1' },
    limits: [],
  });
  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/auth.ts', lines: [10, 20] },
    limits: [],
  });
  const run1 = makeRecord({
    kind: 'run',
    commit,
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test.js'],
      exitCode: 0,
      startedAt: '2026-12-20T01:00:00Z',
      directory: `runs/${commit}/run-a/20261220T010000Z`,
      scenario: 'auth-pass',
      env: {},
      environment: SAMPLE_ENV,
    },
    limits: ['단일 프로세스 실행이다.'],
  });
  const run2 = makeRecord({
    kind: 'run',
    commit,
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test.js'],
      exitCode: 1,
      startedAt: '2026-12-20T01:01:00Z',
      directory: `runs/${commit}/run-b/20261220T010100Z`,
      scenario: 'auth-fail',
      env: {},
      environment: SAMPLE_ENV,
    },
    limits: ['타임아웃 직전 실패가 관찰됐다.'],
  });
  const passVerdict = makeRecord({
    kind: 'verdict',
    commit,
    from: run1.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: '만료 토큰 요청',
    evidenceIds: [run1.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });
  const failVerdict = makeRecord({
    kind: 'verdict',
    commit,
    from: run2.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: '만료 토큰 요청',
    evidenceIds: [run2.id],
    platform: 'linux-amd64',
    outcome: 'fail',
    limits: [],
  });

  const reviewOutput = reviewBehaviors({
    commit,
    behaviors: [{ id: 'auth/expired-token', label: '만료 토큰 거부' }],
    evidence: [docRec, codeRec, run1, run2],
    verifications: [passVerdict, failVerdict],
    links: [
      {
        id: 'auth-spec',
        behaviorId: 'auth/expired-token',
        kind: 'specification',
        targetId: docRec.id,
        confidence: 'confirmed',
        evidenceIds: [docRec.id],
        reason: '명세 조항 연결',
      },
      {
        id: 'auth-impl',
        behaviorId: 'auth/expired-token',
        kind: 'implementation',
        targetId: codeRec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: '구현 확인',
      },
      {
        id: 'auth-v-pass',
        behaviorId: 'auth/expired-token',
        kind: 'verification',
        targetId: passVerdict.id,
        confidence: 'confirmed',
        evidenceIds: [run1.id],
        reason: '1차 실행 통과',
      },
      {
        id: 'auth-v-fail',
        behaviorId: 'auth/expired-token',
        kind: 'verification',
        targetId: failVerdict.id,
        confidence: 'confirmed',
        evidenceIds: [run2.id],
        reason: '2차 실행 실패',
      },
    ],
    specificationSearches: [],
    implementationSearches: [],
  });

  // 단일 동작 + 복수 실행 -> 실행별 비교표 + 충돌 문장(against에 failVerdict) 생성
  const explanation = scaffoldExplanation(reviewOutput, {
    behaviorIds: ['auth/expired-token'],
    title: '만료 토큰 충돌 분석',
  });
  assert.equal(explanation.title, '만료 토큰 충돌 분석');
  const conflictSentence = explanation.sentences.find(s => Array.isArray(s.against) && s.against.length > 0);
  assert.ok(conflictSentence, '충돌 문장에 against 근거가 포함되어야 한다');
  assert.ok(conflictSentence.evidence.some(ref => ref.id === passVerdict.id && ref.basis === 'verdict'));
  assert.ok(conflictSentence.against.some(ref => ref.id === failVerdict.id && ref.basis === 'verdict'));
  assert.ok(explanation.comparisons && explanation.comparisons[0].columns.length === 2);
  assert.equal(explanation.comparisons[0].columns[0].runId, run1.id);

  const violations = validateExplanation({
    explanation,
    records: [docRec, codeRec, run1, run2, passVerdict, failVerdict],
  });
  assert.deepEqual(violations, []);

  // 존재하지 않는 behaviorId 요청은 SchemaError
  assert.throws(
    () => scaffoldExplanation(reviewOutput, { behaviorIds: ['does/not-exist'] }),
    SchemaError,
  );

  // 빈 동작 목록도 유효한 설명(unknown 문장)을 생성한다.
  const emptyReview = reviewBehaviors({
    commit,
    behaviors: [],
    evidence: [],
    verifications: [],
    links: [],
    specificationSearches: [],
  });
  const emptyExp = scaffoldExplanation(emptyReview);
  assert.equal(emptyExp.sentences.length, 1);
  assert.deepEqual(validateExplanation({ explanation: emptyExp, records: [] }), []);
});

test('validateCommitExplanation: 저장소 레코드 기반 기계 검증, 위반 탐지, UL-EXP-007 경고(complete 탐색 모순·limits 누락·inferred 오인용)를 수행한다', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'src/lookup.ts': 'export function findUser(id: number) {\n  return id > 0 ? { id } : null;\n}\n',
    'docs/api.md': '# API\nReturns 404 when user is absent.\n',
  });
  const store = openLensStore(dir);
  await store.init();

  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/lookup.ts', lines: [1, 3], symbol: 'findUser' },
    limits: [],
  });
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'docs/api.md', lines: [1, 2], specId: 'API-404' },
    limits: [],
  });
  const runRec = makeRecord({
    kind: 'run',
    commit,
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'check.js'],
      exitCode: 0,
      startedAt: '2026-12-20T02:00:00Z',
      directory: `runs/${commit}/lookup-404/20261220T020000Z`,
      scenario: 'lookup-404',
      env: {},
      environment: SAMPLE_ENV,
    },
    limits: ['프로세스 경계 출력만 관찰했다.'],
  });
  const obsRec = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    at: { file: 'process/stdout', lines: [1, 1] },
    limits: ['내부 예외 스택은 수집하지 않았다.'],
  });
  const verdictRec = makeRecord({
    kind: 'verdict',
    commit,
    from: runRec.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'id=-1 요청',
    evidenceIds: [obsRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
    limits: ['단일 음수 입력만 검사했다.'],
  });

  for (const rec of [codeRec, docRec, runRec, obsRec, verdictRec]) {
    await store.putRecord(rec);
  }

  await store.applyAnnotations(commit, {
    behaviors: [
      { id: 'users/lookup', label: '사용자 조회' },
      { id: 'users/delete', label: '사용자 삭제' },
    ],
    links: [
      {
        id: 'users/lookup:spec',
        behaviorId: 'users/lookup',
        kind: 'specification',
        targetId: docRec.id,
        confidence: 'confirmed',
        evidenceIds: [docRec.id],
        reason: 'API 문서 조항 연결',
      },
      {
        id: 'users/lookup:impl',
        behaviorId: 'users/lookup',
        kind: 'implementation',
        targetId: codeRec.id,
        confidence: 'inferred',
        evidenceIds: [codeRec.id],
        reason: '정적 코드 읽기로 추론',
      },
      {
        id: 'users/lookup:obs',
        behaviorId: 'users/lookup',
        kind: 'observation',
        targetId: obsRec.id,
        confidence: 'confirmed',
        evidenceIds: [obsRec.id],
        reason: '실행 출력 관찰',
      },
      {
        id: 'users/lookup:verdict',
        behaviorId: 'users/lookup',
        kind: 'verification',
        targetId: verdictRec.id,
        confidence: 'confirmed',
        evidenceIds: [obsRec.id],
        reason: '명세 부합 판정',
      },
    ],
    specificationSearches: [
      {
        behaviorId: 'users/delete',
        planned: ['README.md', 'docs/api.md'],
        inspected: ['README.md', 'docs/api.md'],
        state: 'complete',
      },
    ],
    implementationSearches: [
      {
        behaviorId: 'users/delete',
        planned: ['src/lookup.ts'],
        inspected: ['src/lookup.ts'],
        state: 'complete',
      },
    ],
  });

  // 1. 스캐폴딩된 설명은 위반 0건 + 경고 0건으로 통과한다.
  const recordSet = await store.loadCommitRecords(commit);
  const reviews = await store.loadReviews(commit);
  const reviewOutput = reviewBehaviors({
    commit,
    behaviors: reviews.behaviors,
    evidence: recordSet.evidence,
    verifications: recordSet.verifications,
    links: reviews.links,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
  });
  const scaffolded = scaffoldExplanation(reviewOutput);
  const scaffoldCheck = await validateCommitExplanation(store, commit, scaffolded);
  assert.equal(scaffoldCheck.ok, true);
  assert.deepEqual(scaffoldCheck.violations, []);
  assert.deepEqual(scaffoldCheck.warnings, []);
  assert.ok(scaffoldCheck.citedRecordIds.includes(verdictRec.id));

  // 2. basis: 'verdict' + ComparisonCell.unknown을 포함한 정상 설명 통과
  const validManual = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '사용자 조회·삭제 수동 설명',
    commit,
    behaviorIds: ['users/lookup', 'users/delete'],
    sentences: [
      {
        text: 'id=-1 요청에서 명세 부합 판정이 통과했다.',
        evidence: [
          { id: verdictRec.id, basis: 'verdict' },
          { id: obsRec.id, basis: 'run' },
          { id: docRec.id, basis: 'spec' },
        ],
        unknown: '관측 한계: 내부 예외 스택은 수집하지 않았다. 단일 음수 입력만 검사했다.',
      },
      {
        text: 'findUser 함수가 조회를 처리하는 것으로 추론된다.',
        evidence: [{ id: codeRec.id, basis: 'inference' }],
      },
      {
        text: '사용자 삭제 명세는 선언한 범위에서 찾지 못했다.',
        evidence: [],
        unknown: '선언한 명세 탐색 범위(README.md, docs/api.md)를 완료했으나 삭제 조항을 찾지 못했다. 범위 밖 문서는 확인하지 않았다.',
      },
    ],
    comparisons: [
      {
        id: 'cmp-users',
        title: '조회 vs 삭제',
        columns: [
          { id: 'lookup', label: '조회', runId: runRec.id },
          { id: 'delete', label: '삭제' },
        ],
        rows: [
          {
            label: '검증 결과',
            cells: {
              lookup: {
                text: '명세 부합 pass',
                evidence: [{ id: verdictRec.id, basis: 'verdict' }],
                unknown: '프로세스 경계 출력만 관찰했다.',
              },
              delete: {
                text: '미실행',
                evidence: [],
                unknown: '삭제 시나리오는 실행하지 않아 관찰 결과가 없다.',
              },
            },
          },
        ],
      },
    ],
  };
  const validCheck = await validateCommitExplanation(store, commit, validManual);
  assert.equal(validCheck.ok, true);
  assert.deepEqual(validCheck.violations, []);
  assert.deepEqual(validCheck.warnings, []);

  // 3. 위반 탐지: 근거/unknown 누락, basis 불일치, 커밋 불일치, ComparisonCell 누락
  const brokenExp = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '위반 포함 설명',
    commit: 'f'.repeat(40),
    behaviorIds: ['users/lookup'],
    sentences: [
      { text: '근거도 unknown도 없음', evidence: [] },
      { text: 'basis 불일치', evidence: [{ id: obsRec.id, basis: 'verdict' }] },
    ],
    comparisons: [
      {
        id: 'cmp-broken',
        title: '깨진 표',
        columns: [{ id: 'c1', label: '열1' }],
        rows: [
          {
            label: '행1',
            cells: {
              c1: { text: '근거 없는 셀', evidence: [] },
            },
          },
        ],
      },
    ],
  };
  const brokenCheck = await validateCommitExplanation(store, commit, brokenExp);
  assert.equal(brokenCheck.ok, false);
  const codes = brokenCheck.violations.map(v => `${v.code}@${v.path}`);
  assert.ok(codes.includes('commit-mismatch@commit'));
  assert.ok(codes.includes('missing-evidence-or-unknown@sentences[0]'));
  assert.ok(codes.includes('basis-kind-mismatch@sentences[1].evidence[0]'));
  assert.ok(codes.includes('missing-evidence-or-unknown@comparisons[0].rows[0].cells.c1'));

  // 4. UL-EXP-007 경고: complete 탐색 모순 + 인용 레코드 limits 누락 + inferred 구현을 basis:'code'로 오인용
  const inconsistentExp = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: 'UL-EXP-007 경고 유발 설명',
    commit,
    behaviorIds: ['users/delete'],
    sentences: [
      {
        text: '관찰 출력과 판정이 기록됐다.',
        evidence: [
          { id: obsRec.id, basis: 'run' },
          { id: verdictRec.id, basis: 'verdict' },
        ],
        // obsRec.limits, verdictRec.limits를 전혀 언급하지 않음!
      },
      {
        text: '명세 유무를 모른다.',
        evidence: [],
        unknown: '명세 탐색을 수행하지 않아 확인되지 않았다.',
      },
      {
        text: '구현 코드 위치를 모른다.',
        evidence: [],
        unknown: 'src/lookup.ts를 확인하지 않아 구현 여부를 알 수 없다.',
      },
    ],
  };
  const warnCheck = await validateCommitExplanation(store, commit, inconsistentExp);
  assert.equal(warnCheck.ok, true, '경고만 있으면 ok는 true다');
  assert.deepEqual(warnCheck.violations, []);
  const warningCodes = warnCheck.warnings.map(w => w.code);
  assert.ok(warningCodes.includes('missing-cited-record-limits'));
  assert.ok(
    warnCheck.warnings.some(
      w => w.code === 'missing-cited-record-limits' && w.recordId === obsRec.id,
    ),
  );
  assert.ok(
    warnCheck.warnings.some(
      w => w.code === 'missing-cited-record-limits' && w.recordId === verdictRec.id,
    ),
  );
  assert.ok(
    warnCheck.warnings.some(
      w => w.code === 'unknown-contradicts-complete-search' && w.path === 'sentences[1].unknown',
    ),
  );
  assert.ok(
    warnCheck.warnings.some(
      w => w.code === 'unknown-contradicts-complete-search' && w.path === 'sentences[2].unknown',
    ),
  );

  // inferred-only 구현 코드를 basis:'code'로 인용 시 경고
  const inferredAsCodeExp = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '추론 오인용 경고',
    commit,
    behaviorIds: ['users/lookup'],
    sentences: [
      {
        text: '구현 코드가 확정됐다.',
        evidence: [{ id: codeRec.id, basis: 'code' }],
      },
    ],
  };
  const inferredWarnCheck = await validateCommitExplanation(store, commit, inferredAsCodeExp);
  assert.equal(inferredWarnCheck.ok, true);
  assert.ok(
    inferredWarnCheck.warnings.some(
      w => w.code === 'inferred-link-cited-as-confirmed' && w.recordId === codeRec.id,
    ),
  );

  // ComparisonCell.unknown에서 complete 탐색과 모순되는 영문 서술도 UL-EXP-007 경고로 탐지한다.
  const cellContradictionExp = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '비교표 셀 모순 경고',
    commit,
    behaviorIds: ['users/lookup', 'users/delete'],
    sentences: [
      {
        text: '삭제 명세는 탐색 완료 범위에서 찾지 못했다.',
        evidence: [],
        unknown: '선언 범위(README.md, docs/api.md)에서 찾지 못했다.',
      },
    ],
    comparisons: [
      {
        id: 'cmp-cell-warn',
        title: '모순 비교표',
        columns: [
          { id: 'users/lookup', label: '조회' },
          { id: 'users/delete', label: '삭제' },
        ],
        rows: [
          {
            label: '명세',
            cells: {
              'users/lookup': { text: '연결됨', evidence: [{ id: docRec.id, basis: 'spec' }] },
              'users/delete': {
                text: '모름',
                evidence: [],
                unknown: 'Specification search was not performed.',
              },
            },
          },
        ],
      },
    ],
  };
  const cellWarnCheck = await validateCommitExplanation(store, commit, cellContradictionExp);
  assert.equal(cellWarnCheck.ok, true);
  assert.ok(
    cellWarnCheck.warnings.some(
      w =>
        w.code === 'unknown-contradicts-complete-search' &&
        w.path === 'comparisons[0].rows[0].cells.users/delete.unknown' &&
        w.behaviorId === 'users/delete',
    ),
  );
});
