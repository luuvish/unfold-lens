import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalJson,
  normalizePosixRelativePath,
  recordId,
  reviewBehaviors,
  verifyRecordId,
} from '@unfold-lens/core';
import {
  assertSafeRelativePosixPath,
  filterRecordedEnv,
  toExtendedWindowsPath,
  toFsPath,
  toHostPath,
  toPosixPath,
} from '@unfold-lens/store';

export const SYNTHETIC_COMMIT = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';

/**
 * 크로스 플랫폼 바이트 일치 검증용 고정 골든 SHA-256 다이제스트 (`UL-ACC-002`).
 * macOS, Linux, Windows (`amd64`/`arm64`) 전 환경에서 동일한 입력에 대해 바이트 단위로 일치해야 한다.
 */
export const GOLDEN_DIGESTS = Object.freeze({
  elkReviewCanonicalSha256: '1e1451e0d229619f01e0b94dd4954433ea73144e4d9ec70267c0ad44b73d0742',
  elkRecordIdsSha256: 'a0a8d66097e5a686155242fde8654c3f485a7a21f9ebdbfdfa34eab41168cef5',
  syntheticNormalizedRecordsSha256: 'eb993c1007ce545c76204076c86656ab749a0ecf5b4e1f0e417f782a5fe1f235',
  filteredEnvCanonicalSha256: 'cc211fca065ed4592beb2007da7926f4b9ae99242ee0e47448d36315d2298e01',
});

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function buildSyntheticBundle(raw) {
  const filteredEnv = filterRecordedEnv(raw.env, {
    allowedEnvKeys: ['CUSTOM_SAFE_FLAG', 'GITHUB_TOKEN'],
    injectedEnvKeys: ['DB_PASSWORD'],
  });

  const normalizedDocPath = assertSafeRelativePosixPath(raw.docPath, 'docPath');
  const normalizedCodePath = normalizePosixRelativePath(raw.codePath, 'codePath');

  const docBody = {
    kind: 'doc',
    commit: SYNTHETIC_COMMIT,
    at: {
      path: normalizedDocPath,
      lines: [143, 146],
      specId: 'UL-ACC-002',
      specRevision: '1',
    },
    limits: [],
  };
  const docRecord = { id: recordId(docBody), ...docBody };

  const codeBody = {
    kind: 'code',
    commit: SYNTHETIC_COMMIT,
    at: {
      path: normalizedCodePath,
      lines: [1, 24],
      symbol: 'cross_platform#verify()',
      role: 'definition',
    },
    limits: [],
  };
  const codeRecord = { id: recordId(codeBody), ...codeBody };

  const runBody = {
    kind: 'run',
    commit: SYNTHETIC_COMMIT,
    at: {
      tool: 'node',
      version: 'v24.0.0',
      command: ['node', '--test', toPosixPath(raw.testScriptPath)],
      exitCode: 0,
      startedAt: '2026-12-20T00:00:00Z',
      finishedAt: '2026-12-20T00:00:01Z',
      directory: assertSafeRelativePosixPath(raw.runDir, 'runDir'),
      environment: {
        os: 'linux',
        arch: 'amd64',
        runner: 'local',
        emulated: false,
      },
      scenario: 'cross-platform-smoke',
      env: filteredEnv.env,
    },
    limits: [],
  };
  const runRecord = { id: recordId(runBody), ...runBody };

  const obsBody = {
    kind: 'observation',
    commit: SYNTHETIC_COMMIT,
    from: runRecord.id,
    at: {
      file: assertSafeRelativePosixPath(raw.obsFile, 'obsFile'),
      lines: [1, 1],
    },
    limits: ['단일 시나리오 실행 출력이다.'],
  };
  const obsRecord = { id: recordId(obsBody), ...obsBody };

  const verdictBody = {
    kind: 'verdict',
    commit: SYNTHETIC_COMMIT,
    from: runRecord.id,
    criterion: {
      kind: 'specification',
      specificationId: docRecord.id,
    },
    condition: 'same commit & canonical input across OSes',
    evidenceIds: [obsRecord.id, codeRecord.id],
    definitionId: codeRecord.id,
    outcome: 'pass',
    platform: 'linux-amd64',
    limits: [],
  };
  const verdictRecord = { id: recordId(verdictBody), ...verdictBody };

  const evidence = [docRecord, codeRecord, runRecord, obsRecord];
  const verifications = [verdictRecord];
  const review = reviewBehaviors({
    commit: SYNTHETIC_COMMIT,
    behaviors: [
      { id: 'cross_platform_determinism', label: '크로스 플랫폼 바이트 일치' },
    ],
    evidence,
    verifications,
    links: [
      {
        id: 'cross_platform_determinism-spec',
        behaviorId: 'cross_platform_determinism',
        kind: 'specification',
        targetId: docRecord.id,
        confidence: 'confirmed',
        evidenceIds: [docRecord.id],
        reason: 'UL-ACC-002 명세 조항',
      },
      {
        id: 'cross_platform_determinism-impl',
        behaviorId: 'cross_platform_determinism',
        kind: 'implementation',
        targetId: codeRecord.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecord.id],
        reason: '정규화 경로 구현 코드',
      },
      {
        id: 'cross_platform_determinism-obs',
        behaviorId: 'cross_platform_determinism',
        kind: 'observation',
        targetId: obsRecord.id,
        confidence: 'confirmed',
        evidenceIds: [obsRecord.id],
        reason: '표준 출력 관찰',
      },
      {
        id: 'cross_platform_determinism-check',
        behaviorId: 'cross_platform_determinism',
        kind: 'check',
        targetId: codeRecord.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecord.id],
        reason: '검증 정의',
      },
      {
        id: 'cross_platform_determinism-verdict',
        behaviorId: 'cross_platform_determinism',
        kind: 'verification',
        targetId: verdictRecord.id,
        confidence: 'confirmed',
        evidenceIds: [obsRecord.id, codeRecord.id],
        reason: '명세 부합 판정',
      },
    ],
    specificationSearches: [
      {
        behaviorId: 'cross_platform_determinism',
        planned: [normalizedDocPath],
        inspected: [normalizedDocPath],
        state: 'complete',
      },
    ],
    implementationSearches: [
      {
        behaviorId: 'cross_platform_determinism',
        planned: [normalizedCodePath],
        inspected: [normalizedCodePath],
        state: 'complete',
      },
    ],
  });

  const records = [...evidence, ...verifications];
  return {
    filteredEnv,
    recordIds: records.map(rec => rec.id),
    records,
    review,
  };
}

