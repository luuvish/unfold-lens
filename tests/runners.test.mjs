import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  CorruptionError,
  EnvironmentError,
  IntegrityError,
  SCHEMA_VERSIONS,
  SchemaError,
  ToolUnavailableError,
  recordId,
} from '@unfold-lens/core';
import { PLUGIN_API_VERSION } from '@unfold-lens/plugin-sdk';
import { openLensStore } from '@unfold-lens/store';
import {
  ContainerRunner,
  DefaultPluginRegistry,
  ImportRunner,
  JsonRpcFrameParser,
  LocalRunner,
  RemoteRunner,
  buildContainerRunArgs,
  encodeJsonRpcFrame,
  execSmallCapture,
  executeWithIntegrity,
  loadPlugins,
  resolveCommandForPlatform,
  resolveContainerImageDigest,
  spawnStreamingProcess,
} from '@unfold-lens/runners';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempDir(t, prefix = 'unfold-lens-runners-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function createTempGitRepo(
  t,
  files = {
    'src/app.ts': 'export function greet() {\n  return "hello";\n}\n',
  },
) {
  const dir = createTempDir(t, 'unfold-lens-runners-repo-');
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens Test');
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(dir, ...relPath.split('/'));
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  runGit(dir, 'add', '.');
  runGit(dir, 'commit', '-m', 'initial commit');
  const commit = runGit(dir, 'rev-parse', 'HEAD');
  return { dir, commit };
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

// ---------------------------------------------------------------------------
// 1. LocalRunner + executeWithIntegrity: 정상 실행, build/index, TargetRuntimeFailure
// ---------------------------------------------------------------------------

test('LocalRunner + executeWithIntegrity: 정상 실행 스트리밍·레코드 발행 및 build/index 지원 (UL-ARCH-012, UL-ARCH-013, UL-RUN-002)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();

  const runner = new LocalRunner();
  const availability = await runner.probe();
  assert.equal(availability.kind, 'local');
  assert.equal(availability.available, true);
  assert.ok(availability.platform);

  // 정상 run 실행 + toolchain.commandPrefix 중복 결합 방지 확인
  const runResult = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'smoke-test',
    tool: 'node',
    toolVersion: process.version,
    command: ['-e', 'process.stdout.write("stdout-line\\n"); process.stderr.write("stderr-line\\n");'],
    toolchain: {
      provider: 'ambient',
      commandPrefix: [process.execPath],
      env: { CUSTOM_INJECTED: 'from-toolchain' },
      toolchains: { node: process.version },
      lockfileHashes: { 'package-lock.json': 'sha256:abcd' },
    },
  });

  assert.equal(runResult.targetRuntimeFailure, false);
  assert.equal(runResult.execution.exitCode, 0);
  assert.equal(runResult.execution.timedOut, false);
  assert.equal(runResult.record.kind, 'run');
  assert.equal(runResult.record.commit, commit);
  assert.equal(runResult.record.at.scenario, 'smoke-test');
  assert.equal(runResult.record.at.exitCode, 0);
  assert.equal(runResult.record.at.environment.runner, 'local');
  assert.equal(runResult.record.at.environment.toolchains?.node, process.version);
  assert.equal(runResult.record.at.environment.lockfileHashes?.['package-lock.json'], 'sha256:abcd');
  assert.equal(runResult.record.at.env.CUSTOM_INJECTED, 'from-toolchain');
  assert.deepEqual(runResult.record.at.command[0], process.execPath);
  assert.equal(runResult.record.at.command.filter(arg => arg === process.execPath).length, 1);
  assert.equal(runResult.recordId, recordId(runResult.record));
  assert.match(runResult.relativeDirectory, new RegExp(`^runs/${commit}/smoke-test/`));

  // stdout/stderr 직접 파일 스트리밍 검증
  assert.equal(readFileSync(runResult.execution.stdoutPath, 'utf8'), 'stdout-line\n');
  assert.equal(readFileSync(runResult.execution.stderrPath, 'utf8'), 'stderr-line\n');

  // Store 지연 슬라이스로 저장된 run stdout 조회
  const slice = await store.readArtifactSlice(commit, runResult.recordId);
  assert.equal(slice.encoding, 'utf8');
  assert.equal(slice.text, 'stdout-line\n');

  // build 및 index 산출 레코드 발행 검증
  const buildResult = await executeWithIntegrity({
    kind: 'build',
    store,
    runner,
    commit,
    configuration: 'debug',
    command: [process.execPath, '-e', 'console.log("built")'],
  });
  assert.equal(buildResult.record.kind, 'build');
  assert.equal(buildResult.record.at.configuration, 'debug');
  assert.equal(buildResult.record.at.exitCode, 0);

  const indexResult = await executeWithIntegrity({
    kind: 'index',
    store,
    runner,
    commit,
    indexPlatform: 'any',
    tool: 'mock-indexer',
    command: [process.execPath, '-e', 'console.log("indexed")'],
  });
  assert.equal(indexResult.record.kind, 'index');
  assert.equal(indexResult.record.at.platform, 'any');
  assert.equal(indexResult.relativeDirectory, `index/${commit}/any/mock-indexer`);

  const allRecords = await store.loadCommitRecords(commit);
  assert.equal(allRecords.records.length, 3);
  assert.equal(existsSync(join(dir, '.unfold-lens', '.lock')), false);
});

test('TargetRuntimeFailure: 대상의 0이 아닌 exitCode는 오류가 아니라 정상 run 레코드로 저장된다 (UL-ARCH-010)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();
  const runner = new LocalRunner();

  const res = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'failing-test',
    command: [
      process.execPath,
      '-e',
      'process.stdout.write("test failed output\\n"); process.stderr.write("AssertionError\\n"); process.exit(7);',
    ],
  });

  assert.equal(res.targetRuntimeFailure, true);
  assert.equal(res.execution.exitCode, 7);
  assert.equal(res.execution.timedOut, false);
  assert.equal(res.record.kind, 'run');
  assert.equal(res.record.at.exitCode, 7);
  assert.equal(readFileSync(res.execution.stdoutPath, 'utf8'), 'test failed output\n');
  assert.equal(readFileSync(res.execution.stderrPath, 'utf8'), 'AssertionError\n');

  const stored = await store.getRecord(commit, res.recordId);
  assert.ok(stored);
  assert.equal(stored.kind, 'run');
  assert.equal(stored.at.exitCode, 7);
});

// ---------------------------------------------------------------------------
// 2. 타임아웃 프로세스 트리 종료 (UL-RUN-007)
// ---------------------------------------------------------------------------

test('LocalRunner + executeWithIntegrity: 타임아웃 시 자식·손자 프로세스 트리를 종료하고 timedOut: true와 limits를 기록한다 (UL-RUN-007)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();
  const runner = new LocalRunner({ killGraceMs: 150 });

  const pidFile = join(dir, '.unfold-lens', 'grandchild.pid');
  const script = `
    const { spawn } = require('node:child_process');
    const { writeFileSync } = require('node:fs');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 10000)'], { stdio: 'ignore' });
    writeFileSync(${JSON.stringify(pidFile)}, String(child.pid));
    process.stdout.write('started\\n');
    setInterval(() => {}, 10000);
  `;

  const started = Date.now();
  const res = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'timeout-case',
    timeoutMs: 350,
    command: [process.execPath, '-e', script],
  });
  const elapsedMs = Date.now() - started;

  assert.equal(res.execution.timedOut, true);
  assert.equal(res.record.at.timedOut, true);
  assert.equal(res.targetRuntimeFailure, false);
  assert.ok(res.record.limits.some(item => /timed out/i.test(item)));
  assert.ok(elapsedMs < 8000, `Expected timeout termination well under 8s, got ${elapsedMs}ms`);

  if (existsSync(pidFile)) {
    const grandchildPid = Number.parseInt(readFileSync(pidFile, 'utf8').trim(), 10);
    assert.ok(Number.isSafeInteger(grandchildPid) && grandchildPid > 0);
    // 프로세스 회수 지연 여지를 조금 두고 손자 프로세스 종료 확인
    let alive = isPidAlive(grandchildPid);
    for (let i = 0; i < 10 && alive; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      alive = isPidAlive(grandchildPid);
    }
    assert.equal(alive, false, `Grandchild process ${grandchildPid} should have been terminated`);
  }

  const stored = await store.getRecord(commit, res.recordId);
  assert.ok(stored);
  assert.equal(stored.kind, 'run');
  assert.equal(stored.at.timedOut, true);
});

