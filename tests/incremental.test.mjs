import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import {
  SchemaError,
  recordId,
  reviewBehaviors,
  validateRecord,
} from '@unfold-lens/core';
import { openLensStore } from '@unfold-lens/store';
import {
  DIFF_SCHEMA_VERSION,
  INCREMENTAL_PACKAGE,
  analyzeCommitStaleness,
  buildCarryoverCandidates,
  diffCommits,
  diffPlatforms,
  hunkOverlapsLineRange,
  parseUnifiedDiffHunks,
  remintStaticRecord,
} from '@unfold-lens/incremental';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function writeRepoFiles(dir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, ...relPath.split('/'));
    if (content === null) {
      rmSync(abs, { force: true });
      continue;
    }
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function createTempGitRepo(t, initialFiles) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-inc-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens Test');
  writeRepoFiles(dir, initialFiles);
  runGit(dir, 'add', '-A');
  runGit(dir, 'commit', '-m', 'initial commit');
  const commit = runGit(dir, 'rev-parse', 'HEAD');
  return { dir, commit };
}

function commitChanges(dir, files, message) {
  writeRepoFiles(dir, files);
  runGit(dir, 'add', '-A');
  runGit(dir, 'commit', '-m', message);
  return runGit(dir, 'rev-parse', 'HEAD');
}

function makeRecord(body) {
  return { id: recordId(body), ...body };
}

// 특정 커밋의 `.unfold-lens/<bucket>/<commit>/` 하위 모든 파일과 SHA-256 해시를 스냅샷한다 (`UL-INC-002` 검증용).
function snapshotCommitLensFiles(repoDir, commit) {
  const lensRoot = join(repoDir, '.unfold-lens');
  const buckets = ['records', 'reviews', 'runs', 'explanations'];
  const snapshot = {};

  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir).sort()) {
      const full = join(dir, entry);
      const info = statSync(full);
      if (info.isDirectory()) {
        walk(full);
      } else if (info.isFile()) {
        const rel = relative(lensRoot, full).replaceAll('\\', '/');
        const bytes = readFileSync(full);
        snapshot[rel] = createHash('sha256').update(bytes).digest('hex');
      }
    }
  };

  for (const bucket of buckets) {
    walk(join(lensRoot, bucket, commit));
  }
  return snapshot;
}

const DARWIN_ENV = {
  os: 'darwin',
  arch: 'arm64',
  runner: 'local',
  emulated: false,
  toolchains: { node: 'v24.0.0' },
};

const WINDOWS_ENV = {
  os: 'windows',
  arch: 'amd64',
  runner: 'import',
  emulated: false,
  toolchains: { node: 'v24.0.0' },
};

// ---------------------------------------------------------------------------
// 1. 미변경 파일 정적 code/doc -> reusable + copy-on-verify 승계 + baseCommit 불변
// ---------------------------------------------------------------------------

test('미변경 파일의 정적 code/doc 연결은 reusable로 분류되고 headCommit copy-on-verify 후보를 생성하며 baseCommit은 불변이다 (UL-INC-002, UL-INC-003)', async (t) => {
  assert.equal(INCREMENTAL_PACKAGE, '@unfold-lens/incremental');

  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/calc.ts': 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
    'src/calc.test.ts': 'import { add } from "./calc.js";\nconsole.assert(add(1, 2) === 3);\n',
    'docs/spec.md': [
      '# 계산기 명세',
      '| ID | 판본 | 수준 | 상태 | 요구사항 |',
      '| `UL-CALC-001` | 1 | `MUST` | 확정 | add(a, b)는 두 수의 합을 반환해야 한다. |',
      '',
    ].join('\n'),
    'README.md': '# Demo v1\n',
  });

  // README.md만 수정 -> src/calc.ts, src/calc.test.ts, docs/spec.md의 git blob 해시는 동일
  const c2 = commitChanges(dir, { 'README.md': '# Demo v2\n' }, 'update readme only');

  const store = openLensStore(dir);
  await store.init();

  const baseIndex = makeRecord({
    kind: 'index',
    commit: c1,
    limits: [],
    at: {
      tool: 'scip-typescript',
      version: '0.3.0',
      command: ['scip-typescript', 'index'],
      exitCode: 0,
      startedAt: '2026-12-20T00:00:00Z',
      directory: `index/${c1}/any/scip`,
      platform: 'any',
      environment: DARWIN_ENV,
    },
  });
  const baseCode = makeRecord({
    kind: 'code',
    commit: c1,
    from: baseIndex.id,
    limits: [],
    at: { path: 'src/calc.ts', lines: [1, 3], symbol: 'scip-typescript npm demo 1.0.0 src/`calc.ts`/add().', roles: ['definition'] },
  });
  const baseCheckCode = makeRecord({
    kind: 'code',
    commit: c1,
    limits: [],
    at: { path: 'src/calc.test.ts', lines: [1, 2], roles: ['test'] },
  });
  const baseDoc = makeRecord({
    kind: 'doc',
    commit: c1,
    limits: [],
    at: { path: 'docs/spec.md', lines: [3, 3], specId: 'UL-CALC-001', specRevision: 1 },
  });

  for (const rec of [baseIndex, baseCode, baseCheckCode, baseDoc]) {
    await store.putRecord(rec);
  }

  await store.applyAnnotations(c1, {
    behaviors: [
      {
        id: 'calc/add',
        label: '두 숫자를 더한다',
        origin: { kind: 'doc', recordId: baseDoc.id },
      },
    ],
    links: [
      {
        id: 'link-spec-add',
        behaviorId: 'calc/add',
        kind: 'specification',
        targetId: baseDoc.id,
        confidence: 'confirmed',
        evidenceIds: [baseDoc.id],
        reason: 'UL-CALC-001 조항에 덧셈 규칙이 명시됨',
      },
      {
        id: 'link-impl-add',
        behaviorId: 'calc/add',
        kind: 'implementation',
        targetId: baseCode.id,
        confidence: 'confirmed',
        evidenceIds: [baseCode.id],
        reason: 'add 함수가 덧셈을 구현함',
      },
      {
        behaviorId: 'calc/add',
        kind: 'check',
        targetId: baseCheckCode.id,
        confidence: 'confirmed',
        evidenceIds: [baseCheckCode.id],
        reason: 'add 단위 테스트 정의',
      },
    ],
  });

  const beforeBaseSnapshot = snapshotCommitLensFiles(dir, c1);
  assert.ok(Object.keys(beforeBaseSnapshot).length >= 6);

  const staleness = await analyzeCommitStaleness(store, c1, c2);

  // 정적 code/doc 레코드는 reusable, index 산출 레코드는 outdated(requiresReexecution: true)
  const byRecordId = new Map(staleness.records.map(r => [r.recordId, r]));
  assert.equal(byRecordId.get(baseCode.id)?.state, 'reusable');
  assert.equal(byRecordId.get(baseCode.id)?.requiresReexecution, false);
  assert.equal(byRecordId.get(baseCheckCode.id)?.state, 'reusable');
  assert.equal(byRecordId.get(baseDoc.id)?.state, 'reusable');
  assert.equal(byRecordId.get(baseIndex.id)?.state, 'outdated');
  assert.equal(byRecordId.get(baseIndex.id)?.requiresReexecution, true);

  // 정적 연결 3건 모두 reusable
  assert.equal(staleness.links.length, 3);
  for (const linkEntry of staleness.links) {
    assert.equal(linkEntry.state, 'reusable');
    assert.equal(linkEntry.requiresReexecution, false);
  }

  // copy-on-verify 승계 후보 검증: commit=c2, recordId 재계산, 이전 커밋 from 제거
  const { carryover } = staleness;
  assert.equal(carryover.records.length, 3);
  assert.equal(carryover.links.length, 3);
  assert.equal(carryover.excludedLinkIds.length, 0);
  assert.equal(carryover.missingBehaviors.length, 1);
  assert.equal(carryover.missingBehaviors[0].id, 'calc/add');

  for (const rec of carryover.records) {
    assert.ok(rec.kind === 'code' || rec.kind === 'doc');
    assert.equal(rec.commit, c2);
    assert.equal(rec.id, recordId(rec));
    assert.equal(rec.from, undefined);
    assert.notEqual(rec.id, baseCode.id);
    assert.notEqual(rec.id, baseCheckCode.id);
    assert.notEqual(rec.id, baseDoc.id);
    validateRecord(rec, { verifyId: true, strictIds: true });
  }

  // origin.recordId가 headCommit의 새 doc ID로 매핑됨
  assert.equal(carryover.missingBehaviors[0].origin?.recordId, carryover.idMap[baseDoc.id]);

  // custom link ID는 유지, defaultLinkId는 새 targetId 접두사로 갱신
  const carriedSpecLink = carryover.links.find(l => l.kind === 'specification');
  const carriedImplLink = carryover.links.find(l => l.kind === 'implementation');
  const carriedCheckLink = carryover.links.find(l => l.kind === 'check');
  assert.equal(carriedSpecLink?.id, 'link-spec-add');
  assert.equal(carriedSpecLink?.targetId, carryover.idMap[baseDoc.id]);
  assert.deepEqual(carriedSpecLink?.evidenceIds, [carryover.idMap[baseDoc.id]]);
  assert.equal(carriedImplLink?.id, 'link-impl-add');
  assert.equal(carriedImplLink?.targetId, carryover.idMap[baseCode.id]);
  assert.equal(carriedCheckLink?.targetId, carryover.idMap[baseCheckCode.id]);
  assert.ok(carriedCheckLink?.id.startsWith('calc/add:check:ev_'));

  // 분석 호출만으로 baseCommit 파일이 전혀 변경되지 않음 (UL-INC-002)
  assert.deepEqual(snapshotCommitLensFiles(dir, c1), beforeBaseSnapshot);

  // 승계 후보를 headCommit(c2)에 실제 적용했을 때 reviewBehaviors가 issue 0건으로 계산됨
  for (const rec of carryover.records) {
    await store.putRecord(rec);
  }
  await store.applyAnnotations(c2, {
    behaviors: carryover.missingBehaviors,
    links: carryover.links,
  });

  const c2Records = await store.loadCommitRecords(c2);
  const c2Reviews = await store.loadReviews(c2);
  const c2ReviewOut = reviewBehaviors({
    commit: c2,
    behaviors: c2Reviews.behaviors,
    evidence: c2Records.evidence,
    verifications: c2Records.verifications,
    links: c2Reviews.links,
    specificationSearches: c2Reviews.specificationSearches,
    implementationSearches: c2Reviews.implementationSearches,
  });
  assert.equal(c2ReviewOut.issues.length, 0);
  assert.equal(c2ReviewOut.behaviors[0].specification, 'linked');
  assert.equal(c2ReviewOut.behaviors[0].implementation, 'linked');
  assert.equal(c2ReviewOut.behaviors[0].checks[0].state, 'unknown');

  // 승계 적용 후 재분석 시 정적 레코드·연결은 모두 current로 분류됨
  const afterStaleness = await analyzeCommitStaleness(store, c1, c2);
  assert.equal(afterStaleness.links.every(l => l.state === 'current'), true);
  assert.equal(afterStaleness.carryover.records.length, 0);
  assert.equal(afterStaleness.carryover.links.length, 0);

  // c2에 적용한 뒤에도 c1(baseCommit)의 파일은 바이트 단위로 완전히 불변 (UL-INC-002)
  assert.deepEqual(snapshotCommitLensFiles(dir, c1), beforeBaseSnapshot);
});

