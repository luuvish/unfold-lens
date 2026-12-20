import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SCHEMA_VERSIONS,
  recordId,
  reviewBehaviors,
} from '@unfold-lens/core';
import { openLensStore } from '@unfold-lens/store';
import { scaffoldExplanation } from '@unfold-lens/explainer';
import {
  EXPLORER_PACKAGE,
  VIEW_MODEL_SCHEMA_VERSION,
  behaviorAnchorId,
  buildViewModel,
  evidenceAnchorId,
  renderStaticHtml,
  renderStaticMarkdown,
  scanReportSecrets,
  specAnchorId,
  startExplorerServer,
} from '@unfold-lens/explorer';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-explorer-test-'));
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
  os: 'linux',
  arch: 'amd64',
  runner: 'local',
  emulated: false,
  toolchains: { node: 'v24.0.0' },
};

const elkReviewInput = JSON.parse(
  readFileSync(new URL('../examples/elk-rs-layered/review-input.json', import.meta.url), 'utf8'),
);

// ---------------------------------------------------------------------------
// 1. buildViewModel — elk-rs-layered + 합성 conformanceConflicts + sharedCodeIds
// ---------------------------------------------------------------------------

test('buildViewModel: elk-rs-layered 데이터에서 4축 비병합 statusCounts, 4대 진입점, sharedCodeIds를 정확히 계산한다 (UL-UI-001 ~ UL-UI-004)', () => {
  assert.equal(EXPLORER_PACKAGE, '@unfold-lens/explorer');

  const review = reviewBehaviors(elkReviewInput);
  const explanation = scaffoldExplanation(review);
  const vm = buildViewModel({
    review,
    explanations: [explanation],
    generatedAt: '2026-12-20T06:00:00Z',
  });

  assert.equal(vm.schemaVersion, VIEW_MODEL_SCHEMA_VERSION);
  assert.equal(vm.commit, elkReviewInput.commit);
  assert.equal(vm.generatedAt, '2026-12-20T06:00:00Z');

  // 4축 비병합 statusCounts (단일 점수로 합치지 않음)
  assert.deepEqual(vm.statusCounts, {
    behaviorsTotal: 3,
    specification: {
      linked: 1,
      unconfirmed: 1,
      'not-found-in-scope': 1,
      unknown: 0,
    },
    implementation: {
      linked: 0,
      unconfirmed: 2,
      'not-found-in-scope': 0,
      unknown: 1,
    },
    conformance: {
      pass: 1,
      fail: 0,
      conflict: 0,
      none: 2,
    },
    issuesCount: 0,
  });

  // 4대 진입점 검증
  assert.ok(vm.entries.byFeature.some(g => g.id === 'coffman' && g.behaviorIds.length === 2));
  assert.ok(vm.entries.byFeature.some(g => g.id === 'edge' && g.behaviorIds.length === 1));
  assert.deepEqual(
    vm.entries.byScenario.map(g => g.id),
    [
      'coffman-graham-in-layer-order',
      'coffman-graham-layer-bound',
      'edge-section-end-point-source-south',
    ],
  );
  assert.equal(vm.entries.bySpecification.length, 2);
  // 정방향(behaviors[].links)과 역방향(bySpecification[].links)이 동일 연결 객체를 공유한다.
  for (const specEntry of vm.entries.bySpecification) {
    for (const revLink of specEntry.links) {
      const fwdBehavior = vm.behaviors.find(b => b.id === revLink.behaviorId);
      assert.ok(fwdBehavior);
      assert.ok(fwdBehavior.links.includes(revLink));
    }
  }
  const outcomeIds = vm.entries.byQuestionOrOutcome.map(g => g.id);
  assert.ok(outcomeIds.includes('conformance-pass'));
  assert.ok(outcomeIds.includes('parity-or-test-only'));
  assert.ok(outcomeIds.includes('spec-unconfirmed'));
  assert.ok(outcomeIds.includes('spec-not-found-in-scope'));
  assert.ok(outcomeIds.includes('impl-unconfirmed'));
  assert.ok(outcomeIds.includes('impl-unknown'));

  // sharedCodeIds: 3개 동작이 공유하는 테스트 파일 레코드만 공통 구현으로 분류된다.
  const sharedFixtureTestId = 'ev_a6ae711a6ead776f0369f40042e5f6b97e892c7a24c8616d584e05beafb039b0';
  const layererCodeId = 'ev_4fa1146b59beb1aa5ec3598b07aecbaa5de5823060668688fd361d5e603a359b';
  assert.deepEqual(vm.sharedCodeIds, [sharedFixtureTestId]);
  assert.equal(vm.evidenceIndex[sharedFixtureTestId].isSharedCode, true);
  assert.equal(vm.evidenceIndex[sharedFixtureTestId].referencedByBehaviorIds.length, 3);
  assert.equal(vm.evidenceIndex[layererCodeId].isSharedCode, false);

  const boundView = vm.behaviors.find(b => b.id === 'coffman_graham_layer_bound');
  assert.ok(boundView);
  assert.ok(boundView.sharedCodeIds.includes(sharedFixtureTestId));
  assert.ok(boundView.uniqueCodeIds.includes(layererCodeId));
  assert.equal(boundView.conformanceSummary, 'none');
});

