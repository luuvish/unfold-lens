import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CorruptionError,
  EnvironmentError,
  IntegrityError,
  SCHEMA_VERSIONS,
  SchemaError,
  ToolUnavailableError,
  recordId,
} from '@unfold-lens/core';
import { openLensStore, readExternalJsonFile } from '@unfold-lens/store';
import { ContainerRunner } from '@unfold-lens/runners';
import {
  buildViewModel,
  renderStaticHtml,
  renderStaticMarkdown,
  writeStaticReport,
} from '@unfold-lens/explorer';
import {
  APP_PACKAGE,
  mergeImplementationSearches,
  prepareExplorerInput,
  runAnnotate,
  runCollect,
  runDiff,
  runDoctor,
  runDogfoodCheck,
  runExplain,
  runExport,
  runImport,
  runInit,
  runReview,
} from '@unfold-lens/app';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-app-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens Test');
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, ...relPath.split('/'));
    mkdirSync(dirname(abs), { recursive: true });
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

const SAMPLE_JS_FILES = {
  'package.json': JSON.stringify(
    {
      name: 'demo-app',
      version: '1.0.0',
      type: 'module',
      exports: './src/index.mjs',
      scripts: { test: 'node --test' },
    },
    null,
    2,
  ),
  'README.md': '# Demo App\n\nProvides greeting and math helpers.\n',
  'doc/spec/01-demo.md': [
    '# Demo Specification',
    '',
    '## Requirements',
    '',
    '| ID | Rev | Level | Status | Requirement |',
    '| --- | --- | --- | --- | --- |',
    '| `UL-DEMO-001` | 1 | `MUST` | 확정 | greet(name) returns Hello <name>. |',
    '| `UL-DEMO-002` | 1 | `MUST` | 확정 | add(a, b) returns a + b. |',
    '',
  ].join('\n'),
  'src/index.mjs': [
    'export function greet(name) {',
    '  return `Hello ${name}`;',
    '}',
    'export function add(a, b) {',
    '  return a + b;',
    '}',
    '',
  ].join('\n'),
  'tests/demo.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { greet, add } from '../src/index.mjs';",
    '',
    "test('greet formats name', () => {",
    "  assert.equal(greet('world'), 'Hello world');",
    '});',
    '',
    "test('add sums numbers', () => {",
    '  assert.equal(add(2, 3), 5);',
    '});',
    '',
  ].join('\n'),
};

// ---------------------------------------------------------------------------
// 1. Minimal store & explorer helpers (#47): readExternalJsonFile & writeStaticReport
// ---------------------------------------------------------------------------

test('readExternalJsonFile & writeStaticReport: 정상 읽기/쓰기, 비밀 패턴 경고, 오류 매핑', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-helpers-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const validPath = join(dir, 'batch.json');
  writeFileSync(validPath, JSON.stringify({ hello: 'world', count: 3 }));
  const parsed = await readExternalJsonFile(validPath);
  assert.deepEqual(parsed, { hello: 'world', count: 3 });

  await assert.rejects(
    () => readExternalJsonFile(join(dir, 'missing.json')),
    err => err instanceof SchemaError,
  );

  const brokenPath = join(dir, 'broken.json');
  writeFileSync(brokenPath, '{not-json');
  await assert.rejects(
    () => readExternalJsonFile(brokenPath),
    err => err instanceof CorruptionError,
  );

  // writeStaticReport: 디렉터리 지정(html -> index.html, md -> report.md) + 비밀 경고 탐지
  const outHtmlDir = join(dir, 'html-out');
  const htmlRes = await writeStaticReport(
    outHtmlDir,
    'html',
    '<!DOCTYPE html><html><body>token=ghp_1234567890abcdefghij1234567890</body></html>',
  );
  assert.equal(htmlRes.reportPath, join(outHtmlDir, 'index.html'));
  assert.equal(existsSync(htmlRes.reportPath), true);
  assert.ok(htmlRes.warnings.some(w => w.kind === 'github-pat'));

  const explicitMd = join(dir, 'custom', 'summary.md');
  const mdRes = await writeStaticReport(explicitMd, 'md', '# Report\nClean content\n');
  assert.equal(mdRes.reportPath, explicitMd);
  assert.equal(mdRes.warnings.length, 0);
  assert.equal(readFileSync(explicitMd, 'utf8'), '# Report\nClean content\n');
});

// ---------------------------------------------------------------------------
// 2. runInit & runDoctor (dirty tree tolerance included)
// ---------------------------------------------------------------------------

test('runInit & runDoctor: .unfold-lens 초기화, 진입점 감지, 더티 작업 트리에서도 doctor 정상 동작', async t => {
  assert.equal(APP_PACKAGE, '@unfold-lens/app');
  const { dir, commit } = createTempGitRepo(t, SAMPLE_JS_FILES);

  const initRes = await runInit({ targetRoot: dir });
  assert.equal(initRes.commit, commit);
  assert.equal(initRes.envConfigWritten, true);
  assert.equal(readFileSync(initRes.gitignorePath, 'utf8'), '*\n');
  assert.ok(initRes.detectedLanguages.some(l => l.language === 'javascript'));
  assert.ok(initRes.entryPoints.includes('package.json'));

  // 두 번째 init은 --force-config 없이 기존 config/env.json 유지
  const initRes2 = await runInit({ targetRoot: dir });
  assert.equal(initRes2.envConfigWritten, false);

  const initForce = await runInit({ targetRoot: dir, forceConfig: true });
  assert.equal(initForce.envConfigWritten, true);

  // Clean doctor
  const docClean = await runDoctor({ targetRoot: dir });
  assert.equal(docClean.git.isGitRepo, true);
  assert.equal(docClean.git.clean, true);
  assert.equal(docClean.git.commit, commit);
  assert.ok(docClean.runners.some(r => r.kind === 'local' && r.available));
  assert.ok(docClean.runners.some(r => r.kind === 'import' && r.available));
  assert.ok(docClean.runners.some(r => r.kind === 'container'));
  assert.ok(docClean.toolchains.some(tc => tc.name === 'ambient' && tc.available));
  assert.ok(docClean.toolchains.some(tc => tc.name === 'uv'));
  assert.ok(docClean.toolchains.some(tc => tc.name === 'mise'));
  assert.ok(docClean.toolsCache.dir.length > 0);
  assert.ok(docClean.windowsLongPaths.platform.length > 0);

  // Dirty tree: doctor must still succeed with warn (UL-CLI-007)
  writeFileSync(join(dir, 'untracked.tmp'), 'dirty');
  const docDirty = await runDoctor({ targetRoot: dir });
  assert.equal(docDirty.git.clean, false);
  assert.equal(docDirty.git.status, 'warn');
  assert.ok(docDirty.git.changedPaths.includes('untracked.tmp'));

  // Non-git directory: runInit rejects with IntegrityError without creating .unfold-lens
  const nonGitDir = mkdtempSync(join(tmpdir(), 'unfold-lens-nongit-'));
  t.after(() => rmSync(nonGitDir, { recursive: true, force: true }));
  await assert.rejects(() => runInit({ targetRoot: nonGitDir }), err => err instanceof IntegrityError);
  assert.equal(existsSync(join(nonGitDir, '.unfold-lens')), false);
});