// ---------------------------------------------------------------------------
// 2. 수정된 파일 줄 범위 겹침 / 줄 밀림 / 심볼 변경 / specRevision 상향 -> outdated
// ---------------------------------------------------------------------------

test('수정된 파일의 겹치는 줄 범위·줄 이동·심볼 변경·specRevision 상향은 outdated로, 무관 구간 수정은 reusable로 판별한다 (UL-INC-001, UL-INC-003)', async (t) => {
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/service.ts': [
      'export function alpha() {',
      '  return 1;',
      '}',
      '',
      'export function beta() {',
      '  return 2;',
      '}',
      '',
      'export function gamma() {',
      '  return 3;',
      '}',
      '',
    ].join('\n'),
    'src/shifted.ts': [
      '// header',
      'export function stableBody() {',
      '  return 42;',
      '}',
      '',
    ].join('\n'),
    'docs/spec.md': [
      '# 서비스 명세',
      '| ID | 판본 | 수준 | 상태 | 요구사항 |',
      '| `UL-SVC-001` | 1 | `MUST` | 확정 | alpha는 1을 반환한다. |',
      '| `UL-SVC-002` | 1 | `MUST` | 확정 | beta는 2를 반환한다. |',
      '',
    ].join('\n'),
  });

  const c2 = commitChanges(
    dir,
    {
      'src/service.ts': [
        'export function alpha() {',
        '  return 1;',
        '}',
        '',
        'export function beta() {',
        '  return 20;',
        '}',
        '',
        'export function gammaRenamed() {',
        '  return 3;',
        '}',
        '',
      ].join('\n'),
      'src/shifted.ts': [
        '// inserted line 1',
        '// inserted line 2',
        '// header',
        'export function stableBody() {',
        '  return 42;',
        '}',
        '',
      ].join('\n'),
      'docs/spec.md': [
        '# 서비스 명세',
        '| ID | 판본 | 수준 | 상태 | 요구사항 |',
        '| `UL-SVC-001` | 1 | `MUST` | 확정 | alpha는 1을 반환한다. |',
        '| `UL-SVC-002` | 2 | `MUST` | 확정 | beta는 20을 반환한다. |',
        '',
      ].join('\n'),
    },
    'modify beta, rename gamma, shift lines, bump UL-SVC-002 revision',
  );

  const store = openLensStore(dir);
  await store.init();

  const alphaCode = makeRecord({
    kind: 'code',
    commit: c1,
    limits: [],
    at: { path: 'src/service.ts', lines: [1, 3], symbol: 'alpha' },
  });
  const betaCode = makeRecord({
    kind: 'code',
    commit: c1,
    limits: [],
    at: { path: 'src/service.ts', lines: [5, 7], symbol: 'beta' },
  });
  const gammaCode = makeRecord({
    kind: 'code',
    commit: c1,
    limits: [],
    at: { path: 'src/service.ts', symbol: 'gamma' },
  });
  const shiftedCode = makeRecord({
    kind: 'code',
    commit: c1,
    limits: [],
    at: { path: 'src/shifted.ts', lines: [2, 4], symbol: 'stableBody' },
  });
  const specAlpha = makeRecord({
    kind: 'doc',
    commit: c1,
    limits: [],
    at: { path: 'docs/spec.md', lines: [3, 3], specId: 'UL-SVC-001', specRevision: 1 },
  });
  const specBeta = makeRecord({
    kind: 'doc',
    commit: c1,
    limits: [],
    at: { path: 'docs/spec.md', lines: [4, 4], specId: 'UL-SVC-002', specRevision: 1 },
  });

  for (const rec of [alphaCode, betaCode, gammaCode, shiftedCode, specAlpha, specBeta]) {
    await store.putRecord(rec);
  }

  // c2에 수정된 beta 구간을 새 code 레코드로만 색인해 둔 상태(아직 링크 재검토 전)도 함께 검증:
  // 본문이 바뀌었으므로 baseLink가 거짓 reusable이 되면 안 된다.
  const c2BetaCode = makeRecord({
    kind: 'code',
    commit: c2,
    limits: [],
    at: { path: 'src/service.ts', lines: [5, 7], symbol: 'beta' },
  });
  await store.putRecord(c2BetaCode);

  await store.applyAnnotations(c1, {
    behaviors: [
      { id: 'svc/alpha', label: 'alpha 동작' },
      { id: 'svc/beta', label: 'beta 동작' },
      { id: 'svc/gamma', label: 'gamma 동작' },
      { id: 'svc/shifted', label: 'shifted 동작' },
    ],
    links: [
      { id: 'l-alpha-code', behaviorId: 'svc/alpha', kind: 'implementation', targetId: alphaCode.id, confidence: 'confirmed', evidenceIds: [alphaCode.id], reason: 'alpha 구현' },
      { id: 'l-beta-code', behaviorId: 'svc/beta', kind: 'implementation', targetId: betaCode.id, confidence: 'confirmed', evidenceIds: [betaCode.id], reason: 'beta 구현' },
      { id: 'l-gamma-code', behaviorId: 'svc/gamma', kind: 'implementation', targetId: gammaCode.id, confidence: 'confirmed', evidenceIds: [gammaCode.id], reason: 'gamma 구현' },
      { id: 'l-shifted-code', behaviorId: 'svc/shifted', kind: 'implementation', targetId: shiftedCode.id, confidence: 'confirmed', evidenceIds: [shiftedCode.id], reason: 'shifted 구현' },
      { id: 'l-alpha-spec', behaviorId: 'svc/alpha', kind: 'specification', targetId: specAlpha.id, confidence: 'confirmed', evidenceIds: [specAlpha.id], reason: 'alpha 명세' },
      { id: 'l-beta-spec', behaviorId: 'svc/beta', kind: 'specification', targetId: specBeta.id, confidence: 'confirmed', evidenceIds: [specBeta.id], reason: 'beta 명세' },
    ],
  });

  const result = await analyzeCommitStaleness(store, c1, c2);
  const linkById = new Map(result.links.map(l => [l.linkId, l]));
  const recById = new Map(result.records.map(r => [r.recordId, r]));

  // 무관 구간만 수정된 alpha와 UL-SVC-001 -> reusable
  assert.equal(linkById.get('l-alpha-code')?.state, 'reusable');
  assert.equal(linkById.get('l-alpha-spec')?.state, 'reusable');

  // 줄 범위 겹침(beta), 심볼 변경(gamma), 위쪽 줄 삽입 이동(shifted), specRevision 상향(UL-SVC-002) -> outdated
  assert.equal(linkById.get('l-beta-code')?.state, 'outdated');
  assert.equal(linkById.get('l-gamma-code')?.state, 'outdated');
  assert.equal(linkById.get('l-shifted-code')?.state, 'outdated');
  assert.equal(linkById.get('l-beta-spec')?.state, 'outdated');
  assert.equal(recById.get(specBeta.id)?.baseSpecRevision, 1);
  assert.equal(recById.get(specBeta.id)?.headSpecRevision, 2);
  assert.match(recById.get(specBeta.id)?.reason ?? '', /specRevision|판본/);

  // carryover에는 오직 reusable인 alpha code/doc 2건만 포함됨
  assert.deepEqual(
    result.carryover.links.map(l => l.id).sort(),
    ['l-alpha-code', 'l-alpha-spec'],
  );
  assert.deepEqual(
    result.carryover.excludedLinkIds.sort(),
    ['l-beta-code', 'l-beta-spec', 'l-gamma-code', 'l-shifted-code'],
  );
});