test('buildViewModel: 합성 conformanceConflicts, platform 보존, 계층 behaviorId(/), sharedCodeIds를 처리한다', () => {
  const commit = 'a'.repeat(40);
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'docs/users.md', lines: [1, 10], specId: 'USER-SPEC-1', specRevision: 2 },
    limits: [],
  });
  const sharedHelper = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/shared/logger.ts', lines: [1, 15] },
    limits: [],
  });
  const showImpl = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/users/show.ts', lines: [10, 40] },
    limits: [],
  });
  const deleteImpl = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/users/delete.ts', lines: [5, 25] },
    limits: [],
  });
  const runLinux = makeRecord({
    kind: 'run',
    commit,
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test.mjs'],
      exitCode: 0,
      startedAt: '2026-12-20T03:00:00Z',
      directory: `runs/${commit}/users-api/20261220T030000Z`,
      scenario: 'users-api',
      env: {},
      environment: SAMPLE_ENV,
    },
    limits: [],
  });
  const vPass = makeRecord({
    kind: 'verdict',
    commit,
    from: runLinux.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'id=-1',
    evidenceIds: [runLinux.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });
  const vFail = makeRecord({
    kind: 'verdict',
    commit,
    from: runLinux.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'id=-1',
    evidenceIds: [runLinux.id],
    platform: 'linux-amd64',
    outcome: 'fail',
    limits: [],
  });
  const vParity = makeRecord({
    kind: 'verdict',
    commit,
    from: runLinux.id,
    criterion: { kind: 'parity', label: 'legacy-api parity' },
    condition: 'id=-1',
    evidenceIds: [runLinux.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });

  const vm = buildViewModel({
    reviewInput: {
      commit,
      behaviors: [
        { id: 'users/show', label: '사용자 단건 조회' },
        { id: 'users/delete', label: '사용자 삭제' },
      ],
      evidence: [docRec, sharedHelper, showImpl, deleteImpl, runLinux],
      verifications: [vPass, vFail, vParity],
      links: [
        {
          id: 'users/show:spec',
          behaviorId: 'users/show',
          kind: 'specification',
          targetId: docRec.id,
          confidence: 'confirmed',
          evidenceIds: [docRec.id],
          reason: '명세 연결',
        },
        {
          id: 'users/show:impl',
          behaviorId: 'users/show',
          kind: 'implementation',
          targetId: showImpl.id,
          confidence: 'confirmed',
          evidenceIds: [showImpl.id],
          reason: '고유 구현',
        },
        {
          id: 'users/show:shared',
          behaviorId: 'users/show',
          kind: 'implementation',
          targetId: sharedHelper.id,
          confidence: 'confirmed',
          evidenceIds: [sharedHelper.id],
          reason: '공용 로거 사용',
        },
        {
          id: 'users/delete:impl',
          behaviorId: 'users/delete',
          kind: 'implementation',
          targetId: deleteImpl.id,
          confidence: 'confirmed',
          evidenceIds: [deleteImpl.id],
          reason: '고유 구현',
        },
        {
          id: 'users/delete:shared',
          behaviorId: 'users/delete',
          kind: 'implementation',
          targetId: sharedHelper.id,
          confidence: 'confirmed',
          evidenceIds: [sharedHelper.id],
          reason: '공용 로거 사용',
        },
        {
          id: 'users/show:vpass',
          behaviorId: 'users/show',
          kind: 'verification',
          targetId: vPass.id,
          confidence: 'confirmed',
          evidenceIds: [runLinux.id],
          reason: '1차 통과',
        },
        {
          id: 'users/show:vfail',
          behaviorId: 'users/show',
          kind: 'verification',
          targetId: vFail.id,
          confidence: 'confirmed',
          evidenceIds: [runLinux.id],
          reason: '2차 실패',
        },
        {
          id: 'users/show:vparity',
          behaviorId: 'users/show',
          kind: 'verification',
          targetId: vParity.id,
          confidence: 'confirmed',
          evidenceIds: [runLinux.id],
          reason: 'parity 통과',
        },
      ],
      specificationSearches: [],
      implementationSearches: [],
    },
    generatedAt: '2026-12-20T06:05:00Z',
  });

  assert.deepEqual(vm.statusCounts.conformance, { pass: 0, fail: 0, conflict: 1, none: 1 });
  assert.deepEqual(vm.sharedCodeIds, [sharedHelper.id]);
  assert.equal(vm.entries.byFeature.length, 1);
  assert.equal(vm.entries.byFeature[0].id, 'users');
  assert.deepEqual(vm.entries.byFeature[0].behaviorIds, ['users/show', 'users/delete']);
  assert.equal(vm.entries.bySpecification[0].hasConflict, true);
  assert.ok(vm.entries.byQuestionOrOutcome.some(g => g.id === 'conformance-conflict'));
});