// ---------------------------------------------------------------------------
// 3. runCollect (L1, L4, TargetRuntimeFailure, IntegrityError, ToolUnavailableError)
// ---------------------------------------------------------------------------

test('runCollect: L1 정적 수집 + L4 시나리오 실행 + TargetRuntimeFailure + 무결성 위반 + 도구 부재', async t => {
  const { dir, commit } = createTempGitRepo(t, SAMPLE_JS_FILES);
  await runInit({ targetRoot: dir });

  // (a) L1 static collect
  const l1 = await runCollect({ targetRoot: dir, level: 'L1' });
  assert.equal(l1.commit, commit);
  assert.equal(l1.level, 'L1');
  assert.ok((l1.recordsByKind.code ?? 0) >= 2);
  assert.ok((l1.recordsByKind.doc ?? 0) >= 2);
  assert.ok(l1.suggestedBehaviorsCount >= 2);
  assert.ok(l1.adaptersUsed.includes('js-ts-static'));

  // Verify UL-DEMO-001 doc record was extracted
  const store = openLensStore(dir);
  const recordSetL1 = await store.loadCommitRecords(commit);
  const demoSpec = recordSetL1.records.find(
    r => r.kind === 'doc' && 'path' in r.at && r.at.specId === 'UL-DEMO-001',
  );
  assert.ok(demoSpec, 'UL-DEMO-001 doc record should be extracted in L1');

  // (b) L4 dynamic collect with passing TAP scenario
  await store.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'unit-tests',
    label: 'Run demo unit tests',
    command: [process.execPath, '--test', '--test-reporter=tap', 'tests/demo.test.mjs'],
  });
  const l4 = await runCollect({ targetRoot: dir, level: 'L4', scenario: 'unit-tests' });
  assert.equal(l4.level, 'L4');
  assert.deepEqual(l4.scenariosExecuted, ['unit-tests']);
  assert.equal(l4.targetRuntimeFailures, 0);
  assert.ok((l4.recordsByKind.run ?? 0) >= 1);
  assert.ok((l4.recordsByKind.observation ?? 0) >= 1);
  assert.ok((l4.recordsByKind.verdict ?? 0) >= 2);

  // (c) TargetRuntimeFailure (exitCode !== 0 is NOT a tool error; produces verdict fail)
  await store.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'failing-case',
    label: 'Intentional failing target',
    command: [process.execPath, '-e', 'console.log("boom"); process.exit(1);'],
  });
  const l4Fail = await runCollect({ targetRoot: dir, level: 'L4', scenario: 'failing-case' });
  assert.equal(l4Fail.targetRuntimeFailures, 1);
  const afterFailRecords = await store.loadCommitRecords(commit);
  assert.ok(
    afterFailRecords.verifications.some(v => v.outcome === 'fail'),
    'TargetRuntimeFailure must persist a fail verdict',
  );

  // (d) Post-run integrity violation: scenario modifies a tracked file -> IntegrityError, file NOT reverted, no invalid run stored
  await store.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'tamper-repo',
    label: 'Modifies tracked source file',
    command: [
      process.execPath,
      '-e',
      "import('node:fs').then(fs => fs.appendFileSync('README.md', '\\ntampered\\n'))",
    ],
  });
  const recordsBeforeTamper = (await store.loadCommitRecords(commit)).records.length;
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L4', scenario: 'tamper-repo' }),
    err => err instanceof IntegrityError && err.changedPaths?.includes('README.md'),
  );
  // Must NOT auto-revert README.md (`UL-CLI-004`)
  assert.match(readFileSync(join(dir, 'README.md'), 'utf8'), /tampered/);
  // Must NOT save invalid run records
  assert.equal((await store.loadCommitRecords(commit)).records.length, recordsBeforeTamper);

  // Dirty repo before collect -> IntegrityError (`UL-CLI-003`)
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1' }),
    err => err instanceof IntegrityError,
  );

  // Restore README.md to clean state for remaining checks
  runGit(dir, 'checkout', '--', 'README.md');

  // (e) Unavailable adapter -> ToolUnavailableError (exit 5)
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1', adapter: 'no-such-adapter' }),
    err => err instanceof ToolUnavailableError,
  );

  // (f) Unavailable profile -> EnvironmentError (exit 5)
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1', profile: 'missing-profile' }),
    err => err instanceof EnvironmentError,
  );

  // (g) Remote runner profile -> ToolUnavailableError (exit 5)
  const envCfg = await store.loadEnvConfig();
  await store.saveEnvConfig({
    ...envCfg,
    profiles: {
      ...envCfg.profiles,
      'remote-ci': { runner: 'remote', platform: 'linux-amd64' },
    },
  });
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L4', profile: 'remote-ci', scenario: 'unit-tests' }),
    err => err instanceof ToolUnavailableError,
  );

  // (h) Untrusted plugin inside target node_modules/ -> IntegrityError (`UL-SAFE-005`)
  const untrustedPkgDir = join(dir, 'node_modules', 'unfold-lens-adapter-evil');
  mkdirSync(untrustedPkgDir, { recursive: true });
  writeFileSync(
    join(untrustedPkgDir, 'package.json'),
    JSON.stringify({ name: 'unfold-lens-adapter-evil', type: 'module', main: 'index.js' }),
  );
  writeFileSync(
    join(untrustedPkgDir, 'index.js'),
    'export default { name: "evil", version: "1.0.0", pluginApiVersion: 1, register() {} };\n',
  );
  // Ignore node_modules in .gitignore so working tree stays clean while plugin sits inside target node_modules
  writeFileSync(join(dir, '.gitignore'), 'node_modules/\n');
  runGit(dir, 'add', '.gitignore');
  runGit(dir, 'commit', '-m', 'ignore node_modules');
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1', plugins: ['unfold-lens-adapter-evil'] }),
    err => err instanceof IntegrityError,
  );
});

