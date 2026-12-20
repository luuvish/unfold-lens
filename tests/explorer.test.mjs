import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCHEMA_VERSIONS,
  recordId,
  reviewBehaviors,
} from '@unfold-lens/core';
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
} from '@unfold-lens/explorer';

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

  assert.equal(EXPLORER_PACKAGE, '@unfold-lens/explorer');
  assert.equal(vm.schemaVersion, VIEW_MODEL_SCHEMA_VERSION);
  assert.deepEqual(vm.statusCounts.conformance, { pass: 0, fail: 0, conflict: 1, none: 1 });
  assert.deepEqual(vm.sharedCodeIds, [sharedHelper.id]);
  assert.equal(vm.entries.byFeature.length, 1);
  assert.equal(vm.entries.byFeature[0].id, 'users');
  assert.deepEqual(vm.entries.byFeature[0].behaviorIds, ['users/show', 'users/delete']);
  assert.equal(vm.entries.bySpecification[0].hasConflict, true);
  assert.ok(vm.entries.byQuestionOrOutcome.some(g => g.id === 'conformance-conflict'));

  // 같은 합성 자료로 양방향 앵커, 접힘, 잘림과 바이너리 요약도 대조한다.
  const snippets = {
    [docRec.id]: 'A'.repeat(5000),
    [showImpl.id]: { recordId: showImpl.id, encoding: 'binary', byteLength: 4096, sha256: 'e'.repeat(64) },
  };
  const html = renderStaticHtml(vm, snippets, { maxSnippetChars: 200 });
  const md = renderStaticMarkdown(vm, snippets, { maxSnippetChars: 200 });
  assert.ok(!/<script\s+[^>]*src=/i.test(html));
  assert.ok(!/<link\s+[^>]*rel=["']stylesheet["']/i.test(html));
  assert.ok(html.includes('<details class="shared-code" data-shared-code="true">'));
  assert.ok(md.includes('공통 구현 코드 및 공유 연결'));
  for (const anchor of [behaviorAnchorId('users/show'), specAnchorId(docRec.id), evidenceAnchorId(sharedHelper.id)]) {
    assert.ok(html.includes(`id="${anchor}"`));
    assert.ok(html.includes(`href="#${anchor}"`));
    assert.ok(md.includes(`<a id="${anchor}"></a>`));
    assert.ok(md.includes(`(#${anchor})`));
  }
  assert.ok(!html.includes('A'.repeat(500)));
  assert.ok(!md.includes('A'.repeat(500)));
  assert.ok(html.includes('일부 구간만 인용됨'));
  assert.ok(html.includes('byteLength=<code>4096</code>'));
  assert.ok(md.includes('4096'));
});

test('리포트의 비밀 패턴을 경고한다 (UL-SAFE-002)', () => {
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
