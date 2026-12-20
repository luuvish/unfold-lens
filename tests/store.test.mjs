import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CorruptionError,
  IntegrityError,
  SCHEMA_VERSIONS,
  SchemaError,
  recordId,
} from '@unfold-lens/core';
import {
  DEFAULT_ALLOWED_ENV_KEYS,
  STANDARD_LENS_SUBDIRS,
  acquireWriteLock,
  assertCleanBeforeRun,
  assertGitRepo,
  assertSafeRelativePosixPath,
  checkWindowsLongPaths,
  filterRecordedEnv,
  getBuildDir,
  getDefaultToolsCacheDir,
  getEnvDir,
  getHostPlatform,
  getIndexDir,
  getReviewFilePath,
  gitBlobHash,
  gitDiffNameStatus,
  gitDiffUnified,
  gitStatusSnapshot,
  isSensitiveEnvKey,
  openLensStore,
  readCommitFile,
  readCommitLines,
  resolveCacheRoot,
  resolveCommit,
  resolveJsonPointer,
  scanSecretPatterns,
  toExtendedWindowsPath,
  toHostPath,
  toPosixPath,
  verifyAfterRunAndCleanup,
  verifyImportBundle,
} from '@unfold-lens/store';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t, files = { 'src/app.ts': 'line 1\nline 2\nline 3\nline 4\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-store-test-'));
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

// ---------------------------------------------------------------------------
// 1. paths.ts — POSIX 정규화, .. 차단, OS 캐시 경로, Windows \\?\ 및 cacheRoot
// ---------------------------------------------------------------------------

test('paths.ts: POSIX 정규화, .. 탈출 차단, Windows 확장 경로, 전역 도구 캐시 및 cacheRoot 해석 (UL-ARCH-015, UL-DATA-003, UL-SAFE-004)', () => {
  assert.equal(toPosixPath('src\\core\\record.ts'), 'src/core/record.ts');
  assert.equal(toPosixPath('./src//core\\record.ts/'), 'src/core/record.ts');
  assert.equal(toPosixPath('/tmp//foo/bar/'), '/tmp/foo/bar');

  assert.equal(assertSafeRelativePosixPath('./src\\a//b.ts/'), 'src/a/b.ts');
  assert.equal(assertSafeRelativePosixPath('src/sub/../b.ts'), 'src/b.ts');
  for (const bad of ['', '.', './', '..', '../outside', 'a/../../outside', '/etc/passwd', '\\etc\\passwd', 'C:\\repo\\a.ts', 'bad\0path']) {
    assert.throws(() => assertSafeRelativePosixPath(bad), SchemaError);
  }

  assert.equal(toHostPath('/repo/root', 'src/index.ts', { platform: 'linux' }), '/repo/root/src/index.ts');
  assert.throws(() => toHostPath('/repo/root', '../secret.txt', { platform: 'linux' }), SchemaError);

  // Windows \\?\ 확장 경로 처리
  assert.equal(toExtendedWindowsPath('/Users/dev/project', 'darwin'), '/Users/dev/project');
  assert.equal(
    toExtendedWindowsPath('C:\\Users\\dev\\project\\file.json', 'win32'),
    '\\\\?\\C:\\Users\\dev\\project\\file.json',
  );
  assert.equal(
    toExtendedWindowsPath('\\\\?\\C:\\already\\extended', 'win32'),
    '\\\\?\\C:\\already\\extended',
  );
  assert.equal(
    toExtendedWindowsPath('\\\\fileserver\\share\\repo\\a.json', 'win32'),
    '\\\\?\\UNC\\fileserver\\share\\repo\\a.json',
  );
  const longRel = `${'deep-segment/'.repeat(20)}file.json`;
  const longWinHost = toHostPath('C:\\repo', longRel, { platform: 'win32' });
  assert.ok(longWinHost.startsWith('\\\\?\\C:\\repo\\'));

  // OS별 전역 분석 도구 캐시 경로 + UNFOLD_LENS_TOOLS_DIR 오버라이드
  assert.equal(
    getDefaultToolsCacheDir({
      platform: 'linux',
      env: { UNFOLD_LENS_TOOLS_DIR: '/opt/custom-tools', XDG_CACHE_HOME: '/ignored' },
    }),
    '/opt/custom-tools',
  );
  assert.equal(
    getDefaultToolsCacheDir({
      platform: 'linux',
      env: { XDG_CACHE_HOME: '/var/cache/user', HOME: '/home/dev' },
    }),
    '/var/cache/user/unfold-lens/tools',
  );
  assert.equal(
    getDefaultToolsCacheDir({
      platform: 'linux',
      env: { HOME: '/home/dev' },
    }),
    '/home/dev/.cache/unfold-lens/tools',
  );
  assert.equal(
    getDefaultToolsCacheDir({
      platform: 'darwin',
      env: { HOME: '/Users/dev' },
    }),
    '/Users/dev/Library/Caches/unfold-lens/tools',
  );
  assert.equal(
    getDefaultToolsCacheDir({
      platform: 'win32',
      env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' },
    }),
    'C:\\Users\\dev\\AppData\\Local\\unfold-lens\\tools',
  );

  // cacheRoot 해석 및 <platform> / reviews/<commit>/ 배치
  const commit = 'a'.repeat(40);
  assert.equal(resolveCacheRoot('/repo', null, { platform: 'linux' }), '/repo/.unfold-lens');
  assert.equal(
    resolveCacheRoot(
      'C:\\repo',
      { cacheRoot: '%LOCALAPPDATA%\\unfold-lens\\work\\abc' },
      { platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' } },
    ),
    'C:\\Users\\dev\\AppData\\Local\\unfold-lens\\work\\abc',
  );
  assert.equal(
    getEnvDir('/repo', commit, 'linux-amd64', 'uv', { cacheRoot: '/tmp/ul-cache' }, { platform: 'linux' }),
    `/tmp/ul-cache/env/${commit}/linux-amd64/uv`,
  );
  assert.equal(
    getBuildDir('/repo', commit, 'darwin-arm64', 'coverage', { cacheRoot: '/tmp/ul-cache' }, { platform: 'linux' }),
    `/tmp/ul-cache/build/${commit}/darwin-arm64/coverage`,
  );
  assert.equal(
    getIndexDir('/repo', commit, 'any', 'scip-typescript', 'linux'),
    `/repo/.unfold-lens/index/${commit}/any/scip-typescript`,
  );
  assert.equal(
    getReviewFilePath('/repo', commit, 'links', 'linux'),
    `/repo/.unfold-lens/reviews/${commit}/links.json`,
  );
  assert.equal(getHostPlatform('win32', 'x64'), 'windows-amd64');
  assert.equal(getHostPlatform('darwin', 'arm64'), 'darwin-arm64');
});

// ---------------------------------------------------------------------------
// 2. init() + .gitignore로 git status 청결 유지
// ---------------------------------------------------------------------------

test('init()은 .unfold-lens/ 표준 디렉터리와 .gitignore(*)를 생성하고 git status를 깨끗하게 유지한다 (UL-DATA-001)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);

  const initRes = await store.init();
  assert.equal(readFileSync(initRes.gitignorePath, 'utf8'), '*\n');
  for (const subdir of STANDARD_LENS_SUBDIRS) {
    assert.ok(existsSync(join(dir, '.unfold-lens', subdir)), `missing subdir ${subdir}`);
  }

  // .unfold-lens/ 안에 파일을 써도 대상 저장소의 git status가 오염되지 않는다.
  writeFileSync(join(dir, '.unfold-lens', 'config', 'note.txt'), 'local\n');
  assert.equal(runGit(dir, 'status', '--porcelain'), '');
  assert.deepEqual(await gitStatusSnapshot(dir), []);

  const clean = await store.assertCleanBeforeRun(commit);
  assert.equal(clean.clean, true);
  assert.equal(clean.commit, commit);

  // git 저장소가 아닌 디렉터리는 IntegrityError(종료 코드 2)로 거부한다.
  const nonGitDir = mkdtempSync(join(tmpdir(), 'unfold-lens-nongit-'));
  t.after(() => rmSync(nonGitDir, { recursive: true, force: true }));
  await assert.rejects(
    () => openLensStore(nonGitDir).init(),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );
  await assert.rejects(
    () => assertGitRepo(join(dir, 'src')),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );
});