// ---------------------------------------------------------------------------
// 3. 삭제된 파일 / 삭제된 specId / 줄 범위 초과 -> orphaned
// ---------------------------------------------------------------------------

test('삭제된 파일, 삭제된 specId, 줄 범위 초과는 orphaned로 판별하고 승계에서 제외한다 (UL-INC-001, UL-INC-003)', async (t) => {
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/deleted.ts': 'export const gone = true;\n',
    'src/shortened.ts': Array.from({ length: 10 }, (_, i) => `export const v${i + 1} = ${i + 1};`).join('\n') + '\n',
    'docs/deleted.md': '# Deleted Spec\nRule A\n',
    'docs/spec.md': [
      '# 명세',
      '| `UL-KEEP-001` | 1 | `MUST` | 확정 | 유지되는 조항 |',
      '| `UL-DROP-002` | 1 | `MUST` | 확정 | 삭제될 조항 |',
      '',
    ].join('\n'),
  });

  const c2 = commitChanges(
    dir,
    {
      'src/deleted.ts': null,
      'src/shortened.ts': 'export const v1 = 1;\nexport const v2 = 2;\n',
      'docs/deleted.md': null,
      'docs/spec.md': [
        '# 명세',
        '| `UL-KEEP-001` | 1 | `MUST` | 확정 | 유지되는 조항 |',
        '',
      ].join('\n'),
    },
    'delete files, shorten file, remove UL-DROP-002',
  );

  const store = openLensStore(dir);
  await store.init();

  const deletedCode = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/deleted.ts', lines: [1, 1] } });
  const oobCode = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/shortened.ts', lines: [6, 9] } });
  const deletedDoc = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/deleted.md', lines: [1, 2] } });
  const droppedSpecDoc = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', specId: 'UL-DROP-002', specRevision: 1 } });
  const keptSpecDoc = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [2, 2], specId: 'UL-KEEP-001', specRevision: 1 } });

  for (const rec of [deletedCode, oobCode, deletedDoc, droppedSpecDoc, keptSpecDoc]) {
    await store.putRecord(rec);
  }

  await store.applyAnnotations(c1, {
    behaviors: [
      { id: 'b-del-code', label: '삭제 코드' },
      { id: 'b-oob-code', label: '줄 초과 코드' },
      { id: 'b-del-doc', label: '삭제 문서' },
      { id: 'b-drop-spec', label: '삭제 조항' },
      { id: 'b-keep-spec', label: '유지 조항' },
    ],
    links: [
      { id: 'l-del-code', behaviorId: 'b-del-code', kind: 'implementation', targetId: deletedCode.id, confidence: 'confirmed', evidenceIds: [deletedCode.id], reason: '삭제 코드' },
      { id: 'l-oob-code', behaviorId: 'b-oob-code', kind: 'implementation', targetId: oobCode.id, confidence: 'confirmed', evidenceIds: [oobCode.id], reason: '줄 초과' },
      { id: 'l-del-doc', behaviorId: 'b-del-doc', kind: 'specification', targetId: deletedDoc.id, confidence: 'confirmed', evidenceIds: [deletedDoc.id], reason: '삭제 문서' },
      { id: 'l-drop-spec', behaviorId: 'b-drop-spec', kind: 'specification', targetId: droppedSpecDoc.id, confidence: 'confirmed', evidenceIds: [droppedSpecDoc.id], reason: '삭제 조항' },
      { id: 'l-keep-spec', behaviorId: 'b-keep-spec', kind: 'specification', targetId: keptSpecDoc.id, confidence: 'confirmed', evidenceIds: [keptSpecDoc.id], reason: '유지 조항' },
    ],
  });

  const result = await analyzeCommitStaleness(store, c1, c2);
  const linkById = new Map(result.links.map(l => [l.linkId, l]));

  assert.equal(linkById.get('l-del-code')?.state, 'orphaned');
  assert.equal(linkById.get('l-oob-code')?.state, 'orphaned');
  assert.equal(linkById.get('l-del-doc')?.state, 'orphaned');
  assert.equal(linkById.get('l-drop-spec')?.state, 'orphaned');
  assert.equal(linkById.get('l-keep-spec')?.state, 'reusable');

  assert.deepEqual(result.carryover.links.map(l => l.id), ['l-keep-spec']);
});

