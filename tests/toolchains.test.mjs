import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import {
  CorruptionError,
  EnvironmentError,
  SCHEMA_VERSIONS,
  SchemaError,
  ToolUnavailableError,
} from '@unfold-lens/core';
import {
  getHostPlatform,
  openLensStore,
} from '@unfold-lens/store';
import {
  AmbientToolchainProvider,
  AnalysisToolCache,
  MiseToolchainProvider,
  TOOLCHAINS_PACKAGE,
  ToolchainManager,
  UvToolchainProvider,
  buildJvmRuntimeInjection,
  buildMiseSpawnEnv,
  buildNodeRuntimeInjection,
  buildPytestArgs,
  buildPythonRuntimeInjection,
  buildUvSafeSyncCommand,
  computeLockfileHashes,
  detectEnvironment,
  execCommand,
  formatMiseToolSpecs,
  parseGlobalJson,
  parseMiseTomlTools,
  parsePackageJsonVersions,
  parsePyprojectToml,
  parseRustToolchainToml,
  parseSdkmanrc,
  parseToolVersions,
  resolveExecutableOnPath,
  stripHostMiseEnv,
  verifyFileSha256,
} from '@unfold-lens/toolchains';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

function createTempGitRepo(t, files = { 'README.md': '# sample\n' }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-toolchains-test-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'test@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens Test');
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, ...relPath.split('/'));
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  runGit(dir, 'add', '.');
  runGit(dir, 'commit', '-m', 'initial commit');
  const commit = runGit(dir, 'rev-parse', 'HEAD');
  return { dir, commit };
}

function gitStatusPorcelainIgnored(cwd) {
  return runGit(cwd, 'status', '--porcelain', '--ignored')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------------------
// 1. detector.ts — 4단계 환경 해결 감지기 및 안전 정적 파서
// ---------------------------------------------------------------------------

test('detector.ts: mise.toml [tools] 및 .tool-versions 정적 파서는 Tera 템플릿 실행·@system·플래그 주입을 차단한다 (#8, UL-SAFE-005)', () => {
  const maliciousMiseToml = `
[env]
POC_EXEC = "{{ exec(command='echo PWNED > /tmp/should-not-exist') }}"

[tasks.build]
run = """
[tools]
node = "99.99.99"
"""

[tools]
node = "26.15.1" # inline comment
python = { version = "3.13.18", os = ["macos", "linux"] }
go = ["1.23.4", "1.22.9"]
rust = "system"
evil_tera = "{{ exec(command='id') }}"
bad_flag = "--shell=sh"
"pipx:ruff" = "0.9.1"

[tools.zig]
version = "0.14.0"
`;

  const parsed = parseMiseTomlTools(maliciousMiseToml);
  assert.equal(parsed.hasTeraTemplates, true);
  assert.equal(parsed.hasDynamicExec, true);
  assert.ok(parsed.untrustedSections.includes('env'));
  assert.ok(parsed.untrustedSections.includes('tasks'));
  assert.deepEqual(parsed.tools, {
    node: '26.15.1',
    python: '3.13.18',
    go: '1.23.4',
    'pipx:ruff': '0.9.1',
    zig: '0.14.0',
  });
  assert.deepEqual(parsed.allVersions.go, ['1.23.4', '1.22.9']);
  assert.equal(parsed.tools.rust, undefined);
  assert.equal(parsed.tools.evil_tera, undefined);
  assert.equal(parsed.tools.bad_flag, undefined);
  assert.ok(parsed.skippedTools.some(s => s.tool === 'rust' && s.reason === 'system-deprecated'));
  assert.ok(parsed.skippedTools.some(s => s.tool === 'evil_tera' && s.reason === 'tera-template'));
  assert.ok(parsed.skippedTools.some(s => s.tool === 'bad_flag' && s.reason === 'unsafe-specifier'));

  const tv = parseToolVersions(`
# comment line
nodejs 24.12.0 22.11.0 # trailing comment
python 3.13.18
rust system
bad {{ exec(command='uname') }}
`);
  assert.deepEqual(tv.tools, { nodejs: '24.12.0', python: '3.13.18' });
  assert.deepEqual(tv.allVersions.nodejs, ['24.12.0', '22.11.0']);
  assert.ok(tv.skippedTools.some(s => s.tool === 'rust' && s.reason === 'system-deprecated'));
  assert.ok(tv.skippedTools.some(s => s.tool === 'bad' && s.reason === 'tera-template'));
});

test('detector.ts: pyproject.toml [build-system] 파서가 setuptools in-place 빌드 백엔드 및 네이티브 확장을 감지한다 (#8)', () => {
  const noBuildSystem = parsePyprojectToml(`
[project]
name = "pure-app"
requires-python = ">=3.12"
`);
  assert.equal(noBuildSystem.hasBuildSystem, false);
  assert.equal(noBuildSystem.isInPlaceBuildBackend, false);
  assert.equal(noBuildSystem.requiresPython, '>=3.12');

  const setuptoolsExplicit = parsePyprojectToml(`
[build-system]
requires = [
  "setuptools>=61.0",
  "wheel",
]
build-backend = "setuptools.build_meta"

[project]
name = "my-pkg"
`);
  assert.equal(setuptoolsExplicit.hasBuildSystem, true);
  assert.equal(setuptoolsExplicit.buildBackend, 'setuptools.build_meta');
  assert.deepEqual(setuptoolsExplicit.buildRequires, ['setuptools>=61.0', 'wheel']);
  assert.equal(setuptoolsExplicit.isInPlaceBuildBackend, true);
  assert.equal(setuptoolsExplicit.mayHaveNativeExtensions, false);

  const setuptoolsImplicitLegacy = parsePyprojectToml(`
[build-system]
requires = ["setuptools>=68"]
`);
  assert.equal(setuptoolsImplicitLegacy.hasBuildSystem, true);
  assert.equal(setuptoolsImplicitLegacy.isInPlaceBuildBackend, true);

  const hatchling = parsePyprojectToml(`
[build-system]
requires = ["hatchling"]
build-backend = "hatchling.build"
`);
  assert.equal(hatchling.hasBuildSystem, true);
  assert.equal(hatchling.isInPlaceBuildBackend, false);
  assert.equal(hatchling.mayHaveNativeExtensions, false);

  const nativeSetuptools = parsePyprojectToml(`
[build-system]
requires = ["setuptools", "cython>=3.0"]
build-backend = "setuptools.build_meta"
`);
  assert.equal(nativeSetuptools.isInPlaceBuildBackend, true);
  assert.equal(nativeSetuptools.mayHaveNativeExtensions, true);

  // 기타 언어 버전 선언 파일 정적 파서 확인
  assert.equal(
    parseRustToolchainToml('[toolchain]\nchannel = "1.97.1"\n'),
    '1.97.1',
  );
  assert.deepEqual(
    parsePackageJsonVersions(JSON.stringify({
      engines: { node: '>=24' },
      packageManager: 'pnpm@9.12.0+sha256.abcdef',
    })),
    { node: '>=24', pnpm: '9.12.0', packageManager: 'pnpm@9.12.0+sha256.abcdef' },
  );
  assert.deepEqual(parsePackageJsonVersions(JSON.stringify({ name: 'bare' })), {});
  assert.deepEqual(parseSdkmanrc('java=21.0.4-tem\n# comment\ngradle=8.10\n'), {
    java: '21.0.4-tem',
    gradle: '8.10',
  });
  assert.equal(parseGlobalJson(JSON.stringify({ sdk: { version: '8.0.100' } })), '8.0.100');
});

test('detector.ts: 4단계 우선순위(env.json > 선언적 격리 > 버전 파일 > ambient)와 모든 버전 선언 파일을 감지한다 (UL-TOOL-002)', async t => {
  // 1) 빈 저장소 -> Step 4 (ambient)
  const emptyRepo = createTempGitRepo(t, { 'README.md': 'hello\n' });
  const emptyRes = await detectEnvironment(emptyRepo.dir);
  assert.equal(emptyRes.selectedStage, 'ambient');
  assert.equal(emptyRes.selectedProvider, 'ambient');

  // 2) 모든 대표 버전 파일이 있는 저장소 -> Step 3 (version-files)
  const multiVerRepo = createTempGitRepo(t, {
    'mise.toml': '[tools]\nnode = "24.10.0"\n',
    '.tool-versions': 'python 3.13.18\n',
    'rust-toolchain.toml': '[toolchain]\nchannel = "1.97.1"\n',
    '.python-version': '3.13.18\n',
    'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n',
    'uv.lock': 'version = 1\n',
    '.nvmrc': 'v24.10.0\n',
    '.node-version': '24.10.0\n',
    'package.json': JSON.stringify({ engines: { node: '>=24' }, packageManager: 'npm@10.9.0' }),
    'lean-toolchain': 'leanprover/lean4:v4.12.0\n',
    '.sdkmanrc': 'java=21.0.4-tem\n',
    'global.json': JSON.stringify({ sdk: { version: '8.0.100' } }),
  });
  const verRes = await detectEnvironment(multiVerRepo.dir);
  assert.equal(verRes.selectedStage, 'version-files');
  assert.equal(verRes.selectedProvider, 'mise');
  for (const expectedFile of [
    'mise.toml',
    '.tool-versions',
    'rust-toolchain.toml',
    '.python-version',
    'pyproject.toml',
    'uv.lock',
    '.nvmrc',
    '.node-version',
    'package.json',
    'lean-toolchain',
    '.sdkmanrc',
    'global.json',
  ]) {
    assert.ok(verRes.versionFiles.includes(expectedFile), `missing ${expectedFile}`);
  }
  assert.equal(verRes.versions.rust, '1.97.1');
  assert.equal(verRes.versions.lean, 'leanprover/lean4:v4.12.0');
  assert.equal(verRes.versions.java, '21.0.4-tem');
  assert.equal(verRes.versions.dotnet, '8.0.100');

  // 3) 선언적 격리 파일 추가 -> Step 2 (declarative-isolation)가 Step 3보다 우선
  const declRepo = createTempGitRepo(t, {
    '.devcontainer/devcontainer.json': '{}\n',
    'Dockerfile': 'FROM node:24\n',
    'flake.nix': '{}\n',
    'pyproject.toml': '[project]\nname = "demo"\n',
    'uv.lock': 'version = 1\n',
  });
  const declRes = await detectEnvironment(declRepo.dir);
  assert.equal(declRes.selectedStage, 'declarative-isolation');
  assert.equal(declRes.recommendedRunner, 'container');
  assert.deepEqual(declRes.declarativeFiles, [
    '.devcontainer/devcontainer.json',
    'Dockerfile',
    'flake.nix',
  ]);
  // 단, runner: 'local' 명시 시 Step 2를 건너뛰고 Step 3(uv)을 선택
  const localRes = await detectEnvironment(declRepo.dir, { runner: 'local' });
  assert.equal(localRes.selectedStage, 'version-files');
  assert.equal(localRes.selectedProvider, 'uv');

  // 4) .unfold-lens/config/env.json 지정 프로필 -> Step 1 (env-config) 최우선
  const store = openLensStore(declRepo.dir);
  await store.init();
  await store.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    defaultProfile: 'py-uv',
    profiles: {
      'py-uv': {
        runner: 'local',
        toolchainProvider: 'uv',
        env: { UV_FROZEN: '1' },
      },
    },
  });
  const cfgRes = await detectEnvironment(declRepo.dir);
  assert.equal(cfgRes.selectedStage, 'env-config');
  assert.equal(cfgRes.selectedProvider, 'uv');
  assert.equal(cfgRes.steps.envConfig.profileName, 'py-uv');

  await assert.rejects(
    () => detectEnvironment(declRepo.dir, { profileName: 'nonexistent-profile' }),
    err => err instanceof EnvironmentError && err.exitCode === 5,
  );
});