// ---------------------------------------------------------------------------
// 3. putRecord / getRecord / loadCommitRecords + 변조 레코드 CorruptionError
// ---------------------------------------------------------------------------

test('putRecord/loadCommitRecords는 불변 저장·멱등 재등록·충돌 및 변조 레코드 CorruptionError를 강제한다 (UL-DATA-015)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();

  const codeRec = makeRecord({
    kind: 'code',
    commit,
    at: { path: 'src/app.ts', lines: [1, 2] },
    limits: [],
  });
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    at: { path: 'src/app.ts', lines: [1, 1], specId: 'SPEC-001', specRevision: 1 },
    limits: [],
  });

  const savedId = await store.putRecord(codeRec);
  assert.equal(savedId, codeRec.id);
  // 동일 내용 재저장 시 멱등 no-op
  assert.equal(await store.putRecord(codeRec), codeRec.id);
  await store.putRecord(docRec);

  const loadedSingle = await store.getRecord(commit, codeRec.id);
  assert.deepEqual(loadedSingle, codeRec);

  const loadedSet = await store.loadCommitRecords(commit);
  assert.equal(loadedSet.commit, commit);
  assert.equal(loadedSet.records.length, 2);
  assert.equal(loadedSet.evidence.length, 2);
  assert.equal(loadedSet.verifications.length, 0);
  assert.deepEqual(loadedSet.byId.get(codeRec.id), codeRec);

  // 잘못된 recordId를 가진 레코드 저장 시 CorruptionError
  const forged = { ...codeRec, limits: ['tampered'] };
  await assert.rejects(
    () => store.putRecord(forged),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );

  // 디스크의 레코드 파일을 변조하면 getRecord / loadCommitRecords 모두 CorruptionError(종료 코드 3)
  const recordPath = join(dir, '.unfold-lens', 'records', commit, `${codeRec.id}.json`);
  const tamperedJson = JSON.parse(readFileSync(recordPath, 'utf8'));
  tamperedJson.limits = ['tampered-on-disk'];
  writeFileSync(recordPath, `${JSON.stringify(tamperedJson, null, 2)}\n`);

  await assert.rejects(
    () => store.getRecord(commit, codeRec.id),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  await assert.rejects(
    () => store.loadCommitRecords(commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  // 충돌하는 레코드로 putRecord를 다시 호출해도 덮어쓰지 않고 CorruptionError
  await assert.rejects(
    () => store.putRecord(codeRec),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );

  // 다른 커밋의 유효 레코드 파일을 현재 커밋 디렉터리에 복사해도 commit 불일치로 CorruptionError
  rmSync(recordPath);
  const otherCommit = 'b'.repeat(40);
  const otherCommitRec = makeRecord({
    kind: 'code',
    commit: otherCommit,
    at: { path: 'src/app.ts', lines: [1, 1] },
    limits: [],
  });
  writeFileSync(
    join(dir, '.unfold-lens', 'records', commit, `${otherCommitRec.id}.json`),
    `${JSON.stringify(otherCommitRec, null, 2)}\n`,
  );
  await assert.rejects(
    () => store.getRecord(commit, otherCommitRec.id),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  await assert.rejects(
    () => store.loadCommitRecords(commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
});

// ---------------------------------------------------------------------------
// 4. assertCleanBeforeRun + verifyAfterRunAndCleanup 3대 무결성 회귀 테스트
// ---------------------------------------------------------------------------

test('assertCleanBeforeRun은 추적 변경·미추적 파일·HEAD 불일치를 IntegrityError(종료 코드 2)로 거부한다 (UL-CLI-003, UL-SAFE-001)', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    'src/app.ts': 'hello\n',
    '문서/한글 명세.md': '명세\n',
  });

  // HEAD 불일치 거부
  await assert.rejects(
    () => assertCleanBeforeRun(dir, '0'.repeat(40)),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // 미추적 파일(공백·한글 포함) 거부
  const untrackedPath = join(dir, '한글 임시.txt');
  writeFileSync(untrackedPath, 'untracked\n');
  await assert.rejects(
    () => assertCleanBeforeRun(dir, commit),
    err =>
      err instanceof IntegrityError &&
      err.exitCode === 2 &&
      Array.isArray(err.changedPaths) &&
      err.changedPaths.includes('한글 임시.txt'),
  );
  rmSync(untrackedPath);

  // 수정된 추적 파일 거부
  writeFileSync(join(dir, 'src/app.ts'), 'modified\n');
  await assert.rejects(
    () => assertCleanBeforeRun(dir, commit),
    err =>
      err instanceof IntegrityError &&
      err.exitCode === 2 &&
      Array.isArray(err.changedPaths) &&
      err.changedPaths.includes('src/app.ts'),
  );
});

test('verifyAfterRunAndCleanup은 (1) 신규 예외만 정리, (2) 기존 예외 디렉터리 보존, (3) 추적 파일 변조 시 미복원 IntegrityError를 강제한다 (UL-ARCH-010, UL-SAFE-001, UL-ACC-004)', async t => {
  const { dir, commit } = createTempGitRepo(t, {
    '.gitignore': '.lake/\nnode_modules/\n',
    'src/app.ts': 'const version = 1;\n',
  });
  const store = openLensStore(dir);
  await store.init();

  // 실행 전부터 이미 존재하던 예외 디렉터리(.lake, node_modules) 준비
  mkdirSync(join(dir, '.lake'), { recursive: true });
  writeFileSync(join(dir, '.lake', 'existing-cache.olean'), 'pre-existing\n');
  mkdirSync(join(dir, 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');

  const before = await assertCleanBeforeRun(dir, commit, ['.lake', 'node_modules', 'tmp/appmap', 'appmap.yml']);

  // 실행 중:
  // - .unfold-lens/ 아래 정상 산출물 생성 (허용)
  // - 신규 예외 경로(tmp/appmap/trace.json, appmap.yml) 생성 (정리 대상)
  // - 기존 예외 디렉터리(.lake/new-temp.olean) 안에 신규 파일 생성 (신규 파일만 정리, 기존 .lake/existing-cache.olean 보존)
  writeFileSync(join(dir, '.unfold-lens', 'runs', 'keep.log'), 'run log\n');
  mkdirSync(join(dir, 'tmp', 'appmap'), { recursive: true });
  writeFileSync(join(dir, 'tmp', 'appmap', 'trace.json'), '{"events":[]}\n');
  writeFileSync(join(dir, 'appmap.yml'), 'name: app\n');
  writeFileSync(join(dir, '.lake', 'new-temp.olean'), 'newly-generated\n');

  const afterRes = await verifyAfterRunAndCleanup(dir, before, ['.lake', 'node_modules', 'tmp/appmap', 'appmap.yml']);
  assert.equal(afterRes.clean, true);
  assert.deepEqual(afterRes.cleanedPaths, ['.lake/new-temp.olean', 'appmap.yml', 'tmp/appmap/trace.json']);
  assert.ok(afterRes.preservedExceptionPaths.includes('.lake'));
  assert.ok(afterRes.preservedExceptionPaths.includes('node_modules'));

  // (1) 신규 생성된 예외 경로와 빈 신규 부모 디렉터리는 삭제됨
  assert.equal(existsSync(join(dir, 'tmp', 'appmap', 'trace.json')), false);
  assert.equal(existsSync(join(dir, 'tmp', 'appmap')), false);
  assert.equal(existsSync(join(dir, 'tmp')), false);
  assert.equal(existsSync(join(dir, 'appmap.yml')), false);
  assert.equal(existsSync(join(dir, '.lake', 'new-temp.olean')), false);

  // (2) 실행 전 존재하던 예외 디렉터리와 기존 파일 + .unfold-lens/는 그대로 보존됨
  assert.equal(readFileSync(join(dir, '.lake', 'existing-cache.olean'), 'utf8'), 'pre-existing\n');
  assert.equal(readFileSync(join(dir, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'module.exports = 1;\n');
  assert.equal(readFileSync(join(dir, '.unfold-lens', 'runs', 'keep.log'), 'utf8'), 'run log\n');

  // (3) 실행 중 추적 파일을 변조하면 IntegrityError(종료 코드 2)를 던지고 변조 파일을 절대 되돌리지 않는다!
  // 추적 파일이 예외 목록 이름에 들어 있어도 신규 생성이 아니므로 역시 거부·미복원해야 한다.
  const beforeMutation = await assertCleanBeforeRun(dir, commit, ['tmp/appmap', 'src/app.ts']);
  const mutatedContent = 'const version = 999; // mutated during run\n';
  writeFileSync(join(dir, 'src/app.ts'), mutatedContent);
  writeFileSync(join(dir, 'stray-output.txt'), 'outside exception\n');

  await assert.rejects(
    () => verifyAfterRunAndCleanup(dir, beforeMutation, ['tmp/appmap', 'src/app.ts']),
    err =>
      err instanceof IntegrityError &&
      err.exitCode === 2 &&
      Array.isArray(err.changedPaths) &&
      err.changedPaths.includes('src/app.ts') &&
      err.changedPaths.includes('stray-output.txt'),
  );
  // 변조된 추적 파일과 예외 밖 파일이 자동 복원·삭제되지 않았음을 확인
  assert.equal(readFileSync(join(dir, 'src/app.ts'), 'utf8'), mutatedContent);
  assert.equal(readFileSync(join(dir, 'stray-output.txt'), 'utf8'), 'outside exception\n');
});

// ---------------------------------------------------------------------------
// 5. 쓰기 락 경합, 해제, await using 및 stale 락 복구
// ---------------------------------------------------------------------------

test('acquireWriteLock은 경합을 차단하고 해제·await using·stale 락 복구를 지원한다 (UL-ARCH-013)', async t => {
  const { dir } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();

  const lock1 = await store.acquireWriteLock();
  assert.ok(existsSync(lock1.lockPath));

  // 라이브 락 점유 중에는 즉시 실패(IntegrityError)
  await assert.rejects(
    () => acquireWriteLock(dir),
    err => err instanceof IntegrityError && err.exitCode === 2,
  );

  // timeoutMs 지정 시 락 해제 후 정상 획득
  const delayedRelease = setTimeout(() => {
    void lock1.release();
  }, 60);
  const lock2 = await acquireWriteLock(dir, { timeoutMs: 2000, pollIntervalMs: 20 });
  clearTimeout(delayedRelease);
  assert.notEqual(lock2.token, lock1.token);

  // release() 중복 호출은 안전(멱등)하며 다른 락을 지우지 않음
  await lock1.release();
  assert.ok(existsSync(lock2.lockPath));
  await lock2.release();
  assert.equal(existsSync(lock2.lockPath), false);

  // Symbol.asyncDispose (`await using`) 지원 확인
  let disposedLockPath = '';
  {
    await using scopedLock = await store.acquireWriteLock();
    disposedLockPath = scopedLock.lockPath;
    assert.ok(existsSync(disposedLockPath));
  }
  assert.equal(existsSync(disposedLockPath), false);

  // 죽은 PID 또는 만료 타임스탬프의 stale 락 자동 복구
  writeFileSync(
    disposedLockPath,
    JSON.stringify({
      pid: 999_999_999,
      acquiredAt: '2020-01-01T00:00:00.000Z',
      token: 'stale-token',
    }),
  );
  const recovered = await acquireWriteLock(dir, { staleMs: 1000 });
  assert.equal(recovered.pid, process.pid);
  await recovered.release();
});

// ---------------------------------------------------------------------------
// 6. 시크릿 필터 및 비밀 패턴 탐지
// ---------------------------------------------------------------------------

test('filterRecordedEnv는 allowedEnvKeys에 넣어도 민감 키를 강제 차단하고 scanSecretPatterns는 비밀 패턴을 탐지한다 (UL-DATA-004, UL-SAFE-002)', () => {
  assert.ok(DEFAULT_ALLOWED_ENV_KEYS.includes('CARGO_TARGET_DIR'));
  assert.ok(DEFAULT_ALLOWED_ENV_KEYS.includes('NODE_ENV'));

  for (const sensitive of [
    'GITHUB_TOKEN',
    'NPM_TOKEN',
    'api_secret',
    'DB_PASSWORD',
    'USER_PASSWD',
    'SSH_PRIVATE_KEY',
    'OPENAI_API_KEY',
    'GOOGLE_CREDENTIALS',
    'HTTP_AUTH_HEADER',
    'AWS_SECRET_ACCESS_KEY',
  ]) {
    assert.equal(isSensitiveEnvKey(sensitive), true, `expected sensitive: ${sensitive}`);
  }
  assert.equal(isSensitiveEnvKey('NODE_ENV'), false);
  assert.equal(isSensitiveEnvKey('CUSTOM_FLAG'), false);

  const filtered = filterRecordedEnv(
    {
      NODE_ENV: 'test',
      CUSTOM_FLAG: 'enabled',
      UNLISTED_VAR: 'ignored',
      GITHUB_TOKEN: 'ghp_1234567890abcdefghij1234567890abcd',
      API_SECRET: 'super-secret',
      db_password: 'pw',
      AWS_SECRET_ACCESS_KEY: 'secret-key',
    },
    {
      allowedEnvKeys: ['CUSTOM_FLAG', 'GITHUB_TOKEN', 'API_SECRET', 'db_password'],
      injectedEnvKeys: ['AWS_SECRET_ACCESS_KEY'],
    },
  );

  assert.deepEqual(filtered.env, {
    CUSTOM_FLAG: 'enabled',
    NODE_ENV: 'test',
  });
  assert.equal('GITHUB_TOKEN' in filtered.env, false);
  assert.equal('API_SECRET' in filtered.env, false);
  assert.equal('db_password' in filtered.env, false);
  assert.equal('AWS_SECRET_ACCESS_KEY' in filtered.env, false);
  assert.ok(filtered.blockedKeys.includes('GITHUB_TOKEN'));
  assert.ok(filtered.blockedKeys.includes('API_SECRET'));
  assert.ok(filtered.blockedKeys.includes('AWS_SECRET_ACCESS_KEY'));
  assert.ok(filtered.warnings.length >= 4);

  const fakeJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
  const fakeAws = 'AKIAIOSFODNN7EXAMPLE';
  const fakeGhClassic = 'ghp_1234567890abcdefghij1234567890abcd';
  const fakeGhFine = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz0123456789';
  const sampleText = [
    `jwt=${fakeJwt}`,
    `aws=${fakeAws}`,
    `gh1=${fakeGhClassic}`,
    `gh2=${fakeGhFine}`,
    '-----BEGIN RSA PRIVATE KEY-----',
  ].join('\n');

  const warnings = scanSecretPatterns(sampleText, { path: 'runs/test/stdout' });
  const kinds = new Set(warnings.map(w => w.kind));
  assert.ok(kinds.has('jwt'));
  assert.ok(kinds.has('aws-access-key'));
  assert.ok(kinds.has('github-pat'));
  assert.ok(kinds.has('pem-private-key'));
  assert.equal(warnings.filter(w => w.kind === 'github-pat').length, 2);
  // 경고 메시지와 preview에 실제 비밀 전체가 그대로 노출되지 않아야 한다.
  for (const warning of warnings) {
    assert.equal(warning.path, 'runs/test/stdout');
    assert.equal(warning.message.includes(fakeJwt), false);
    assert.equal(warning.message.includes(fakeAws), false);
    assert.equal(warning.message.includes(fakeGhClassic), false);
    assert.equal(warning.message.includes(fakeGhFine), false);
  }
});

// ---------------------------------------------------------------------------
// 7. readCommitFile / readCommitLines / readArtifactSlice (텍스트·포인터·AppMap·LCOV·바이너리) + git diff 헬퍼
// ---------------------------------------------------------------------------

test('readCommitFile과 readArtifactSlice는 텍스트 줄·JSON Pointer·AppMap eventId·LCOV·바이너리 안전 요약을 처리한다 (UL-ARCH-012, UL-DATA-003, UL-DATA-019)', async t => {
  const binaryBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const expectedBinarySha = createHash('sha256').update(binaryBytes).digest('hex');

  const { dir, commit } = createTempGitRepo(t, {
    'src/calc.ts': 'export function add(a: number, b: number) {\n  return a + b;\n}\n',
    'docs/spec.md': '# Spec\nREQ-1: add returns sum\n',
    'assets/logo.png': binaryBytes,
  });

  // 작업 트리에 미커밋 수정이 있어도 git show 기준으로 커밋 원문을 읽어야 한다 (UL-CLI-007)
  writeFileSync(join(dir, 'src/calc.ts'), 'CORRUPTED WORKING TREE\n');

  const textFile = await readCommitFile(dir, commit, 'src/calc.ts');
  assert.equal(textFile.encoding, 'utf8');
  assert.equal(textFile.lineCount, 3);
  assert.ok(textFile.text.includes('return a + b;'));

  const lineSlice = await readCommitLines(dir, commit, 'src/calc.ts', [2, 2]);
  assert.equal(lineSlice.encoding, 'utf8');
  assert.equal(lineSlice.text, '  return a + b;');
  assert.deepEqual(lineSlice.lines, [2, 2]);

  await assert.rejects(() => readCommitLines(dir, commit, 'src/calc.ts', [1, 99]), SchemaError);
  // 디렉터리(tree) 경로 조회는 blob이 아니므로 거부된다
  await assert.rejects(() => readCommitFile(dir, commit, 'src'), SchemaError);

  const binFile = await readCommitFile(dir, commit, 'assets/logo.png');
  assert.deepEqual(binFile, {
    encoding: 'binary',
    byteLength: binaryBytes.byteLength,
    sha256: expectedBinarySha,
  });

  // Store에서 code / doc / observation(lines, pointer, eventId, eventIds, coveredPath, binary) 지연 슬라이스 검증
  const store = openLensStore(dir);
  await store.init();

  const runDirRel = `runs/${commit}/add-ok/20261220T050000Z`;
  const runDirHost = join(dir, '.unfold-lens', ...runDirRel.split('/'));
  mkdirSync(join(runDirHost, 'process'), { recursive: true });
  mkdirSync(join(runDirHost, 'appmap'), { recursive: true });
  mkdirSync(join(runDirHost, 'coverage'), { recursive: true });
  mkdirSync(join(runDirHost, 'wave'), { recursive: true });

  writeFileSync(join(runDirHost, 'process', 'stdout'), 'step 1\nstep 2\nstep 3\n');
  writeFileSync(
    join(runDirHost, 'process', 'result.json'),
    JSON.stringify({
      'a/b': { 'm~n': [10, 20, { answer: 42 }] },
    }),
  );
  writeFileSync(
    join(runDirHost, 'appmap', 'trace.appmap.json'),
    JSON.stringify({
      version: '1.9',
      events: [
        { id: 1, event: 'call', defined_class: 'Calc', method_id: 'add' },
        { id: 2, event: 'return', parent_id: 1, return_value: { value: '3' } },
      ],
    }),
  );
  writeFileSync(
    join(runDirHost, 'coverage', 'lcov.info'),
    'TN:\nSF:src/calc.ts\nDA:1,1\nDA:2,1\nDA:3,0\nend_of_record\n',
  );
  writeFileSync(join(runDirHost, 'wave', 'sim.fst'), binaryBytes);

  const runRec = makeRecord({
    kind: 'run',
    commit,
    limits: [],
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', 'test.js'],
      exitCode: 0,
      startedAt: '2026-12-20T05:00:00Z',
      directory: runDirRel,
      scenario: 'add-ok',
      env: { NODE_ENV: 'test' },
      environment: SAMPLE_ENV,
    },
  });
  const codeRec = makeRecord({
    kind: 'code',
    commit,
    limits: [],
    at: { path: 'src/calc.ts', lines: [1, 2] },
  });
  const binCodeRec = makeRecord({
    kind: 'code',
    commit,
    limits: [],
    at: { path: 'assets/logo.png' },
  });
  const docRec = makeRecord({
    kind: 'doc',
    commit,
    limits: [],
    at: { path: 'docs/spec.md', lines: [2, 2], specId: 'REQ-1', specRevision: 1 },
  });
  const obsLines = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: ['single run'],
    at: { file: 'process/stdout', lines: [2, 3] },
  });
  const obsPointer = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'process/result.json', pointer: '/a~1b/m~0n/2/answer' },
  });
  const obsEvent = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'appmap/trace.appmap.json', eventId: 2 },
  });
  const obsEvents = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'appmap/trace.appmap.json', eventIds: [1, 2] },
  });
  const obsLcov = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'coverage/lcov.info', coveredPath: 'src/calc.ts', coveredLines: [1, 2] },
  });
  const obsBinary = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'wave/sim.fst', signal: 'top.clk', timeRange: [0, 100], timeUnit: 'ns' },
  });

  for (const rec of [runRec, codeRec, binCodeRec, docRec, obsLines, obsPointer, obsEvent, obsEvents, obsLcov, obsBinary]) {
    await store.putRecord(rec);
  }

  const codeSlice = await store.readArtifactSlice(commit, codeRec.id);
  assert.equal(codeSlice.encoding, 'utf8');
  assert.equal(codeSlice.text, 'export function add(a: number, b: number) {\n  return a + b;');

  const binCodeSlice = await store.readArtifactSlice(commit, binCodeRec.id);
  assert.equal(binCodeSlice.encoding, 'binary');
  assert.equal(binCodeSlice.byteLength, binaryBytes.byteLength);
  assert.equal(binCodeSlice.sha256, expectedBinarySha);

  const docSlice = await store.readArtifactSlice(commit, docRec.id);
  assert.equal(docSlice.encoding, 'utf8');
  assert.equal(docSlice.text, 'REQ-1: add returns sum');

  const linesSlice = await store.readArtifactSlice(commit, obsLines.id);
  assert.equal(linesSlice.encoding, 'utf8');
  assert.equal(linesSlice.text, 'step 2\nstep 3');
  assert.deepEqual(linesSlice.limits, ['single run']);

  const ptrSlice = await store.readArtifactSlice(commit, obsPointer.id);
  assert.equal(ptrSlice.encoding, 'utf8');
  assert.equal(ptrSlice.value, 42);
  assert.equal(resolveJsonPointer({ x: [1, 2] }, '/x/1'), 2);

  const evSlice = await store.readArtifactSlice(commit, obsEvent.id);
  assert.equal(evSlice.encoding, 'utf8');
  assert.equal(evSlice.value.id, 2);
  assert.equal(evSlice.value.event, 'return');

  const evsSlice = await store.readArtifactSlice(commit, obsEvents.id);
  assert.equal(evsSlice.encoding, 'utf8');
  assert.equal(evsSlice.value.length, 2);

  const lcovSlice = await store.readArtifactSlice(commit, obsLcov.id);
  assert.equal(lcovSlice.encoding, 'utf8');
  assert.deepEqual(lcovSlice.value.lineHits, { '1': 1, '2': 1 });

  const binObsSlice = await store.readArtifactSlice(commit, obsBinary.id);
  assert.equal(binObsSlice.encoding, 'binary');
  assert.equal(binObsSlice.byteLength, binaryBytes.byteLength);
  assert.equal(binObsSlice.sha256, expectedBinarySha);

  // gitDiffNameStatus / gitBlobHash / gitDiffUnified 확인
  writeFileSync(join(dir, 'src/calc.ts'), 'export function add(a: number, b: number) {\n  return a + b + 0;\n}\n');
  runGit(dir, 'add', 'src/calc.ts');
  runGit(dir, 'commit', '-m', 'update calc');
  const commit2 = await resolveCommit(dir, 'HEAD');

  const diffEntries = await gitDiffNameStatus(dir, commit, commit2);
  assert.deepEqual(diffEntries, [{ status: 'M', path: 'src/calc.ts' }]);
  const blob1 = await gitBlobHash(dir, commit, 'src/calc.ts');
  const blob2 = await gitBlobHash(dir, commit2, 'src/calc.ts');
  assert.ok(blob1 && blob2 && blob1 !== blob2);
  assert.equal(await gitBlobHash(dir, commit, 'nonexistent.ts'), null);
  const unified = await gitDiffUnified(dir, commit, commit2, 'src/calc.ts');
  assert.ok(unified.includes('-  return a + b;'));
  assert.ok(unified.includes('+  return a + b + 0;'));
});

