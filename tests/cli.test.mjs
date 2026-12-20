import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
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
import { SCHEMA_VERSIONS, recordId } from '@unfold-lens/core';
import { openLensStore } from '@unfold-lens/store';
import { CLI_PACKAGE, EXIT_CODES, runCli } from 'unfold-lens';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_BIN = join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'cli-test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens CLI Test');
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

function spawnCli(args, options = {}) {
  return new Promise(resolvePromise => {
    execFile(
      process.execPath,
      [CLI_BIN, ...args],
      {
        cwd: options.cwd ?? REPO_ROOT,
        env: { ...process.env, ...(options.env ?? {}) },
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const exitCode =
          error === null
            ? 0
            : typeof error.code === 'number'
              ? error.code
              : 1;
        resolvePromise({
          exitCode,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : '',
        });
      },
    );
  });
}

function makeRecord(body) {
  return { id: recordId(body), ...body };
}

const DEMO_REPO_FILES = {
  'package.json': JSON.stringify(
    {
      name: 'cli-demo-pkg',
      version: '0.1.0',
      type: 'module',
      exports: './src/calc.mjs',
      scripts: { test: 'node --test' },
    },
    null,
    2,
  ),
  'README.md': '# CLI Demo Package\n\nProvides divide and sum.\n',
  'doc/spec/01-calc.md': [
    '# Calc Spec',
    '',
    '## Requirements',
    '',
    '| ID | Rev | Level | Status | Requirement |',
    '| --- | --- | --- | --- | --- |',
    '| `UL-CALC-001` | 1 | `MUST` | 확정 | sum(a, b) returns a + b. |',
    '| `UL-CALC-002` | 1 | `MUST` | 확정 | divide(a, 0) throws RangeError. |',
    '',
  ].join('\n'),
  'src/calc.mjs': [
    'export function sum(a, b) {',
    '  return a + b;',
    '}',
    'export function divide(a, b) {',
    '  if (b === 0) throw new RangeError("division by zero");',
    '  return a / b;',
    '}',
    '',
  ].join('\n'),
  'tests/calc.test.mjs': [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { sum, divide } from '../src/calc.mjs';",
    '',
    "test('sum adds two numbers', () => {",
    '  assert.equal(sum(4, 6), 10);',
    '});',
    '',
    "test('divide rejects zero', () => {",
    '  assert.throws(() => divide(10, 0), RangeError);',
    '});',
    '',
  ].join('\n'),
};

// ---------------------------------------------------------------------------
// 1. Help, version, and usage errors (Exit Code 0 & 1)
// ---------------------------------------------------------------------------

test('CLI --help, --version 및 잘못된 인자 종료 코드 1 확인', async () => {
  assert.equal(CLI_PACKAGE, 'unfold-lens');

  const helpRes = await spawnCli(['--help']);
  assert.equal(helpRes.exitCode, EXIT_CODES.OK);
  assert.match(helpRes.stdout, /unfold-lens/);
  for (const cmd of [
    'init',
    'doctor',
    'collect',
    'export',
    'import',
    'annotate',
    'review',
    'explain',
    'diff',
    'report',
    'serve',
  ]) {
    assert.match(helpRes.stdout, new RegExp(`\\b${cmd}\\b`));
  }

  const verJson = await spawnCli(['--version', '--json']);
  assert.equal(verJson.exitCode, EXIT_CODES.OK);
  assert.equal(verJson.stderr, '');
  const parsedVer = JSON.parse(verJson.stdout);
  assert.equal(parsedVer.name, 'unfold-lens');
  assert.ok(typeof parsedVer.version === 'string');

  // Unknown command -> exit 1, stderr non-empty, stdout empty
  const unknownCmd = await spawnCli(['does-not-exist', '--json']);
  assert.equal(unknownCmd.exitCode, EXIT_CODES.GENERAL_ERROR);
  assert.equal(unknownCmd.stdout, '');
  assert.match(unknownCmd.stderr, /CLI_USAGE_ERROR/);

  // Unknown flag -> exit 1
  const unknownFlag = await spawnCli(['review', '--nonexistent-flag']);
  assert.equal(unknownFlag.exitCode, EXIT_CODES.GENERAL_ERROR);
  assert.equal(unknownFlag.stdout, '');
  assert.match(unknownFlag.stderr, /CLI_USAGE_ERROR/);
});

// ---------------------------------------------------------------------------
// 2. Full End-to-End Lifecycle of ALL 11 CLI commands via spawned binary
// ---------------------------------------------------------------------------