// ---------------------------------------------------------------------------
// 2. tool-cache.ts — 전역 도구 캐시, SHA-256 검증, 비침습 런타임 주입
// ---------------------------------------------------------------------------

test('tool-cache.ts: UNFOLD_LENS_TOOLS_DIR 존중, 버전 고정·SHA-256 체크섬 검증 및 변조 차단 (UL-TOOL-001, UL-TOOL-004)', async t => {
  const tmpCache = mkdtempSync(path.join(tmpdir(), 'unfold-lens-tool-cache-'));
  t.after(() => {
    rmSync(tmpCache, { recursive: true, force: true });
  });

  const cache = new AnalysisToolCache({
    env: { UNFOLD_LENS_TOOLS_DIR: tmpCache },
  });
  assert.equal(cache.rootDir, path.resolve(tmpCache));

  const payload = Buffer.from('#!/usr/bin/env node\nconsole.log("scip-ok");\n', 'utf8');
  const expectedSha = sha256Hex(payload);
  const wrongSha = '0'.repeat(64);

  const spec = {
    name: 'scip-typescript',
    version: '0.3.14',
    platform: 'any',
    binaryRelPath: 'bin/scip-typescript',
    sha256: expectedSha,
  };

  // 미설치 상태 조회
  assert.equal(await cache.lookupPinnedTool(spec), null);
  await assert.rejects(
    () => cache.requirePinnedTool(spec),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );

  // 비고정 버전('latest') 및 경로 탈출 거부
  await assert.rejects(
    () => cache.lookupPinnedTool({ ...spec, version: 'latest' }),
    err => err instanceof SchemaError && err.exitCode === 3,
  );
  await assert.rejects(
    () => cache.lookupPinnedTool({ ...spec, binaryRelPath: '../escape' }),
    err => err instanceof SchemaError && err.exitCode === 3,
  );

  // 체크섬 불일치 등록 거부 (캐시에 파일을 남기지 않음)
  await assert.rejects(
    () => cache.registerPinnedArtifact({ ...spec, sha256: wrongSha }, payload),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  assert.equal(existsSync(cache.getToolBinaryPath(spec)), false);

  // 정상 등록 + 검증 조회 + 목록 조회
  const registered = await cache.registerPinnedArtifact(spec, payload);
  assert.equal(registered.verified, true);
  assert.equal(registered.sha256, expectedSha);
  assert.equal(existsSync(registered.binaryPath), true);

  const lookedUp = await cache.lookupPinnedTool(spec);
  assert.ok(lookedUp !== null);
  assert.equal(lookedUp.binaryPath, registered.binaryPath);
  assert.equal(lookedUp.verified, true);

  const checkRes = await verifyFileSha256(registered.binaryPath, `sha256:${expectedSha}`);
  assert.equal(checkRes.verified, true);

  const listed = await cache.listCachedTools();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].name, 'scip-typescript');
  assert.equal(listed[0].version, '0.3.14');
  assert.equal(listed[0].sha256, expectedSha);

  // 캐시 파일 변조 시 CorruptionError(종료 코드 3)로 즉시 차단
  writeFileSync(registered.binaryPath, 'TAMPERED BYTES');
  await assert.rejects(
    () => cache.lookupPinnedTool(spec),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
});