// ---------------------------------------------------------------------------
// 8. reviews/, explanations/, config/env.json, scenarios/ 저장·로드·annotate 헬퍼
// ---------------------------------------------------------------------------

test('reviews/, explanations/, config/env.json, scenarios/ 및 annotate 헬퍼(upsert/replace/remove/멱등 bulk)가 동작한다 (UL-DATA-010, UL-DATA-011, UL-CLI-009)', async t => {
  const { dir, commit } = createTempGitRepo(t);
  const store = openLensStore(dir);
  await store.init();

  // config/env.json 저장·로드
  const envCfg = {
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    defaultProfile: 'local-default',
    allowedEnvKeys: ['CUSTOM_VAR'],
    cacheRoot: join(dir, '.unfold-lens'),
    profiles: {
      'local-default': { runner: 'local', toolchainProvider: 'auto', timeoutMs: 30_000 },
    },
  };
  await store.saveEnvConfig(envCfg);
  assert.deepEqual(await store.loadEnvConfig(), envCfg);

  // scenarios/<name>/scenario.json 저장·로드·목록
  const scenario = {
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'login-ok',
    label: '정상 로그인',
    behaviorIds: ['auth/login'],
    command: ['node', 'run.mjs'],
  };
  await store.saveScenario(scenario);
  assert.deepEqual(await store.loadScenario('login-ok'), scenario);
  assert.deepEqual(await store.listScenarios(), [scenario]);

  // reviews/ 초기 빈 상태
  const emptyReviews = await store.loadReviews(commit);
  assert.deepEqual(emptyReviews.behaviors, []);
  assert.deepEqual(emptyReviews.links, []);

  // behavior 등록, 중복 거부, upsert 승격, remove
  const beh = { id: 'auth/login', label: '로그인', origin: { kind: 'doc' } };
  assert.equal((await store.upsertBehavior(commit, beh, 'add')).action, 'added');
  await assert.rejects(() => store.upsertBehavior(commit, beh, 'add'), SchemaError);
  assert.equal(
    (await store.upsertBehavior(commit, { ...beh, condition: '유효 토큰' }, 'upsert')).action,
    'updated',
  );

  // link 등록(id 자동 생성), inferred -> confirmed 승격, 철회
  const docId = recordId({ kind: 'doc', commit, at: { path: 'README.md' }, limits: [] });
  const addedLink = await store.upsertLink(commit, {
    behaviorId: 'auth/login',
    kind: 'specification',
    targetId: docId,
    confidence: 'inferred',
    evidenceIds: [docId],
    reason: '초기 후보',
  });
  assert.equal(addedLink.action, 'added');
  assert.ok(addedLink.link.id.startsWith('auth/login:specification:ev_'));

  const promoted = await store.upsertLink(
    commit,
    { ...addedLink.link, confidence: 'confirmed', reason: '검토 확인' },
    'replace',
  );
  assert.equal(promoted.action, 'updated');
  assert.equal(promoted.link.confidence, 'confirmed');

  // applyAnnotations(--from-file) 멱등성 확인
  const batch = {
    behaviors: [{ id: 'auth/logout', label: '로그아웃' }],
    suggestedBehaviors: [{ id: 'auth/refresh', label: '토큰 갱신' }],
    links: [
      {
        id: 'auth/logout:spec:1',
        behaviorId: 'auth/logout',
        kind: 'specification',
        targetId: docId,
        confidence: 'confirmed',
        evidenceIds: [docId],
        reason: '명세 확인',
      },
    ],
    specificationSearches: [
      { behaviorId: 'auth/logout', planned: ['docs/spec.md'], inspected: ['docs/spec.md'], state: 'complete' },
    ],
    implementationSearches: [
      { behaviorId: 'auth/logout', planned: ['src/'], inspected: ['src/'], state: 'complete' },
    ],
  };
  const firstApply = await store.applyAnnotations(commit, batch);
  assert.equal(firstApply.behaviors.added, 1);
  assert.equal(firstApply.links.added, 1);
  assert.equal(firstApply.specificationSearches.added, 1);
  assert.equal(firstApply.implementationSearches.added, 1);

  const secondApply = await store.applyAnnotations(commit, batch);
  assert.equal(secondApply.behaviors.unchanged, 1);
  assert.equal(secondApply.links.unchanged, 1);
  assert.equal(secondApply.specificationSearches.unchanged, 1);
  assert.equal(secondApply.implementationSearches.unchanged, 1);

  assert.equal(await store.removeLink(commit, addedLink.link.id), true);
  assert.equal(await store.removeLink(commit, addedLink.link.id), false);

  const reviewsAfter = await store.loadReviews(commit);
  assert.equal(reviewsAfter.behaviors.length, 2);
  assert.equal(reviewsAfter.suggestedBehaviors.length, 1);
  assert.equal(reviewsAfter.links.length, 1);
  assert.equal(reviewsAfter.specificationSearches.length, 1);
  assert.equal(reviewsAfter.implementationSearches.length, 1);

  // explanations/ 저장·로드·목록
  const explanation = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '인증 동작 설명',
    commit,
    behaviorIds: ['auth/login'],
    sentences: [{ text: '아직 실행 관찰이 없다.', evidence: [], unknown: '동적 실행 미수행' }],
  };
  await store.saveExplanation(commit, 'auth-summary', explanation);
  assert.deepEqual(await store.loadExplanation(commit, 'auth-summary'), explanation);
  const listedExps = await store.listExplanations(commit);
  assert.equal(listedExps.length, 1);
  assert.equal(listedExps[0].name, 'auth-summary');

  assert.deepEqual(await store.listAnalyzedCommits(), [commit]);
});