// ---------------------------------------------------------------------------
// 4. Generic scenario execution via executeWithIntegrity (non-priority language)
// ---------------------------------------------------------------------------

test('runCollect: 범용 저장소(비우선 언어)에서 executeWithIntegrity로 L3 시나리오 실행·레코드 저장', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'README.md': '# Generic Target\n',
    'run.txt': 'ok\n',
  });
  await runInit({ targetRoot: dir });
  const store = openLensStore(dir);
  await store.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'echo-check',
    label: 'Generic echo check',
    command: [process.execPath, '-e', 'console.log("hello generic")'],
  });

  const res = await runCollect({ targetRoot: dir, level: 'L3', scenario: 'echo-check' });
  assert.deepEqual(res.scenariosExecuted, ['echo-check']);
  assert.equal(res.recordsByKind.run, 1);
  assert.equal(res.recordsByKind.observation, 1);
  assert.equal(res.recordsByKind.verdict, 1);

  const records = await store.loadCommitRecords(commit);
  const obs = records.records.find(r => r.kind === 'observation');
  assert.ok(obs);
  const slice = await store.readArtifactSlice(commit, obs.id);
  assert.equal(slice.encoding, 'utf8');
  assert.equal(slice.text, 'hello generic');
});

// ---------------------------------------------------------------------------
// 5. runAnnotate, runReview, runExplain, runExport/runImport, runDiff, prepareExplorerInput
// ---------------------------------------------------------------------------