test('tool-cache.ts: Python(uv --with / PYTHONPATH), JVM(-javaagent), Node(NODE_OPTIONS / inspector) 비침습 주입 빌더 (UL-TOOL-001)', () => {
  const pyUv = buildPythonRuntimeInjection({
    mode: 'uv-with',
    packages: ['debugpy==1.8.12', 'coverage==7.6.10'],
    offline: true,
    noSync: true,
  });
  assert.equal(pyUv.ecosystem, 'python');
  assert.equal(pyUv.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.deepEqual(pyUv.commandPrefix, [
    'uv',
    'run',
    '--offline',
    '--no-sync',
    '--with',
    'debugpy==1.8.12',
    '--with',
    'coverage==7.6.10',
    '--' ,
  ]);

  const pyPath = buildPythonRuntimeInjection({
    mode: 'pythonpath',
    pythonPaths: ['/opt/tools/py-agent'],
    baseEnv: { PYTHONPATH: '/existing/path' },
    platform: 'linux',
  });
  assert.equal(pyPath.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(pyPath.env.PYTHONPATH, '/opt/tools/py-agent:/existing/path');

  const jvm = buildJvmRuntimeInjection({
    agentJarPath: '/opt/tools/jacoco/0.8.12/any/jacocoagent.jar',
    agentOptions: 'destfile=/tmp/run/jacoco.exec,append=false',
    baseEnv: { JAVA_TOOL_OPTIONS: '-Xmx512m' },
  });
  assert.equal(jvm.ecosystem, 'jvm');
  assert.deepEqual(jvm.jvmArgs, [
    '-javaagent:/opt/tools/jacoco/0.8.12/any/jacocoagent.jar=destfile=/tmp/run/jacoco.exec,append=false',
  ]);
  assert.equal(
    jvm.env.JAVA_TOOL_OPTIONS,
    '-Xmx512m -javaagent:/opt/tools/jacoco/0.8.12/any/jacocoagent.jar=destfile=/tmp/run/jacoco.exec,append=false',
  );

  const nodeInj = buildNodeRuntimeInjection({
    inspect: { port: 9229, waitForDebugger: true },
    importModules: ['/opt/tools/js-hook/loader.mjs'],
    requireModules: ['/opt/tools/js-hook/cjs.cjs'],
    v8CoverageDir: '/tmp/repo/.unfold-lens/runs/v8',
    baseEnv: { NODE_OPTIONS: '--enable-source-maps' },
    platform: 'linux',
  });
  assert.equal(nodeInj.ecosystem, 'node');
  assert.equal(nodeInj.env.NODE_V8_COVERAGE, '/tmp/repo/.unfold-lens/runs/v8');
  assert.ok(nodeInj.nodeArgs?.includes('--inspect-brk=127.0.0.1:9229'));
  assert.ok(nodeInj.nodeArgs?.includes('--import=file:///opt/tools/js-hook/loader.mjs'));
  assert.ok(nodeInj.nodeArgs?.includes('--require=/opt/tools/js-hook/cjs.cjs'));
  assert.ok(nodeInj.env.NODE_OPTIONS.startsWith('--enable-source-maps '));
});

// ---------------------------------------------------------------------------
// 3. ambient.ts — 기존 환경 읽기 전용 재사용, 버전 조회 및 lockfileHashes
// ---------------------------------------------------------------------------

test('ambient.ts: 기존 .venv/node_modules를 수정 없이 재사용하고 도구 버전과 lockfileHashes를 산출한다 (UL-TOOL-003, UL-TOOL-005)', async t => {
  const cargoLock = '# cargo lock sample\nversion = 4\n';
  const uvLock = 'version = 1\nrevision = 1\n';
  const pkgLock = '{"name":"sample","lockfileVersion":3}\n';
  const pnpmLock = "lockfileVersion: '9.0'\n";
  const yarnLock = '# yarn lockfile v1\n';

  const { dir, commit } = createTempGitRepo(t, {
    'Cargo.lock': cargoLock,
    'uv.lock': uvLock,
    'package-lock.json': pkgLock,
    'pnpm-lock.yaml': pnpmLock,
    'yarn.lock': yarnLock,
    'pyproject.toml': '[project]\nname = "ambient-demo"\n',
    'package.json': '{"name":"ambient-demo"}\n',
    '.gitignore': '.venv/\nnode_modules/\n',
  });
  // 기존 .venv, node_modules 생성 (gitignore됨; ambient가 건드리면 안 됨)
  mkdirSync(path.join(dir, '.venv'), { recursive: true });
  writeFileSync(path.join(dir, '.venv', 'marker.txt'), 'preserve-me');
  mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  writeFileSync(path.join(dir, 'node_modules', 'marker.txt'), 'preserve-me');

  const provider = new AmbientToolchainProvider();
  const detected = await provider.detect(dir);
  assert.ok(detected !== null);
  assert.equal(detected.provider, 'ambient');
  assert.ok(detected.declarationFiles.includes('.venv'));
  assert.ok(detected.declarationFiles.includes('node_modules'));

  const resolved = await provider.prepare({
    targetRoot: dir,
    commit,
    platform: getHostPlatform(),
    envDir: path.join(dir, '.unfold-lens', 'env', commit, getHostPlatform()),
    toolsCacheDir: tmpdir(),
  });

  assert.equal(resolved.provider, 'ambient');
  assert.equal(resolved.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(resolved.env.RUSTUP_TOOLCHAIN, undefined);
  assert.ok(typeof resolved.toolchains.node === 'string' && resolved.toolchains.node.length > 0);
  assert.deepEqual(resolved.lockfileHashes, {
    'Cargo.lock': `sha256:${sha256Hex(cargoLock)}`,
    'package-lock.json': `sha256:${sha256Hex(pkgLock)}`,
    'pnpm-lock.yaml': `sha256:${sha256Hex(pnpmLock)}`,
    'uv.lock': `sha256:${sha256Hex(uvLock)}`,
    'yarn.lock': `sha256:${sha256Hex(yarnLock)}`,
  });
  assert.equal(readFileSync(path.join(dir, '.venv', 'marker.txt'), 'utf8'), 'preserve-me');
  assert.equal(readFileSync(path.join(dir, 'node_modules', 'marker.txt'), 'utf8'), 'preserve-me');
  assert.deepEqual(gitStatusPorcelainIgnored(dir), ['!! .venv/', '!! node_modules/']);
});

// ---------------------------------------------------------------------------
// 4. uv.ts — PoC-2(#8) 격리 규칙 전수 검증 (단위 + 실제 uv 임시 저장소 실행)
// ---------------------------------------------------------------------------

test('uv.ts: 절대 경로 UV_PROJECT_ENVIRONMENT(cacheRoot 존중), PYTHONDONTWRITEBYTECODE=1, pytest 캐시 우회, lockfile 보호 및 setuptools 안전 모드 (#8, UL-TOOL-003)', async t => {
  const extCacheRoot = mkdtempSync(path.join(tmpdir(), 'unfold-lens-uv-cacheroot-'));
  const toolsCacheDir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-uv-tools-'));
  t.after(() => {
    rmSync(extCacheRoot, { recursive: true, force: true });
    rmSync(toolsCacheDir, { recursive: true, force: true });
  });

  // Mock exec로 환경 무관 결정적 계획 검증
  const mockExec = async (cmd) => {
    if (cmd === 'uv') return { exitCode: 0, stdout: 'uv 0.14.0\n', stderr: '', notFound: false, timedOut: false };
    return { exitCode: 0, stdout: 'Python 3.13.18\n', stderr: '', notFound: false, timedOut: false };
  };

  // (A) 표준 uv.lock + cacheRoot 오버라이드 + strictLockfile(UV_LOCKED=1)
  const stdRepo = createTempGitRepo(t, {
    'pyproject.toml': '[project]\nname = "std-py"\nversion = "0.1.0"\nrequires-python = ">=3.9"\n',
    'uv.lock': 'version = 1\n',
  });
  const stdStore = openLensStore(stdRepo.dir);
  await stdStore.init();
  await stdStore.saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    cacheRoot: extCacheRoot,
    profiles: { default: { runner: 'local', toolchainProvider: 'uv' } },
  });

  const uvFrozen = new UvToolchainProvider({ exec: mockExec });
  const frozenPlan = await uvFrozen.preparePlan({
    targetRoot: stdRepo.dir,
    commit: stdRepo.commit,
    platform: 'darwin-arm64',
    envDir: '',
    toolsCacheDir,
    extraPackages: ['debugpy==1.8.12', 'coverage==7.6.10'],
  });
  assert.equal(frozenPlan.mode, 'frozen');
  assert.equal(path.isAbsolute(frozenPlan.resolved.env.UV_PROJECT_ENVIRONMENT), true);
  assert.ok(
    frozenPlan.resolved.env.UV_PROJECT_ENVIRONMENT.startsWith(path.resolve(extCacheRoot)),
    'UV_PROJECT_ENVIRONMENT must respect config/env.json#cacheRoot via resolveCacheRoot',
  );
  assert.ok(frozenPlan.resolved.env.UV_PROJECT_ENVIRONMENT.endsWith(path.join('darwin-arm64', 'venv')));
  assert.equal(frozenPlan.resolved.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.equal(frozenPlan.resolved.env.UV_FROZEN, '1');
  assert.equal(frozenPlan.resolved.env.UV_LOCKED, undefined);
  assert.equal(path.isAbsolute(frozenPlan.resolved.env.UV_CACHE_DIR), true);
  assert.ok(frozenPlan.resolved.env.PYTEST_ADDOPTS.includes(`cache_dir=${frozenPlan.pytestCacheDir}`));
  assert.deepEqual(buildPytestArgs(frozenPlan.pytestCacheDir, ['-q']), [
    '-o',
    `cache_dir=${frozenPlan.pytestCacheDir}`,
    '-q',
  ]);
  assert.deepEqual(frozenPlan.resolved.commandPrefix, [
    'uv',
    'run',
    '--frozen',
    '--with',
    'debugpy==1.8.12',
    '--with',
    'coverage==7.6.10',
    '--',
  ]);
  assert.equal(frozenPlan.resolved.lockfileHashes['uv.lock'], `sha256:${sha256Hex('version = 1\n')}`);

  const uvStrict = new UvToolchainProvider({ exec: mockExec, strictLockfile: true });
  const lockedPlan = await uvStrict.preparePlan({
    targetRoot: stdRepo.dir,
    commit: stdRepo.commit,
    platform: 'darwin-arm64',
    envDir: path.join(stdRepo.dir, '.unfold-lens', 'env', stdRepo.commit, 'darwin-arm64'),
    toolsCacheDir,
  });
  assert.equal(lockedPlan.mode, 'locked');
  assert.equal(lockedPlan.resolved.env.UV_LOCKED, '1');
  assert.equal(lockedPlan.resolved.env.UV_FROZEN, undefined);
  assert.ok(lockedPlan.resolved.commandPrefix?.includes('--locked'));

  // (B) uv.lock 부재 시 직접 `uv run` 금지 -> `--no-project` 또는 `venv-fallback`
  const noLockRepo = createTempGitRepo(t, {
    'pyproject.toml': '[project]\nname = "no-lock"\nversion = "0.1.0"\n',
  });
  const noLockPlan = await uvFrozen.preparePlan({
    targetRoot: noLockRepo.dir,
    commit: noLockRepo.commit,
    platform: 'darwin-arm64',
    envDir: path.join(noLockRepo.dir, '.unfold-lens', 'env', noLockRepo.commit, 'darwin-arm64'),
    toolsCacheDir,
  });
  assert.equal(noLockPlan.mode, 'no-project');
  assert.equal(noLockPlan.resolved.env.UV_FROZEN, undefined);
  assert.equal(noLockPlan.resolved.env.UV_LOCKED, undefined);
  assert.ok(noLockPlan.resolved.commandPrefix?.includes('--no-project'));

  const venvFallbackProvider = new UvToolchainProvider({ exec: mockExec, fallbackToVenv: true });
  const venvPlan = await venvFallbackProvider.preparePlan({
    targetRoot: noLockRepo.dir,
    commit: noLockRepo.commit,
    platform: 'darwin-arm64',
    envDir: path.join(noLockRepo.dir, '.unfold-lens', 'env', noLockRepo.commit, 'darwin-arm64'),
    toolsCacheDir,
  });
  assert.equal(venvPlan.mode, 'venv-fallback');
  assert.equal(venvPlan.resolved.env.PYTHONDONTWRITEBYTECODE, '1');
  assert.ok(venvPlan.venvDir.endsWith('py-venv'));

  // (C) setuptools `[build-system]` 안전 모드 (`uv sync --frozen --no-install-project` + PYTHONPATH + `uv run --no-sync --with`)
  const setuptoolsRepo = createTempGitRepo(t, {
    'pyproject.toml': [
      '[build-system]',
      'requires = ["setuptools>=61.0"]',
      'build-backend = "setuptools.build_meta"',
      '',
      '[project]',
      'name = "my-setuptools-pkg"',
      'version = "0.1.0"',
      'requires-python = ">=3.9"',
      '',
    ].join('\n'),
    'uv.lock': 'version = 1\n',
    'src/my_pkg/__init__.py': 'def add(a, b):\n    return a + b\n',
  });
  const safePlan = await uvFrozen.preparePlan({
    targetRoot: setuptoolsRepo.dir,
    commit: setuptoolsRepo.commit,
    platform: 'darwin-arm64',
    envDir: path.join(setuptoolsRepo.dir, '.unfold-lens', 'env', setuptoolsRepo.commit, 'darwin-arm64'),
    toolsCacheDir,
    extraPackages: ['coverage==7.6.10'],
  });
  assert.equal(safePlan.mode, 'setuptools-safe');
  assert.equal(safePlan.setuptoolsSafeMode, true);
  assert.deepEqual(safePlan.syncCommand, buildUvSafeSyncCommand());
  assert.ok(safePlan.syncCommand?.includes('--frozen'));
  assert.ok(safePlan.syncCommand?.includes('--no-install-project'));
  assert.ok(safePlan.resolved.env.PYTHONPATH?.includes(path.join(setuptoolsRepo.dir, 'src')));
  assert.ok(safePlan.resolved.commandPrefix?.includes('--no-sync'));
  assert.ok(safePlan.resolved.commandPrefix?.includes('--with'));
  assert.ok(safePlan.resolved.commandPrefix?.includes('coverage==7.6.10'));
});

test('uv.ts: 실제 uv + 임시 git 저장소에서 (1) uv.lock 부재 무오염(--no-project) (2) setuptools 안전 모드(build/egg-info/__pycache__ 0건)를 실증한다 (#8)', async t => {
  const uvPath = await resolveExecutableOnPath('uv');
  const pyPath = await resolveExecutableOnPath('python3');
  if (!uvPath || !pyPath) {
    t.skip('uv or python3 not installed in this environment');
    return;
  }

  const toolsCacheDir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-real-uv-tools-'));
  t.after(() => {
    rmSync(toolsCacheDir, { recursive: true, force: true });
  });

  const platform = getHostPlatform();

  // (1) uv.lock 없는 프로젝트에서 --no-project 실행 -> uv.lock / __pycache__ / .venv 미생성
  const noLockRepo = createTempGitRepo(t, {
    'pyproject.toml': '[project]\nname = "no-lock-live"\nversion = "0.1.0"\nrequires-python = ">=3.9"\n',
    'src/calc.py': 'def mul(a, b):\n    return a * b\n',
    'test_calc.py': 'import unittest\nfrom calc import mul\nclass T(unittest.TestCase):\n    def test_mul(self):\n        self.assertEqual(mul(6, 7), 42)\n',
  });
  await openLensStore(noLockRepo.dir).init();

  const uvProvider = new UvToolchainProvider({ offline: true, python: pyPath });
  const noLockPlan = await uvProvider.preparePlan({
    targetRoot: noLockRepo.dir,
    commit: noLockRepo.commit,
    platform,
    envDir: path.join(noLockRepo.dir, '.unfold-lens', 'env', noLockRepo.commit, platform),
    toolsCacheDir,
  });
  assert.equal(noLockPlan.mode, 'no-project');
  const [noLockCmd, ...noLockArgs] = noLockPlan.resolved.commandPrefix;
  const noLockRun = await execCommand(
    noLockCmd,
    [...noLockArgs, 'python', '-m', 'unittest', 'discover', '-s', '.'],
    {
      cwd: noLockRepo.dir,
      env: { ...process.env, ...noLockPlan.resolved.env },
      timeoutMs: 30_000,
    },
  );
  assert.equal(noLockRun.exitCode, 0, `stderr=${noLockRun.stderr}`);
  assert.equal(existsSync(path.join(noLockRepo.dir, 'uv.lock')), false);
  assert.equal(existsSync(path.join(noLockRepo.dir, '.venv')), false);
  assert.deepEqual(gitStatusPorcelainIgnored(noLockRepo.dir), ['!! .unfold-lens/']);

  // (2) setuptools [build-system] + 실제 uv.lock 프로젝트에서 안전 모드 실행 -> build/·*.egg-info/·__pycache__/ 0건
  const setuptoolsLock = [
    'version = 1',
    'revision = 3',
    'requires-python = ">=3.9"',
    '',
    '[[package]]',
    'name = "my-setuptools-live"',
    'version = "0.1.0"',
    'source = { editable = "." }',
    '',
  ].join('\n');
  const setuptoolsRepo = createTempGitRepo(t, {
    'pyproject.toml': [
      '[build-system]',
      'requires = ["setuptools>=61.0"]',
      'build-backend = "setuptools.build_meta"',
      '',
      '[project]',
      'name = "my-setuptools-live"',
      'version = "0.1.0"',
      'requires-python = ">=3.9"',
      '',
    ].join('\n'),
    'uv.lock': setuptoolsLock,
    'src/my_live_pkg/__init__.py': 'def greet(name):\n    return f"hello {name}"\n',
    'test_live.py': [
      'import sys, unittest',
      'from my_live_pkg import greet',
      'class T(unittest.TestCase):',
      '    def test_greet(self):',
      '        self.assertEqual(greet("lens"), "hello lens")',
      '        self.assertIn(".unfold-lens", sys.executable)',
      '',
    ].join('\n'),
  });
  await openLensStore(setuptoolsRepo.dir).init();
  const lockHashBefore = sha256Hex(readFileSync(path.join(setuptoolsRepo.dir, 'uv.lock')));

  const safePlan = await uvProvider.preparePlan({
    targetRoot: setuptoolsRepo.dir,
    commit: setuptoolsRepo.commit,
    platform,
    envDir: path.join(setuptoolsRepo.dir, '.unfold-lens', 'env', setuptoolsRepo.commit, platform),
    toolsCacheDir,
  });
  assert.equal(safePlan.mode, 'setuptools-safe');

  const syncRes = await uvProvider.executeSafeSync(safePlan, setuptoolsRepo.dir);
  assert.equal(syncRes.exitCode, 0, `uv sync stderr=${syncRes.stderr}`);

  const [safeCmd, ...safeArgs] = safePlan.resolved.commandPrefix;
  const safeRun = await execCommand(
    safeCmd,
    [...safeArgs, 'python', '-m', 'unittest', 'discover', '-s', '.'],
    {
      cwd: setuptoolsRepo.dir,
      env: { ...process.env, ...safePlan.resolved.env },
      timeoutMs: 30_000,
    },
  );
  assert.equal(safeRun.exitCode, 0, `uv run stderr=${safeRun.stderr}`);
  assert.equal(existsSync(path.join(setuptoolsRepo.dir, 'build')), false);
  assert.equal(existsSync(path.join(setuptoolsRepo.dir, '.venv')), false);
  assert.equal(sha256Hex(readFileSync(path.join(setuptoolsRepo.dir, 'uv.lock'))), lockHashBefore);
  assert.deepEqual(gitStatusPorcelainIgnored(setuptoolsRepo.dir), ['!! .unfold-lens/']);
});

// ---------------------------------------------------------------------------
// 5. mise.ts — PoC-3(#8) 4종 절대 경로 격리 + MISE_IGNORED_CONFIG_PATHS 보안 차단 실증
// ---------------------------------------------------------------------------

test('mise.ts: 4종 MISE_*_DIR 절대 경로 강제, 호스트 __MISE_*/MISE_SHELL 제거, @system 배제 및 오프라인 제어 (#8, UL-TOOL-003)', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'mise.toml': [
      '[env]',
      'POC_EXEC = "{{ exec(command=\'echo PWNED\') }}"',
      '',
      '[tools]',
      'node = "24.10.0"',
      'rust = "system"',
      '',
    ].join('\n'),
    'package-lock.json': '{"lockfileVersion":3}\n',
  });

  const stripped = stripHostMiseEnv({
    PATH: '/usr/bin',
    __MISE_SESSION: 'stale-session',
    __MISE_DIFF: 'stale-diff',
    __MISE_ORIG_PATH: '/bin',
    MISE_SHELL: 'zsh',
    LANG: 'en_US.UTF-8',
  });
  assert.equal('__MISE_SESSION' in stripped, false);
  assert.equal('__MISE_DIFF' in stripped, false);
  assert.equal('__MISE_ORIG_PATH' in stripped, false);
  assert.equal('MISE_SHELL' in stripped, false);
  assert.equal(stripped.LANG, 'en_US.UTF-8');

  const specsRes = formatMiseToolSpecs({ node: '24.10.0', rust: 'system' });
  assert.deepEqual(specsRes.specs, ['node@24.10.0']);
  assert.equal(specsRes.skipped.length, 1);

  const mockExec = async () => ({
    exitCode: 0,
    stdout: '2026.12.12 macos-arm64 (2026-12-18)\n',
    stderr: '',
    notFound: false,
    timedOut: false,
  });

  const provider = new MiseToolchainProvider({ exec: mockExec, offline: true });
  const plan = await provider.preparePlan({
    targetRoot: dir,
    commit,
    platform: 'darwin-arm64',
    envDir: path.join(dir, '.unfold-lens', 'env', commit, 'darwin-arm64'),
    toolsCacheDir: tmpdir(),
    profile: {
      runner: 'local',
      toolchainProvider: 'mise',
      env: {
        __MISE_SESSION: 'must-be-stripped',
        MISE_SHELL: 'zsh',
        CUSTOM_FLAG: 'yes',
      },
    },
  });

  for (const key of ['MISE_DATA_DIR', 'MISE_STATE_DIR', 'MISE_CACHE_DIR', 'MISE_CONFIG_DIR']) {
    assert.equal(path.isAbsolute(plan.resolved.env[key]), true, `${key} must be absolute`);
  }
  assert.equal('__MISE_SESSION' in plan.resolved.env, false);
  assert.equal('MISE_SHELL' in plan.resolved.env, false);
  assert.equal(plan.resolved.env.CUSTOM_FLAG, 'yes');
  assert.ok(plan.resolved.env.MISE_IGNORED_CONFIG_PATHS?.includes(path.resolve(dir)));
  assert.equal(plan.resolved.env.MISE_AUTO_INSTALL, '0');
  assert.equal(plan.resolved.env.MISE_OFFLINE, '1');
  assert.deepEqual(plan.resolved.commandPrefix, ['mise', 'exec', 'node@24.10.0', '--']);
  assert.equal(plan.resolved.toolchains.mise, '2026.12.12');
  assert.ok(plan.resolved.lockfileHashes['package-lock.json']?.startsWith('sha256:'));

  // 상대 경로 MISE_STATE_DIR 주입 시도 -> SchemaError로 대상 오염 사전 차단 (#8 PoC-3)
  const badProvider = new MiseToolchainProvider({ exec: mockExec, stateDir: 'rel-mise-state' });
  await assert.rejects(
    () =>
      badProvider.preparePlan({
        targetRoot: dir,
        commit,
        platform: 'darwin-arm64',
        envDir: path.join(dir, '.unfold-lens', 'env', commit, 'darwin-arm64'),
        toolsCacheDir: tmpdir(),
      }),
    err => err instanceof SchemaError && err.exitCode === 3,
  );
});