// ---------------------------------------------------------------------------
// 2. renderStaticHtml & renderStaticMarkdown — XSS 이스케이프, 4축 분리, 접힘, 양방향 앵커
// ---------------------------------------------------------------------------

test('renderStaticHtml & renderStaticMarkdown: 4축 분리, parity vs conformance, 충돌, 공통 코드 접힘, 양방향 앵커, 스니펫 잘림 및 바이너리 요약을 출력한다', () => {
  const review = reviewBehaviors(elkReviewInput);
  const explanation = scaffoldExplanation(review);
  const vm = buildViewModel({
    review,
    explanations: [explanation],
    generatedAt: '2026-12-20T06:10:00Z',
  });

  const sharedCodeId = vm.sharedCodeIds[0];
  const specId = vm.entries.bySpecification[0].specificationId;
  const obsId = 'ev_bb1a3b6f0f14e233b8eb493617a3f67955a25a65ed4d20647afc82274a36bb6f';
  const hugeLog = 'A'.repeat(5000);

  const snippets = {
    [sharedCodeId]: 'fn layered_java_parity() { /* short snippet */ }',
    [obsId]: {
      recordId: obsId,
      encoding: 'binary',
      byteLength: 4096,
      sha256: 'e'.repeat(64),
    },
    [specId]: hugeLog,
  };

  const html = renderStaticHtml(vm, snippets, { maxSnippetChars: 200 });
  const md = renderStaticMarkdown(vm, snippets, { maxSnippetChars: 200 });

  // 오프라인 자체 완결 HTML (외부 스크립트/스타일시트 로드 금지)
  assert.match(html, /^<!DOCTYPE html>/);
  assert.ok(!/<script\s+[^>]*src=/i.test(html));
  assert.ok(!/<link\s+[^>]*rel=["']stylesheet["']/i.test(html));

  // 4축 비병합 & parity vs conformance 분리 표기
  assert.ok(html.includes('명세 연결 (specification)'));
  assert.ok(html.includes('구현 연결 (implementation)'));
  assert.ok(html.includes('명세 부합 (conformance)'));
  assert.ok(html.includes('테스트·기준값 판정 (verifications — test / parity, 명세 부합과 별개)'));
  assert.ok(md.includes('명세·구현 연결 축'));
  assert.ok(md.includes('명세 부합 축 (conformance)'));
  assert.ok(md.includes('테스트·기준값 판정 (verifications — test / parity, 명세 부합과 별개)'));

  // 공통 구현 코드 기본 접힘 (<details>) (UL-UI-004)
  assert.ok(html.includes('<details class="shared-code" data-shared-code="true">'));
  assert.ok(!html.includes('<details class="shared-code" data-shared-code="true" open'));
  assert.ok(md.includes('<details>'));
  assert.ok(md.includes('공통 구현 코드 및 공유 연결'));

  // 양방향 앵커 링크 (#behavior-... ↔ #spec-... ↔ #evidence-...)
  const southAnchor = behaviorAnchorId('edge_section_end_point_source_south');
  const specAnchor = specAnchorId(specId);
  const sharedAnchor = evidenceAnchorId(sharedCodeId);
  assert.ok(html.includes(`id="${southAnchor}"`));
  assert.ok(html.includes(`href="#${southAnchor}"`));
  assert.ok(html.includes(`id="${specAnchor}"`));
  assert.ok(html.includes(`href="#${specAnchor}"`));
  assert.ok(html.includes(`id="${sharedAnchor}"`));
  assert.ok(html.includes(`href="#${sharedAnchor}"`));

  assert.ok(md.includes(`<a id="${southAnchor}"></a>`));
  assert.ok(md.includes(`(#${southAnchor})`));
  assert.ok(md.includes(`<a id="${specAnchor}"></a>`));
  assert.ok(md.includes(`(#${specAnchor})`));
  assert.ok(md.includes(`<a id="${sharedAnchor}"></a>`));
  assert.ok(md.includes(`(#${sharedAnchor})`));

  // 대용량 스니펫 비인라인(잘림) 및 바이너리 메타 요약
  assert.ok(!html.includes('A'.repeat(500)));
  assert.ok(!md.includes('A'.repeat(500)));
  assert.ok(html.includes('일부 구간만 인용됨'));
  assert.ok(html.includes('byteLength=<code>4096</code>'));
  assert.ok(md.includes('4096'));

  // 비밀 패턴 경고 검사 헬퍼 동작 확인 (UL-SAFE-002)
  const secretWarnings = scanReportSecrets('token: ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234', 'report.html');
  assert.equal(secretWarnings.length, 1);
  assert.equal(secretWarnings[0].kind, 'github-pat');
});

test('renderStaticHtml & renderStaticMarkdown: 악의적 XSS 페이로드(<script>alert(1)</script>, </script>, javascript: URL)를 완벽히 이스케이프한다', () => {
  const commit = 'b'.repeat(40);
  const xssPayload = '<script>alert(1)</script>';
  const closeScriptPayload = '</script><script>alert("escaped")</script>';
  const imgPayload = '"><img src=x onerror=alert(1)>';

  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: {
      path: 'docs/spec.md',
      section: `Section ${xssPayload}`,
      url: 'javascript:alert(1)',
    },
    limits: [`한계 ${closeScriptPayload}`],
  });
  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/app.ts', symbol: `fn_${imgPayload}` },
    limits: [],
  });
  const verdictPass = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: `cond ${xssPayload} ${closeScriptPayload}`,
    evidenceIds: [codeRec.id],
    platform: `linux-${imgPayload}`,
    outcome: 'pass',
    limits: [],
  });
  const verdictFail = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: `cond ${xssPayload} ${closeScriptPayload}`,
    evidenceIds: [codeRec.id],
    platform: `linux-${imgPayload}`,
    outcome: 'fail',
    limits: [],
  });

  const review = reviewBehaviors({
    commit,
    behaviors: [
      {
        id: 'xss/test',
        label: `동작 ${xssPayload} ${imgPayload}`,
        condition: `조건 ${closeScriptPayload}`,
      },
    ],
    evidence: [docRec, codeRec],
    verifications: [verdictPass, verdictFail],
    links: [
      {
        id: 'xss-spec',
        behaviorId: 'xss/test',
        kind: 'specification',
        targetId: docRec.id,
        confidence: 'confirmed',
        evidenceIds: [docRec.id],
        reason: `이유 ${xssPayload} | ${imgPayload}`,
      },
      {
        id: 'xss-impl',
        behaviorId: 'xss/test',
        kind: 'implementation',
        targetId: codeRec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: `구현 ${closeScriptPayload}`,
      },
      {
        id: 'xss-vp',
        behaviorId: 'xss/test',
        kind: 'verification',
        targetId: verdictPass.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'pass',
      },
      {
        id: 'xss-vf',
        behaviorId: 'xss/test',
        kind: 'verification',
        targetId: verdictFail.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'fail',
      },
    ],
    specificationSearches: [],
  });

  const explanation = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: `설명 ${xssPayload} ${closeScriptPayload}`,
    commit,
    behaviorIds: ['xss/test'],
    sentences: [
      {
        text: `본문 ${xssPayload} ${imgPayload}`,
        evidence: [{ id: verdictPass.id, basis: 'verdict' }],
        unknown: `미확인 ${closeScriptPayload}`,
      },
    ],
    comparisons: [
      {
        id: 'cmp-xss',
        title: `표 ${xssPayload}`,
        columns: [{ id: 'c1', label: `열 ${closeScriptPayload}` }],
        rows: [
          {
            label: `행 ${imgPayload}`,
            cells: {
              c1: {
                text: `셀 ${xssPayload}`,
                evidence: [],
                unknown: `셀 미확인 ${closeScriptPayload}`,
              },
            },
          },
        ],
      },
    ],
  };

  const vm = buildViewModel({
    review,
    explanations: [explanation],
    generatedAt: '2026-12-20T06:15:00Z',
  });

  const snippets = {
    [codeRec.id]: `const x = "${xssPayload}"; // ${closeScriptPayload} ${imgPayload}`,
  };

  const html = renderStaticHtml(vm, snippets);
  const md = renderStaticMarkdown(vm, snippets);

  // HTML 내 raw XSS 페이로드 및 script 탈출 완전 차단
  assert.ok(!html.includes('<script>alert('), 'HTML must never contain raw <script>alert(');
  assert.ok(!html.includes('</script><script>alert'), 'HTML must never allow </script> breakout');
  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'HTML must escape raw <img> tags');
  assert.ok(!html.includes('href="javascript:'), 'HTML must block javascript: URLs');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('명세 부합 판정 충돌'));

  // 내장 JSON <script id="unfold-lens-view-model">이 안전하게 파싱되고 원문을 보존한다.
  const scriptMatch = /<script id="unfold-lens-view-model" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(scriptMatch, 'Embedded view-model JSON script tag must exist');
  assert.ok(!scriptMatch[1].includes('</script>'));
  const parsedVm = JSON.parse(scriptMatch[1]);
  assert.equal(parsedVm.behaviors[0].label, `동작 ${xssPayload} ${imgPayload}`);

  // Markdown 내 raw XSS 페이로드 완전 차단
  assert.ok(!md.includes('<script>alert('), 'Markdown must never contain raw <script>alert(');
  assert.ok(!md.includes('</script>'), 'Markdown must never contain raw </script>');
  assert.ok(!md.includes('<img src=x onerror=alert(1)>'), 'Markdown must escape raw <img> tags');
  assert.ok(md.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(md.includes('명세 부합 판정 충돌'));
});