// ---------------------------------------------------------------------------
// 4. CRITICAL SAFETY LINE (UL-INC-005): 미변경 파일의 observation / verdict / run / build / proof 비승계
// ---------------------------------------------------------------------------

test('CRITICAL (UL-INC-005): 파일이 전혀 바뀌지 않았더라도 observation, run, build, verdict, proof는 절대 reusable이나 confirmed로 자동 승계되지 않는다', async (t) => {
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/app.ts': 'export function greet() { return "hi"; }\n',
    'docs/spec.md': '| `UL-GREET-001` | 1 | `MUST` | 확정 | greet는 hi를 반환한다. |\n',
    'proofs/Greet.lean': 'theorem greet_ok : True := trivial\n',
    'NOTES.md': 'v1\n',
  });

  // 무관한 NOTES.md만 수정 -> src/app.ts, docs/spec.md, proofs/Greet.lean 모두 100% 미변경
  const c2 = commitChanges(dir, { 'NOTES.md': 'v2\n' }, 'touch unrelated notes only');

  const store = openLensStore(dir);
  await store.init();

  const codeRec = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/app.ts', lines: [1, 1] } });
  const docRec = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [1, 1], specId: 'UL-GREET-001', specRevision: 1 } });
  const buildRec = makeRecord({
    kind: 'build',
    commit: c1,
    limits: [],
    at: {
      tool: 'tsc',
      version: '7.1.2',
      command: ['tsc', '-b'],
      exitCode: 0,
      startedAt: '2026-12-20T01:00:00Z',
      directory: `build/${c1}/darwin-arm64/default`,
      platform: 'darwin-arm64',
      configuration: 'default',
      environment: DARWIN_ENV,
    },
  });
  const runRec = makeRecord({
    kind: 'run',
    commit: c1,
    from: buildRec.id,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test.mjs'],
      exitCode: 0,
      startedAt: '2026-12-20T01:01:00Z',
      directory: `runs/${c1}/greet/20261220T010100Z/node`,
      scenario: 'greet',
      env: { NODE_ENV: 'test' },
      environment: DARWIN_ENV,
    },
  });
  const obsRec = makeRecord({
    kind: 'observation',
    commit: c1,
    from: runRec.id,
    limits: [],
    at: { file: 'process/stdout', lines: [1, 1], coveredPath: 'src/app.ts', coveredLines: [1] },
  });
  const proofRec = makeRecord({
    kind: 'proof',
    commit: c1,
    limits: [],
    at: { theorem: 'greet_ok', axioms: [], complete: true, path: 'proofs/Greet.lean', lines: [1, 1] },
  });
  const verdictRec = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'default-input',
    evidenceIds: [obsRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });

  for (const rec of [codeRec, docRec, buildRec, runRec, obsRec, proofRec, verdictRec]) {
    await store.putRecord(rec);
  }

  await store.applyAnnotations(c1, {
    behaviors: [{ id: 'app/greet', label: '인사 문자열 반환' }],
    links: [
      { id: 'l-spec', behaviorId: 'app/greet', kind: 'specification', targetId: docRec.id, confidence: 'confirmed', evidenceIds: [docRec.id], reason: '명세' },
      { id: 'l-impl-static', behaviorId: 'app/greet', kind: 'implementation', targetId: codeRec.id, confidence: 'confirmed', evidenceIds: [codeRec.id], reason: '정적 구현' },
      { id: 'l-impl-exec-backed', behaviorId: 'app/greet', kind: 'implementation', targetId: codeRec.id, confidence: 'confirmed', evidenceIds: [obsRec.id], reason: '실행 관찰로 확인한 구현' },
      { id: 'l-obs', behaviorId: 'app/greet', kind: 'observation', targetId: obsRec.id, confidence: 'confirmed', evidenceIds: [obsRec.id], reason: '실행 관찰' },
      { id: 'l-run', behaviorId: 'app/greet', kind: 'observation', targetId: runRec.id, confidence: 'confirmed', evidenceIds: [runRec.id], reason: '실행 기록' },
      { id: 'l-verdict', behaviorId: 'app/greet', kind: 'verification', targetId: verdictRec.id, confidence: 'confirmed', evidenceIds: [obsRec.id], reason: '명세 부합 판정' },
      { id: 'l-proof', behaviorId: 'app/greet', kind: 'verification', targetId: proofRec.id, confidence: 'confirmed', evidenceIds: [proofRec.id], reason: '형식 증명' },
    ],
  });

  const staleness = await analyzeCommitStaleness(store, c1, c2);
  const recById = new Map(staleness.records.map(r => [r.recordId, r]));
  const linkById = new Map(staleness.links.map(l => [l.linkId, l]));

  // 정적 code/doc만 reusable
  assert.equal(recById.get(codeRec.id)?.state, 'reusable');
  assert.equal(recById.get(docRec.id)?.state, 'reusable');

  // 모든 실행/검증/산출 레코드는 reusable 금지 + requiresReexecution: true
  for (const nonStaticId of [buildRec.id, runRec.id, obsRec.id, proofRec.id, verdictRec.id]) {
    const entry = recById.get(nonStaticId);
    assert.ok(entry, `missing record staleness for ${nonStaticId}`);
    assert.notEqual(entry.state, 'reusable');
    assert.equal(entry.state, 'outdated');
    assert.equal(entry.requiresReexecution, true);
    assert.match(entry.reason, /UL-INC-005/);
  }

  // observation / run / verdict / proof 연결과 실행 근거에 의존하는 연결 모두 reusable 금지
  for (const blockedLinkId of ['l-obs', 'l-run', 'l-verdict', 'l-proof', 'l-impl-exec-backed']) {
    const entry = linkById.get(blockedLinkId);
    assert.ok(entry);
    assert.notEqual(entry.state, 'reusable');
    assert.equal(entry.state, 'outdated');
    assert.equal(entry.requiresReexecution, true);
    assert.ok(staleness.carryover.excludedLinkIds.includes(blockedLinkId));
  }

  // carryover에는 오직 code, doc 레코드와 순수 정적 연결 2개만 허용
  assert.deepEqual(
    staleness.carryover.records.map(r => r.kind).sort(),
    ['code', 'doc'],
  );
  assert.deepEqual(
    staleness.carryover.links.map(l => l.id).sort(),
    ['l-impl-static', 'l-spec'],
  );

  // 방어선 이중 검증: buildCarryoverCandidates에 강제로 reusable 상태를 넘겨도 observation/verdict는 절대 승계하지 않음
  const forcedCarryover = buildCarryoverCandidates({
    baseCommit: c1,
    headCommit: c2,
    baseRecords: [obsRec, verdictRec],
    baseLinks: [
      { id: 'l-obs', behaviorId: 'app/greet', kind: 'observation', targetId: obsRec.id, confidence: 'confirmed', evidenceIds: [obsRec.id], reason: 'r' },
      { id: 'l-verdict', behaviorId: 'app/greet', kind: 'verification', targetId: verdictRec.id, confidence: 'confirmed', evidenceIds: [obsRec.id], reason: 'r' },
    ],
    recordStaleness: [
      { recordId: obsRec.id, kind: 'observation', state: 'reusable', reason: 'forced', requiresReexecution: false },
      { recordId: verdictRec.id, kind: 'verdict', state: 'reusable', reason: 'forced', requiresReexecution: false },
    ],
    linkStaleness: [
      { linkId: 'l-obs', behaviorId: 'app/greet', kind: 'observation', targetId: obsRec.id, targetKind: 'observation', state: 'reusable', reason: 'forced', requiresReexecution: false },
      { linkId: 'l-verdict', behaviorId: 'app/greet', kind: 'verification', targetId: verdictRec.id, targetKind: 'verdict', state: 'reusable', reason: 'forced', requiresReexecution: false },
    ],
  });
  assert.equal(forcedCarryover.records.length, 0);
  assert.equal(forcedCarryover.links.length, 0);
  assert.deepEqual(forcedCarryover.excludedLinkIds.sort(), ['l-obs', 'l-verdict']);

  // remintStaticRecord도 비정적 레코드를 거부함
  assert.throws(() => remintStaticRecord(obsRec, c2), SchemaError);
  assert.throws(() => remintStaticRecord(verdictRec, c2), SchemaError);

  // c2에서 실제로 재실행·재검증하여 새 observation/verdict를 연결하면 그때 비로소 current가 된다
  const c2Doc = remintStaticRecord(docRec, c2);
  const c2Run = makeRecord({
    kind: 'run',
    commit: c2,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test.mjs'],
      exitCode: 0,
      startedAt: '2026-12-20T05:00:00Z',
      directory: `runs/${c2}/greet/20261220T050000Z/node`,
      scenario: 'greet',
      env: { NODE_ENV: 'test' },
      environment: DARWIN_ENV,
    },
  });
  const c2Obs = makeRecord({
    kind: 'observation',
    commit: c2,
    from: c2Run.id,
    limits: [],
    at: { file: 'process/stdout', lines: [1, 1], coveredPath: 'src/app.ts', coveredLines: [1] },
  });
  const c2Verdict = makeRecord({
    kind: 'verdict',
    commit: c2,
    limits: [],
    criterion: { kind: 'specification', specificationId: c2Doc.id },
    condition: 'default-input',
    evidenceIds: [c2Obs.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  for (const r of [c2Doc, c2Run, c2Obs, c2Verdict]) {
    await store.putRecord(r);
  }
  await store.applyAnnotations(c2, {
    behaviors: [{ id: 'app/greet', label: '인사 문자열 반환' }],
    links: [
      { id: 'c2-l-obs', behaviorId: 'app/greet', kind: 'observation', targetId: c2Obs.id, confidence: 'confirmed', evidenceIds: [c2Obs.id], reason: 'c2 재실행 관찰' },
      { id: 'c2-l-verdict', behaviorId: 'app/greet', kind: 'verification', targetId: c2Verdict.id, confidence: 'confirmed', evidenceIds: [c2Obs.id], reason: 'c2 재검증 판정' },
    ],
  });

  const afterRerun = await analyzeCommitStaleness(store, c1, c2);
  const afterLinkById = new Map(afterRerun.links.map(l => [l.linkId, l]));
  assert.equal(afterLinkById.get('l-obs')?.state, 'current');
  assert.equal(afterLinkById.get('l-obs')?.requiresReexecution, false);
  assert.equal(afterLinkById.get('l-verdict')?.state, 'current');
  assert.equal(afterLinkById.get('l-verdict')?.requiresReexecution, false);
  // 재실행되지 않은 proof 연결은 여전히 outdated(requiresReexecution: true)
  assert.equal(afterLinkById.get('l-proof')?.state, 'outdated');
  assert.equal(afterLinkById.get('l-proof')?.requiresReexecution, true);
});

// ---------------------------------------------------------------------------
// 5. diffCommits: added/removed, statusTransitions, conformanceRegressions (pass->fail, pass->none), linkStaleness, missing reviews
// ---------------------------------------------------------------------------

test('diffCommits는 addedBehaviors, removedBehaviors, statusTransitions, conformanceRegressions(pass->fail, pass->none), linkStaleness 및 미등록 커밋을 정확히 계산한다 (UL-FEAT-007, UL-INC-004)', async (t) => {
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/a.ts': 'export const a = 1;\n',
    'src/b.ts': 'export const b = 2;\n',
    'src/c.ts': 'export const c = 3;\n',
    'docs/spec.md': [
      '| `UL-A-001` | 1 | `MUST` | 확정 | A 규칙 |',
      '| `UL-B-001` | 1 | `MUST` | 확정 | B 규칙 |',
      '',
    ].join('\n'),
  });

  const c2 = commitChanges(
    dir,
    {
      'src/a.ts': 'export const a = 999;\n',
      'src/c.ts': null,
    },
    'change a.ts and remove c.ts',
  );
  const c3 = commitChanges(dir, { 'README.md': 'empty review commit\n' }, 'commit without reviews');

  const store = openLensStore(dir);
  await store.init();

  // --- c1 레코드 및 검토 ---
  const c1DocA = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [1, 1], specId: 'UL-A-001', specRevision: 1 } });
  const c1DocB = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [2, 2], specId: 'UL-B-001', specRevision: 1 } });
  const c1CodeA = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/a.ts', lines: [1, 1] } });
  const c1CodeB = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/b.ts', lines: [1, 1] } });
  const c1CodeC = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/c.ts', lines: [1, 1] } });
  const c1Run = makeRecord({
    kind: 'run',
    commit: c1,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test'],
      exitCode: 0,
      startedAt: '2026-12-20T02:00:00Z',
      directory: `runs/${c1}/s1/20261220T020000Z/node`,
      scenario: 's1',
      env: {},
      environment: DARWIN_ENV,
    },
  });
  const c1Obs = makeRecord({ kind: 'observation', commit: c1, from: c1Run.id, limits: [], at: { file: 'process/stdout', lines: [1, 1] } });
  const c1VerdictA = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: c1DocA.id },
    condition: 'default',
    evidenceIds: [c1Obs.id],
    definitionId: c1CodeA.id,
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const c1VerdictB = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: c1DocB.id },
    condition: 'linux-ci',
    evidenceIds: [c1Obs.id],
    definitionId: c1CodeB.id,
    platform: 'linux-amd64',
    outcome: 'pass',
  });

  for (const r of [c1DocA, c1DocB, c1CodeA, c1CodeB, c1CodeC, c1Run, c1Obs, c1VerdictA, c1VerdictB]) {
    await store.putRecord(r);
  }
  await store.applyAnnotations(c1, {
    behaviors: [
      { id: 'b-regress-fail', label: 'A 동작' },
      { id: 'b-regress-none', label: 'B 동작' },
      { id: 'b-removed', label: '삭제된 C 동작' },
    ],
    links: [
      { id: 'l-a-spec', behaviorId: 'b-regress-fail', kind: 'specification', targetId: c1DocA.id, confidence: 'confirmed', evidenceIds: [c1DocA.id], reason: 'A 명세' },
      { id: 'l-a-impl', behaviorId: 'b-regress-fail', kind: 'implementation', targetId: c1CodeA.id, confidence: 'confirmed', evidenceIds: [c1CodeA.id], reason: 'A 구현' },
      { id: 'l-a-check', behaviorId: 'b-regress-fail', kind: 'check', targetId: c1CodeA.id, confidence: 'confirmed', evidenceIds: [c1CodeA.id], reason: 'A 검증 정의' },
      { id: 'l-a-verdict', behaviorId: 'b-regress-fail', kind: 'verification', targetId: c1VerdictA.id, confidence: 'confirmed', evidenceIds: [c1Obs.id], reason: 'A 통과 판정' },
      { id: 'l-b-spec', behaviorId: 'b-regress-none', kind: 'specification', targetId: c1DocB.id, confidence: 'confirmed', evidenceIds: [c1DocB.id], reason: 'B 명세' },
      { id: 'l-b-impl', behaviorId: 'b-regress-none', kind: 'implementation', targetId: c1CodeB.id, confidence: 'confirmed', evidenceIds: [c1CodeB.id], reason: 'B 구현' },
      { id: 'l-b-check', behaviorId: 'b-regress-none', kind: 'check', targetId: c1CodeB.id, confidence: 'confirmed', evidenceIds: [c1CodeB.id], reason: 'B 검증 정의' },
      { id: 'l-b-verdict', behaviorId: 'b-regress-none', kind: 'verification', targetId: c1VerdictB.id, confidence: 'confirmed', evidenceIds: [c1Obs.id], reason: 'B 통과 판정' },
      { id: 'l-c-impl', behaviorId: 'b-removed', kind: 'implementation', targetId: c1CodeC.id, confidence: 'confirmed', evidenceIds: [c1CodeC.id], reason: 'C 구현' },
    ],
  });

  // --- c2 레코드 및 검토 ---
  const c2DocA = makeRecord({ kind: 'doc', commit: c2, limits: [], at: { path: 'docs/spec.md', lines: [1, 1], specId: 'UL-A-001', specRevision: 1 } });
  const c2DocB = makeRecord({ kind: 'doc', commit: c2, limits: [], at: { path: 'docs/spec.md', lines: [2, 2], specId: 'UL-B-001', specRevision: 1 } });
  const c2CodeA = makeRecord({ kind: 'code', commit: c2, limits: [], at: { path: 'src/a.ts', lines: [1, 1] } });
  const c2CodeB = makeRecord({ kind: 'code', commit: c2, limits: [], at: { path: 'src/b.ts', lines: [1, 1] } });
  const c2Run = makeRecord({
    kind: 'run',
    commit: c2,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test'],
      exitCode: 1,
      startedAt: '2026-12-20T03:00:00Z',
      directory: `runs/${c2}/s1/20261220T030000Z/node`,
      scenario: 's1',
      env: {},
      environment: DARWIN_ENV,
    },
  });
  const c2Obs = makeRecord({ kind: 'observation', commit: c2, from: c2Run.id, limits: [], at: { file: 'process/stdout', lines: [1, 1] } });
  // b-regress-fail: darwin-arm64에서 pass -> fail로 회귀
  const c2VerdictAFail = makeRecord({
    kind: 'verdict',
    commit: c2,
    limits: [],
    criterion: { kind: 'specification', specificationId: c2DocA.id },
    condition: 'default',
    evidenceIds: [c2Obs.id],
    definitionId: c2CodeA.id,
    platform: 'darwin-arm64',
    outcome: 'fail',
  });

  for (const r of [c2DocA, c2DocB, c2CodeA, c2CodeB, c2Run, c2Obs, c2VerdictAFail]) {
    await store.putRecord(r);
  }
  await store.applyAnnotations(c2, {
    behaviors: [
      { id: 'b-regress-fail', label: 'A 동작' },
      { id: 'b-regress-none', label: 'B 동작' },
      { id: 'b-added', label: '신규 D 동작' },
    ],
    links: [
      { id: 'l-a-spec', behaviorId: 'b-regress-fail', kind: 'specification', targetId: c2DocA.id, confidence: 'confirmed', evidenceIds: [c2DocA.id], reason: 'A 명세' },
      { id: 'l-a-impl', behaviorId: 'b-regress-fail', kind: 'implementation', targetId: c2CodeA.id, confidence: 'confirmed', evidenceIds: [c2CodeA.id], reason: 'A 구현' },
      { id: 'l-a-check', behaviorId: 'b-regress-fail', kind: 'check', targetId: c2CodeA.id, confidence: 'confirmed', evidenceIds: [c2CodeA.id], reason: 'A 검증 정의' },
      { id: 'l-a-verdict', behaviorId: 'b-regress-fail', kind: 'verification', targetId: c2VerdictAFail.id, confidence: 'confirmed', evidenceIds: [c2Obs.id], reason: 'A 실패 판정' },
      // b-regress-none: 구현 연결은 inferred(unconfirmed), check는 미실행(unknown), verdict 없음(none)
      { id: 'l-b-spec', behaviorId: 'b-regress-none', kind: 'specification', targetId: c2DocB.id, confidence: 'confirmed', evidenceIds: [c2DocB.id], reason: 'B 명세' },
      { id: 'l-b-impl-inferred', behaviorId: 'b-regress-none', kind: 'implementation', targetId: c2CodeB.id, confidence: 'inferred', evidenceIds: [c2CodeB.id], reason: 'B 추론 구현' },
      { id: 'l-b-check', behaviorId: 'b-regress-none', kind: 'check', targetId: c2CodeB.id, confidence: 'confirmed', evidenceIds: [c2CodeB.id], reason: 'B 검증 정의' },
    ],
  });

  const diff = await diffCommits(store, c1, c2);

  assert.equal(diff.schemaVersion, DIFF_SCHEMA_VERSION);
  assert.equal(diff.mode, 'commit');
  assert.equal(diff.baseCommit, c1);
  assert.equal(diff.headCommit, c2);
  assert.deepEqual(diff.addedBehaviors, ['b-added']);
  assert.deepEqual(diff.removedBehaviors, ['b-removed']);

  // statusTransitions 검증 (4축)
  assert.ok(
    diff.statusTransitions.some(
      t => t.behaviorId === 'b-regress-fail' && t.axis === 'conformance' && t.before === 'pass' && t.after === 'fail',
    ),
  );
  assert.ok(
    diff.statusTransitions.some(
      t => t.behaviorId === 'b-regress-none' && t.axis === 'implementation' && t.before === 'linked' && t.after === 'unconfirmed',
    ),
  );
  assert.ok(
    diff.statusTransitions.some(
      t => t.behaviorId === 'b-regress-none' && t.axis === 'check' && t.before === 'executed' && t.after === 'unknown',
    ),
  );
  assert.ok(
    diff.statusTransitions.some(
      t => t.behaviorId === 'b-regress-none' && t.axis === 'conformance' && t.before === 'pass' && t.after === 'none',
    ),
  );

  // conformanceRegressions: pass -> fail 과 pass -> none 모두 감지 및 platform 보존
  assert.equal(diff.conformanceRegressions.length, 2);
  const regFail = diff.conformanceRegressions.find(r => r.behaviorId === 'b-regress-fail');
  assert.deepEqual(regFail, {
    behaviorId: 'b-regress-fail',
    specificationId: c2DocA.id,
    condition: 'default',
    platform: 'darwin-arm64',
    before: 'pass',
    after: 'fail',
  });
  const regNone = diff.conformanceRegressions.find(r => r.behaviorId === 'b-regress-none');
  assert.deepEqual(regNone, {
    behaviorId: 'b-regress-none',
    specificationId: c2DocB.id,
    condition: 'linux-ci',
    platform: 'linux-amd64',
    before: 'pass',
    after: 'none',
  });

  // linkStaleness: current는 제외되고, c.ts 삭제는 orphaned, b verdict 미재실행은 outdated
  const staleById = new Map(diff.linkStaleness.map(s => [s.linkId, s]));
  assert.equal(staleById.has('l-a-spec'), false);
  assert.equal(staleById.has('l-a-verdict'), false);
  assert.equal(staleById.get('l-c-impl')?.state, 'orphaned');
  assert.equal(staleById.get('l-b-verdict')?.state, 'outdated');

  // 리뷰가 전혀 없는 커밋(c3)과의 diff도 오류 없이 처리됨
  const diffToMissing = await diffCommits(store, c1, c3);
  assert.equal(diffToMissing.schemaVersion, 'unfold-lens/diff/1');
  assert.deepEqual(diffToMissing.addedBehaviors, []);
  assert.deepEqual(diffToMissing.removedBehaviors, ['b-regress-fail', 'b-regress-none', 'b-removed']);
  assert.equal(diffToMissing.conformanceRegressions.length, 2);
  assert.ok(diffToMissing.conformanceRegressions.every(r => r.before === 'pass' && r.after === 'none'));

  const diffFromMissing = await diffCommits(store, c3, c1);
  assert.deepEqual(diffFromMissing.addedBehaviors, ['b-regress-fail', 'b-regress-none', 'b-removed']);
  assert.deepEqual(diffFromMissing.removedBehaviors, []);
  assert.equal(diffFromMissing.linkStaleness.length, 0);
});