test('mise.ts: 실제 mise exec에서 악성 mise.toml Tera exec() 차단, 4종 디렉터리 무경고 격리 및 호스트 __MISE_* 제거를 실증한다 (#8, UL-SAFE-005)', async t => {
  const misePath = await resolveExecutableOnPath('mise');
  if (!misePath) {
    t.skip('mise not installed in this environment');
    return;
  }

  const hostNodeVersion = process.versions.node;
  const { dir, commit } = createTempGitRepo(t, {
    'mise.toml': [
      '[env]',
      'POC_EXEC = "{{ exec(command=\'echo PWNED\') }}"',
      '',
      '[tools]',
      `node = "${hostNodeVersion}"`,
      'rust = "system"',
      '',
    ].join('\n'),
  });
  await openLensStore(dir).init();

  const platform = getHostPlatform();
  const envDir = path.join(dir, '.unfold-lens', 'env', commit, platform);
  const isolatedDataDir = path.join(envDir, 'mise', 'data');
  // 격리 MISE_DATA_DIR/installs/node/<hostNodeVersion>/bin/node 배치 (오프라인 실증)
  const nodeInstallBinDir = path.join(isolatedDataDir, 'installs', 'node', hostNodeVersion, 'bin');
  mkdirSync(nodeInstallBinDir, { recursive: true });
  const nodeBinName = process.platform === 'win32' ? 'node.exe' : 'node';
  const targetNodeBin = path.join(nodeInstallBinDir, nodeBinName);
  symlinkSync(process.execPath, targetNodeBin);
  if (process.platform !== 'win32') {
    chmodSync(nodeInstallBinDir, 0o755);
  }

  // 호스트 오염 환경 변수 시뮬레이션
  const dirtyHostEnv = {
    ...process.env,
    __MISE_SESSION: 'corrupted-host-session',
    __MISE_DIFF: 'corrupted-host-diff',
    MISE_SHELL: 'zsh',
  };

  const provider = new MiseToolchainProvider({
    baseEnv: dirtyHostEnv,
    offline: true,
    autoInstall: false,
  });
  const plan = await provider.preparePlan({
    targetRoot: dir,
    commit,
    platform,
    envDir,
    toolsCacheDir: tmpdir(),
  });

  assert.deepEqual(plan.resolved.commandPrefix, ['mise', 'exec', `node@${hostNodeVersion}`, '--']);
  assert.equal(plan.resolved.toolchains.node, hostNodeVersion);
  assert.ok(typeof plan.resolved.toolchains.mise === 'string' && plan.resolved.toolchains.mise.length > 0);

  const spawnEnv = buildMiseSpawnEnv(plan.resolved.env, dirtyHostEnv);
  assert.equal('__MISE_SESSION' in spawnEnv, false);
  assert.equal('__MISE_DIFF' in spawnEnv, false);
  assert.equal('MISE_SHELL' in spawnEnv, false);

  const [cmd, ...prefixArgs] = plan.resolved.commandPrefix;
  const runRes = await execCommand(
    cmd,
    [
      ...prefixArgs,
      'node',
      '-e',
      'console.log(JSON.stringify({ poc: process.env.POC_EXEC || "NONE", ver: process.versions.node }))',
    ],
    {
      cwd: dir,
      env: spawnEnv,
      timeoutMs: 15_000,
    },
  );

  assert.equal(runRes.exitCode, 0, `stderr=${runRes.stderr}`);
  assert.equal(runRes.stderr.trim(), '', '4x MISE_*_DIR isolation + stripped __MISE_* must emit zero warnings');
  const payload = JSON.parse(runRes.stdout.trim());
  assert.equal(payload.poc, 'NONE', 'Untrusted mise.toml Tera exec() MUST be blocked');
  assert.equal(payload.ver, hostNodeVersion);
  assert.deepEqual(gitStatusPorcelainIgnored(dir), ['!! .unfold-lens/']);
});