test('11개 CLI 명령 종단 간 실행 (init -> doctor -> collect L1/L4 -> annotate -> review -> explain -> export -> import -> diff -> report -> serve)', async t => {
  const { dir: repoA, commit: commit1 } = createTempGitRepo(t, DEMO_REPO_FILES);

  // Clone repoA to repoB at the exact same commit to test export -> import roundtrip!
  const repoB = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-import-dest-'));
  t.after(() => rmSync(repoB, { recursive: true, force: true }));
  runGit(REPO_ROOT, 'clone', repoA, repoB);
  assert.equal(runGit(repoB, 'rev-parse', 'HEAD'), commit1);

  // 1) init (global flags BEFORE command work too!)
  const initRes = await spawnCli(['--target', repoA, '--json', 'init']);
  assert.equal(initRes.exitCode, EXIT_CODES.OK, initRes.stderr);
  assert.equal(initRes.stderr, '');
  const initJson = JSON.parse(initRes.stdout);
  assert.equal(initJson.commit, commit1);
  assert.equal(readFileSync(join(repoA, '.unfold-lens', '.gitignore'), 'utf8'), '*\n');

  // 2) doctor
  const docRes = await spawnCli(['doctor', '--target', repoA, '--json']);
  assert.equal(docRes.exitCode, EXIT_CODES.OK, docRes.stderr);
  const docJson = JSON.parse(docRes.stdout);
  assert.equal(docJson.git.isGitRepo, true);
  assert.equal(docJson.git.clean, true);
  assert.ok(docJson.runners.some(r => r.kind === 'local' && r.available));
  assert.ok(docJson.toolchains.some(tc => tc.name === 'ambient' && tc.available));

  // 3) collect --level L1
  const l1Res = await spawnCli(['collect', '--level', 'L1', '--target', repoA, '--json']);
  assert.equal(l1Res.exitCode, EXIT_CODES.OK, l1Res.stderr);
  const l1Json = JSON.parse(l1Res.stdout);
  assert.equal(l1Json.level, 'L1');
  assert.ok(l1Json.recordsByKind.code >= 2);
  assert.ok(l1Json.recordsByKind.doc >= 2);

  // Save a scenario and run collect --level L4
  const storeA = openLensStore(repoA);
  await storeA.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'calc-tests',
    label: 'Calc TAP unit tests',
    command: [process.execPath, '--test', '--test-reporter=tap', 'tests/calc.test.mjs'],
  });
  const l4Res = await spawnCli([
    'collect',
    '--level',
    'L4',
    '--scenario',
    'calc-tests',
    '--target',
    repoA,
    '--json',
  ]);
  assert.equal(l4Res.exitCode, EXIT_CODES.OK, l4Res.stderr);
  const l4Json = JSON.parse(l4Res.stdout);
  assert.equal(l4Json.level, 'L4');
  assert.deepEqual(l4Json.scenariosExecuted, ['calc-tests']);
  assert.ok(l4Json.recordsByKind.run >= 1);
  assert.ok(l4Json.recordsByKind.verdict >= 2);

  // Look up real collected record IDs for annotate
  const recSet1 = await storeA.loadCommitRecords(commit1);
  const spec1 = recSet1.records.find(
    r => r.kind === 'doc' && 'path' in r.at && r.at.specId === 'UL-CALC-001',
  );
  const spec2 = recSet1.records.find(
    r => r.kind === 'doc' && 'path' in r.at && r.at.specId === 'UL-CALC-002',
  );
  const code1 = recSet1.records.find(r => r.kind === 'code');
  const obs1 = recSet1.records.find(r => r.kind === 'observation');
  assert.ok(spec1 && spec2 && code1 && obs1);

  // 4) annotate: behavior, link (add -> duplicate exit 3 -> upsert -> remove), search, verdict, --from-file (idempotent!)
  const ab1 = await spawnCli([
    'annotate',
    'behavior',
    '--target',
    repoA,
    '--id',
    'calc/sum',
    '--label',
    'Sum two numbers',
    '--json',
  ]);
  assert.equal(ab1.exitCode, EXIT_CODES.OK, ab1.stderr);
  assert.equal(JSON.parse(ab1.stdout).action, 'added');

  // Duplicate without --upsert -> SchemaError (exit 3)
  const abDup = await spawnCli([
    'annotate',
    'behavior',
    '--target',
    repoA,
    '--id',
    'calc/sum',
    '--label',
    'Duplicate label',
    '--json',
  ]);
  assert.equal(abDup.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(abDup.stdout, '');
  assert.match(abDup.stderr, /SCHEMA_ERROR/);

  // Add inferred specification link -> promote to confirmed via --upsert
  const al1 = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--behavior',
    'calc/sum',
    '--kind',
    'specification',
    '--target-id',
    spec1.id,
    '--confidence',
    'inferred',
    '--evidence',
    spec1.id,
    '--reason',
    'Candidate spec match',
    '--json',
  ]);
  assert.equal(al1.exitCode, EXIT_CODES.OK, al1.stderr);
  const linkId = JSON.parse(al1.stdout).id;

  const alPromote = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--id',
    linkId,
    '--behavior',
    'calc/sum',
    '--kind',
    'specification',
    '--target-id',
    spec1.id,
    '--confidence',
    'confirmed',
    '--evidence',
    spec1.id,
    '--reason',
    'Confirmed spec UL-CALC-001',
    '--upsert',
    '--json',
  ]);
  assert.equal(alPromote.exitCode, EXIT_CODES.OK, alPromote.stderr);
  assert.equal(JSON.parse(alPromote.stdout).action, 'updated');

  // --replace on existing link succeeds, and --replace on missing link fails with exit 3
  const alReplace = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--id',
    linkId,
    '--behavior',
    'calc/sum',
    '--kind',
    'specification',
    '--target-id',
    spec1.id,
    '--confidence',
    'confirmed',
    '--evidence',
    spec1.id,
    '--reason',
    'Confirmed against UL-CALC-001 (replaced reason)',
    '--replace',
    '--json',
  ]);
  assert.equal(alReplace.exitCode, EXIT_CODES.OK, alReplace.stderr);
  assert.equal(JSON.parse(alReplace.stdout).action, 'updated');

  const alReplaceMissing = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--id',
    'calc/sum:does-not-exist',
    '--behavior',
    'calc/sum',
    '--kind',
    'specification',
    '--target-id',
    spec1.id,
    '--confidence',
    'confirmed',
    '--evidence',
    spec1.id,
    '--reason',
    'Should fail replace on missing id',
    '--replace',
    '--json',
  ]);
  assert.equal(alReplaceMissing.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(alReplaceMissing.stdout, '');

  // Add a temporary link and remove it with --remove (`UL-CLI-009`)
  const alTemp = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--id',
    'calc/sum:temp-obs',
    '--behavior',
    'calc/sum',
    '--kind',
    'observation',
    '--target-id',
    obs1.id,
    '--confidence',
    'inferred',
    '--evidence',
    obs1.id,
    '--reason',
    'Temporary link',
    '--json',
  ]);
  assert.equal(alTemp.exitCode, EXIT_CODES.OK, alTemp.stderr);

  const alRemove = await spawnCli([
    'annotate',
    'link',
    '--target',
    repoA,
    '--remove',
    'calc/sum:temp-obs',
    '--json',
  ]);
  assert.equal(alRemove.exitCode, EXIT_CODES.OK, alRemove.stderr);
  assert.equal(JSON.parse(alRemove.stdout).action, 'removed');

  // Manual verdict for two platforms (darwin-arm64 pass, linux-amd64 fail)
  const avDarwin = await spawnCli([
    'annotate',
    'verdict',
    '--target',
    repoA,
    '--criterion-kind',
    'specification',
    '--spec',
    spec1.id,
    '--condition',
    'sum(4, 6) === 10',
    '--evidence',
    obs1.id,
    '--platform',
    'darwin-arm64',
    '--outcome',
    'pass',
    '--json',
  ]);
  assert.equal(avDarwin.exitCode, EXIT_CODES.OK, avDarwin.stderr);
  const darwinVerdictId = JSON.parse(avDarwin.stdout).id;

  const avLinux = await spawnCli([
    'annotate',
    'verdict',
    '--target',
    repoA,
    '--criterion-kind',
    'specification',
    '--spec',
    spec1.id,
    '--condition',
    'sum(4, 6) === 10',
    '--evidence',
    obs1.id,
    '--platform',
    'linux-amd64',
    '--outcome',
    'fail',
    '--json',
  ]);
  assert.equal(avLinux.exitCode, EXIT_CODES.OK, avLinux.stderr);
  const linuxVerdictId = JSON.parse(avLinux.stdout).id;

  // annotate search --kind spec / impl
  const asImpl = await spawnCli([
    'annotate',
    'search',
    '--target',
    repoA,
    '--kind',
    'impl',
    '--behavior',
    'calc/sum',
    '--planned',
    'src/calc.mjs',
    '--inspected',
    'src/calc.mjs',
    '--state',
    'complete',
    '--json',
  ]);
  assert.equal(asImpl.exitCode, EXIT_CODES.OK, asImpl.stderr);

  // annotate --from-file (idempotent bulk apply!)
  const batchPath = join(repoA, '.unfold-lens', 'cli-batch.json');
  writeFileSync(
    batchPath,
    JSON.stringify(
      {
        behaviors: [{ id: 'calc/divide-zero', label: 'Divide by zero rejects' }],
        links: [
          {
            behaviorId: 'calc/sum',
            kind: 'implementation',
            targetId: code1.id,
            confidence: 'confirmed',
            evidenceIds: [code1.id],
            reason: 'Confirmed implementation',
          },
          {
            behaviorId: 'calc/sum',
            kind: 'verification',
            targetId: darwinVerdictId,
            confidence: 'confirmed',
            evidenceIds: [obs1.id],
            reason: 'macOS conformance pass',
          },
          {
            behaviorId: 'calc/sum',
            kind: 'verification',
            targetId: linuxVerdictId,
            confidence: 'confirmed',
            evidenceIds: [obs1.id],
            reason: 'Linux conformance fail',
          },
        ],
        specificationSearches: [
          {
            behaviorId: 'calc/divide-zero',
            planned: ['doc/spec/01-calc.md'],
            inspected: ['doc/spec/01-calc.md'],
            state: 'complete',
          },
        ],
      },
      null,
      2,
    ),
  );

  const fromFile1 = await spawnCli([
    'annotate',
    '--target',
    repoA,
    '--from-file',
    batchPath,
    '--json',
  ]);
  assert.equal(fromFile1.exitCode, EXIT_CODES.OK, fromFile1.stderr);
  assert.equal(JSON.parse(fromFile1.stdout).summary.links.added, 3);

  const fromFile2 = await spawnCli([
    'annotate',
    '--target',
    repoA,
    '--from-file',
    batchPath,
    '--json',
  ]);
  assert.equal(fromFile2.exitCode, EXIT_CODES.OK, fromFile2.stderr);
  assert.equal(JSON.parse(fromFile2.stdout).summary.links.added, 0);
  assert.equal(JSON.parse(fromFile2.stdout).summary.links.unchanged, 3);

  // 5) review: default exit 0 EVEN WITH conformance fail (`UL-CLI-008`), vs --strict exit 4 (`UL-CLI-002`)
  const revDefault = await spawnCli(['review', '--target', repoA, '--json']);
  assert.equal(revDefault.exitCode, EXIT_CODES.OK, revDefault.stderr);
  const revJson = JSON.parse(revDefault.stdout);
  assert.equal(revJson.commit, commit1);
  assert.equal(revJson.behaviors.length, 2);

  const revStrict = await spawnCli(['review', '--strict', '--target', repoA, '--json']);
  assert.equal(revStrict.exitCode, EXIT_CODES.GATE_FAILED);
  // Even on exit 4, stdout is still a single valid JSON object!
  const revStrictJson = JSON.parse(revStrict.stdout);
  assert.equal(revStrictJson.behaviors.length, 2);

  // 6) explain --scaffold (exit 0) & --validate (exit 0) vs invalid explanation (exit 4)
  const expScaf = await spawnCli([
    'explain',
    '--scaffold',
    '--name',
    'calc-overview',
    '--target',
    repoA,
    '--json',
  ]);
  assert.equal(expScaf.exitCode, EXIT_CODES.OK, expScaf.stderr);
  assert.equal(JSON.parse(expScaf.stdout).ok, true);

  const expValOk = await spawnCli([
    'explain',
    '--validate',
    '--name',
    'calc-overview',
    '--target',
    repoA,
    '--json',
  ]);
  assert.equal(expValOk.exitCode, EXIT_CODES.OK, expValOk.stderr);
  assert.equal(JSON.parse(expValOk.stdout).ok, true);

  // Write an invalid explanation (sentence with no evidence and no unknown) -> explain --validate exit 4
  await storeA.saveExplanation(commit1, 'broken-exp', {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: 'Broken explanation',
    commit: commit1,
    sentences: [{ text: 'Unsupported claim without evidence or unknown', evidence: [] }],
  });
  const expValFail = await spawnCli([
    'explain',
    '--validate',
    '--name',
    'broken-exp',
    '--target',
    repoA,
    '--json',
  ]);
  assert.equal(expValFail.exitCode, EXIT_CODES.GATE_FAILED);
  const expFailJson = JSON.parse(expValFail.stdout);
  assert.equal(expFailJson.ok, false);
  assert.ok(expFailJson.violations.length >= 1);

  // Remove broken-exp file so subsequent valid explain checks pass
  rmSync(join(repoA, '.unfold-lens', 'explanations', commit1, 'broken-exp.json'));

  // 7) export (repoA) -> import (repoB)
  const exportDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-bundle-'));
  t.after(() => rmSync(exportDir, { recursive: true, force: true }));

  const expBundleRes = await spawnCli([
    'export',
    '--target',
    repoA,
    '--out',
    exportDir,
    '--json',
  ]);
  assert.equal(expBundleRes.exitCode, EXIT_CODES.OK, expBundleRes.stderr);
  const expBundleJson = JSON.parse(expBundleRes.stdout);
  assert.ok(expBundleJson.recordsCount >= 5);
  assert.equal(existsSync(join(exportDir, 'manifest.json')), true);

  // import --dry-run into repoB
  await spawnCli(['init', '--target', repoB]);
  const impDry = await spawnCli([
    'import',
    exportDir,
    '--dry-run',
    '--target',
    repoB,
    '--json',
  ]);
  assert.equal(impDry.exitCode, EXIT_CODES.OK, impDry.stderr);
  assert.equal(JSON.parse(impDry.stdout).dryRun, true);

  // actual import into repoB
  const impReal = await spawnCli(['import', exportDir, '--target', repoB, '--json']);
  assert.equal(impReal.exitCode, EXIT_CODES.OK, impReal.stderr);
  assert.equal(JSON.parse(impReal.stdout).recordsCount, expBundleJson.recordsCount);

  // Tampered import bundle -> CorruptionError (exit 3)
  const tamperedDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-tampered-'));
  t.after(() => rmSync(tamperedDir, { recursive: true, force: true }));
  await spawnCli(['export', '--target', repoA, '--out', tamperedDir]);
  const firstRecEntry = expBundleJson.manifest.records[0];
  const tamperedRecFile = join(tamperedDir, ...firstRecEntry.path.split('/'));
  writeFileSync(tamperedRecFile, `${readFileSync(tamperedRecFile, 'utf8')} `);

  const impTampered = await spawnCli(['import', tamperedDir, '--target', repoB, '--json']);
  assert.equal(impTampered.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(impTampered.stdout, '');
  assert.match(impTampered.stderr, /CORRUPTION_ERROR/);

  // 8) diff: platform mode AND commit mode
  const diffPlatRes = await spawnCli([
    'diff',
    '--target',
    repoA,
    '--commit',
    commit1,
    '--platforms',
    'darwin-arm64,linux-amd64',
    '--json',
  ]);
  assert.equal(diffPlatRes.exitCode, EXIT_CODES.OK, diffPlatRes.stderr);
  const diffPlatJson = JSON.parse(diffPlatRes.stdout);
  assert.equal(diffPlatJson.mode, 'platform');
  assert.deepEqual(diffPlatJson.divergentBehaviorIds, ['calc/sum']);

  // Create commit2 in repoA to test commit diff
  writeFileSync(
    join(repoA, 'doc/spec/01-calc.md'),
    DEMO_REPO_FILES['doc/spec/01-calc.md'].replace('| `UL-CALC-001` | 1 |', '| `UL-CALC-001` | 2 |'),
  );
  runGit(repoA, 'add', 'doc/spec/01-calc.md');
  runGit(repoA, 'commit', '-m', 'update spec revision');
  const commit2 = runGit(repoA, 'rev-parse', 'HEAD');
  await spawnCli(['collect', '--level', 'L1', '--target', repoA]);

  const diffCommitRes = await spawnCli([
    'diff',
    '--target',
    repoA,
    '--base',
    commit1,
    '--head',
    commit2,
    '--json',
  ]);
  assert.equal(diffCommitRes.exitCode, EXIT_CODES.OK, diffCommitRes.stderr);
  const diffCommitJson = JSON.parse(diffCommitRes.stdout);
  assert.equal(diffCommitJson.mode, 'commit');
  assert.equal(diffCommitJson.baseCommit, commit1);
  assert.equal(diffCommitJson.headCommit, commit2);
  assert.ok(diffCommitJson.linkStaleness.length >= 1);

  // 9) report --format html & md
  const reportOut = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-report-'));
  t.after(() => rmSync(reportOut, { recursive: true, force: true }));

  const repHtml = await spawnCli([
    'report',
    '--target',
    repoA,
    '--commit',
    commit1,
    '--format',
    'html',
    '--out',
    reportOut,
    '--json',
  ]);
  assert.equal(repHtml.exitCode, EXIT_CODES.OK, repHtml.stderr);
  const repHtmlJson = JSON.parse(repHtml.stdout);
  assert.equal(repHtmlJson.reportPath, join(reportOut, 'index.html'));
  assert.match(readFileSync(repHtmlJson.reportPath, 'utf8'), /unfold-lens\/view-model\/1/);

  const repMd = await spawnCli([
    'report',
    '--target',
    repoA,
    '--commit',
    commit1,
    '--format',
    'md',
    '--out',
    reportOut,
    '--json',
  ]);
  assert.equal(repMd.exitCode, EXIT_CODES.OK, repMd.stderr);
  const repMdJson = JSON.parse(repMd.stdout);
  assert.equal(repMdJson.reportPath, join(reportOut, 'report.md'));
  assert.match(readFileSync(repMdJson.reportPath, 'utf8'), /calc\/sum/);

  // Human-readable outputs (non-JSON) for doctor, review, and report-to-stdout
  const humanDoc = await spawnCli(['doctor', '--target', repoA]);
  assert.equal(humanDoc.exitCode, EXIT_CODES.OK);
  assert.match(humanDoc.stdout, /Git Repository/);

  const humanRev = await spawnCli(['review', '--target', repoA, '--commit', commit1]);
  assert.equal(humanRev.exitCode, EXIT_CODES.OK);
  assert.match(humanRev.stdout, /calc\/sum/);

  const mdStdout = await spawnCli([
    'report',
    '--target',
    repoA,
    '--commit',
    commit1,
    '--format',
    'md',
  ]);
  assert.equal(mdStdout.exitCode, EXIT_CODES.OK);
  assert.match(mdStdout.stdout, /# Unfold Lens/);

  // 10) serve: spawn live HTTP server, query /api/v1/view-model & /api/v1/diff, verify 127.0.0.1 GET-only, SIGTERM exit 0!
  const serveChild = spawn(
    process.execPath,
    [CLI_BIN, 'serve', '--target', repoA, '--commit', commit1, '--port', '0', '--json'],
    {
      cwd: REPO_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  t.after(() => {
    if (serveChild.exitCode === null && serveChild.signalCode === null) {
      serveChild.kill('SIGKILL');
    }
  });

  const serveInfo = await new Promise((resolvePromise, rejectPromise) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    const timer = setTimeout(() => {
      rejectPromise(new Error(`Timed out waiting for serve startup. stdout=${stdoutBuf} stderr=${stderrBuf}`));
    }, 10_000);

    serveChild.stderr.setEncoding('utf8');
    serveChild.stderr.on('data', chunk => {
      stderrBuf += chunk;
    });
    serveChild.stdout.setEncoding('utf8');
    serveChild.stdout.on('data', chunk => {
      stdoutBuf += chunk;
      try {
        const parsed = JSON.parse(stdoutBuf);
        clearTimeout(timer);
        resolvePromise(parsed);
      } catch {
        // wait for full JSON object
      }
    });
    serveChild.once('exit', code => {
      clearTimeout(timer);
      rejectPromise(new Error(`serve exited prematurely with code ${code}: ${stderrBuf}`));
    });
  });

  assert.equal(serveInfo.host, '127.0.0.1');
  assert.equal(serveInfo.commit, commit1);
  assert.ok(serveInfo.port > 0);

  // Live GET /api/v1/commits/:commit/view-model
  const vmRes = await fetch(`${serveInfo.url}/api/v1/commits/${commit1}/view-model`);
  assert.equal(vmRes.status, 200);
  const vmBody = await vmRes.json();
  assert.equal(vmBody.schemaVersion, 'unfold-lens/view-model/1');
  assert.equal(vmBody.commit, commit1);
  assert.equal(vmBody.behaviors.length, 2);

  // Live GET /api/v1/diff (commit mode)
  const liveDiffCommit = await fetch(
    `${serveInfo.url}/api/v1/diff?base=${commit1}&head=${commit2}`,
  );
  assert.equal(liveDiffCommit.status, 200);
  const liveDiffCommitBody = await liveDiffCommit.json();
  assert.equal(liveDiffCommitBody.mode, 'commit');
  assert.equal(liveDiffCommitBody.headCommit, commit2);

  // Live GET /api/v1/diff (platform mode)
  const liveDiffPlat = await fetch(
    `${serveInfo.url}/api/v1/diff?commit=${commit1}&platforms=darwin-arm64,linux-amd64`,
  );
  assert.equal(liveDiffPlat.status, 200);
  const liveDiffPlatBody = await liveDiffPlat.json();
  assert.equal(liveDiffPlatBody.mode, 'platform');
  assert.deepEqual(liveDiffPlatBody.divergentBehaviorIds, ['calc/sum']);

  // Live POST must be rejected with 405 Method Not Allowed (`UL-UI-007`)
  const postRes = await fetch(`${serveInfo.url}/api/v1/commits`, { method: 'POST' });
  assert.equal(postRes.status, 405);

  // Clean shutdown via SIGTERM -> exit code 0
  const exitCodeAfterTerm = await new Promise(resolvePromise => {
    serveChild.once('exit', code => resolvePromise(code));
    serveChild.kill('SIGTERM');
  });
  assert.equal(exitCodeAfterTerm, EXIT_CODES.OK);
});

// ---------------------------------------------------------------------------
// 3. Exit codes 2 & 5 + UL-CLI-006 (--json stdout/stderr strict separation) + UL-CLI-007 (dirty tree read-only)
// ---------------------------------------------------------------------------

test('종료 코드 2(더티 트리)·5(도구/러너 부재), UL-CLI-006(--json 스트림 분리), UL-CLI-007(더티 트리 읽기 전용 명령)', async t => {
  const { dir, commit } = createTempGitRepo(t, DEMO_REPO_FILES);

  // Initialize, collect L1, and run a scenario that prints a GitHub PAT-shaped token to stdout
  assert.equal((await spawnCli(['init', '--target', dir])).exitCode, EXIT_CODES.OK);
  assert.equal((await spawnCli(['collect', '--level', 'L1', '--target', dir])).exitCode, EXIT_CODES.OK);

  const store = openLensStore(dir);
  await store.saveScenario({
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'secret-stdout',
    label: 'Outputs secret-looking pattern',
    command: [process.execPath, '-e', 'console.log("token=ghp_1234567890abcdefghij1234567890")'],
  });
  assert.equal(
    (await spawnCli(['collect', '--level', 'L4', '--scenario', 'secret-stdout', '--target', dir]))
      .exitCode,
    EXIT_CODES.OK,
  );

  // Annotate + scaffold valid explanation so review/explain/report all have real data
  const recSet = await store.loadCommitRecords(commit);
  const obsRec = recSet.records.find(r => r.kind === 'observation');
  assert.ok(obsRec);
  await spawnCli([
    'annotate',
    'behavior',
    '--target',
    dir,
    '--id',
    'secret/log',
    '--label',
    'Logs token pattern',
  ]);
  await spawnCli([
    'annotate',
    'link',
    '--target',
    dir,
    '--behavior',
    'secret/log',
    '--kind',
    'observation',
    '--target-id',
    obsRec.id,
    '--confidence',
    'confirmed',
    '--evidence',
    obsRec.id,
    '--reason',
    'Observed stdout',
  ]);
  await spawnCli(['explain', '--scaffold', '--name', 'secret-exp', '--target', dir]);

  // Configure unavailable remote runner profile -> exit code 5
  const envCfg = await store.loadEnvConfig();
  await store.saveEnvConfig({
    ...envCfg,
    profiles: {
      ...envCfg.profiles,
      'remote-unavailable': { runner: 'remote', platform: 'linux-amd64' },
    },
  });
  const unavailRunner = await spawnCli([
    'collect',
    '--level',
    'L4',
    '--profile',
    'remote-unavailable',
    '--scenario',
    'secret-stdout',
    '--target',
    dir,
    '--json',
  ]);
  assert.equal(unavailRunner.exitCode, EXIT_CODES.ENVIRONMENT_ERROR);
  assert.equal(unavailRunner.stdout, '');
  assert.match(unavailRunner.stderr, /TOOL_UNAVAILABLE/);

  // Unknown adapter -> exit code 5
  const unavailAdapter = await spawnCli([
    'collect',
    '--level',
    'L1',
    '--adapter',
    'nonexistent-adapter',
    '--target',
    dir,
    '--json',
  ]);
  assert.equal(unavailAdapter.exitCode, EXIT_CODES.ENVIRONMENT_ERROR);
  assert.equal(unavailAdapter.stdout, '');
  assert.match(unavailAdapter.stderr, /TOOL_UNAVAILABLE/);

  // Non-static adapter under --level L1 -> SchemaError (exit code 3, no silent no-op)
  const l1DynamicAdapter = await spawnCli([
    'collect',
    '--level',
    'L1',
    '--adapter',
    'js-ts-dynamic',
    '--target',
    dir,
    '--json',
  ]);
  assert.equal(l1DynamicAdapter.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(l1DynamicAdapter.stdout, '');
  assert.match(l1DynamicAdapter.stderr, /SCHEMA_ERROR/);

  // UL-CLI-006: export --json with secret pattern -> stdout MUST be a single valid JSON object, warnings MUST go to stderr!
  const exportDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-secret-export-'));
  t.after(() => rmSync(exportDir, { recursive: true, force: true }));

  const exportRes = await spawnCli([
    'export',
    '--target',
    dir,
    '--commit',
    commit,
    '--out',
    exportDir,
    '--json',
  ]);
  assert.equal(exportRes.exitCode, EXIT_CODES.OK, exportRes.stderr);
  const exportParsed = JSON.parse(exportRes.stdout);
  assert.ok(exportParsed.warnings.length >= 1);
  assert.match(exportRes.stderr, /\[WARN\]/);
  assert.match(exportRes.stderr, /GitHub Personal Access Token/);

  // UL-CLI-006: report --json with secret pattern -> stdout single valid JSON, stderr carries warning
  const reportDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-secret-report-'));
  t.after(() => rmSync(reportDir, { recursive: true, force: true }));
  const reportRes = await spawnCli([
    'report',
    '--target',
    dir,
    '--commit',
    commit,
    '--format',
    'html',
    '--out',
    reportDir,
    '--json',
  ]);
  assert.equal(reportRes.exitCode, EXIT_CODES.OK, reportRes.stderr);
  const reportParsed = JSON.parse(reportRes.stdout);
  assert.ok(reportParsed.warningsCount >= 1);
  assert.match(reportRes.stderr, /\[WARN\]/);

  // UL-CLI-007: Make the working tree DIRTY (modify tracked file + add untracked file)!
  writeFileSync(join(dir, 'README.md'), '# Modified uncommitted README\n');
  writeFileSync(join(dir, 'scratch-untracked.txt'), 'untracked content\n');

  // collect MUST fail with exit code 2 (`IntegrityError`, `UL-CLI-003`)
  const dirtyCollect = await spawnCli(['collect', '--level', 'L1', '--target', dir, '--json']);
  assert.equal(dirtyCollect.exitCode, EXIT_CODES.INTEGRITY_ERROR);
  assert.equal(dirtyCollect.stdout, '');
  assert.match(dirtyCollect.stderr, /INTEGRITY_ERROR/);
  assert.match(dirtyCollect.stderr, /README\.md/);

  // Read-only commands MUST succeed with exit code 0 on the already-collected commit (`UL-CLI-007`)!
  const dirtyDoctor = await spawnCli(['doctor', '--target', dir, '--json']);
  assert.equal(dirtyDoctor.exitCode, EXIT_CODES.OK, dirtyDoctor.stderr);
  assert.equal(JSON.parse(dirtyDoctor.stdout).git.clean, false);

  const dirtyReview = await spawnCli(['review', '--target', dir, '--commit', commit, '--json']);
  assert.equal(dirtyReview.exitCode, EXIT_CODES.OK, dirtyReview.stderr);
  assert.equal(JSON.parse(dirtyReview.stdout).commit, commit);

  const dirtyExplain = await spawnCli([
    'explain',
    '--validate',
    '--target',
    dir,
    '--commit',
    commit,
    '--json',
  ]);
  assert.equal(dirtyExplain.exitCode, EXIT_CODES.OK, dirtyExplain.stderr);
  assert.equal(JSON.parse(dirtyExplain.stdout).ok, true);

  const dirtyExportDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-dirty-export-'));
  t.after(() => rmSync(dirtyExportDir, { recursive: true, force: true }));
  const dirtyExport = await spawnCli([
    'export',
    '--target',
    dir,
    '--commit',
    commit,
    '--out',
    dirtyExportDir,
    '--json',
  ]);
  assert.equal(dirtyExport.exitCode, EXIT_CODES.OK, dirtyExport.stderr);

  const dirtyReportDir = mkdtempSync(join(tmpdir(), 'unfold-lens-cli-dirty-report-'));
  t.after(() => rmSync(dirtyReportDir, { recursive: true, force: true }));
  const dirtyReport = await spawnCli([
    'report',
    '--target',
    dir,
    '--commit',
    commit,
    '--format',
    'md',
    '--out',
    dirtyReportDir,
    '--json',
  ]);
  assert.equal(dirtyReport.exitCode, EXIT_CODES.OK, dirtyReport.stderr);

  // In-process runCli test for serve on dirty working tree using AbortController
  const ac = new AbortController();
  let serveStdout = '';
  let serveFetchPromise = null;
  let serveStarted = false;
  const servePromise = runCli(
    ['serve', '--target', dir, '--commit', commit, '--port', '0', '--json'],
    {
      stdout: chunk => {
        serveStdout += chunk;
        if (serveStarted) return;
        try {
          const info = JSON.parse(serveStdout);
          if (info.url) {
            serveStarted = true;
            serveFetchPromise = fetch(`${info.url}/api/v1/commits/${commit}/view-model`)
              .then(res => {
                assert.equal(res.status, 200);
              })
              .finally(() => {
                ac.abort();
              });
          }
        } catch {
          // wait
        }
      },
      stderr: () => {},
      signal: ac.signal,
    },
  );
  const serveCode = await servePromise;
  if (serveFetchPromise) {
    await serveFetchPromise;
  }
  assert.equal(serveCode, EXIT_CODES.OK);
  assert.equal(JSON.parse(serveStdout).commit, commit);
});

// ---------------------------------------------------------------------------
// 4. In-process runCli test: review --strict exit 4 on conformance conflict + issues
// ---------------------------------------------------------------------------

test('runCli in-process: review --strict가 conformance conflict 및 dangling issue에서 종료 코드 4를 반환한다', async t => {
  const { dir, commit } = createTempGitRepo(t, DEMO_REPO_FILES);
  const store = openLensStore(dir);
  await store.init();

  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'doc/spec/01-calc.md', lines: [7, 7], specId: 'UL-CALC-001', specRevision: 1 },
    limits: [],
  });
  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/calc.mjs', lines: [1, 3] },
    limits: [],
  });
  const vPass = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'flaky case',
    evidenceIds: [codeRec.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });
  const vFail = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'specification', specificationId: docRec.id },
    condition: 'flaky case',
    evidenceIds: [codeRec.id],
    platform: 'linux-amd64',
    outcome: 'fail',
    limits: [],
  });
  for (const r of [docRec, codeRec, vPass, vFail]) {
    await store.putRecord(r);
  }
  await store.saveBehaviors(commit, [{ id: 'calc/flaky', label: 'Flaky behavior' }]);
  await store.saveLinks(commit, [
    {
      id: 'calc/flaky:spec',
      behaviorId: 'calc/flaky',
      kind: 'specification',
      targetId: docRec.id,
      confidence: 'confirmed',
      evidenceIds: [docRec.id],
      reason: 'Spec link',
    },
    {
      id: 'calc/flaky:vpass',
      behaviorId: 'calc/flaky',
      kind: 'verification',
      targetId: vPass.id,
      confidence: 'confirmed',
      evidenceIds: [codeRec.id],
      reason: 'Pass verdict',
    },
    {
      id: 'calc/flaky:vfail',
      behaviorId: 'calc/flaky',
      kind: 'verification',
      targetId: vFail.id,
      confidence: 'confirmed',
      evidenceIds: [codeRec.id],
      reason: 'Fail verdict',
    },
  ]);

  let outDefault = '';
  const codeDefault = await runCli(['review', '--target', dir, '--json'], {
    stdout: s => {
      outDefault += s;
    },
    stderr: () => {},
  });
  assert.equal(codeDefault, EXIT_CODES.OK);
  const revDefault = JSON.parse(outDefault);
  assert.equal(revDefault.behaviors[0].conformanceConflicts.length, 1);

  let outStrict = '';
  const codeStrict = await runCli(['review', '--strict', '--target', dir, '--json'], {
    stdout: s => {
      outStrict += s;
    },
    stderr: () => {},
  });
  assert.equal(codeStrict, EXIT_CODES.GATE_FAILED);
  assert.equal(JSON.parse(outStrict).behaviors[0].conformanceConflicts.length, 1);
});