/**
 * `examples/elk-rs-layered/review-input.json`과 Windows/POSIX 합성 레코드에 대한
 * 결정적 SHA-256 다이제스트와 정규화 스냅샷을 계산한다.
 */
export function computeCrossPlatformDigests(rootDir) {
  const elkInputPath = join(resolve(rootDir), 'examples', 'elk-rs-layered', 'review-input.json');
  const elkInput = JSON.parse(readFileSync(elkInputPath, 'utf8'));
  const elkReview = reviewBehaviors(elkInput);
  const elkReviewCanonical = canonicalJson(elkReview);
  const elkReviewCanonicalSha256 = sha256Hex(elkReviewCanonical);

  const allElkRecords = [...elkInput.evidence, ...elkInput.verifications];
  const elkRecordIds = allElkRecords.map(rec => verifyRecordId(rec));
  const elkRecordIdsSha256 = sha256Hex(canonicalJson(elkRecordIds));

  const windowsBundle = buildSyntheticBundle({
    docPath: '.\\doc\\spec\\\\06-incremental-and-safety.md',
    codePath: 'a\\b\\c.ts',
    testScriptPath: 'tests\\cross-platform.test.mjs',
    runDir: `runs\\${SYNTHETIC_COMMIT}\\cross-platform-smoke\\20261220T000000Z`,
    obsFile: 'process\\stdout',
    env: {
      SYSTEMROOT: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\ci',
      NPM_TOKEN: 'npm_secret_value_should_never_appear',
      TZ: 'UTC',
      CUSTOM_SAFE_FLAG: 'enabled',
      GITHUB_TOKEN: 'ghp_123456789012345678901234567890',
      NODE_ENV: 'test',
      AWS_SECRET_ACCESS_KEY: 'aws_secret_should_never_appear',
      CARGO_TARGET_DIR: toPosixPath('.unfold-lens\\build\\target'),
      CI: 'true',
      DB_PASSWORD: 'pw-should-be-blocked',
      LANG: 'C.UTF-8',
      PYTHONDONTWRITEBYTECODE: '1',
    },
  });

  const posixBundle = buildSyntheticBundle({
    docPath: 'doc/spec/06-incremental-and-safety.md',
    codePath: 'a/b/c.ts',
    testScriptPath: 'tests/cross-platform.test.mjs',
    runDir: `runs/${SYNTHETIC_COMMIT}/cross-platform-smoke/20261220T000000Z`,
    obsFile: 'process/stdout',
    env: {
      PYTHONDONTWRITEBYTECODE: '1',
      LANG: 'C.UTF-8',
      HOME: '/home/ci',
      PATH: '/usr/local/bin:/usr/bin',
      CI: 'true',
      CARGO_TARGET_DIR: '.unfold-lens/build/target',
      NODE_ENV: 'test',
      CUSTOM_SAFE_FLAG: 'enabled',
      TZ: 'UTC',
      GITHUB_TOKEN: 'ghp_123456789012345678901234567890',
      AWS_SECRET_ACCESS_KEY: 'aws_secret_should_never_appear',
      NPM_TOKEN: 'npm_secret_value_should_never_appear',
      DB_PASSWORD: 'pw-should-be-blocked',
    },
  });

  const windowsPayloadCanonical = canonicalJson({
    recordIds: windowsBundle.recordIds,
    records: windowsBundle.records,
    review: windowsBundle.review,
  });
  const posixPayloadCanonical = canonicalJson({
    recordIds: posixBundle.recordIds,
    records: posixBundle.records,
    review: posixBundle.review,
  });

  const windowsFilteredEnvCanonical = canonicalJson(windowsBundle.filteredEnv);
  const posixFilteredEnvCanonical = canonicalJson(posixBundle.filteredEnv);

  return {
    elkRecordCount: allElkRecords.length,
    elkIssuesCount: elkReview.issues.length,
    syntheticRecordCount: posixBundle.records.length,
    syntheticIssuesCount: posixBundle.review.issues.length,
    windowsMatchesPosixPayload: windowsPayloadCanonical === posixPayloadCanonical,
    windowsMatchesPosixEnv: windowsFilteredEnvCanonical === posixFilteredEnvCanonical,
    windowsBundle,
    posixBundle,
    digests: {
      elkReviewCanonicalSha256,
      elkRecordIdsSha256,
      syntheticNormalizedRecordsSha256: sha256Hex(posixPayloadCanonical),
      filteredEnvCanonicalSha256: sha256Hex(posixFilteredEnvCanonical),
    },
  };
}