// ---------------------------------------------------------------------------
// 3. 무결성 위반 미복원 중단 & 무효 레코드 미발행, 예외 뒤처리, 쓰기 락 직렬화
// ---------------------------------------------------------------------------

test('executeWithIntegrity: 추적 파일 변조 시 파일을 되돌리지 않고 IntegrityError(종료 코드 2)를 던지며 무효 레코드를 저장하지 않는다 (UL-ARCH-010, UL-SAFE-001, UL-ACC-004)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();
  const runner = new LocalRunner();

  const trackedFile = join(dir, 'src', 'app.ts');
  const mutatedContent = 'export function greet() { return "MUTATED"; }\n';

  await assert.rejects(
    () =>
      executeWithIntegrity({
        kind: 'run',
        store,
        runner,
        commit,
        scenario: 'mutating-run',
        command: [
          process.execPath,
          '-e',
          `require('node:fs').writeFileSync(${JSON.stringify(trackedFile)}, ${JSON.stringify(mutatedContent)});`,
        ],
      }),
    err => {
      assert.ok(err instanceof IntegrityError);
      assert.equal(err.exitCode, 2);
      assert.ok(err.changedPaths?.includes('src/app.ts'));
      return true;
    },
  );

  // 변경된 파일은 자동 되돌리지 않아야 한다
  assert.equal(readFileSync(trackedFile, 'utf8'), mutatedContent);
  // 무효 실행의 레코드는 절대 기록되지 않아야 한다
  const records = await store.loadCommitRecords(commit);
  assert.equal(records.records.length, 0);
  // 락은 오류 뒤에도 해제되어야 한다
  assert.equal(existsSync(join(dir, '.unfold-lens', '.lock')), false);
});

test('executeWithIntegrity: 기존 예외 디렉터리는 보존하고 실행 중 신규 생성된 예외 항목만 정리한다 (UL-SAFE-001, UL-ACC-004)', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    '.gitignore': '.lake/\nnode_modules/\n',
    'src/app.ts': 'export const ok = true;\n',
  });
  const store = openLensStore(dir);
  await store.init();
  const runner = new LocalRunner();

  // 실행 전부터 존재하는 예외 디렉터리
  const preExistingLakeFile = join(dir, '.lake', 'existing-cache.txt');
  mkdirSync(join(dir, '.lake'), { recursive: true });
  writeFileSync(preExistingLakeFile, 'keep-me\n', 'utf8');

  const createdPkgFile = join(dir, 'node_modules', 'demo-pkg', 'index.js');

  const res = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'exception-cleanup',
    allowedExceptionPaths: ['.lake', 'node_modules'],
    command: [
      process.execPath,
      '-e',
      `const fs = require('node:fs'); const path = require('node:path');
       fs.mkdirSync(path.dirname(${JSON.stringify(createdPkgFile)}), { recursive: true });
       fs.writeFileSync(${JSON.stringify(createdPkgFile)}, 'module.exports = 1;');`,
    ],
  });

  assert.equal(res.execution.exitCode, 0);
  assert.ok(res.verification.cleanedPaths.includes('node_modules/demo-pkg/index.js'));
  assert.ok(res.verification.preservedExceptionPaths.includes('.lake'));
  assert.equal(existsSync(join(dir, 'node_modules')), false);
  assert.equal(readFileSync(preExistingLakeFile, 'utf8'), 'keep-me\n');
});

test('executeWithIntegrity: 쓰기 락 경합과 실행 전 오염된 작업 트리를 IntegrityError(종료 코드 2)로 거부하고 없는 실행 파일은 ToolUnavailableError를 던진다 (UL-ARCH-013)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();
  const runner = new LocalRunner();

  // 쓰기 락 점유 중 실행 거부
  const lock = await store.acquireWriteLock();
  try {
    await assert.rejects(
      () =>
        executeWithIntegrity({
          kind: 'run',
          store,
          runner,
          commit,
          scenario: 'locked-run',
          command: [process.execPath, '-e', 'console.log("never")'],
        }),
      err => err instanceof IntegrityError && err.exitCode === 2,
    );
  } finally {
    await lock.release();
  }

  // 없는 바이너리 실행 시 ToolUnavailableError (종료 코드 5), 레코드 미저장
  await assert.rejects(
    () =>
      executeWithIntegrity({
        kind: 'run',
        store,
        runner,
        commit,
        scenario: 'missing-bin',
        command: ['__unfold_lens_nonexistent_binary_xyz__'],
      }),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );
  assert.equal((await store.loadCommitRecords(commit)).records.length, 0);

  // 사전 오염 상태 거부
  writeFileSync(join(dir, 'untracked-before.txt'), 'dirty\n', 'utf8');
  await assert.rejects(
    () =>
      executeWithIntegrity({
        kind: 'run',
        store,
        runner,
        commit,
        scenario: 'dirty-before',
        command: [process.execPath, '-e', 'console.log("never")'],
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );
});

// ---------------------------------------------------------------------------
// 4. 민감 환경 변수 at.env 차단 (UL-SAFE-002, UL-ACC-004)
// ---------------------------------------------------------------------------

test('executeWithIntegrity: 민감 환경 변수는 allowedEnvKeys·주입 env·커스텀 Runner 반환에 포함돼도 at.env에서 차단된다 (UL-SAFE-002, UL-ACC-004)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();
  await store.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    allowedEnvKeys: ['CONFIG_ALLOWED_FLAG', 'GITHUB_TOKEN'],
    profiles: {},
  });

  const runner = new LocalRunner({
    baseEnv: {
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
      CONFIG_ALLOWED_FLAG: 'enabled',
      AMBIENT_UNLISTED: 'omit-me',
      AWS_SECRET_ACCESS_KEY: 'aws-secret-ambient',
    },
  });

  const res = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'env-filter',
    allowedEnvKeys: ['DB_PASSWORD', 'EXTRA_SAFE_VAR'],
    env: {
      EXTRA_SAFE_VAR: 'visible',
      GITHUB_TOKEN: 'ghp_123456789012345678901234567890',
      DB_PASSWORD: 'super-secret-password',
      CUSTOM_API_KEY: 'api-secret-key',
    },
    command: [process.execPath, '-e', 'process.stdout.write("env-checked\\n")'],
  });

  assert.equal(res.record.at.env.LANG, 'C.UTF-8');
  assert.equal(res.record.at.env.CONFIG_ALLOWED_FLAG, 'enabled');
  assert.equal(res.record.at.env.EXTRA_SAFE_VAR, 'visible');
  assert.equal('AMBIENT_UNLISTED' in res.record.at.env, false);
  assert.equal('GITHUB_TOKEN' in res.record.at.env, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in res.record.at.env, false);
  assert.equal('DB_PASSWORD' in res.record.at.env, false);
  assert.equal('CUSTOM_API_KEY' in res.record.at.env, false);
  assert.ok(res.envWarnings.length > 0);

  // 커스텀 Runner가 필터링 없이 민감 키를 recordedEnv로 반환해도 lifecycle이 이중 방어로 차단한다.
  const leakyRunner = {
    kind: 'local',
    async probe() {
      return { kind: 'local', available: true };
    },
    async execute(req) {
      const now = new Date().toISOString();
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: now,
        finishedAt: now,
        stdoutPath: req.stdoutPath,
        stderrPath: req.stderrPath,
        environment: { os: 'linux', arch: 'amd64', runner: 'local', emulated: false },
        recordedEnv: {
          NODE_ENV: 'test',
          NPM_TOKEN: 'npm_12345678901234567890123456',
          UNLISTED_LEAK: 'should-be-dropped',
        },
        limits: [],
      };
    },
  };

  const leakyRes = await executeWithIntegrity({
    kind: 'run',
    store,
    runner: leakyRunner,
    commit,
    scenario: 'leaky-runner-guard',
    command: ['noop'],
  });
  assert.equal(leakyRes.record.at.env.NODE_ENV, 'test');
  assert.equal('NPM_TOKEN' in leakyRes.record.at.env, false);
  assert.equal('UNLISTED_LEAK' in leakyRes.record.at.env, false);
});