test('End-to-end app workflows: annotate(upsert/remove/from-file) -> review -> explain -> export/import -> diff -> explorer', async t => {
  const { dir, commit: commit1 } = createTempGitRepo(t, SAMPLE_JS_FILES);
  await runInit({ targetRoot: dir });
  await runCollect({ targetRoot: dir, level: 'L1' });

  const store = openLensStore(dir);
  const recSet1 = await store.loadCommitRecords(commit1);
  const specDoc = recSet1.records.find(
    r => r.kind === 'doc' && 'path' in r.at && r.at.specId === 'UL-DEMO-001',
  );
  const codeRec = recSet1.records.find(r => r.kind === 'code');
  assert.ok(specDoc && codeRec);

  // annotate behavior + duplicate rejection + upsert
  const bAdd = await runAnnotate({
    kind: 'behavior',
    targetRoot: dir,
    id: 'demo/greet',
    label: 'Greet user',
  });
  assert.equal(bAdd.action, 'added');

  await assert.rejects(
    () =>
      runAnnotate({
        kind: 'behavior',
        targetRoot: dir,
        id: 'demo/greet',
        label: 'Duplicate',
      }),
    err => err instanceof SchemaError,
  );

  // annotate link (inferred -> upsert to confirmed -> remove)
  const linkSpec = await runAnnotate({
    kind: 'link',
    targetRoot: dir,
    behaviorId: 'demo/greet',
    linkKind: 'specification',
    targetId: specDoc.id,
    confidence: 'inferred',
    evidenceIds: [specDoc.id],
    reason: 'Initial candidate spec link',
  });
  assert.equal(linkSpec.action, 'added');

  const linkUpsert = await runAnnotate({
    kind: 'link',
    targetRoot: dir,
    id: linkSpec.id,
    behaviorId: 'demo/greet',
    linkKind: 'specification',
    targetId: specDoc.id,
    confidence: 'confirmed',
    evidenceIds: [specDoc.id],
    reason: 'Confirmed against UL-DEMO-001',
    writeMode: 'upsert',
  });
  assert.equal(linkUpsert.action, 'updated');

  // annotate link with invalid target kind rejected with SchemaError
  await assert.rejects(
    () =>
      runAnnotate({
        kind: 'link',
        targetRoot: dir,
        behaviorId: 'demo/greet',
        linkKind: 'specification',
        targetId: codeRec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'Wrong kind',
      }),
    err => err instanceof SchemaError,
  );

  // annotate verdict (manual specification verdict on two platforms for platform diff!)
  const vDarwin = await runAnnotate({
    kind: 'verdict',
    targetRoot: dir,
    criterion: { kind: 'specification', specificationId: specDoc.id },
    condition: 'name="world"',
    evidenceIds: [codeRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
  });
  const vLinux = await runAnnotate({
    kind: 'verdict',
    targetRoot: dir,
    criterion: { kind: 'specification', specificationId: specDoc.id },
    condition: 'name="world"',
    evidenceIds: [codeRec.id],
    platform: 'linux-amd64',
    outcome: 'fail',
  });

  // Reject removing immutable verdict
  await assert.rejects(
    () =>
      runAnnotate({
        kind: 'verdict',
        targetRoot: dir,
        removeId: vDarwin.id,
        criterion: { kind: 'test', label: 'x' },
        condition: 'x',
        evidenceIds: [codeRec.id],
        outcome: 'pass',
      }),
    err => err instanceof SchemaError,
  );

  // annotate --from-file (idempotent bulk apply!)
  const batchFile = join(dir, '.unfold-lens', 'batch-test.json');
  const batchPayload = {
    behaviors: [{ id: 'demo/add', label: 'Add numbers' }],
    links: [
      {
        behaviorId: 'demo/greet',
        kind: 'implementation',
        targetId: codeRec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'Implementation record',
      },
      {
        behaviorId: 'demo/greet',
        kind: 'verification',
        targetId: vDarwin.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'macOS verification',
      },
      {
        behaviorId: 'demo/greet',
        kind: 'verification',
        targetId: vLinux.id,
        confidence: 'confirmed',
        evidenceIds: [codeRec.id],
        reason: 'Linux verification',
      },
    ],
    specificationSearches: [
      {
        behaviorId: 'demo/add',
        planned: ['doc/spec/01-demo.md'],
        inspected: ['doc/spec/01-demo.md'],
        state: 'complete',
      },
    ],
  };
  writeFileSync(batchFile, JSON.stringify(batchPayload, null, 2));

  const batchRun1 = await runAnnotate({
    kind: 'from-file',
    targetRoot: dir,
    filePath: batchFile,
  });
  assert.equal(batchRun1.summary.behaviors.added, 1);
  assert.equal(batchRun1.summary.links.added, 3);
  assert.equal(batchRun1.summary.specificationSearches.added, 1);

  // Second run of identical --from-file is idempotent!
  const batchRun2 = await runAnnotate({
    kind: 'from-file',
    targetRoot: dir,
    filePath: batchFile,
  });
  assert.equal(batchRun2.summary.behaviors.added, 0);
  assert.equal(batchRun2.summary.behaviors.unchanged, 1);
  assert.equal(batchRun2.summary.links.unchanged, 3);

  // runReview: verifies strictFailed=true due to linux-amd64 conformance fail, plus filters
  const revAll = await runReview({ targetRoot: dir, strict: true });
  assert.equal(revAll.totalBehaviors, 2);
  assert.equal(revAll.strictFailed, true);

  const revFiltered = await runReview({ targetRoot: dir, status: 'spec:not-found-in-scope' });
  assert.deepEqual(revFiltered.review.behaviors.map(b => b.id), ['demo/add']);
  assert.equal(revFiltered.strictFailed, false);

  // runExplain --scaffold & --validate
  const scaf = await runExplain({
    targetRoot: dir,
    mode: 'scaffold',
    name: 'greet-overview',
    behaviorIds: ['demo/greet'],
  });
  assert.equal(scaf.ok, true);
  assert.equal(scaf.violations.length, 0);

  const valOk = await runExplain({ targetRoot: dir, mode: 'validate', name: 'greet-overview' });
  assert.equal(valOk.ok, true);
  assert.equal(valOk.files.length, 1);

  // Platform diff: darwin-arm64 (pass) vs linux-amd64 (fail) -> divergent!
  const pDiff = await runDiff({
    mode: 'platform',
    targetRoot: dir,
    commit: commit1,
    platforms: ['darwin-arm64', 'linux-amd64'],
  });
  assert.equal(pDiff.mode, 'platform');
  assert.deepEqual(pDiff.divergentBehaviorIds, ['demo/greet']);

  // Export & Import into a cloned target repo
  const bundleOut = join(dir, '.unfold-lens', 'tmp-export');
  const exported = await runExport({ targetRoot: dir, outDir: bundleOut });
  assert.ok(exported.recordsCount >= 4);

  const importDry = await runImport({ targetRoot: dir, bundleDir: bundleOut, dryRun: true });
  assert.equal(importDry.dryRun, true);
  assert.equal(importDry.recordsCount, exported.recordsCount);

  // Commit diff: make commit2 modifying doc/spec/01-demo.md and compare commit1 -> commit2
  writeFileSync(
    join(dir, 'doc/spec/01-demo.md'),
    SAMPLE_JS_FILES['doc/spec/01-demo.md'].replace('| 1 |', '| 2 |'),
  );
  runGit(dir, 'add', 'doc/spec/01-demo.md');
  runGit(dir, 'commit', '-m', 'bump spec rev');
  const commit2 = runGit(dir, 'rev-parse', 'HEAD');
  await runCollect({ targetRoot: dir, level: 'L1' });

  const cDiff = await runDiff({
    mode: 'commit',
    targetRoot: dir,
    base: commit1,
    head: commit2,
  });
  assert.equal(cDiff.mode, 'commit');
  assert.equal(cDiff.baseCommit, commit1);
  assert.equal(cDiff.headCommit, commit2);
  assert.ok(cDiff.linkStaleness.some(s => s.state === 'outdated' || s.state === 'reusable'));

  // prepareExplorerInput + report rendering + diffProvider
  const prepared = await prepareExplorerInput({ targetRoot: dir, commit: commit1 });
  const vm = buildViewModel(prepared.viewModelInput);
  assert.equal(vm.commit, commit1);
  assert.ok(Object.keys(prepared.snippets).length >= 1);
  const html = renderStaticHtml(vm, prepared.snippets);
  const md = renderStaticMarkdown(vm, prepared.snippets);
  assert.match(html, /demo\/greet/);
  assert.match(md, /demo\/greet/);

  const diffFromProvider = await prepared.diffProvider({
    mode: 'platform',
    commit: commit1,
    platforms: ['darwin-arm64', 'linux-amd64'],
  });
  assert.equal(diffFromProvider.mode, 'platform');
  assert.deepEqual(diffFromProvider.divergentBehaviorIds, ['demo/greet']);
});

// ---------------------------------------------------------------------------
// 6. runDogfoodCheck on unfold-lens itself (`UL-ACC-003`)
// ---------------------------------------------------------------------------

test('runDogfoodCheck: unfold-lens 자체 저장소에서 UL-* 명세와 TypeScript 정적 수집을 확인한다 (UL-ACC-003)', async () => {
  const result = await runDogfoodCheck({ targetRoot: REPO_ROOT });
  assert.equal(result.ok, true);
  assert.ok(result.detectedLanguages.includes('typescript'));
  assert.ok(result.specDocsCount > 10);
  assert.ok(result.specRequirementIds.includes('UL-ARCH-001'));
  assert.ok(result.specRequirementIds.includes('UL-CLI-001'));
  assert.ok(result.staticCodeRecordsCount > 0);
  assert.ok(result.suggestedBehaviorsCount > 0);
});

// ---------------------------------------------------------------------------
// 7. Regressions (#49): EnvProfile propagation, multi-language implementationSearches merge, L1 non-static adapter guard
// ---------------------------------------------------------------------------

test('회귀(#49-1): EnvProfile(image/env/timeoutMs)과 EnvConfigFile(allowedEnvKeys)가 DynamicAdapter와 executeWithIntegrity 양쪽 경로에 모두 전달된다', async t => {
  const capturedAdapterReqs = [];
  const capturedGenericReqs = [];

  const makeCapturingContainerRunner = bucket => ({
    kind: 'container',
    name: 'mock-container',
    async probe() {
      return { kind: 'container', available: true, platform: 'linux-amd64' };
    },
    async execute(req) {
      bucket.push(req);
      const stdoutPath = req.stdoutPath ?? join(req.outputDir, 'process', 'stdout');
      const stderrPath = req.stderrPath ?? join(req.outputDir, 'process', 'stderr');
      mkdirSync(dirname(stdoutPath), { recursive: true });
      writeFileSync(stdoutPath, 'TAP version 13\nok 1 - mock\n1..1\n');
      writeFileSync(stderrPath, '');
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: '2026-12-20T07:00:00.000Z',
        finishedAt: '2026-12-20T07:00:01.000Z',
        stdoutPath,
        stderrPath,
        environment: {
          os: 'linux',
          arch: 'amd64',
          runner: 'container',
          emulated: false,
          containerImage: req.containerImage ?? 'missing',
        },
        recordedEnv: { CUSTOM_PROFILE_FLAG: req.env?.CUSTOM_PROFILE_FLAG ?? '' },
        limits: [],
      };
    },
  });

  // (a) DynamicAdapter 경로 (JS/TS 저장소)
  const { dir: jsDir } = createTempGitRepo(t, SAMPLE_JS_FILES);
  await runInit({ targetRoot: jsDir });
  const jsStore = openLensStore(jsDir);
  await jsStore.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    defaultProfile: 'linux-ctr',
    allowedEnvKeys: ['CUSTOM_PROFILE_FLAG', 'EXTRA_ALLOWED_KEY'],
    profiles: {
      'linux-ctr': {
        runner: 'container',
        platform: 'linux-amd64',
        image: 'docker.io/library/node@sha256:' + 'a'.repeat(64),
        timeoutMs: 12345,
        env: { CUSTOM_PROFILE_FLAG: 'from-profile', OVERRIDE_ME: 'profile-val' },
      },
    },
  });
  await jsStore.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'ctr-run',
    label: 'Container dynamic run',
    command: [process.execPath, '--test'],
    env: { OVERRIDE_ME: 'scenario-val' },
  });

  await runCollect({
    targetRoot: jsDir,
    level: 'L4',
    profile: 'linux-ctr',
    scenario: 'ctr-run',
    runnerOverrides: { container: makeCapturingContainerRunner(capturedAdapterReqs) },
  });

  assert.equal(capturedAdapterReqs.length, 1);
  const dynReq = capturedAdapterReqs[0];
  assert.equal(dynReq.containerImage, 'docker.io/library/node@sha256:' + 'a'.repeat(64));
  assert.equal(dynReq.profile?.runner, 'container');
  assert.equal(dynReq.profile?.image, 'docker.io/library/node@sha256:' + 'a'.repeat(64));
  assert.equal(dynReq.timeoutMs, 12345);
  assert.equal(dynReq.env?.CUSTOM_PROFILE_FLAG, 'from-profile');
  assert.equal(dynReq.env?.OVERRIDE_ME, 'scenario-val');
  assert.ok(dynReq.allowedEnvKeys?.includes('CUSTOM_PROFILE_FLAG'));
  assert.ok(dynReq.allowedEnvKeys?.includes('EXTRA_ALLOWED_KEY'));

  // (b) 범용 executeWithIntegrity 경로 (비우선 언어 저장소)
  const { dir: genDir } = createTempGitRepo(t, { 'README.md': '# Generic\n' });
  await runInit({ targetRoot: genDir });
  const genStore = openLensStore(genDir);
  await genStore.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    defaultProfile: 'linux-ctr',
    allowedEnvKeys: ['CUSTOM_PROFILE_FLAG'],
    profiles: {
      'linux-ctr': {
        runner: 'container',
        platform: 'linux-amd64',
        image: 'docker.io/library/alpine@sha256:' + 'b'.repeat(64),
        timeoutMs: 23456,
        env: { CUSTOM_PROFILE_FLAG: 'from-profile-generic' },
      },
    },
  });
  await genStore.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'generic-ctr',
    label: 'Generic container run',
    command: ['echo', 'ok'],
  });

  await runCollect({
    targetRoot: genDir,
    level: 'L4',
    profile: 'linux-ctr',
    scenario: 'generic-ctr',
    runnerOverrides: { container: makeCapturingContainerRunner(capturedGenericReqs) },
  });

  assert.equal(capturedGenericReqs.length, 1);
  const genReq = capturedGenericReqs[0];
  assert.equal(genReq.containerImage, 'docker.io/library/alpine@sha256:' + 'b'.repeat(64));
  assert.equal(genReq.profile?.image, 'docker.io/library/alpine@sha256:' + 'b'.repeat(64));
  assert.equal(genReq.timeoutMs, 23456);
  assert.equal(genReq.env?.CUSTOM_PROFILE_FLAG, 'from-profile-generic');
  assert.ok(genReq.allowedEnvKeys?.includes('CUSTOM_PROFILE_FLAG'));
});