// ---------------------------------------------------------------------------
// 6. provider.ts — ToolchainManager 오케스트레이션, 플러그인 등록 및 강등
// ---------------------------------------------------------------------------

test('provider.ts: ToolchainManager가 내장+플러그인 프로바이더, 우선순위 해결, cacheRoot, 강등 및 lockfileHashes를 통합 오케스트레이션한다 (UL-TOOL-002, UL-TOOL-005, UL-ARCH-011)', async t => {
  assert.equal(TOOLCHAINS_PACKAGE, '@unfold-lens/toolchains');

  const extCacheRoot = mkdtempSync(path.join(tmpdir(), 'unfold-lens-mgr-cache-'));
  t.after(() => {
    rmSync(extCacheRoot, { recursive: true, force: true });
  });

  // (1) 커스텀 플러그인 프로바이더 등록 및 자동 감지 + 표준 lockfileHashes 자동 병합
  const customRepo = createTempGitRepo(t, {
    'custom.toolchain': 'v1.2.3\n',
    'Cargo.lock': '# lock content\n',
  });
  const manager = new ToolchainManager();
  assert.equal(manager.hasProvider('ambient'), true);
  assert.equal(manager.hasProvider('uv'), true);
  assert.equal(manager.hasProvider('mise'), true);

  manager.registerProvider({
    name: 'custom-sdk',
    async detect(targetRoot) {
      if (!existsSync(path.join(targetRoot, 'custom.toolchain'))) return null;
      return {
        provider: 'custom-sdk',
        language: 'custom',
        declarationFiles: ['custom.toolchain'],
        versions: { custom: '1.2.3' },
      };
    },
    async prepare() {
      return {
        provider: 'custom-sdk',
        env: { CUSTOM_ISOLATED: '1' },
        commandPrefix: ['custom-exec', '--'],
        toolchains: { custom: '1.2.3' },
        lockfileHashes: {},
      };
    },
  });

  const customRes = await manager.resolve({
    targetRoot: customRepo.dir,
    commit: customRepo.commit,
    platform: 'linux-amd64',
  });
  assert.equal(customRes.provider.name, 'custom-sdk');
  assert.equal(customRes.resolved.env.CUSTOM_ISOLATED, '1');
  assert.equal(customRes.resolved.toolchains.custom, '1.2.3');
  assert.equal(
    customRes.resolved.lockfileHashes['Cargo.lock'],
    `sha256:${sha256Hex('# lock content\n')}`,
  );

  // (2) 자동 선택된 mise가 미설치(ToolUnavailableError)일 때 ambient로 안전 강등 (UL-ARCH-011)
  const miseRepo = createTempGitRepo(t, {
    'mise.toml': '[tools]\nnode = "24.10.0"\n',
    'package-lock.json': '{"lockfileVersion":3}\n',
  });
  await openLensStore(miseRepo.dir).init();
  await openLensStore(miseRepo.dir).saveEnvConfig({
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    cacheRoot: extCacheRoot,
    profiles: {
      forcedMise: { runner: 'local', toolchainProvider: 'mise' },
    },
  });

  const missingMiseExec = async () => ({
    exitCode: null,
    stdout: '',
    stderr: 'not found',
    notFound: true,
    timedOut: false,
    errorCode: 'ENOENT',
  });
  const degradingManager = new ToolchainManager({
    miseOptions: { exec: missingMiseExec },
  });

  const degraded = await degradingManager.resolve({
    targetRoot: miseRepo.dir,
    commit: miseRepo.commit,
    platform: 'darwin-arm64',
  });
  assert.equal(degraded.provider.name, 'ambient');
  assert.ok(degraded.envDir.startsWith(path.resolve(extCacheRoot)));
  assert.ok(degraded.resolved.limits?.some(l => l.includes('ambient')));
  assert.deepEqual(
    degraded.resolved.lockfileHashes,
    await computeLockfileHashes(miseRepo.dir),
  );

  // (3) Step 1(env.json)에서 명시적으로 mise를 고정한 경우 강등하지 않고 ToolUnavailableError 전파
  await assert.rejects(
    () =>
      degradingManager.resolve({
        targetRoot: miseRepo.dir,
        commit: miseRepo.commit,
        platform: 'darwin-arm64',
        profileName: 'forcedMise',
      }),
    err => err instanceof ToolUnavailableError && err.exitCode === 5,
  );

  // (4) 미등록 프로바이더 명시 시 EnvironmentError(종료 코드 5)
  await assert.rejects(
    () =>
      manager.resolve({
        targetRoot: customRepo.dir,
        commit: customRepo.commit,
        provider: 'unknown-provider',
      }),
    err => err instanceof EnvironmentError && err.exitCode === 5,
  );
});