// ---------------------------------------------------------------------------
// 9. exportBundle → verifyImportBundle → importBundle 왕복 및 변조 번들 거부 + Windows 진단
// ---------------------------------------------------------------------------

test('exportBundle -> verifyImportBundle -> importBundle 왕복, 비밀 경고 및 변조 번들 거부를 검증한다 (UL-DATA-015, UL-DATA-017, UL-SAFE-002)', async t => {
  const { dir: srcRepo, commit } = createTempGitRepo(t, { 'src/app.ts': 'export const ok = true;\n' });
  const srcStore = openLensStore(srcRepo);
  await srcStore.init();

  const runDirRel = `runs/${commit}/smoke/20261220T060000Z`;
  const runDirHost = join(srcRepo, '.unfold-lens', ...runDirRel.split('/'));
  mkdirSync(join(runDirHost, 'process'), { recursive: true });
  writeFileSync(
    join(runDirHost, 'process', 'stdout'),
    'result=ok\nleaked=AKIAIOSFODNN7EXAMPLE\n',
  );

  const runRec = makeRecord({
    kind: 'run',
    commit,
    limits: [],
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', 'app.js'],
      exitCode: 0,
      startedAt: '2026-12-20T06:00:00Z',
      directory: runDirRel,
      scenario: 'smoke',
      env: { NODE_ENV: 'test' },
      environment: SAMPLE_ENV,
    },
  });
  const obsRec = makeRecord({
    kind: 'observation',
    commit,
    from: runRec.id,
    limits: [],
    at: { file: 'process/stdout', lines: [1, 1] },
  });
  const verdictRec = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'test', label: 'smoke test' },
    condition: 'default input',
    evidenceIds: [obsRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
    limits: [],
  });

  await srcStore.putRecord(runRec);
  await srcStore.putRecord(obsRec);
  await srcStore.putRecord(verdictRec);

  const bundleDir = mkdtempSync(join(tmpdir(), 'unfold-lens-bundle-'));
  t.after(() => rmSync(bundleDir, { recursive: true, force: true }));

  const exported = await srcStore.exportBundle(commit, bundleDir);
  assert.equal(exported.manifest.schemaVersion, SCHEMA_VERSIONS.IMPORT_MANIFEST);
  assert.equal(exported.manifest.commit, commit);
  assert.equal(exported.manifest.records.length, 3);
  assert.equal(exported.manifest.artifacts.length, 1);
  assert.deepEqual(exported.manifest.platforms, ['darwin-arm64']);
  // stdout에 포함된 AWS 키 패턴이 반출 경고로 잡혀야 한다
  assert.ok(exported.warnings.some(w => w.kind === 'aws-access-key'));

  // 정상 번들 검증 및 다른 저장소로 반입 왕복
  const verified = await verifyImportBundle(bundleDir, commit);
  assert.equal(verified.records.length, 3);
  assert.equal(verified.artifacts.length, 1);

  const destRepo = mkdtempSync(join(tmpdir(), 'unfold-lens-dest-'));
  t.after(() => rmSync(destRepo, { recursive: true, force: true }));
  runGit(destRepo, 'init', '-b', 'main');
  const destStore = openLensStore(destRepo);
  await destStore.init();

  const dry = await destStore.importBundle(bundleDir, commit, { dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.equal((await destStore.loadCommitRecords(commit)).records.length, 0);

  const imported = await destStore.importBundle(bundleDir, commit);
  assert.equal(imported.dryRun, false);
  assert.equal(imported.importedRecordIds.length, 3);
  assert.equal(imported.importedArtifactPaths.length, 1);
  assert.equal((await destStore.loadCommitRecords(commit)).records.length, 3);
  const importedSlice = await destStore.readArtifactSlice(commit, obsRec.id);
  assert.equal(importedSlice.encoding, 'utf8');
  assert.equal(importedSlice.text, 'result=ok');

  // 다른 커밋으로 검증 시 CorruptionError
  await assert.rejects(
    () => verifyImportBundle(bundleDir, 'b'.repeat(40)),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );

  // 산출물 변조 시 SHA-256 불일치로 CorruptionError
  const artifactInBundle = join(bundleDir, ...exported.manifest.artifacts[0].path.split('/'));
  const originalArtifact = readFileSync(artifactInBundle, 'utf8');
  writeFileSync(artifactInBundle, `${originalArtifact}TAMPERED`);
  await assert.rejects(
    () => verifyImportBundle(bundleDir, commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  writeFileSync(artifactInBundle, originalArtifact);

  // 레코드 변조 + manifest SHA-256까지 재계산해도 recordId() 재검증으로 CorruptionError
  const recEntry = exported.manifest.records[0];
  const recInBundle = join(bundleDir, ...recEntry.path.split('/'));
  const tamperedRec = JSON.parse(readFileSync(recInBundle, 'utf8'));
  tamperedRec.limits = ['forged-in-bundle'];
  const tamperedRecBytes = Buffer.from(`${JSON.stringify(tamperedRec, null, 2)}\n`, 'utf8');
  writeFileSync(recInBundle, tamperedRecBytes);
  const forgedManifest = JSON.parse(readFileSync(join(bundleDir, 'manifest.json'), 'utf8'));
  forgedManifest.records[0].sha256 = createHash('sha256').update(tamperedRecBytes).digest('hex');
  writeFileSync(join(bundleDir, 'manifest.json'), `${JSON.stringify(forgedManifest, null, 2)}\n`);
  await assert.rejects(
    () => verifyImportBundle(bundleDir, commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );

  // manifest에 .. 탈출 경로가 들어 있으면 SchemaError
  forgedManifest.artifacts[0].path = `runs/${commit}/../../escape.txt`;
  writeFileSync(join(bundleDir, 'manifest.json'), `${JSON.stringify(forgedManifest, null, 2)}\n`);
  await assert.rejects(
    () => verifyImportBundle(bundleDir, commit),
    err => err instanceof SchemaError && err.exitCode === 3,
  );

  // producer 레코드에 at.environment가 누락된 번들은 SchemaError로 거부한다
  const badEnvBundleDir = mkdtempSync(join(tmpdir(), 'unfold-lens-badenv-'));
  t.after(() => rmSync(badEnvBundleDir, { recursive: true, force: true }));
  const badRunBody = {
    kind: 'run',
    commit,
    limits: [],
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', 'app.js'],
      exitCode: 0,
      startedAt: '2026-12-20T06:00:00Z',
      directory: runDirRel,
      scenario: 'smoke',
      env: {},
    },
  };
  const badRunRec = makeRecord(badRunBody);
  const badRunBytes = Buffer.from(`${JSON.stringify(badRunRec, null, 2)}\n`, 'utf8');
  mkdirSync(join(badEnvBundleDir, 'records', commit), { recursive: true });
  writeFileSync(join(badEnvBundleDir, 'records', commit, `${badRunRec.id}.json`), badRunBytes);
  writeFileSync(
    join(badEnvBundleDir, 'manifest.json'),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSIONS.IMPORT_MANIFEST,
      commit,
      createdAt: '2026-12-20T06:01:00Z',
      platforms: [],
      records: [
        {
          id: badRunRec.id,
          path: `records/${commit}/${badRunRec.id}.json`,
          sha256: createHash('sha256').update(badRunBytes).digest('hex'),
        },
      ],
      artifacts: [],
    }),
  );
  await assert.rejects(
    () => verifyImportBundle(badEnvBundleDir, commit),
    err => err instanceof SchemaError && err.exitCode === 3,
  );

  // observation이 없는 run 레코드라도 at.directory가 runs/<commit>/ 밖이면 SchemaError로 거부한다
  const badRunDirBundle = mkdtempSync(join(tmpdir(), 'unfold-lens-badrundir-'));
  t.after(() => rmSync(badRunDirBundle, { recursive: true, force: true }));
  const badDirRunRec = makeRecord({
    kind: 'run',
    commit,
    limits: [],
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', 'app.js'],
      exitCode: 0,
      startedAt: '2026-12-20T06:00:00Z',
      directory: 'config/outside-runs',
      scenario: 'smoke',
      env: {},
      environment: SAMPLE_ENV,
    },
  });
  const badDirRunBytes = Buffer.from(`${JSON.stringify(badDirRunRec, null, 2)}\n`, 'utf8');
  mkdirSync(join(badRunDirBundle, 'records', commit), { recursive: true });
  writeFileSync(join(badRunDirBundle, 'records', commit, `${badDirRunRec.id}.json`), badDirRunBytes);
  writeFileSync(
    join(badRunDirBundle, 'manifest.json'),
    JSON.stringify({
      schemaVersion: SCHEMA_VERSIONS.IMPORT_MANIFEST,
      commit,
      createdAt: '2026-12-20T06:01:00Z',
      platforms: ['darwin-arm64'],
      records: [
        {
          id: badDirRunRec.id,
          path: `records/${commit}/${badDirRunRec.id}.json`,
          sha256: createHash('sha256').update(badDirRunBytes).digest('hex'),
        },
      ],
      artifacts: [],
    }),
  );
  await assert.rejects(
    () => verifyImportBundle(badRunDirBundle, commit),
    err => err instanceof SchemaError && err.exitCode === 3,
  );

  // platform / scenario 필터링 exportBundle 검증:
  // - smoke 시나리오의 run, observation, verdict 및 공유 code 레코드는 포함
  // - 같은 공유 code 레코드를 참조하는 다른 시나리오(other)의 run/obs/verdict와 타 플랫폼 verdict는 제외
  const sharedCodeRec = makeRecord({
    kind: 'code',
    commit,
    limits: [],
    at: { path: 'src/app.ts', lines: [1, 1] },
  });
  const smokeSharedVerdict = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'test', label: 'smoke shared code check' },
    condition: 'shared code condition',
    evidenceIds: [obsRec.id, sharedCodeRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
    limits: [],
  });
  const smokeOtherPlatformVerdict = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'test', label: 'smoke linux verdict' },
    condition: 'linux check',
    evidenceIds: [obsRec.id],
    platform: 'linux-amd64',
    outcome: 'pass',
    limits: [],
  });
  const otherRunDirRel = `runs/${commit}/other/20261220T060500Z`;
  const otherRunDirHost = join(srcRepo, '.unfold-lens', ...otherRunDirRel.split('/'));
  mkdirSync(join(otherRunDirHost, 'process'), { recursive: true });
  writeFileSync(join(otherRunDirHost, 'process', 'stdout'), 'other=ok\n');
  const otherRunRec = makeRecord({
    kind: 'run',
    commit,
    limits: [],
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', 'other.js'],
      exitCode: 0,
      startedAt: '2026-12-20T06:05:00Z',
      directory: otherRunDirRel,
      scenario: 'other',
      env: { NODE_ENV: 'test' },
      environment: SAMPLE_ENV,
    },
  });
  const otherObsRec = makeRecord({
    kind: 'observation',
    commit,
    from: otherRunRec.id,
    limits: [],
    at: { file: 'process/stdout', lines: [1, 1] },
  });
  const otherVerdictRec = makeRecord({
    kind: 'verdict',
    commit,
    criterion: { kind: 'test', label: 'other scenario test' },
    condition: 'other condition',
    evidenceIds: [otherObsRec.id, sharedCodeRec.id],
    platform: 'darwin-arm64',
    outcome: 'pass',
    limits: [],
  });
  for (const extra of [
    sharedCodeRec,
    smokeSharedVerdict,
    smokeOtherPlatformVerdict,
    otherRunRec,
    otherObsRec,
    otherVerdictRec,
  ]) {
    await srcStore.putRecord(extra);
  }

  // scenario 단독 필터: smoke 관련 verdict(darwin/linux 모두) 포함, other 시나리오 레코드 전부 제외
  const scenarioOnlyDir = mkdtempSync(join(tmpdir(), 'unfold-lens-scenario-only-'));
  t.after(() => rmSync(scenarioOnlyDir, { recursive: true, force: true }));
  const scenarioOnlyExport = await srcStore.exportBundle(commit, scenarioOnlyDir, {
    scenario: 'smoke',
  });
  const scenarioOnlyIds = new Set(scenarioOnlyExport.manifest.records.map(r => r.id));
  assert.ok(scenarioOnlyIds.has(runRec.id));
  assert.ok(scenarioOnlyIds.has(obsRec.id));
  assert.ok(scenarioOnlyIds.has(verdictRec.id));
  assert.ok(scenarioOnlyIds.has(smokeSharedVerdict.id));
  assert.ok(scenarioOnlyIds.has(smokeOtherPlatformVerdict.id));
  assert.ok(scenarioOnlyIds.has(sharedCodeRec.id));
  assert.equal(scenarioOnlyIds.has(otherRunRec.id), false);
  assert.equal(scenarioOnlyIds.has(otherObsRec.id), false);
  assert.equal(scenarioOnlyIds.has(otherVerdictRec.id), false);
  assert.equal((await verifyImportBundle(scenarioOnlyDir, commit)).commit, commit);

  // scenario + platform 복합 필터: darwin-arm64 smoke verdict는 포함, linux-amd64 verdict 및 other 시나리오는 제외
  const filteredBundleDir = mkdtempSync(join(tmpdir(), 'unfold-lens-filtered-'));
  t.after(() => rmSync(filteredBundleDir, { recursive: true, force: true }));
  const filteredExport = await srcStore.exportBundle(commit, filteredBundleDir, {
    platform: 'darwin-arm64',
    scenario: 'smoke',
  });
  const filteredIds = new Set(filteredExport.manifest.records.map(r => r.id));
  assert.ok(filteredIds.has(runRec.id));
  assert.ok(filteredIds.has(obsRec.id));
  assert.ok(filteredIds.has(verdictRec.id));
  assert.ok(filteredIds.has(smokeSharedVerdict.id));
  assert.ok(filteredIds.has(sharedCodeRec.id));
  assert.equal(filteredIds.has(smokeOtherPlatformVerdict.id), false);
  assert.equal(filteredIds.has(otherRunRec.id), false);
  assert.equal(filteredIds.has(otherObsRec.id), false);
  assert.equal(filteredIds.has(otherVerdictRec.id), false);
  const verifiedFiltered = await verifyImportBundle(filteredBundleDir, commit);
  assert.equal(verifiedFiltered.commit, commit);

  // importBundle 선검사(원자성) 회귀 테스트:
  // 대상 저장소에 충돌하는 레코드가 이미 있으면 어떤 산출물도 쓰지 않고 전체 반입을 거부해야 한다
  const conflictRepo = mkdtempSync(join(tmpdir(), 'unfold-lens-conflict-'));
  t.after(() => rmSync(conflictRepo, { recursive: true, force: true }));
  runGit(conflictRepo, 'init', '-b', 'main');
  const conflictStore = openLensStore(conflictRepo);
  await conflictStore.init();

  const conflictingRecordPath = join(
    conflictRepo,
    '.unfold-lens',
    'records',
    commit,
    `${verdictRec.id}.json`,
  );
  mkdirSync(join(conflictingRecordPath, '..'), { recursive: true });
  writeFileSync(
    conflictingRecordPath,
    `${JSON.stringify({ ...verdictRec, limits: ['pre-existing-conflict'] }, null, 2)}\n`,
  );

  await assert.rejects(
    () => conflictStore.importBundle(filteredBundleDir, commit, { dryRun: true }),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  await assert.rejects(
    () => conflictStore.importBundle(filteredBundleDir, commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  // 충돌로 거부됐으므로 산출물(runs/<commit>/...)과 다른 신규 레코드가 전혀 기록되지 않았어야 한다
  assert.equal(existsSync(join(conflictRepo, '.unfold-lens', 'runs', commit)), false);
  assert.equal(
    existsSync(join(conflictRepo, '.unfold-lens', 'records', commit, `${runRec.id}.json`)),
    false,
  );

  // 산출물 충돌 시에도 어떤 레코드나 다른 파일도 부분 반입되지 않아야 한다
  const artifactConflictRepo = mkdtempSync(join(tmpdir(), 'unfold-lens-art-conflict-'));
  t.after(() => rmSync(artifactConflictRepo, { recursive: true, force: true }));
  runGit(artifactConflictRepo, 'init', '-b', 'main');
  const artifactConflictStore = openLensStore(artifactConflictRepo);
  await artifactConflictStore.init();
  const existingStdout = join(artifactConflictRepo, '.unfold-lens', ...runDirRel.split('/'), 'process', 'stdout');
  mkdirSync(join(existingStdout, '..'), { recursive: true });
  writeFileSync(existingStdout, 'conflicting-stdout\n');
  await assert.rejects(
    () => artifactConflictStore.importBundle(filteredBundleDir, commit),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  assert.equal((await artifactConflictStore.loadCommitRecords(commit)).records.length, 0);
  assert.equal(readFileSync(existingStdout, 'utf8'), 'conflicting-stdout\n');

  // Windows LongPathsEnabled 진단 헬퍼 확인
  const macDiag = await checkWindowsLongPaths({ platform: 'darwin' });
  assert.equal(macDiag.status, 'not-applicable');
  const winOk = await checkWindowsLongPaths({ platform: 'win32', queryRegistryValue: async () => 1 });
  assert.equal(winOk.status, 'ok');
  assert.equal(winOk.enabled, true);
  const winWarn = await checkWindowsLongPaths({ platform: 'win32', queryRegistryValue: async () => 0 });
  assert.equal(winWarn.status, 'warn');
  assert.equal(winWarn.enabled, false);
});