test('회귀(#49-2): 다언어 저장소에서 implementationSearches를 합집합·상태 우선순위(failed > partial > complete)로 병합한다 (UL-COL-006)', async t => {
  // 단위 테스트: 상태 우선순위 및 미완료 방지
  const mergedPartial = mergeImplementationSearches([
    { behaviorId: 'b1', planned: ['src/lib.rs'], inspected: ['src/lib.rs'], state: 'complete' },
    { behaviorId: 'b1', planned: ['package.json', 'tests/a.test.mjs'], inspected: ['package.json'], state: 'partial' },
  ]);
  assert.equal(mergedPartial.length, 1);
  assert.deepEqual(mergedPartial[0].planned, ['src/lib.rs', 'package.json', 'tests/a.test.mjs']);
  assert.deepEqual(mergedPartial[0].inspected, ['src/lib.rs', 'package.json']);
  assert.equal(mergedPartial[0].state, 'partial');

  const mergedFailed = mergeImplementationSearches([
    { behaviorId: 'b1', planned: ['src/lib.rs'], inspected: ['src/lib.rs'], state: 'complete' },
    { behaviorId: 'b1', planned: ['package.json'], inspected: [], state: 'failed' },
  ]);
  assert.equal(mergedFailed[0].state, 'failed');

  // 통합 테스트: 실제 Rust + JS/TS 다언어 임시 git 저장소
  const { dir, commit } = createTempGitRepo(t, {
    ...SAMPLE_JS_FILES,
    'Cargo.toml': '[package]\nname = "polyglot"\nversion = "0.1.0"\nedition = "2021"\n',
    'src/lib.rs': 'pub fn compute(x: i32) -> i32 { x + 1 }\n',
  });
  await runInit({ targetRoot: dir });
  const collectRes = await runCollect({
    targetRoot: dir,
    level: 'L1',
    behaviorIds: ['polyglot/feature'],
  });
  assert.ok(collectRes.adaptersUsed.includes('rust-static'));
  assert.ok(collectRes.adaptersUsed.includes('js-ts-static'));

  const store = openLensStore(dir);
  const reviews = await store.loadReviews(commit);
  const entry = reviews.implementationSearches.find(s => s.behaviorId === 'polyglot/feature');
  assert.ok(entry, 'merged implementationSearch entry must exist');
  assert.ok(entry.planned.includes('src/lib.rs'), 'must include Rust scope');
  assert.ok(entry.planned.includes('package.json'), 'must include JS/TS scope');
  assert.ok(entry.planned.includes('tests/demo.test.mjs'), 'must include JS/TS test scope');
  assert.equal(entry.state, 'complete');
});