// ---------------------------------------------------------------------------
// 6. diffPlatforms: 플랫폼 일치 vs 분기(darwin-arm64 pass, windows-amd64 fail) + conformanceConflicts + 자동 탐색
// ---------------------------------------------------------------------------

test('diffPlatforms는 플랫폼 간 동일 결과(divergent: false)와 상이 결과(divergent: true, divergentBehaviorIds) 및 conformanceConflicts를 판별한다 (UL-FEAT-007, UL-INC-004)', async (t) => {
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'docs/spec.md': [
      '| `UL-PLAT-001` | 1 | `MUST` | 확정 | 경로 정규화 |',
      '| `UL-PLAT-002` | 1 | `MUST` | 확정 | 긴 경로 처리 |',
      '| `UL-PLAT-003` | 1 | `MUST` | 확정 | 비결정적 타이밍 |',
      '',
    ].join('\n'),
  });

  const store = openLensStore(dir);
  await store.init();

  const doc1 = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [1, 1], specId: 'UL-PLAT-001', specRevision: 1 } });
  const doc2 = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [2, 2], specId: 'UL-PLAT-002', specRevision: 1 } });
  const doc3 = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { path: 'docs/spec.md', lines: [3, 3], specId: 'UL-PLAT-003', specRevision: 1 } });

  const runDarwin = makeRecord({
    kind: 'run',
    commit: c1,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test'],
      exitCode: 0,
      startedAt: '2026-12-20T04:00:00Z',
      directory: `runs/${c1}/plat/20261220T040000Z/node`,
      scenario: 'plat',
      env: {},
      environment: DARWIN_ENV,
    },
  });
  const runWindows = makeRecord({
    kind: 'run',
    commit: c1,
    limits: [],
    at: {
      tool: 'node',
      version: '24.0.0',
      command: ['node', 'test'],
      exitCode: 1,
      startedAt: '2026-12-20T04:05:00Z',
      directory: `runs/${c1}/plat/20261220T040500Z/node`,
      scenario: 'plat',
      env: {},
      environment: WINDOWS_ENV,
    },
  });
  const obsDarwin = makeRecord({ kind: 'observation', commit: c1, from: runDarwin.id, limits: [], at: { file: 'process/stdout', lines: [1, 1] } });
  const obsWindows = makeRecord({ kind: 'observation', commit: c1, from: runWindows.id, limits: [], at: { file: 'process/stdout', lines: [1, 1] } });

  // b-same: 양 플랫폼 pass -> divergent: false
  const vSameDarwin = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc1.id },
    condition: 'posix-slash',
    evidenceIds: [obsDarwin.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const vSameWindows = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc1.id },
    condition: 'posix-slash',
    evidenceIds: [obsWindows.id],
    platform: 'windows-amd64',
    outcome: 'pass',
  });

  // b-diverge: darwin-arm64 pass, windows-amd64 fail -> divergent: true
  const vDivDarwin = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc2.id },
    condition: 'long-path-260',
    evidenceIds: [obsDarwin.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const vDivWindows = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc2.id },
    condition: 'long-path-260',
    evidenceIds: [obsWindows.id],
    platform: 'windows-amd64',
    outcome: 'fail',
  });

  // b-diverge-test: test criterion 판정 분기 -> divergent: true
  const vTestDarwin = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'test', label: 'cli-exit-code' },
    condition: 'default',
    evidenceIds: [obsDarwin.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const vTestWindows = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'test', label: 'cli-exit-code' },
    condition: 'default',
    evidenceIds: [obsWindows.id],
    platform: 'windows-amd64',
    outcome: 'fail',
  });

  // b-conflict: darwin-arm64 내부에서 동일 조건에 pass + fail 공존 -> conformanceConflicts로 divergent: true
  const vFlakyPass = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc3.id },
    condition: 'race-window',
    evidenceIds: [obsDarwin.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const vFlakyFail = makeRecord({
    kind: 'verdict',
    commit: c1,
    limits: [],
    criterion: { kind: 'specification', specificationId: doc3.id },
    condition: 'race-window',
    evidenceIds: [obsDarwin.id],
    platform: 'darwin-arm64',
    outcome: 'fail',
  });

  for (const r of [
    doc1, doc2, doc3, runDarwin, runWindows, obsDarwin, obsWindows,
    vSameDarwin, vSameWindows, vDivDarwin, vDivWindows, vTestDarwin, vTestWindows, vFlakyPass, vFlakyFail,
  ]) {
    await store.putRecord(r);
  }

  await store.applyAnnotations(c1, {
    behaviors: [
      { id: 'b-same', label: '일치 동작' },
      { id: 'b-diverge', label: '명세 부합 분기 동작' },
      { id: 'b-diverge-test', label: '테스트 판정 분기 동작' },
      { id: 'b-conflict', label: '단일 플랫폼 모순 판정 동작' },
    ],
    links: [
      { id: 'l-s1', behaviorId: 'b-same', kind: 'specification', targetId: doc1.id, confidence: 'confirmed', evidenceIds: [doc1.id], reason: 's1' },
      { id: 'l-v1d', behaviorId: 'b-same', kind: 'verification', targetId: vSameDarwin.id, confidence: 'confirmed', evidenceIds: [obsDarwin.id], reason: 'v1d' },
      { id: 'l-v1w', behaviorId: 'b-same', kind: 'verification', targetId: vSameWindows.id, confidence: 'confirmed', evidenceIds: [obsWindows.id], reason: 'v1w' },

      { id: 'l-s2', behaviorId: 'b-diverge', kind: 'specification', targetId: doc2.id, confidence: 'confirmed', evidenceIds: [doc2.id], reason: 's2' },
      { id: 'l-v2d', behaviorId: 'b-diverge', kind: 'verification', targetId: vDivDarwin.id, confidence: 'confirmed', evidenceIds: [obsDarwin.id], reason: 'v2d' },
      { id: 'l-v2w', behaviorId: 'b-diverge', kind: 'verification', targetId: vDivWindows.id, confidence: 'confirmed', evidenceIds: [obsWindows.id], reason: 'v2w' },

      { id: 'l-v3d', behaviorId: 'b-diverge-test', kind: 'verification', targetId: vTestDarwin.id, confidence: 'confirmed', evidenceIds: [obsDarwin.id], reason: 'v3d' },
      { id: 'l-v3w', behaviorId: 'b-diverge-test', kind: 'verification', targetId: vTestWindows.id, confidence: 'confirmed', evidenceIds: [obsWindows.id], reason: 'v3w' },

      { id: 'l-s4', behaviorId: 'b-conflict', kind: 'specification', targetId: doc3.id, confidence: 'confirmed', evidenceIds: [doc3.id], reason: 's4' },
      { id: 'l-v4p', behaviorId: 'b-conflict', kind: 'verification', targetId: vFlakyPass.id, confidence: 'confirmed', evidenceIds: [obsDarwin.id], reason: 'v4p' },
      { id: 'l-v4f', behaviorId: 'b-conflict', kind: 'verification', targetId: vFlakyFail.id, confidence: 'confirmed', evidenceIds: [obsDarwin.id], reason: 'v4f' },
    ],
  });

  // 1. 명시적 플랫폼 목록 지정
  const explicit = await diffPlatforms(store, c1, ['darwin-arm64', 'windows-amd64']);
  assert.equal(explicit.schemaVersion, DIFF_SCHEMA_VERSION);
  assert.equal(explicit.mode, 'platform');
  assert.equal(explicit.commit, c1);
  assert.deepEqual(explicit.platforms, ['darwin-arm64', 'windows-amd64']);
  assert.deepEqual(explicit.divergentBehaviorIds, ['b-diverge', 'b-diverge-test', 'b-conflict']);

  const byId = new Map(explicit.behaviors.map(b => [b.behaviorId, b]));
  assert.equal(byId.get('b-same')?.divergent, false);
  assert.equal(byId.get('b-same')?.byPlatform['darwin-arm64'].conformance[0].outcome, 'pass');
  assert.equal(byId.get('b-same')?.byPlatform['windows-amd64'].conformance[0].outcome, 'pass');

  assert.equal(byId.get('b-diverge')?.divergent, true);
  assert.equal(byId.get('b-diverge')?.byPlatform['darwin-arm64'].conformance[0].outcome, 'pass');
  assert.equal(byId.get('b-diverge')?.byPlatform['windows-amd64'].conformance[0].outcome, 'fail');

  assert.equal(byId.get('b-diverge-test')?.divergent, true);
  assert.equal(byId.get('b-diverge-test')?.byPlatform['darwin-arm64'].verdicts[0].criterionKind, 'test');
  assert.equal(byId.get('b-diverge-test')?.byPlatform['windows-amd64'].verdicts[0].outcome, 'fail');

  assert.equal(byId.get('b-conflict')?.divergent, true);

  // 2. 플랫폼 생략 시 커밋에서 자동 탐색
  const autoDiscovered = await diffPlatforms(store, c1);
  assert.deepEqual(autoDiscovered.platforms, ['darwin-arm64', 'windows-amd64']);
  assert.deepEqual(autoDiscovered.divergentBehaviorIds, ['b-diverge', 'b-diverge-test', 'b-conflict']);

  // 3. 잘못된 빈 플랫폼 문자열은 SchemaError
  await assert.rejects(() => diffPlatforms(store, c1, ['']), SchemaError);
});