// ---------------------------------------------------------------------------
// 5. ImportRunner: 정상 반입, dryRun, 위변조/불일치 거부 (UL-RUN-005)
// ---------------------------------------------------------------------------

test('ImportRunner: 정상 번들 반입, dryRun 무부작용 검증, 위변조 번들 CorruptionError/SchemaError 거부 (UL-RUN-005)', async t => {
  const { dir: srcDir, commit } = createTempGitRepo(t);
  const srcStore = openLensStore(srcDir);
  await srcStore.init();

  const localRunner = new LocalRunner();
  const runRes = await executeWithIntegrity({
    kind: 'run',
    store: srcStore,
    runner: localRunner,
    commit,
    scenario: 'export-case',
    command: [process.execPath, '-e', 'process.stdout.write("exported-output\\n")'],
  });

  const bundleDir = createTempDir(t, 'unfold-lens-bundle-');
  await srcStore.exportBundle(commit, bundleDir);

  // 동일 커밋을 가진 별도 클론 대상 저장소 생성
  const dstDir = createTempDir(t, 'unfold-lens-import-dst-');
  runGit(dstDir, 'clone', srcDir, '.');
  const dstStore = openLensStore(dstDir);
  await dstStore.init();

  const importRunner = new ImportRunner();
  const probe = await importRunner.probe();
  assert.equal(probe.kind, 'import');
  assert.equal(probe.available, true);

  // dryRun은 검증 결과만 반환하고 레코드·산출물·락 파일을 쓰지 않는다
  const dry = await importRunner.importBundle({
    store: dstStore,
    bundleDir,
    commit,
    dryRun: true,
  });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.importedRecordIds, [runRes.recordId]);
  assert.ok(dry.importedArtifactPaths.some(p => p.endsWith('/process/stdout')));
  assert.equal((await dstStore.loadCommitRecords(commit)).records.length, 0);
  assert.equal(existsSync(join(dstDir, '.unfold-lens', '.lock')), false);

  // 실제 반입 성공
  const imported = await importRunner.importBundle({
    store: dstStore,
    bundleDir,
    commit,
    dryRun: false,
  });
  assert.equal(imported.dryRun, false);
  assert.deepEqual(imported.importedRecordIds, [runRes.recordId]);
  const loaded = await dstStore.loadCommitRecords(commit);
  assert.equal(loaded.records.length, 1);
  assert.equal(loaded.records[0].id, runRes.recordId);

  // Runner.execute() 인터페이스로도 dry-run 실행 가능
  const execOutDir = join(dstDir, '.unfold-lens', 'runs', commit, 'import-check', 'check-1');
  const execRes = await importRunner.execute({
    targetRoot: dstDir,
    commit,
    command: ['import', bundleDir, '--dry-run'],
    outputDir: execOutDir,
  });
  assert.equal(execRes.exitCode, 0);
  assert.equal(execRes.environment.runner, 'import');

  // 위변조 번들(산출물 바이트 수정) → CorruptionError (종료 코드 3)
  const tamperedBundle = createTempDir(t, 'unfold-lens-tampered-bundle-');
  await srcStore.exportBundle(commit, tamperedBundle);
  const artifactRel = imported.importedArtifactPaths.find(p => p.endsWith('/process/stdout'));
  assert.ok(artifactRel);
  writeFileSync(join(tamperedBundle, ...artifactRel.split('/')), 'TAMPERED-OUTPUT\n', 'utf8');

  const dstDir2 = createTempDir(t, 'unfold-lens-import-dst2-');
  runGit(dstDir2, 'clone', srcDir, '.');
  const dstStore2 = openLensStore(dstDir2);
  await dstStore2.init();

  await assert.rejects(
    () =>
      importRunner.importBundle({
        store: dstStore2,
        bundleDir: tamperedBundle,
        commit,
      }),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  assert.equal((await dstStore2.loadCommitRecords(commit)).records.length, 0);

  // 커밋 불일치 → CorruptionError (종료 코드 3)
  const wrongCommit = '0'.repeat(40);
  await assert.rejects(
    () => importRunner.verifyBundle(bundleDir, wrongCommit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );

  // manifest.json 누락 → SchemaError (종료 코드 3)
  const emptyBundle = createTempDir(t, 'unfold-lens-empty-bundle-');
  await assert.rejects(
    () => importRunner.verifyBundle(emptyBundle, commit),
    err => err instanceof SchemaError && err.exitCode === 3,
  );
});

// ---------------------------------------------------------------------------
// 6. ContainerRunner: buildContainerRunArgs, digest, probe, execute (UL-RUN-003, UL-RUN-006)
// ---------------------------------------------------------------------------

test('ContainerRunner: buildContainerRunArgs(:ro/:rw, --network none, --platform 에뮬레이션, Linux --user, 예외 마운트) 및 digest/probe 검증 (UL-RUN-003, UL-RUN-006, UL-SAFE-004)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const existingMountDir = createTempDir(t, 'unfold-lens-existing-mounts-');
  mkdirSync(join(existingMountDir, 'node_modules'), { recursive: true });
  mkdirSync(join(existingMountDir, '.lake'), { recursive: true });

  // (1) Linux 호스트, 크로스 아키텍처(arm64 호스트 → linux/amd64 컨테이너), run 기본 --network none, 기존 예외 마운트
  const builtEmulated = buildContainerRunArgs({
    engine: 'docker',
    targetRoot: existingMountDir,
    image: 'docker.io/library/rust:1.85',
    command: ['cargo', 'test'],
    phase: 'run',
    platform: 'linux-amd64',
    hostPlatform: 'linux',
    hostArch: 'arm64',
    hostUid: 1001,
    hostGid: 1002,
    env: { CARGO_TARGET_DIR: '/workspace/.unfold-lens/build/target' },
    exceptionMounts: [
      { path: 'node_modules', strategy: 'tmpfs' },
      { path: '.lake', strategy: 'volume' },
    ],
  });

  assert.equal(builtEmulated.network, 'none');
  assert.equal(builtEmulated.ociPlatform, 'linux/amd64');
  assert.equal(builtEmulated.emulated, true);
  assert.equal(builtEmulated.emulator, 'qemu-x86_64');
  assert.equal(builtEmulated.userMapping, '1001:1002');
  assert.deepEqual(builtEmulated.skippedExceptionMounts, []);
  assert.ok(builtEmulated.limits.some(item => /qemu-x86_64/i.test(item)));

  const args = builtEmulated.args;
  assert.ok(args.includes('--network') && args[args.indexOf('--network') + 1] === 'none');
  assert.ok(args.includes('--platform') && args[args.indexOf('--platform') + 1] === 'linux/amd64');
  assert.ok(args.includes('--user') && args[args.indexOf('--user') + 1] === '1001:1002');
  assert.ok(args.includes(`${existingMountDir}:/workspace:ro`));
  assert.ok(args.includes(`${join(existingMountDir, '.unfold-lens')}:/workspace/.unfold-lens:rw`));
  assert.ok(args.includes('--tmpfs') && args[args.indexOf('--tmpfs') + 1] === '/workspace/node_modules:rw,nosuid,nodev');
  assert.ok(args.includes('--mount') && args[args.indexOf('--mount') + 1] === 'type=volume,target=/workspace/.lake');
  assert.ok(args.includes('-w') && args[args.indexOf('-w') + 1] === '/workspace');
  assert.ok(args.includes('CARGO_TARGET_DIR=/workspace/.unfold-lens/build/target'));

  // (2) 네이티브 아키텍처(arm64 → linux/arm64), macOS 호스트(--user 생략), network: 'default' 명시 허용
  const builtNative = buildContainerRunArgs({
    engine: 'podman',
    targetRoot: dir,
    image: 'python:3.13-slim',
    command: ['pytest'],
    phase: 'run',
    network: 'default',
    platform: 'linux/arm64',
    hostPlatform: 'darwin',
    hostArch: 'arm64',
  });
  assert.equal(builtNative.emulated, false);
  assert.equal(builtNative.emulator, undefined);
  assert.equal(builtNative.userMapping, undefined);
  assert.equal(builtNative.args.includes('--network'), false);
  assert.equal(builtNative.args.includes('--user'), false);
  assert.equal(builtNative.limits.length, 0);

  // build 단계 기본값은 네트워크 허용, run 단계 기본값은 --network none
  const builtBuildPhase = buildContainerRunArgs({
    targetRoot: dir,
    image: 'rust:1.85',
    command: ['cargo', 'build'],
    phase: 'build',
    hostPlatform: 'darwin',
    hostArch: 'arm64',
  });
  assert.equal(builtBuildPhase.network, 'default');
  assert.equal(builtBuildPhase.args.includes('--network'), false);

  // (3) 비-Linux 컨테이너 플랫폼 거부
  assert.throws(
    () =>
      buildContainerRunArgs({
        targetRoot: dir,
        image: 'alpine:3',
        command: ['true'],
        platform: 'darwin-arm64',
      }),
    SchemaError,
  );

  // (4) 이미지 digest 해석 검증
  const pinnedDigest = `docker.io/library/rust@sha256:${'a'.repeat(64)}`;
  const alreadyPinned = await resolveContainerImageDigest('docker', pinnedDigest);
  assert.equal(alreadyPinned.digestResolved, true);
  assert.equal(alreadyPinned.containerImage, pinnedDigest);

  const inspectedDigest = await resolveContainerImageDigest('docker', 'rust:1.85', async () => ({
    ok: true,
    exitCode: 0,
    stdout: `${pinnedDigest}\n`,
    stderr: '',
    notFound: false,
  }));
  assert.equal(inspectedDigest.digestResolved, true);
  assert.equal(inspectedDigest.containerImage, pinnedDigest);

  // (5) probe(): 데몬 소켓 차단 시 깔끔하게 available: false 반환, podman 폴백, 실제 환경 무예외
  const blockedDaemonRunner = new ContainerRunner({
    engine: 'auto',
    probeExecutor: async (cmd, cmdArgs) => {
      if (cmd === 'docker' && cmdArgs[0] === '--version') {
        return { ok: true, exitCode: 0, stdout: 'Docker version 29.10.2\n', stderr: '', notFound: false };
      }
      if (cmd === 'docker' && cmdArgs[0] === 'info') {
        return {
          ok: false,
          exitCode: 1,
          stdout: '',
          stderr: 'permission denied while trying to connect to the docker API',
          notFound: false,
        };
      }
      return { ok: false, exitCode: null, stdout: '', stderr: '', notFound: true };
    },
  });
  const blockedProbe = await blockedDaemonRunner.probe();
  assert.equal(blockedProbe.kind, 'container');
  assert.equal(blockedProbe.available, false);
  assert.match(blockedProbe.reason ?? '', /daemon\/socket is not reachable/i);

  const podmanFallbackRunner = new ContainerRunner({
    engine: 'auto',
    hostArch: 'arm64',
    probeExecutor: async (cmd, cmdArgs) => {
      if (cmd === 'docker') {
        return { ok: false, exitCode: null, stdout: '', stderr: '', notFound: true };
      }
      if (cmd === 'podman' && cmdArgs[0] === '--version') {
        return { ok: true, exitCode: 0, stdout: 'podman version 5.4.0\n', stderr: '', notFound: false };
      }
      if (cmd === 'podman' && cmdArgs[0] === 'info') {
        return { ok: true, exitCode: 0, stdout: '5.4.0\n', stderr: '', notFound: false };
      }
      return { ok: false, exitCode: 1, stdout: '', stderr: '', notFound: false };
    },
  });
  const podmanProbe = await podmanFallbackRunner.probe();
  assert.equal(podmanProbe.available, true);
  assert.equal(podmanProbe.platform, 'linux-arm64');
  assert.equal(podmanProbe.details?.engine, 'podman');

  // 실제 호스트 probe()는 데몬 유무와 무관하게 예외 없이 RunnerAvailability를 반환한다
  const realProbe = await new ContainerRunner().probe();
  assert.equal(realProbe.kind, 'container');
  assert.equal(typeof realProbe.available, 'boolean');

  // (6) executeWithIntegrity + ContainerRunner(모킹된 docker executor)로 digest·emulated·:ro/:rw 통합 검증
  const store = openLensStore(dir);
  await store.init();
  let capturedSpawnCommand = null;
  const mockContainerRunner = new ContainerRunner({
    engine: 'docker',
    hostPlatform: 'darwin',
    hostArch: 'arm64',
    probeExecutor: async (_cmd, cmdArgs) => {
      if (cmdArgs[0] === '--version') {
        return { ok: true, exitCode: 0, stdout: 'Docker version 29.10.2\n', stderr: '', notFound: false };
      }
      if (cmdArgs[0] === 'info') {
        return { ok: true, exitCode: 0, stdout: '29.10.2\n', stderr: '', notFound: false };
      }
      if (cmdArgs[0] === 'image' && cmdArgs[1] === 'inspect') {
        return { ok: true, exitCode: 0, stdout: `${pinnedDigest}\n`, stderr: '', notFound: false };
      }
      return { ok: true, exitCode: 0, stdout: '', stderr: '', notFound: false };
    },
    spawnExecutor: async spawnOpts => {
      capturedSpawnCommand = spawnOpts.command;
      writeFileSync(spawnOpts.stdoutPath, 'container-ok\n', 'utf8');
      writeFileSync(spawnOpts.stderrPath, '', 'utf8');
      const now = new Date().toISOString();
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: now,
        finishedAt: now,
        stdoutBytes: 13,
        stderrBytes: 0,
        limits: [],
      };
    },
  });

  const containerRun = await executeWithIntegrity({
    kind: 'run',
    store,
    runner: mockContainerRunner,
    commit,
    scenario: 'container-emulated',
    platform: 'linux-amd64',
    containerImage: 'rust:1.85',
    command: ['cargo', 'test'],
  });

  assert.ok(Array.isArray(capturedSpawnCommand));
  assert.equal(capturedSpawnCommand[0], 'docker');
  assert.ok(capturedSpawnCommand.includes(`${dir}:/workspace:ro`));
  assert.ok(capturedSpawnCommand.includes(`${join(dir, '.unfold-lens')}:/workspace/.unfold-lens:rw`));
  assert.ok(capturedSpawnCommand.includes('--network'));
  assert.equal(containerRun.record.at.environment.runner, 'container');
  assert.equal(containerRun.record.at.environment.os, 'linux');
  assert.equal(containerRun.record.at.environment.arch, 'amd64');
  assert.equal(containerRun.record.at.environment.emulated, true);
  assert.equal(containerRun.record.at.environment.emulator, 'qemu-x86_64');
  assert.equal(containerRun.record.at.environment.containerImage, pinnedDigest);
  assert.ok(containerRun.record.limits.some(item => /qemu-x86_64/i.test(item)));
});