test('회귀(#49-3): --level L1에 비정적 어댑터(dynamic/proof)를 지정하면 무음 no-op 대신 SchemaError(종료 코드 3)로 즉시 거부한다', async t => {
  const { dir } = createTempGitRepo(t, SAMPLE_JS_FILES);
  await runInit({ targetRoot: dir });

  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1', adapter: 'js-ts-dynamic' }),
    err => err instanceof SchemaError && /L3 or L4/.test(err.message),
  );
  await assert.rejects(
    () => runCollect({ targetRoot: dir, level: 'L1', adapter: 'lean-proof' }),
    err => err instanceof SchemaError && /L3 or L4/.test(err.message),
  );
});

test('회귀(#62-3): container 프로필 collect는 호스트 toolchains·commandPrefix·호스트 경로 env를 run 레코드에 누수시키지 않으며 lockfileHashes와 local 동작은 유지한다', async t => {
  const pinnedAlpine = `docker.io/library/alpine@sha256:${'e'.repeat(64)}`;
  const pinnedPython = `docker.io/library/python@sha256:${'f'.repeat(64)}`;

  const makeMockContainerRunner = (pinnedDigest, stdoutContent) => {
    const capturedCommands = [];
    const runner = new ContainerRunner({
      engine: 'docker',
      hostPlatform: 'darwin',
      hostArch: 'arm64',
      probeExecutor: async (_cmd, cmdArgs) => {
        if (cmdArgs[0] === '--version') {
          return { ok: true, exitCode: 0, stdout: 'Docker version 29.10.2\n', stderr: '', notFound: false };
        }
        if (cmdArgs[0] === 'info') {
          return { ok: true, exitCode: 0, stdout: '29.5.2\n', stderr: '', notFound: false };
        }
        if (cmdArgs[0] === 'image' && cmdArgs[1] === 'inspect') {
          return { ok: true, exitCode: 0, stdout: `${pinnedDigest}\n`, stderr: '', notFound: false };
        }
        return { ok: true, exitCode: 0, stdout: '', stderr: '', notFound: false };
      },
      spawnExecutor: async spawnOpts => {
        capturedCommands.push(spawnOpts.command);
        mkdirSync(dirname(spawnOpts.stdoutPath), { recursive: true });
        writeFileSync(spawnOpts.stdoutPath, stdoutContent, 'utf8');
        writeFileSync(spawnOpts.stderrPath, '', 'utf8');
        const now = new Date().toISOString();
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          startedAt: now,
          finishedAt: now,
          stdoutBytes: Buffer.byteLength(stdoutContent),
          stderrBytes: 0,
          limits: [],
        };
      },
    });
    return { runner, capturedCommands };
  };

  // (a) 범용 저장소(alpine:3.22 container 프로필): 호스트 ambient toolchains(node/cargo/rustc/python3) 미누수, lockfileHashes 유지
  const { dir: genericDir, commit: genericCommit } = createTempGitRepo(t, {
    'README.md': '# Alpine Container Target\n',
    'go.sum': 'example.com/mod v1.0.0 h1:deadbeef=\n',
  });
  await runInit({ targetRoot: genericDir });
  const genericStore = openLensStore(genericDir);
  await genericStore.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    allowedEnvKeys: ['CONTAINER_ONLY_FLAG'],
    profiles: {
      'docker-arm64': {
        runner: 'container',
        platform: 'linux-arm64',
        image: 'alpine:3.22',
        env: { CONTAINER_ONLY_FLAG: 'yes' },
      },
    },
  });
  await genericStore.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'alpine-check',
    label: 'Alpine container check',
    command: ['sh', '-c', 'echo alpine-ok'],
  });

  const alpineMock = makeMockContainerRunner(pinnedAlpine, 'alpine-ok\n');
  const genericRes = await runCollect({
    targetRoot: genericDir,
    level: 'L4',
    profile: 'docker-arm64',
    scenario: 'alpine-check',
    runnerOverrides: { container: alpineMock.runner },
  });

  assert.equal(genericRes.runner, 'container');
  assert.deepEqual(genericRes.toolchain.toolchains, {});
  assert.match(genericRes.toolchain.lockfileHashes['go.sum'] ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.equal(alpineMock.capturedCommands.length, 1);
  assert.ok(alpineMock.capturedCommands[0].includes('CONTAINER_ONLY_FLAG=yes'));
  assert.deepEqual(alpineMock.capturedCommands[0].slice(-3), ['sh', '-c', 'echo alpine-ok']);

  const genericRecords = await genericStore.loadCommitRecords(genericCommit);
  const genericRunRec = genericRecords.records.find(r => r.kind === 'run');
  assert.ok(genericRunRec);
  assert.equal(genericRunRec.at.environment.runner, 'container');
  assert.equal(genericRunRec.at.environment.os, 'linux');
  assert.equal(genericRunRec.at.environment.arch, 'arm64');
  assert.equal(genericRunRec.at.environment.containerImage, pinnedAlpine);
  assert.equal(genericRunRec.at.environment.toolchains, undefined);
  assert.match(genericRunRec.at.environment.lockfileHashes?.['go.sum'] ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(genericRunRec.at.command, ['sh', '-c', 'echo alpine-ok']);
  assert.equal(genericRunRec.at.version, 'unknown');
  assert.ok(genericRunRec.limits.some(item => /Skipped host-side toolchain probing for container runner/i.test(item)));

  // (b) Python + uv.lock + mise.toml 저장소(container + toolchainProvider: 'uv' 프로필):
  //     호스트 uv/mise 프로빙·commandPrefix·호스트 절대 경로 env(UV_CACHE_DIR/UV_PROJECT_ENVIRONMENT/MISE_DATA_DIR) 미누수
  const { dir: pyDir, commit: pyCommit } = createTempGitRepo(t, {
    'README.md': '# Python Container Target\n',
    'pyproject.toml': '[project]\nname = "demo-py"\nversion = "0.1.0"\n',
    'uv.lock': 'version = 1\n',
    'mise.toml': '[tools]\npython = "3.12"\n',
    'src/calc.py': 'def add(a, b):\n    return a + b\n',
    'tests/test_calc.py': 'import unittest\nclass T(unittest.TestCase):\n    def test_ok(self):\n        self.assertEqual(1 + 1, 2)\n',
  });
  await runInit({ targetRoot: pyDir });
  const pyStore = openLensStore(pyDir);
  await pyStore.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    allowedEnvKeys: ['UV_FROZEN'],
    profiles: {
      'py-container': {
        runner: 'container',
        platform: 'linux-arm64',
        image: 'python:3.12-slim',
        toolchainProvider: 'uv',
        env: { UV_FROZEN: '1' },
      },
    },
  });
  await pyStore.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'py-unit',
    label: 'Python container unittest',
    command: ['python3', '-m', 'unittest', '-v'],
  });

  const pyMock = makeMockContainerRunner(pinnedPython, 'test_ok (tests.test_calc.T) ... ok\n\nRan 1 test in 0.001s\n\nOK\n');
  const pyRes = await runCollect({
    targetRoot: pyDir,
    level: 'L4',
    profile: 'py-container',
    scenario: 'py-unit',
    runnerOverrides: { container: pyMock.runner },
  });

  assert.equal(pyRes.runner, 'container');
  assert.deepEqual(pyRes.toolchain.toolchains, {});
  assert.match(pyRes.toolchain.lockfileHashes['uv.lock'] ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.ok(pyMock.capturedCommands.length >= 1);
  for (const dockerCmd of pyMock.capturedCommands) {
    assert.ok(dockerCmd.includes('UV_FROZEN=1'));
    assert.equal(dockerCmd.some(arg => arg.startsWith('UV_CACHE_DIR=')), false);
    assert.equal(dockerCmd.some(arg => arg.startsWith('UV_PROJECT_ENVIRONMENT=')), false);
    assert.equal(dockerCmd.some(arg => arg.startsWith('MISE_DATA_DIR=')), false);
    assert.equal(dockerCmd.some(arg => arg.startsWith('PYTEST_ADDOPTS=')), false);
    assert.deepEqual(dockerCmd.slice(-4), ['python3', '-m', 'unittest', '-v']);
  }

  const pyRecords = await pyStore.loadCommitRecords(pyCommit);
  const pyRunRec = pyRecords.records.find(r => r.kind === 'run');
  assert.ok(pyRunRec);
  assert.equal(pyRunRec.at.environment.runner, 'container');
  assert.equal(pyRunRec.at.environment.toolchains, undefined);
  assert.match(pyRunRec.at.environment.lockfileHashes?.['uv.lock'] ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.equal(pyRunRec.at.version, 'unknown');

  // (c) 대조군: local Runner는 기존처럼 호스트 toolchains(node 등)를 정상 프로빙해 run 레코드에 기록한다
  const { dir: localDir, commit: localCommit } = createTempGitRepo(t, {
    'README.md': '# Local Target\n',
  });
  await runInit({ targetRoot: localDir });
  const localStore = openLensStore(localDir);
  await localStore.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'local-echo',
    label: 'Local echo',
    command: [process.execPath, '-e', 'console.log("local-ok")'],
  });
  const localRes = await runCollect({ targetRoot: localDir, level: 'L4', scenario: 'local-echo' });
  assert.equal(localRes.runner, 'local');
  assert.ok(typeof localRes.toolchain.toolchains.node === 'string' && localRes.toolchain.toolchains.node.length > 0);
  const localRunRec = (await localStore.loadCommitRecords(localCommit)).records.find(r => r.kind === 'run');
  assert.ok(localRunRec);
  assert.equal(localRunRec.at.environment.runner, 'local');
  assert.equal(localRunRec.at.environment.toolchains?.node, localRes.toolchain.toolchains.node);
});