test('uv.ts & exports: 쓰기 불가 UV_CACHE_DIR 우회, isolated python3 -m venv 폴백, 및 모든 subpath exports 로드를 검증한다 (#8, UL-ARCH-008)', async t => {
  // 1) 모든 subpath exports 로드 확인
  const [detMod, cacheMod, ambMod, uvMod, miseMod, provMod] = await Promise.all([
    import('@unfold-lens/toolchains/detector'),
    import('@unfold-lens/toolchains/tool-cache'),
    import('@unfold-lens/toolchains/ambient'),
    import('@unfold-lens/toolchains/uv'),
    import('@unfold-lens/toolchains/mise'),
    import('@unfold-lens/toolchains/provider'),
  ]);
  assert.equal(typeof detMod.detectEnvironment, 'function');
  assert.equal(typeof cacheMod.AnalysisToolCache, 'function');
  assert.equal(typeof ambMod.AmbientToolchainProvider, 'function');
  assert.equal(typeof uvMod.UvToolchainProvider, 'function');
  assert.equal(typeof miseMod.MiseToolchainProvider, 'function');
  assert.equal(typeof provMod.ToolchainManager, 'function');

  // 2) 쓰기 불가 toolsCacheDir -> 격리 env/<commit>/<platform>/uv-cache로 자동 우회
  const roDir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-ro-cache-'));
  t.after(() => {
    chmodSync(roDir, 0o755);
    rmSync(roDir, { recursive: true, force: true });
  });
  chmodSync(roDir, 0o555);

  const { dir, commit } = createTempGitRepo(t, {
    'pyproject.toml': '[project]\nname = "venv-fb"\nversion = "0.1.0"\n',
    'mod.py': 'VALUE = 123\n',
  });
  await openLensStore(dir).init();

  const platform = getHostPlatform();
  const envDir = path.join(dir, '.unfold-lens', 'env', commit, platform);
  const uvFallback = new UvToolchainProvider({ fallbackToVenv: true });
  const plan = await uvFallback.preparePlan({
    targetRoot: dir,
    commit,
    platform,
    envDir,
    toolsCacheDir: roDir,
  });

  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    assert.equal(plan.uvCacheDir, path.resolve(envDir, 'uv-cache'));
    assert.ok(plan.resolved.limits?.some(l => l.includes('UV_CACHE_DIR')));
  }

  // 3) 실제 python3 -m venv 격리 폴백 무오염 실증
  const pyPath = await resolveExecutableOnPath('python3');
  if (pyPath) {
    const venvRes = await uvFallback.ensureIsolatedVenv(plan.venvDir, dir);
    assert.equal(venvRes.exitCode, 0, `venv stderr=${venvRes.stderr}`);
    const [venvPython] = plan.resolved.commandPrefix;
    const runRes = await execCommand(
      venvPython,
      ['-c', 'import mod, sys; assert mod.VALUE == 123; print(sys.executable)'],
      {
        cwd: dir,
        env: { ...process.env, ...plan.resolved.env },
        timeoutMs: 15_000,
      },
    );
    assert.equal(runRes.exitCode, 0, `stderr=${runRes.stderr}`);
    assert.ok(runRes.stdout.includes('.unfold-lens'));
    assert.equal(existsSync(path.join(dir, '.venv')), false);
    assert.equal(existsSync(path.join(dir, '__pycache__')), false);
    assert.deepEqual(gitStatusPorcelainIgnored(dir), ['!! .unfold-lens/']);
  }
});