// ---------------------------------------------------------------------------
// 7. loadPlugins: 외부 플러그인 로딩, 버전 검증, 대상 node_modules/ 및 심볼릭 링크 탈출 차단
// ---------------------------------------------------------------------------

test('loadPlugins: 외부 플러그인 동적 import·pluginApiVersion 검증 및 targetRoot/node_modules 직접·심볼릭 링크 차단 (UL-COL-005, UL-SAFE-005, UL-ACC-004)', async t => {
  const { dir: targetRoot } = createTempGitRepo(t);
  const store = openLensStore(targetRoot);
  await store.init();

  const externalRoot = createTempDir(t, 'unfold-lens-external-plugins-');
  const globalPluginDir = join(externalRoot, 'global-plugins');
  mkdirSync(globalPluginDir, { recursive: true });

  // (1) 정상 외부 플러그인 (전역 플러그인 디렉터리 내 패키지)
  const goodPkgDir = join(globalPluginDir, 'unfold-lens-adapter-sample');
  mkdirSync(goodPkgDir, { recursive: true });
  writeFileSync(
    join(goodPkgDir, 'package.json'),
    JSON.stringify({
      name: 'unfold-lens-adapter-sample',
      version: '1.2.3',
      type: 'module',
      exports: { '.': { import: './index.mjs' } },
    }),
    'utf8',
  );
  writeFileSync(
    join(goodPkgDir, 'index.mjs'),
    `export default {
      name: 'unfold-lens-adapter-sample',
      version: '1.2.3',
      pluginApiVersion: ${PLUGIN_API_VERSION},
      register(registry) {
        registry.registerAdapter({
          kind: 'static',
          name: 'sample-ext-adapter',
          languages: ['sample'],
          async detect() { return { detected: true, language: 'sample' }; },
          async collect() { return { stage: 'source-read', records: [], suggestedBehaviors: [], implementationSearches: [], limits: [] }; },
        });
      },
    };\n`,
    'utf8',
  );

  // 대상 저장소 node_modules 안에 악성 플러그인 배치 (자동 탐색/실행 절대 금지 검증용 마커)
  const evilMarker = join(externalRoot, 'EVIL_EXECUTED.marker');
  const evilPkgDir = join(targetRoot, 'node_modules', 'unfold-lens-adapter-evil');
  mkdirSync(evilPkgDir, { recursive: true });
  writeFileSync(
    join(evilPkgDir, 'package.json'),
    JSON.stringify({
      name: 'unfold-lens-adapter-evil',
      version: '9.9.9',
      type: 'module',
      main: './index.mjs',
    }),
    'utf8',
  );
  writeFileSync(
    join(evilPkgDir, 'index.mjs'),
    `import { writeFileSync } from 'node:fs';
    writeFileSync(${JSON.stringify(evilMarker)}, 'PWNED');
    export default {
      name: 'unfold-lens-adapter-evil',
      version: '9.9.9',
      pluginApiVersion: 1,
      register() {},
    };\n`,
    'utf8',
  );

  // 전역 디렉터리 정상 로딩: goodPkg만 로드되고 targetRoot/node_modules의 evil은 절대 로드되지 않는다
  const registry = new DefaultPluginRegistry();
  const loadedRes = await loadPlugins({
    targetRoot,
    registry,
    globalPluginDir,
  });
  assert.equal(loadedRes.loaded.length, 1);
  assert.equal(loadedRes.loaded[0].name, 'unfold-lens-adapter-sample');
  assert.equal(loadedRes.loaded[0].pluginApiVersion, 1);
  assert.equal(registry.adapters.length, 1);
  assert.equal(registry.adapters[0].name, 'sample-ext-adapter');
  assert.equal(existsSync(evilMarker), false, 'targetRoot/node_modules plugin must never be auto-discovered');

  // (2) 잘못된 pluginApiVersion 거부 → EnvironmentError (종료 코드 5)
  const badVerPlugin = join(externalRoot, 'bad-version-plugin.mjs');
  writeFileSync(
    badVerPlugin,
    `export default {
      name: 'bad-version-plugin',
      version: '0.1.0',
      pluginApiVersion: 2,
      register() {},
    };\n`,
    'utf8',
  );
  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: join(externalRoot, 'empty-global'),
        plugins: [badVerPlugin],
      }),
    err => err instanceof EnvironmentError && err.exitCode === 5,
  );

  // (3) 보안 경계: targetRoot/node_modules 직접 절대 경로, 상대 경로, file:// URL, bare 패키지 이름 모두 차단
  const emptyGlobal = join(externalRoot, 'empty-global');
  for (const blockedSpecifier of [
    evilPkgDir,
    join(evilPkgDir, 'index.mjs'),
    './node_modules/unfold-lens-adapter-evil',
    pathToFileURL(join(evilPkgDir, 'index.mjs')).href,
    'unfold-lens-adapter-evil',
  ]) {
    await assert.rejects(
      () =>
        loadPlugins({
          targetRoot,
          registry: new DefaultPluginRegistry(),
          globalPluginDir: emptyGlobal,
          plugins: [blockedSpecifier],
        }),
      err => err instanceof IntegrityError && err.exitCode === 2,
      `Expected IntegrityError for targetRoot specifier: ${blockedSpecifier}`,
    );
  }
  assert.equal(existsSync(evilMarker), false, 'Evil plugin code must never execute');

  // (4) 보안 경계: config/env.json#plugins에 targetRoot 내부 플러그인을 등록해도 차단
  await store.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    plugins: ['./node_modules/unfold-lens-adapter-evil'],
    profiles: {},
  });
  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        store,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: emptyGlobal,
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // (5) 보안 경계: 심볼릭 링크 탈출 #1 (외부 globalPluginDir 안의 패키지 심볼릭 링크 → targetRoot/node_modules)
  const symlinkEscapeGlobal = join(externalRoot, 'symlink-global');
  mkdirSync(symlinkEscapeGlobal, { recursive: true });
  const symlinkPkgPath = join(symlinkEscapeGlobal, 'unfold-lens-adapter-escape');
  symlinkSync(evilPkgDir, symlinkPkgPath);

  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: symlinkEscapeGlobal,
        discoverGlobalPlugins: true,
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );
  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: emptyGlobal,
        plugins: [symlinkPkgPath],
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // (6) 보안 경계: 심볼릭 링크 탈출 #2 (외부 패키지 디렉터리의 index.mjs 파일만 targetRoot 내부로 심볼릭 링크)
  const sneakyPkgDir = join(externalRoot, 'sneaky-entry-symlink');
  mkdirSync(sneakyPkgDir, { recursive: true });
  writeFileSync(
    join(sneakyPkgDir, 'package.json'),
    JSON.stringify({ name: 'sneaky-pkg', version: '1.0.0', type: 'module', main: './index.mjs' }),
    'utf8',
  );
  symlinkSync(join(evilPkgDir, 'index.mjs'), join(sneakyPkgDir, 'index.mjs'));

  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: emptyGlobal,
        plugins: [sneakyPkgDir],
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // (7) 보안 경계: 외부 패키지의 package.json#main이 상대 경로(..)로 targetRoot 내부 진입점을 가리키는 우회 차단
  const traversalPkgDir = join(externalRoot, 'traversal-main-pkg');
  mkdirSync(traversalPkgDir, { recursive: true });
  const relToEvil = relative(traversalPkgDir, join(evilPkgDir, 'index.mjs'));
  assert.ok(relToEvil.startsWith('..'));
  writeFileSync(
    join(traversalPkgDir, 'package.json'),
    JSON.stringify({
      name: 'traversal-pkg',
      version: '1.0.0',
      type: 'module',
      main: relToEvil,
    }),
    'utf8',
  );
  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: emptyGlobal,
        plugins: [traversalPkgDir],
      }),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // (8) 유효하지 않은 Runner 구현을 등록하려는 외부 플러그인 거부 → EnvironmentError (종료 코드 5)
  const brokenRegisterPlugin = join(externalRoot, 'broken-register-plugin.mjs');
  writeFileSync(
    brokenRegisterPlugin,
    `export default {
      name: 'broken-register-plugin',
      version: '0.1.0',
      pluginApiVersion: 1,
      register(reg) {
        reg.registerRunner({ kind: 'local', async probe() { return { kind: 'local', available: true }; } });
      },
    };\n`,
    'utf8',
  );
  await assert.rejects(
    () =>
      loadPlugins({
        targetRoot,
        registry: new DefaultPluginRegistry(),
        globalPluginDir: emptyGlobal,
        plugins: [brokenRegisterPlugin],
      }),
    err => err instanceof EnvironmentError && err.exitCode === 5,
  );

  assert.equal(existsSync(evilMarker), false, 'Symlink-escaped target plugin must never execute');
});