// ---------------------------------------------------------------------------
// 3. startExplorerServer — 127.0.0.1:0, 6개 /api/v1 GET, 405, 바이너리 슬라이스, URL-encoded /
// ---------------------------------------------------------------------------

test('startExplorerServer: 127.0.0.1 임시 포트에서 6개 /api/v1 GET, 405 읽기 전용, 바이너리 슬라이스, URL 인코딩 behaviorId(/), 400/404/501을 검증한다 (UL-UI-005 ~ UL-UI-007, UL-ACC-005)', async t => {
  const binaryContent = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02, 0xff]);
  const binarySha256 = createHash('sha256').update(binaryContent).digest('hex');

  const { dir, commit } = createTempGitRepo(t, {
    'src/users/show.ts': 'export function showUser(id: number) {\n  if (id <= 0) return 404;\n  return 200;\n}\n',
    'docs/users.md': '# Users API\nGET /users/:id returns 404 when id <= 0.\n',
    'assets/logo.bin': binaryContent,
  });

  const store = openLensStore(dir);
  await store.init();

  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/users/show.ts', lines: [2, 3], symbol: 'showUser' },
    limits: ['정적 범위 조회'],
  });
  const binaryCodeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'assets/logo.bin' },
    limits: ['바이너리 에셋 파일'],
  });
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'docs/users.md', lines: [1, 2], specId: 'USERS-404' },
    limits: [],
  });

  const runRelDir = `runs/${commit}/show-404/20261220T050000Z`;
  const runAbsDir = join(dir, '.unfold-lens', ...runRelDir.split('/'), 'process');
  mkdirSync(runAbsDir, { recursive: true });
  writeFileSync(
    join(runAbsDir, 'stdout'),
    JSON.stringify({ status: 404, detail: 'user not found', padding: 'x'.repeat(200) }),
  );
  const binArtifactContent = Buffer.from([0x00, 0xde, 0xad, 0xbe, 0xef, 0x00, 0x42]);
  const binArtifactSha256 = createHash('sha256').update(binArtifactContent).digest('hex');
  writeFileSync(join(runAbsDir, 'trace.bin'), binArtifactContent);

  const runRec = makeRecord({
    kind: 'run',
    commit,
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'run-show.js'],
      exitCode: 0,
      startedAt: '2026-12-20T05:00:00Z',
      directory: runRelDir,
      scenario: 'show-404',
      env: {},
      environment: SAMPLE_ENV,
    },
    limits: ['단일 요청 시나리오'],
  });
  const obsRec = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    at: { file: 'process/stdout', pointer: '/status' },
    limits: ['JSON 상태 코드 필드만 관찰'],
  });
  const binaryObsRec = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    at: { file: 'process/trace.bin', signal: 'clk', timeRange: [0, 10], timeUnit: 'ns' },
    limits: ['바이너리 파형 파일'],
  });
  const verdictRec = makeRecord({
    kind: 'verdict',
    commit,
    from: runRec.id,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'id=-1',
    evidenceIds: [obsRec.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });

  for (const rec of [codeRec, binaryCodeRec, docRec, runRec, obsRec, binaryObsRec, verdictRec]) {
    await store.putRecord(rec);
  }

  await store.applyAnnotations(commit, {
    behaviors: [{ id: 'users/show', label: '사용자 단건 조회' }],
    links: [
      {
        id: 'users/show:spec',
        behaviorId: 'users/show',
        kind: 'specification',
        targetId: docRec.id,
        confidence: 'confirmed',
        evidenceIds: [docRec.id],
        reason: '명세 연결',
      },
      {
        id: 'users/show:impl',
        behaviorId: 'users/show',
        kind: 'implementation',
        targetId: codeRec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: '구현 연결',
      },
      {
        id: 'users/show:obs',
        behaviorId: 'users/show',
        kind: 'observation',
        targetId: obsRec.id,
        confidence: 'confirmed',
        evidenceIds: [obsRec.id],
        reason: '404 관찰',
      },
      {
        id: 'users/show:verdict',
        behaviorId: 'users/show',
        kind: 'verification',
        targetId: verdictRec.id,
        confidence: 'confirmed',
        evidenceIds: [obsRec.id],
        reason: '명세 부합',
      },
    ],
  });

  await store.saveExplanation(commit, 'users-show', {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: 'users/show 설명',
    commit,
    behaviorIds: ['users/show'],
    sentences: [
      {
        text: 'id=-1 요청이 404를 반환했다.',
        evidence: [
          { id: obsRec.id, basis: 'run' },
          { id: verdictRec.id, basis: 'verdict' },
        ],
        unknown: 'JSON 상태 코드 필드만 관찰했다.',
      },
    ],
  });

  // 1) diffProvider 없는 기본 서버 (127.0.0.1:0)
  const serverNoDiff = await startExplorerServer({ store });
  t.after(async () => {
    await serverNoDiff.close();
  });

  assert.equal(serverNoDiff.host, '127.0.0.1');
  assert.ok(serverNoDiff.port > 0);
  const baseUrl = serverNoDiff.url;

  // Endpoint 1: GET /api/v1/commits
  {
    const res = await fetch(`${baseUrl}/api/v1/commits`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.commits.length, 1);
    assert.deepEqual(body.commits[0], {
      commit,
      recordsCount: 7,
      behaviorsCount: 1,
      explanationsCount: 1,
    });
  }

  // Endpoint 2: GET /api/v1/commits/:commit/view-model
  {
    const res = await fetch(`${baseUrl}/api/v1/commits/${commit}/view-model`);
    assert.equal(res.status, 200);
    const vm = await res.json();
    assert.equal(vm.schemaVersion, VIEW_MODEL_SCHEMA_VERSION);
    assert.equal(vm.commit, commit);
    assert.equal(vm.statusCounts.behaviorsTotal, 1);
    assert.equal(vm.statusCounts.conformance.pass, 1);
    assert.equal(vm.explanations.length, 1);
  }

  // Endpoint 3: GET /api/v1/commits/:commit/behaviors/:behaviorId (URL-encoded `%2F` 및 일반 `/`)
  {
    const resEncoded = await fetch(`${baseUrl}/api/v1/commits/${commit}/behaviors/users%2Fshow`);
    assert.equal(resEncoded.status, 200);
    const detail = await resEncoded.json();
    assert.equal(detail.commit, commit);
    assert.equal(detail.behavior.id, 'users/show');
    assert.equal(detail.explanations.length, 1);
    assert.ok(detail.evidence[codeRec.id]);

    const resMultiSeg = await fetch(`${baseUrl}/api/v1/commits/${commit}/behaviors/users/show`);
    assert.equal(resMultiSeg.status, 200);
    const detail2 = await resMultiSeg.json();
    assert.equal(detail2.behavior.id, 'users/show');
  }

  // Endpoint 4: GET /api/v1/commits/:commit/specifications/:docId
  {
    const res = await fetch(`${baseUrl}/api/v1/commits/${commit}/specifications/${docRec.id}`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.specification.specificationId, docRec.id);
    assert.deepEqual(body.specification.behaviorIds, ['users/show']);
    assert.equal(body.behaviors.length, 1);
    assert.equal(body.behaviors[0].id, 'users/show');
  }

  // Endpoint 5: GET /api/v1/commits/:commit/evidence/:recordId/slice (텍스트 줄, JSON pointer, 바이너리)
  {
    const codeSliceRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${codeRec.id}/slice`,
    );
    assert.equal(codeSliceRes.status, 200);
    const codeSlice = await codeSliceRes.json();
    assert.equal(codeSlice.encoding, 'utf8');
    assert.deepEqual(codeSlice.lines, [2, 3]);
    assert.equal(codeSlice.text, '  if (id <= 0) return 404;\n  return 200;');
    assert.deepEqual(codeSlice.limits, ['정적 범위 조회']);

    const obsSliceRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${obsRec.id}/slice`,
    );
    assert.equal(obsSliceRes.status, 200);
    const obsSlice = await obsSliceRes.json();
    assert.equal(obsSlice.encoding, 'utf8');
    assert.equal(obsSlice.locator, 'pointer');
    assert.equal(obsSlice.value, 404);

    // 바이너리 파일 슬라이스(저장소 파일 + 실행 산출물)는 강제 텍스트 디코딩 대신 { encoding: 'binary', byteLength, sha256 } 반환
    const binSliceRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${binaryCodeRec.id}/slice`,
    );
    assert.equal(binSliceRes.status, 200);
    const binSlice = await binSliceRes.json();
    assert.equal(binSlice.encoding, 'binary');
    assert.equal(binSlice.byteLength, binaryContent.byteLength);
    assert.equal(binSlice.sha256, binarySha256);
    assert.equal(binSlice.text, undefined);

    const binObsSliceRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${binaryObsRec.id}/slice`,
    );
    assert.equal(binObsSliceRes.status, 200);
    const binObsSlice = await binObsSliceRes.json();
    assert.equal(binObsSlice.encoding, 'binary');
    assert.equal(binObsSlice.byteLength, binArtifactContent.byteLength);
    assert.equal(binObsSlice.sha256, binArtifactSha256);

    // run stdout 구간 미리보기 maxBytes 제한
    const runTruncRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${runRec.id}/slice?maxBytes=16`,
    );
    assert.equal(runTruncRes.status, 200);
    const runTrunc = await runTruncRes.json();
    assert.equal(runTrunc.encoding, 'utf8');
    assert.equal(runTrunc.truncated, true);
    assert.ok(Buffer.byteLength(runTrunc.text, 'utf8') <= 16);

    // 잘못된 maxBytes -> 400
    const badMaxRes = await fetch(
      `${baseUrl}/api/v1/commits/${commit}/evidence/${codeRec.id}/slice?maxBytes=abc`,
    );
    assert.equal(badMaxRes.status, 400);
  }

  // Endpoint 6: diffProvider 미설정 시 501, 잘못된 쿼리 파라미터 시 400
  {
    const otherCommit = 'd'.repeat(40);
    const res501 = await fetch(`${baseUrl}/api/v1/diff?base=${commit}&head=${otherCommit}`);
    assert.equal(res501.status, 501);
    const body501 = await res501.json();
    assert.equal(body501.error.code, 'DIFF_PROVIDER_NOT_CONFIGURED');

    const res400Missing = await fetch(`${baseUrl}/api/v1/diff`);
    assert.equal(res400Missing.status, 400);

    const res400Mixed = await fetch(
      `${baseUrl}/api/v1/diff?base=${commit}&head=${otherCommit}&commit=${commit}&platforms=a,b`,
    );
    assert.equal(res400Mixed.status, 400);
  }

  // 읽기 전용 메서드 강제: POST / PUT / DELETE / PATCH -> 405 + Allow: GET
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH']) {
    const res = await fetch(`${baseUrl}/api/v1/commits`, { method });
    assert.equal(res.status, 405, `${method} must be rejected with 405`);
    assert.equal(res.headers.get('allow'), 'GET');
    const body = await res.json();
    assert.equal(body.error.code, 'METHOD_NOT_ALLOWED');
  }

  // 404 & 400 에러 응답 검증
  {
    const unknownCommit = 'e'.repeat(40);
    const rCommit404 = await fetch(`${baseUrl}/api/v1/commits/${unknownCommit}/view-model`);
    assert.equal(rCommit404.status, 404);

    const rCommit400 = await fetch(`${baseUrl}/api/v1/commits/not-a-sha/view-model`);
    assert.equal(rCommit400.status, 400);

    const rBeh404 = await fetch(`${baseUrl}/api/v1/commits/${commit}/behaviors/users%2Fmissing`);
    assert.equal(rBeh404.status, 404);

    const rBeh400 = await fetch(`${baseUrl}/api/v1/commits/${commit}/behaviors/BAD!SLUG`);
    assert.equal(rBeh400.status, 400);

    const rSpec404 = await fetch(`${baseUrl}/api/v1/commits/${commit}/specifications/ev_${'0'.repeat(64)}`);
    assert.equal(rSpec404.status, 404);

    const rRec404 = await fetch(`${baseUrl}/api/v1/commits/${commit}/evidence/ev_${'0'.repeat(64)}/slice`);
    assert.equal(rRec404.status, 404);

    const rTraversal400 = await fetch(`${baseUrl}/api/v1/commits/${commit}/evidence/..%2Fsecret/slice`);
    assert.equal(rTraversal400.status, 400);

    const rUnknownRoute = await fetch(`${baseUrl}/api/v1/nonexistent`);
    assert.equal(rUnknownRoute.status, 404);
  }

  // 2) diffProvider 주입 서버 검증 (commit 모드 + platform 모드)
  const receivedDiffRequests = [];
  const serverWithDiff = await startExplorerServer({
    store,
    diffProvider: async req => {
      receivedDiffRequests.push(req);
      return {
        schemaVersion: 'unfold-lens/diff/1',
        ...req,
      };
    },
  });
  t.after(async () => {
    await serverWithDiff.close();
  });

  const headCommit = '1'.repeat(40);
  const commitDiffRes = await fetch(
    `${serverWithDiff.url}/api/v1/diff?base=${commit}&head=${headCommit}`,
  );
  assert.equal(commitDiffRes.status, 200);
  const commitDiffBody = await commitDiffRes.json();
  assert.deepEqual(commitDiffBody, {
    schemaVersion: 'unfold-lens/diff/1',
    mode: 'commit',
    baseCommit: commit,
    headCommit,
  });

  const platformDiffRes = await fetch(
    `${serverWithDiff.url}/api/v1/diff?commit=${commit}&platforms=linux-amd64,darwin-arm64`,
  );
  assert.equal(platformDiffRes.status, 200);
  const platformDiffBody = await platformDiffRes.json();
  assert.deepEqual(platformDiffBody, {
    schemaVersion: 'unfold-lens/diff/1',
    mode: 'platform',
    commit,
    platforms: ['linux-amd64', 'darwin-arm64'],
  });
  assert.equal(receivedDiffRequests.length, 2);

  // 단일 플랫폼만 전달하면 400
  const badPlatformRes = await fetch(
    `${serverWithDiff.url}/api/v1/diff?commit=${commit}&platforms=linux-amd64`,
  );
  assert.equal(badPlatformRes.status, 400);
});

test('renderStaticHtml/Markdown: 대량 미연결 정적 code 레코드는 기본 생략(요약 안내)하고 includeUnreferencedEvidence=true로 전체 출력한다', () => {
  const commit = 'b'.repeat(40);
  const linkedCode = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/linked.ts', lines: [1, 10], symbol: 'linkedFn', roles: ['definition'] },
    limits: [],
  });
  const unreferencedCodes = [];
  for (let i = 0; i < 250; i++) {
    unreferencedCodes.push(
      makeRecord({
        kind: 'code',
        commit,
        at: { path: `src/mod_${i}.ts`, lines: [1, 5], symbol: `fn_${i}`, roles: ['definition'] },
        limits: [],
      }),
    );
  }
  const vm = buildViewModel({
    reviewInput: {
      commit,
      behaviors: [{ id: 'demo/linked', label: '연결 동작' }],
      evidence: [linkedCode, ...unreferencedCodes],
      verifications: [],
      links: [
        {
          id: 'demo/linked:impl',
          behaviorId: 'demo/linked',
          kind: 'implementation',
          targetId: linkedCode.id,
          confidence: 'confirmed',
          evidenceIds: [linkedCode.id],
          reason: '연결된 구현',
        },
      ],
      specificationSearches: [],
      implementationSearches: [],
    },
  });

  const compactHtml = renderStaticHtml(vm);
  assert.ok(compactHtml.includes(linkedCode.id));
  assert.ok(compactHtml.includes('250'));
  assert.ok(compactHtml.includes('--all-evidence'));
  assert.equal(compactHtml.includes(unreferencedCodes[0].id), false);

  const fullHtml = renderStaticHtml(vm, undefined, { includeUnreferencedEvidence: true });
  assert.ok(fullHtml.includes(linkedCode.id));
  assert.ok(fullHtml.includes(unreferencedCodes[0].id));
  assert.ok(fullHtml.length > compactHtml.length * 5);

  const compactMd = renderStaticMarkdown(vm);
  assert.ok(compactMd.includes(linkedCode.id));
  assert.ok(compactMd.includes('--all-evidence'));
  assert.equal(compactMd.includes(unreferencedCodes[0].id), false);

  const fullMd = renderStaticMarkdown(vm, undefined, { includeUnreferencedEvidence: true });
  assert.ok(fullMd.includes(unreferencedCodes[0].id));
});