/**
 * 골든 SHA-256 다이제스트와 Windows/POSIX 경로·환경 변수 정규화 일관성을 모두 검증한다 (`UL-ACC-002`).
 */
export function verifyCrossPlatformDeterminism(rootDir) {
  const violations = [];
  const computed = computeCrossPlatformDigests(rootDir);

  if (computed.elkIssuesCount !== 0) {
    violations.push(`[elk-review] Expected 0 review issues, got ${computed.elkIssuesCount}`);
  }
  if (computed.syntheticIssuesCount !== 0) {
    violations.push(`[synthetic-review] Expected 0 review issues, got ${computed.syntheticIssuesCount}`);
  }
  if (!computed.windowsMatchesPosixPayload) {
    violations.push('[synthetic] Windows-normalized records/review diverged from POSIX-normalized records/review');
  }
  if (!computed.windowsMatchesPosixEnv) {
    violations.push('[env] Windows-style filterRecordedEnv output diverged from POSIX-style filterRecordedEnv output');
  }

  for (const [key, expected] of Object.entries(GOLDEN_DIGESTS)) {
    const actual = computed.digests[key];
    if (actual !== expected) {
      violations.push(`[golden:${key}] Digest mismatch: expected ${expected}, got ${actual}`);
    }
  }

  // POSIX 경로 정규화 (`a\b\c.ts` -> `a/b/c.ts`)
  if (toPosixPath('a\\b\\c.ts') !== 'a/b/c.ts') {
    violations.push(`[path] toPosixPath('a\\\\b\\\\c.ts') returned '${toPosixPath('a\\b\\c.ts')}'`);
  }
  if (assertSafeRelativePosixPath('a\\b\\c.ts') !== 'a/b/c.ts') {
    violations.push(`[path] assertSafeRelativePosixPath('a\\\\b\\\\c.ts') failed`);
  }
  if (normalizePosixRelativePath('./a\\b//c.ts/') !== 'a/b/c.ts') {
    violations.push(`[path] normalizePosixRelativePath('./a\\\\b//c.ts/') failed`);
  }

  // Windows 확장 경로(`\\?\`) 도우미 교차 검증 (`UL-SAFE-004`)
  const winChecks = [
    [toExtendedWindowsPath('C:\\Users\\ci\\repo\\file.json', 'win32'), '\\\\?\\C:\\Users\\ci\\repo\\file.json'],
    [toExtendedWindowsPath('C:/Users/ci/repo/file.json', 'win32'), '\\\\?\\C:\\Users\\ci\\repo\\file.json'],
    [toExtendedWindowsPath('\\\\?\\C:\\Users\\ci\\repo\\file.json', 'win32'), '\\\\?\\C:\\Users\\ci\\repo\\file.json'],
    [toExtendedWindowsPath('\\\\fileserver\\share\\repo\\file.json', 'win32'), '\\\\?\\UNC\\fileserver\\share\\repo\\file.json'],
    [toExtendedWindowsPath('/Users/ci/repo/file.json', 'darwin'), '/Users/ci/repo/file.json'],
    [toExtendedWindowsPath('/home/ci/repo/file.json', 'linux'), '/home/ci/repo/file.json'],
  ];
  for (const [actual, expected] of winChecks) {
    if (actual !== expected) {
      violations.push(`[win-path] toExtendedWindowsPath mismatch: expected '${expected}', got '${actual}'`);
    }
  }

  const longRel = `${'segment-0123456789/'.repeat(14)}record.json`;
  const longWinHost = toHostPath('C:\\repo', longRel, { platform: 'win32' });
  if (!longWinHost.startsWith('\\\\?\\C:\\repo\\')) {
    violations.push(`[win-path] Expected long Windows host path to use \\\\?\\ prefix, got '${longWinHost}'`);
  }
  const longFsWin = toFsPath(`C:\\repo\\${'a'.repeat(245)}\\file.json`, 'win32');
  if (!longFsWin.startsWith('\\\\?\\C:\\repo\\')) {
    violations.push(`[win-path] Expected toFsPath to extend >=240 char Windows path, got '${longFsWin}'`);
  }

  // filterRecordedEnv 민감 키 차단 및 비허용 키 제외 확인
  const envOut = computed.posixBundle.filteredEnv.env;
  for (const forbidden of ['GITHUB_TOKEN', 'NPM_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'DB_PASSWORD', 'PATH', 'HOME', 'SYSTEMROOT', 'USERPROFILE']) {
    if (Object.prototype.hasOwnProperty.call(envOut, forbidden)) {
      violations.push(`[env] Forbidden or unlisted env key leaked into at.env: '${forbidden}'`);
    }
  }

  return {
    ok: violations.length === 0,
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    elkRecordCount: computed.elkRecordCount,
    syntheticRecordCount: computed.syntheticRecordCount,
    digests: computed.digests,
    violations,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const invoked = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32'
    ? invoked.toLowerCase() === self.toLowerCase()
    : invoked === self;
}

if (isMainModule()) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = verifyCrossPlatformDeterminism(rootDir);
  if (!result.ok) {
    console.error(
      `Cross-platform determinism verification FAILED on ${result.platform}-${result.arch} (${result.nodeVersion}) with ${result.violations.length} violation(s):`,
    );
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }
  console.log(
    `verify:determinism OK (${result.platform}-${result.arch}, ${result.nodeVersion}; elk=${result.elkRecordCount} records, synthetic=${result.syntheticRecordCount} records)`,
  );
  for (const [name, digest] of Object.entries(result.digests)) {
    console.log(`  ${name}: ${digest}`);
  }
}