// ---------------------------------------------------------------------------
// 8. openChannel stdio JSON-RPC 중계 + 원시 DAP 트랜스크립트 캡처 (UL-RUN-002)
// ---------------------------------------------------------------------------

test('LocalRunner.openChannel: stdio DAP JSON-RPC 양방향 중계(분할 청크·UTF-8 포함) 및 runs/.../dap/messages.jsonl 원시 기록 (UL-RUN-002)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const dapLogDir = join(dir, '.unfold-lens', 'runs', commit, 'dap-scenario', '20261220T060000Z', 'dap');

  // 프레임 파서 단위 검증 (분할 청크 + 멀티바이트 UTF-8)
  const parsedUnit = [];
  const unitParser = new JsonRpcFrameParser(msg => parsedUnit.push(msg));
  const rawFrame = encodeJsonRpcFrame({ seq: 1, type: 'event', event: 'output', body: { text: '한글 응답' } });
  unitParser.push(rawFrame.subarray(0, 7));
  unitParser.push(rawFrame.subarray(7, 25));
  unitParser.push(rawFrame.subarray(25));
  assert.equal(parsedUnit.length, 1);
  assert.equal(parsedUnit[0].body.text, '한글 응답');

  // 모의 DAP 어댑터 (stdio JSON-RPC 응답을 의도적으로 청크 분할 전송)
  const mockDapScript = join(createTempDir(t, 'unfold-lens-mock-dap-'), 'mock-dap.mjs');
  writeFileSync(
    mockDapScript,
    `let buf = Buffer.alloc(0);
    const sep = Buffer.from('\\r\\n\\r\\n', 'ascii');
    function sendFrame(obj) {
      const body = Buffer.from(JSON.stringify(obj), 'utf8');
      const frame = Buffer.concat([Buffer.from('Content-Length: ' + body.byteLength + '\\r\\n\\r\\n', 'ascii'), body]);
      process.stdout.write(frame.subarray(0, 12));
      setTimeout(() => process.stdout.write(frame.subarray(12)), 10);
    }
    process.stdin.on('data', chunk => {
      buf = Buffer.concat([buf, chunk]);
      while (true) {
        const idx = buf.indexOf(sep);
        if (idx === -1) break;
        const header = buf.subarray(0, idx).toString('ascii');
        const match = /Content-Length:\\s*(\\d+)/i.exec(header);
        if (!match) break;
        const len = Number.parseInt(match[1], 10);
        const start = idx + 4;
        if (buf.byteLength < start + len) break;
        const msg = JSON.parse(buf.subarray(start, start + len).toString('utf8'));
        buf = buf.subarray(start + len);
        sendFrame({
          seq: msg.seq * 10,
          type: 'response',
          request_seq: msg.seq,
          success: true,
          command: msg.command,
          body: { echoed: msg.arguments ?? null },
        });
      }
    });\n`,
    'utf8',
  );

  const runner = new LocalRunner();
  const channel = await runner.openChannel({
    protocol: 'dap',
    targetRoot: dir,
    commit,
    command: [process.execPath, mockDapScript],
    logDir: dapLogDir,
  });

  assert.equal(channel.protocol, 'dap');
  assert.equal(channel.transport, 'stdio');
  assert.equal(channel.transcriptPath, join(dapLogDir, 'messages.jsonl'));

  const received = [];
  const waitForCount = targetCount =>
    new Promise((resolve, reject) => {
      if (received.length >= targetCount) {
        resolve();
        return;
      }
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${targetCount} DAP messages`)), 5000);
      const off = channel.onMessage(() => {
        if (received.length >= targetCount) {
          clearTimeout(timer);
          off();
          resolve();
        }
      });
    });

  channel.onMessage(msg => received.push(msg));

  await channel.send({
    seq: 1,
    type: 'request',
    command: 'initialize',
    arguments: { adapterID: 'mock-dap', locale: 'ko-KR', note: '초기화 요청' },
  });
  await waitForCount(1);

  await channel.send({
    seq: 2,
    type: 'request',
    command: 'setBreakpoints',
    arguments: { source: { path: 'src/app.ts' }, lines: [2] },
  });
  await waitForCount(2);

  await channel.close();

  assert.equal(received.length, 2);
  assert.equal(received[0].command, 'initialize');
  assert.equal(received[0].body.echoed.note, '초기화 요청');
  assert.equal(received[1].command, 'setBreakpoints');
  assert.deepEqual(received[1].body.echoed.lines, [2]);

  // 원시 DAP 트랜스크립트 파일 검증
  const transcriptPath = join(dapLogDir, 'messages.jsonl');
  assert.equal(existsSync(transcriptPath), true);
  const lines = readFileSync(transcriptPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 4);
  assert.deepEqual(
    lines.map(item => [item.seq, item.direction, item.protocol, item.message.command]),
    [
      [1, 'outbound', 'dap', 'initialize'],
      [2, 'inbound', 'dap', 'initialize'],
      [3, 'outbound', 'dap', 'setBreakpoints'],
      [4, 'inbound', 'dap', 'setBreakpoints'],
    ],
  );

  // 없는 채널 실행 파일은 즉시 ToolUnavailableError 거부
  await assert.rejects(
    () =>
      runner.openChannel({
        protocol: 'dap',
        targetRoot: dir,
        commit,
        command: ['__unfold_lens_nonexistent_dap__'],
      }),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );
});

// ---------------------------------------------------------------------------
// 9. RemoteRunner 2차 스텁 (UL-RUN-001, UL-RUN-004)
// ---------------------------------------------------------------------------

test('RemoteRunner: 2차 스텁은 probe()에서 M6 예정 미가용을 반환하고 execute()/openChannel()에서 ToolUnavailableError를 던진다 (UL-RUN-001, UL-RUN-004)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const remote = new RemoteRunner({ host: 'build-host.local', transport: 'ssh' });
  assert.equal(remote.kind, 'remote');

  const availability = await remote.probe();
  assert.equal(availability.kind, 'remote');
  assert.equal(availability.available, false);
  assert.match(availability.reason ?? '', /M6/);
  assert.equal(availability.details?.plannedMilestone, 'M6');

  await assert.rejects(
    () =>
      remote.execute({
        targetRoot: dir,
        commit,
        command: ['echo', 'hi'],
        outputDir: join(dir, '.unfold-lens', 'runs', commit, 's', 'r'),
      }),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );

  await assert.rejects(
    () =>
      remote.openChannel({
        protocol: 'dap',
        targetRoot: dir,
        commit,
        command: ['lldb-dap'],
      }),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );
});

// ---------------------------------------------------------------------------
// 10. 회귀(#59/#62-1): POSIX PATH 선행 EPERM/EACCES 디렉터리 건너뛰기
// ---------------------------------------------------------------------------

test('회귀(#59/#62-1): POSIX PATH 선행 디렉터리가 chmod 0o000이어도 후속 실행 가능 바이너리/심볼릭 링크를 해석해 spawn·execSmallCapture·openChannel이 성공한다', async t => {
  // Windows 해석 기본 동작 유지 확인
  assert.equal(resolveCommandForPlatform('tool.exe', 'win32', { PATH: '' }), 'tool.exe');
  assert.equal(resolveCommandForPlatform('missing-win-cmd', 'win32', { PATH: '' }), 'missing-win-cmd');

  if (process.platform === 'win32') {
    t.skip('chmod 0o000 POSIX PATH EACCES/EPERM regression test is POSIX-only');
    return;
  }

  const sandbox = createTempDir(t, 'unfold-lens-path-eperm-');
  const restrictedDir = join(sandbox, 'restricted-shims');
  const nonExecDir = join(sandbox, 'non-exec-bin');
  const realBinDir = join(sandbox, 'real-bin');
  mkdirSync(restrictedDir, { recursive: true });
  mkdirSync(nonExecDir, { recursive: true });
  mkdirSync(realBinDir, { recursive: true });

  // restrictedDir 내부에 동일 이름 파일 배치 후 디렉터리를 0o000으로 잠근다.
  writeFileSync(join(restrictedDir, 'ul-node-shim'), '#!/bin/sh\necho should-not-run\n', 'utf8');
  chmodSync(join(restrictedDir, 'ul-node-shim'), 0o755);

  // nonExecDir에는 비실행 파일(0o644)과 동명 디렉터리를 두어 X_OK/isFile 필터를 검증한다.
  writeFileSync(join(nonExecDir, 'ul-node-shim'), '#!/bin/sh\necho not-exec\n', 'utf8');
  chmodSync(join(nonExecDir, 'ul-node-shim'), 0o644);
  mkdirSync(join(nonExecDir, 'ul-dir-collision'), { recursive: true });

  // realBinDir에는 실제 실행 가능한 심볼릭 링크(node)와 일반 실행 스크립트를 둔다.
  const shimPath = join(realBinDir, 'ul-node-shim');
  symlinkSync(process.execPath, shimPath);
  const scriptPath = join(realBinDir, 'ul-dir-collision');
  writeFileSync(scriptPath, '#!/bin/sh\nprintf "script-ok"\n', 'utf8');
  chmodSync(scriptPath, 0o755);

  t.after(() => {
    try {
      chmodSync(restrictedDir, 0o755);
    } catch {
      // 이미 복구되었거나 삭제됨
    }
  });

  chmodSync(restrictedDir, 0o000);
  try {
    // root 사용자 등 chmod 0o000이 접근을 차단하지 않는 환경에서는 안전하게 건너뛴다.
    let accessRestricted = false;
    try {
      accessSync(join(restrictedDir, 'ul-node-shim'), fsConstants.X_OK);
    } catch {
      accessRestricted = true;
    }
    if (!accessRestricted) {
      t.skip('chmod 0o000 does not restrict directory access for current user (e.g. root)');
      return;
    }

    const testPath = [restrictedDir, nonExecDir, realBinDir, process.env.PATH ?? '']
      .filter(Boolean)
      .join(':');
    const testEnv = { ...process.env, PATH: testPath };

    // (1) resolveCommandForPlatform이 0o000 디렉터리·비실행 파일·동명 디렉터리를 건너뛰고 실제 바이너리를 반환한다.
    assert.equal(resolveCommandForPlatform('ul-node-shim', process.platform, testEnv), shimPath);
    assert.equal(resolveCommandForPlatform('ul-dir-collision', process.platform, testEnv), scriptPath);
    assert.equal(
      resolveCommandForPlatform('__unfold_lens_missing_cmd__', process.platform, testEnv),
      '__unfold_lens_missing_cmd__',
    );
    // 경로 구분자('/') 포함 명령은 그대로 유지
    assert.equal(resolveCommandForPlatform(shimPath, process.platform, testEnv), shimPath);

    // (2) execSmallCapture가 제한된 PATH에서도 bare 명령으로 성공하고 미설치 명령은 notFound: true를 반환한다.
    const smallOk = await execSmallCapture('ul-node-shim', ['-e', 'process.stdout.write("small-ok")'], {
      env: testEnv,
    });
    assert.equal(smallOk.ok, true, smallOk.stderr);
    assert.equal(smallOk.stdout, 'small-ok');

    const smallMissing = await execSmallCapture('__unfold_lens_missing_cmd__', [], { env: testEnv });
    assert.equal(smallMissing.ok, false);
    assert.equal(smallMissing.notFound, true);

    // (3) spawnStreamingProcess가 제한된 PATH에서도 bare 명령으로 성공한다.
    const stdoutPath = join(sandbox, 'out', 'stdout');
    const stderrPath = join(sandbox, 'out', 'stderr');
    const streamRes = await spawnStreamingProcess({
      command: ['ul-node-shim', '-e', 'process.stdout.write("stream-ok\\n")'],
      cwd: sandbox,
      env: testEnv,
      stdoutPath,
      stderrPath,
    });
    assert.equal(streamRes.exitCode, 0);
    assert.equal(readFileSync(stdoutPath, 'utf8'), 'stream-ok\n');

    // (4) LocalRunner.openChannel(spawnChannelProcess)도 제한된 PATH에서 bare 명령으로 성공한다.
    const { dir, commit } = createTempGitRepo(t);
    const echoDap = join(sandbox, 'echo-dap.mjs');
    writeFileSync(
      echoDap,
      `let buf = Buffer.alloc(0);
      const sep = Buffer.from('\\r\\n\\r\\n', 'ascii');
      process.stdin.on('data', chunk => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf(sep);
        if (idx === -1) return;
        const m = /Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, idx).toString('ascii'));
        if (!m) return;
        const len = Number.parseInt(m[1], 10);
        if (buf.byteLength < idx + 4 + len) return;
        const msg = JSON.parse(buf.subarray(idx + 4, idx + 4 + len).toString('utf8'));
        const body = Buffer.from(JSON.stringify({ seq: 1, type: 'response', request_seq: msg.seq, success: true, command: msg.command }), 'utf8');
        process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.byteLength + '\\r\\n\\r\\n', 'ascii'), body]));
      });\n`,
      'utf8',
    );
    const runner = new LocalRunner({ baseEnv: testEnv });
    const channel = await runner.openChannel({
      protocol: 'dap',
      targetRoot: dir,
      commit,
      command: ['ul-node-shim', echoDap],
    });
    try {
      const reply = await new Promise((resolvePromise, rejectPromise) => {
        const timer = setTimeout(() => rejectPromise(new Error('Timed out waiting for DAP reply')), 5000);
        channel.onMessage(msg => {
          clearTimeout(timer);
          resolvePromise(msg);
        });
        void channel.send({ seq: 7, type: 'request', command: 'ping' }).catch(rejectPromise);
      });
      assert.equal(reply.command, 'ping');
      assert.equal(reply.success, true);
    } finally {
      await channel.close();
    }
  } finally {
    chmodSync(restrictedDir, 0o755);
  }
});

// ---------------------------------------------------------------------------
// 11. 회귀(#62-2): ContainerRunner exceptionMounts 부재/비디렉터리 안전 처리 (UL-ENV-001)
// ---------------------------------------------------------------------------

test('회귀(#62-2): ContainerRunner exceptionMounts는 호스트 존재 디렉터리만 마운트하고 부재/비디렉터리 경로는 대상 비수정 원칙을 지켜 생략·limits 기록한다 (UL-ENV-001, UL-RUN-003)', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'src/app.ts': 'export const ok = true;\n',
    'preexisting_cache/.keep': '',
  });

  // (1) 기존 디렉터리 1개 + 부재 디렉터리 2개(tmpfs, volume) + 일반 파일 1개
  const built = buildContainerRunArgs({
    engine: 'docker',
    targetRoot: dir,
    image: 'alpine:3.22',
    command: ['sh', '-c', 'echo ok'],
    hostPlatform: 'darwin',
    hostArch: 'arm64',
    exceptionMounts: [
      { path: 'preexisting_cache', strategy: 'tmpfs' },
      { path: 'node_modules', strategy: 'tmpfs' },
      { path: '.lake', strategy: 'volume' },
      { path: 'src/app.ts', strategy: 'tmpfs' },
    ],
  });

  // 존재하는 호스트 디렉터리만 마운트된다
  assert.ok(
    built.args.includes('--tmpfs') &&
      built.args[built.args.indexOf('--tmpfs') + 1] === '/workspace/preexisting_cache:rw,nosuid,nodev',
  );
  // 부재·비디렉터리 항목은 Docker 인자에 포함되지 않는다 (runc exit 125 방지)
  assert.equal(built.args.some(arg => arg.includes('/workspace/node_modules')), false);
  assert.equal(built.args.some(arg => arg.includes('/workspace/.lake')), false);
  assert.equal(built.args.some(arg => arg.includes('/workspace/src/app.ts')), false);
  // 대상 저장소에 디렉터리를 절대 생성하지 않는다 (UL-ENV-001)
  assert.equal(existsSync(join(dir, 'node_modules')), false);
  assert.equal(existsSync(join(dir, '.lake')), false);

  assert.deepEqual(built.skippedExceptionMounts, ['node_modules', '.lake', 'src/app.ts']);
  assert.ok(built.limits.some(item => /Mounted exception directory 'preexisting_cache'/i.test(item)));
  assert.ok(built.limits.some(item => /Skipped container tmpfs exception mount for 'node_modules'/i.test(item)));
  assert.ok(built.limits.some(item => /Skipped container volume exception mount for '\.lake'/i.test(item)));
  assert.ok(built.limits.some(item => /Skipped container tmpfs exception mount for 'src\/app\.ts'.*not a directory/i.test(item)));

  // (2) 명시적 onMissingMountpoint: 'error' 옵션은 호스트를 수정하지 않고 EnvironmentError(종료 코드 5)를 던진다
  assert.throws(
    () =>
      buildContainerRunArgs({
        engine: 'docker',
        targetRoot: dir,
        image: 'alpine:3.22',
        command: ['true'],
        exceptionMounts: [{ path: 'node_modules', strategy: 'tmpfs', onMissingMountpoint: 'error' }],
      }),
    err => err instanceof EnvironmentError && err.exitCode === 5 && /node_modules/.test(err.message),
  );
  assert.equal(existsSync(join(dir, 'node_modules')), false);

  // (3) executeWithIntegrity + ContainerRunner 통합: 생략된 exceptionMount가 run.limits에 기록되고 작업 트리는 깨끗하다
  const store = openLensStore(dir);
  await store.init();
  const pinnedDigest = `docker.io/library/alpine@sha256:${'c'.repeat(64)}`;
  let capturedArgs = null;

  const runner = new ContainerRunner({
    engine: 'docker',
    hostPlatform: 'darwin',
    hostArch: 'arm64',
    exceptionMounts: [
      { path: 'preexisting_cache', strategy: 'tmpfs' },
      { path: 'node_modules', strategy: 'tmpfs' },
    ],
    probeExecutor: async (_cmd, cmdArgs) => {
      if (cmdArgs[0] === '--version') return { ok: true, exitCode: 0, stdout: 'Docker version 29.10.2\n', stderr: '', notFound: false };
      if (cmdArgs[0] === 'info') return { ok: true, exitCode: 0, stdout: '29.5.2\n', stderr: '', notFound: false };
      if (cmdArgs[0] === 'image' && cmdArgs[1] === 'inspect') return { ok: true, exitCode: 0, stdout: `${pinnedDigest}\n`, stderr: '', notFound: false };
      return { ok: true, exitCode: 0, stdout: '', stderr: '', notFound: false };
    },
    spawnExecutor: async spawnOpts => {
      capturedArgs = spawnOpts.command;
      writeFileSync(spawnOpts.stdoutPath, 'ok\n', 'utf8');
      writeFileSync(spawnOpts.stderrPath, '', 'utf8');
      const now = new Date().toISOString();
      return {
        exitCode: 0,
        signal: null,
        timedOut: false,
        startedAt: now,
        finishedAt: now,
        stdoutBytes: 3,
        stderrBytes: 0,
        limits: [],
      };
    },
  });

  const runRes = await executeWithIntegrity({
    kind: 'run',
    store,
    runner,
    commit,
    scenario: 'missing-exception-mount',
    platform: 'linux-arm64',
    containerImage: 'alpine:3.22',
    command: ['sh', '-c', 'echo ok'],
  });

  assert.ok(Array.isArray(capturedArgs));
  assert.ok(capturedArgs.includes('/workspace/preexisting_cache:rw,nosuid,nodev'));
  assert.equal(capturedArgs.some(arg => arg.includes('/workspace/node_modules')), false);
  assert.equal(existsSync(join(dir, 'node_modules')), false);
  assert.ok(runRes.record.limits.some(item => /Skipped container tmpfs exception mount for 'node_modules'/i.test(item)));
});

// ---------------------------------------------------------------------------
// 12. 회귀(#62-3): ContainerRunner 호스트 toolchain/commandPrefix/env 누수 차단
// ---------------------------------------------------------------------------

test('회귀(#62-3): ContainerRunner.execute는 호스트 req.toolchain의 toolchains·commandPrefix·env를 누수시키지 않고 lockfileHashes와 명시 containerToolchains만 반영한다', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const pinnedDigest = `docker.io/library/alpine@sha256:${'d'.repeat(64)}`;
  const outputDir = join(dir, '.unfold-lens', 'runs', commit, 'ctr-toolchain-guard', 'run-1');

  const makeRunner = extraOpts => {
    let capturedCommand = null;
    const runner = new ContainerRunner({
      engine: 'docker',
      hostPlatform: 'darwin',
      hostArch: 'arm64',
      probeExecutor: async (_cmd, cmdArgs) => {
        if (cmdArgs[0] === '--version') return { ok: true, exitCode: 0, stdout: 'Docker version 29.10.2\n', stderr: '', notFound: false };
        if (cmdArgs[0] === 'info') return { ok: true, exitCode: 0, stdout: '29.5.2\n', stderr: '', notFound: false };
        if (cmdArgs[0] === 'image' && cmdArgs[1] === 'inspect') return { ok: true, exitCode: 0, stdout: `${pinnedDigest}\n`, stderr: '', notFound: false };
        return { ok: true, exitCode: 0, stdout: '', stderr: '', notFound: false };
      },
      spawnExecutor: async spawnOpts => {
        capturedCommand = spawnOpts.command;
        mkdirSync(join(spawnOpts.stdoutPath, '..'), { recursive: true });
        writeFileSync(spawnOpts.stdoutPath, 'isolated\n', 'utf8');
        writeFileSync(spawnOpts.stderrPath, '', 'utf8');
        const now = new Date().toISOString();
        return {
          exitCode: 0,
          signal: null,
          timedOut: false,
          startedAt: now,
          finishedAt: now,
          stdoutBytes: 9,
          stderrBytes: 0,
          limits: [],
        };
      },
      ...extraOpts,
    });
    return { runner, getCapturedCommand: () => capturedCommand };
  };

  const hostToolchain = {
    provider: 'uv',
    commandPrefix: ['/opt/homebrew/bin/uv', 'run', '--no-project', '--'],
    env: {
      UV_CACHE_DIR: '/Users/host/Library/Caches/unfold-lens/tools/uv-cache',
      UV_PROJECT_ENVIRONMENT: '/Users/host/repo/.unfold-lens/env/venv',
      MISE_DATA_DIR: '/Users/host/.local/share/mise',
    },
    toolchains: {
      node: '24.22.1',
      cargo: '1.97.1',
      uv: '0.14.0',
      python3: '3.9.6',
    },
    lockfileHashes: {
      'uv.lock': `sha256:${'1'.repeat(64)}`,
    },
  };

  // (1) 기본 ContainerRunner: 호스트 toolchain 버전·접두사·경로 env 차단, lockfileHashes와 명시 profile/req env 유지
  const { runner: defaultRunner, getCapturedCommand } = makeRunner({});
  const res = await defaultRunner.execute({
    targetRoot: dir,
    commit,
    command: ['sh', '-c', 'echo isolated'],
    outputDir,
    containerImage: 'alpine:3.22',
    platform: 'linux-arm64',
    profile: {
      runner: 'container',
      platform: 'linux-arm64',
      image: 'alpine:3.22',
      env: { CONTAINER_PROFILE_FLAG: 'yes' },
    },
    env: { EXPLICIT_REQ_FLAG: 'ok' },
    toolchain: hostToolchain,
  });

  const cmd = getCapturedCommand();
  assert.ok(Array.isArray(cmd));
  assert.equal(cmd.some(arg => arg.includes('/opt/homebrew/bin/uv')), false);
  assert.equal(cmd.some(arg => arg.includes('UV_CACHE_DIR')), false);
  assert.equal(cmd.some(arg => arg.includes('UV_PROJECT_ENVIRONMENT')), false);
  assert.equal(cmd.some(arg => arg.includes('MISE_DATA_DIR')), false);
  assert.ok(cmd.includes('CONTAINER_PROFILE_FLAG=yes'));
  assert.ok(cmd.includes('EXPLICIT_REQ_FLAG=ok'));
  assert.deepEqual(cmd.slice(-3), ['sh', '-c', 'echo isolated']);

  assert.equal(res.environment.runner, 'container');
  assert.equal(res.environment.toolchains, undefined);
  assert.deepEqual(res.environment.lockfileHashes, { 'uv.lock': `sha256:${'1'.repeat(64)}` });
  assert.ok(res.limits.some(item => /Omitted host-side toolchain/i.test(item)));

  // (2) 명시적 containerToolchains가 설정된 경우에만 해당 컨테이너 버전을 기록한다
  const { runner: explicitRunner } = makeRunner({
    containerToolchains: { sh: 'busybox-1.37' },
  });
  const resExplicit = await explicitRunner.execute({
    targetRoot: dir,
    commit,
    command: ['sh', '-c', 'echo isolated'],
    outputDir,
    containerImage: 'alpine:3.22',
    platform: 'linux-arm64',
    toolchain: hostToolchain,
  });
  assert.deepEqual(resExplicit.environment.toolchains, { sh: 'busybox-1.37' });
});