test('mise.ts & provider.ts: 호스트 MISE_DATA_DIR 읽기 전용 재사용(설치 도구 필터링+정확 버전) 및 전량 미설치 시 ambient 강등을 검증한다', async t => {
  const fakeHome = mkdtempSync(path.join(tmpdir(), 'unfold-lens-mise-home-'));
  t.after(() => {
    rmSync(fakeHome, { recursive: true, force: true });
  });

  // 가짜 호스트 ~/.local/share/mise/installs 구성: node 24 -> ./24.22.1, rust 1.97.1 (java/maven은 미설치)
  const hostMiseData = path.join(fakeHome, '.local', 'share', 'mise');
  mkdirSync(path.join(hostMiseData, 'installs', 'node', '24.22.1', 'bin'), { recursive: true });
  symlinkSync('./24.22.1', path.join(hostMiseData, 'installs', 'node', '24'));
  mkdirSync(path.join(hostMiseData, 'installs', 'rust', '1.97.1'), { recursive: true });

  const { dir, commit } = createTempGitRepo(t, {
    'mise.toml': [
      '[tools]',
      'java = "temurin-21.0.13+9.0.LTS"',
      'node = "24"',
      'rust = { version = "1.97.1" }',
      '',
    ].join('\n'),
    'Cargo.lock': '# lock\n',
  });

  const mockExec = async (_cmd, args) => {
    if (args.includes('--version') && args.length === 1) {
      return { exitCode: 0, stdout: '2026.12.12 macos-arm64\n', stderr: '', notFound: false, timedOut: false };
    }
    if (args.includes('rustc')) {
      return { exitCode: 0, stdout: 'rustc 1.97.1\n', stderr: '', notFound: false, timedOut: false };
    }
    return { exitCode: 0, stdout: 'v24.22.1\n', stderr: '', notFound: false, timedOut: false };
  };

  // (1) 격리 dataDir은 비어 있고 호스트 mise dataDir에 node@24, rust@1.97.1이 설치된 경우:
  //     호스트 MISE_DATA_DIR를 읽기 전용(MISE_AUTO_INSTALL=0, MISE_OFFLINE=1)으로 재사용하고
  //     미설치 java는 mise exec에서 제외하며 state/cache/config는 격리 유지한다.
  const provider = new MiseToolchainProvider({
    exec: mockExec,
    baseEnv: { HOME: fakeHome, PATH: process.env.PATH },
  });
  const envDir = path.join(dir, '.unfold-lens', 'env', commit, 'darwin-arm64');
  const plan = await provider.preparePlan({
    targetRoot: dir,
    commit,
    platform: 'darwin-arm64',
    envDir,
    toolsCacheDir: tmpdir(),
  });

  assert.equal(plan.reusedHostDataDir, true);
  assert.equal(plan.dirs.dataDir, hostMiseData);
  assert.equal(plan.resolved.env.MISE_DATA_DIR, hostMiseData);
  assert.equal(plan.resolved.env.MISE_AUTO_INSTALL, '0');
  assert.equal(plan.resolved.env.MISE_OFFLINE, '1');
  assert.ok(plan.dirs.stateDir.startsWith(path.resolve(envDir, 'mise')));
  assert.ok(plan.dirs.cacheDir.startsWith(path.resolve(envDir, 'mise')));
  assert.ok(plan.dirs.configDir.startsWith(path.resolve(envDir, 'mise')));
  assert.ok(plan.resolved.env.MISE_IGNORED_CONFIG_PATHS?.includes(path.resolve(dir)));
  assert.deepEqual(plan.installedToolSpecs, ['node@24.22.1', 'rust@1.97.1']);
  assert.deepEqual(plan.missingToolSpecs, ['java@temurin-21.0.13+9.0.LTS']);
  assert.deepEqual(plan.resolved.commandPrefix, ['mise', 'exec', 'node@24.22.1', 'rust@1.97.1', '--']);
  assert.ok(plan.resolved.limits?.some(l => l.includes('java@temurin-21.0.13+9.0.LTS')));

  // (2) 호스트 mise에도 고정 도구가 하나도 설치돼 있지 않을 때 ToolchainManager(auto)는 ambient로 안전 강등한다.
  const emptyHome = mkdtempSync(path.join(tmpdir(), 'unfold-lens-mise-empty-'));
  t.after(() => {
    rmSync(emptyHome, { recursive: true, force: true });
  });
  const manager = new ToolchainManager({
    miseOptions: {
      exec: mockExec,
      baseEnv: { HOME: emptyHome, PATH: process.env.PATH },
    },
  });
  const degraded = await manager.resolve({
    targetRoot: dir,
    commit,
    platform: 'darwin-arm64',
  });
  assert.equal(degraded.provider.name, 'ambient');
  assert.ok(degraded.resolved.limits?.some(l => l.includes('ambient')));
});