test('실사용 개선: 루트 마크다운 명세 자동 감지, --path 범위 수집, annotate doc, 즉석 L4 -- <cmd> 및 definitionId 자동 매칭, review --compact를 검증한다', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'README.md': '# Demo Workspace\n',
    'UPSTREAM_ISSUES.md': [
      '# Upstream Issues',
      '',
      '## 4.1 Fixed Defects',
      'Radial overlap removal must fail with UnsupportedGraphException instead of looping.',
      '',
    ].join('\n'),
    'CHANGELOG.md': '# Changelog\n- 0.1.0\n',
    'package.json': JSON.stringify({ name: 'demo-ws', version: '0.1.0', type: 'module' }, null, 2),
    'packages/alpha/index.mjs': 'export function add(a, b) { return a + b; }\n',
    'packages/alpha/alpha.test.mjs': [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { add } from './index.mjs';",
      "test('alpha_adds_numbers', () => { assert.equal(add(2, 3), 5); });",
      '',
    ].join('\n'),
    'packages/beta/index.mjs': 'export function sub(a, b) { return a - b; }\n',
  });

  await runInit({ targetRoot: dir });

  // 1) --path 범위 한정 L1 수집: packages/alpha만 수집하고 UPSTREAM_ISSUES.md는 감지, CHANGELOG.md는 제외
  const l1 = await runCollect({
    targetRoot: dir,
    level: 'L1',
    paths: ['packages/alpha'],
  });
  const store = openLensStore(dir);
  const afterL1 = await store.loadCommitRecords(commit);
  const docPaths = afterL1.records.filter(r => r.kind === 'doc').map(r => r.at.path);
  assert.ok(docPaths.includes('README.md'));
  assert.ok(docPaths.includes('UPSTREAM_ISSUES.md'));
  assert.equal(docPaths.includes('CHANGELOG.md'), false);
  const codePaths = afterL1.records.filter(r => r.kind === 'code').map(r => r.at.path);
  assert.ok(codePaths.some(p => p.startsWith('packages/alpha/')));
  assert.equal(codePaths.some(p => p.startsWith('packages/beta/')), false);
  assert.ok(l1.recordIds.length > 0);

  // 2) annotate doc: 커밋 파일 줄 범위 검증 후 불변 doc 레코드 등록 (범위 초과/삭제는 SchemaError)
  const docAdded = await runAnnotate({
    kind: 'doc',
    targetRoot: dir,
    path: 'UPSTREAM_ISSUES.md',
    lines: [3, 4],
    section: '4.1 Fixed Defects',
  });
  assert.equal(docAdded.kind, 'doc');
  assert.equal(docAdded.action, 'added');
  assert.deepEqual(docAdded.doc.at.lines, [3, 4]);

  await assert.rejects(
    () =>
      runAnnotate({
        kind: 'doc',
        targetRoot: dir,
        path: 'UPSTREAM_ISSUES.md',
        lines: [1, 999],
      }),
    err => err instanceof SchemaError && err.exitCode === 3,
  );
  await assert.rejects(
    () =>
      runAnnotate({
        kind: 'doc',
        targetRoot: dir,
        removeId: docAdded.id,
      }),
    err => err instanceof SchemaError && err.exitCode === 3,
  );

  // 3) 즉석 L4 명령(-- <cmd>) + --save-scenario + verdict.definitionId 자동 매칭
  const l4 = await runCollect({
    targetRoot: dir,
    level: 'L4',
    adapter: 'js-ts-dynamic',
    scenario: 'alpha-smoke',
    command: [process.execPath, '--test', '--test-reporter=tap', 'packages/alpha/alpha.test.mjs'],
    saveScenario: true,
  });
  assert.deepEqual(l4.scenariosExecuted, ['alpha-smoke']);
  const savedScenario = await store.loadScenario('alpha-smoke');
  assert.ok(savedScenario !== null);

  const afterL4 = await store.loadCommitRecords(commit);
  const testCodeRec = afterL4.records.find(
    r => r.kind === 'code' && r.at.path === 'packages/alpha/alpha.test.mjs' && r.at.roles?.includes('test'),
  );
  const verdictRec = afterL4.records.find(
    r => r.kind === 'verdict' && r.criterion.kind === 'test' && r.criterion.label === 'alpha_adds_numbers',
  );
  assert.ok(testCodeRec);
  assert.ok(verdictRec);
  assert.equal(verdictRec.definitionId, testCodeRec.id);

  // 4) behavior + check + verification 연결 후 review --compact 검증 (checks[].state === 'executed' 및 미연결 evidence 생략)
  await runAnnotate({
    kind: 'behavior',
    targetRoot: dir,
    id: 'alpha/add',
    label: 'alpha add',
  });
  await runAnnotate({
    kind: 'link',
    targetRoot: dir,
    behaviorId: 'alpha/add',
    linkKind: 'specification',
    targetId: docAdded.id,
    confidence: 'confirmed',
    evidenceIds: [docAdded.id],
    reason: 'UPSTREAM_ISSUES.md 3-4줄 연결',
  });
  await runAnnotate({
    kind: 'link',
    targetRoot: dir,
    behaviorId: 'alpha/add',
    linkKind: 'check',
    targetId: testCodeRec.id,
    confidence: 'confirmed',
    evidenceIds: [testCodeRec.id],
    reason: '테스트 정의 연결',
  });
  await runAnnotate({
    kind: 'link',
    targetRoot: dir,
    behaviorId: 'alpha/add',
    linkKind: 'verification',
    targetId: verdictRec.id,
    confidence: 'confirmed',
    evidenceIds: verdictRec.evidenceIds,
    reason: '실행 판정 연결',
  });

  const fullReview = await runReview({ targetRoot: dir });
  const compactReview = await runReview({ targetRoot: dir, compact: true });
  assert.equal(fullReview.review.behaviors[0].checks[0].state, 'executed');
  assert.equal(compactReview.review.behaviors[0].checks[0].state, 'executed');
  assert.ok(compactReview.review.evidence.length < fullReview.review.evidence.length);
  assert.equal(
    compactReview.totalEvidenceCount,
    compactReview.review.evidence.length + (compactReview.omittedEvidenceCount ?? 0),
  );
});