// ---------------------------------------------------------------------------
// 7. 보조 단위 테스트: unified diff 헝크 파싱, 파일 이름 변경(R), 외부 문서(ExternalDocAt)
// ---------------------------------------------------------------------------

test('parseUnifiedDiffHunks, 파일 이름 변경(R), 외부 문서(ExternalDocAt) 노후화 판별이 정확하다', async (t) => {
  const sampleDiff = [
    'diff --git a/src/x.ts b/src/x.ts',
    '--- a/src/x.ts',
    '+++ b/src/x.ts',
    '@@ -0,0 +1,2 @@',
    '+// top',
    '+// top 2',
    '@@ -5 +7 @@',
    '-old',
    '+new',
    '@@ -10,3 +12,0 @@',
    '-a',
    '-b',
    '-c',
  ].join('\n');

  const hunks = parseUnifiedDiffHunks(sampleDiff);
  assert.deepEqual(hunks, [
    { oldStart: 0, oldCount: 0, newStart: 1, newCount: 2 },
    { oldStart: 5, oldCount: 1, newStart: 7, newCount: 1 },
    { oldStart: 10, oldCount: 3, newStart: 12, newCount: 0 },
  ]);
  assert.equal(hunkOverlapsLineRange(hunks[1], [4, 5]), true);
  assert.equal(hunkOverlapsLineRange(hunks[1], [6, 9]), false);
  assert.equal(hunkOverlapsLineRange(hunks[2], [12, 15]), true);
  assert.equal(hunkOverlapsLineRange(hunks[2], [13, 15]), false);

  // git mv 이름 변경(R) 및 외부 문서(ExternalDocAt) 검증
  const { dir, commit: c1 } = createTempGitRepo(t, {
    'src/old-name.ts': 'export function movedFn() {\n  return "same content for git rename detection";\n}\n',
  });
  runGit(dir, 'mv', 'src/old-name.ts', 'src/new-name.ts');
  runGit(dir, 'commit', '-m', 'rename file');
  const c2 = runGit(dir, 'rev-parse', 'HEAD');

  const store = openLensStore(dir);
  await store.init();

  const movedCode = makeRecord({ kind: 'code', commit: c1, limits: [], at: { path: 'src/old-name.ts', lines: [1, 3] } });
  const extDocSame = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { url: 'https://example.com/rfc', version: '1.0', section: '4.1', specId: 'EXT-1', specRevision: 1 } });
  const extDocBumpedBase = makeRecord({ kind: 'doc', commit: c1, limits: [], at: { url: 'https://example.com/rfc', version: '1.0', section: '4.2', specId: 'EXT-2', specRevision: 1 } });
  const extDocBumpedHead = makeRecord({ kind: 'doc', commit: c2, limits: [], at: { url: 'https://example.com/rfc', version: '2.0', section: '4.2', specId: 'EXT-2', specRevision: 2 } });

  for (const r of [movedCode, extDocSame, extDocBumpedBase, extDocBumpedHead]) {
    await store.putRecord(r);
  }

  const res = await analyzeCommitStaleness(store, c1, c2);
  const recById = new Map(res.records.map(r => [r.recordId, r]));

  assert.equal(recById.get(movedCode.id)?.state, 'outdated');
  assert.equal(recById.get(movedCode.id)?.headPath, 'src/new-name.ts');
  assert.equal(recById.get(extDocSame.id)?.state, 'reusable');
  assert.equal(recById.get(extDocBumpedBase.id)?.state, 'outdated');
  assert.equal(recById.get(extDocBumpedBase.id)?.headSpecRevision, 2);

  // git rev(HEAD~1, HEAD) 해석 및 동일 커밋 diff 검증
  const byRev = await diffCommits(store, 'HEAD~1', 'HEAD');
  assert.equal(byRev.baseCommit, c1);
  assert.equal(byRev.headCommit, c2);

  const sameCommitDiff = await diffCommits(store, c1, c1);
  assert.equal(sameCommitDiff.addedBehaviors.length, 0);
  assert.equal(sameCommitDiff.removedBehaviors.length, 0);
  assert.equal(sameCommitDiff.statusTransitions.length, 0);
  assert.equal(sameCommitDiff.conformanceRegressions.length, 0);
  assert.equal(sameCommitDiff.linkStaleness.length, 0);
});
