import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractProgram } from '@unfold-lens/adapters';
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
  extractionCanonicalSha256: 'b6c6617b8db6b72ef6c97bd71a0713cdc18aec15ff72e28330eac7bada1dafbf',
  syntheticNormalizedRecordsSha256: '178918476f86c23a0d29936c966bcac31a65de13900b19fef24f5cdc58337cd7',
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
    recordIds: records.map(rec => verifyRecordId(rec)),
    records,
    review,
  };
}

/** 파일 순서와 호스트의 경로 구분자가 달라져도 동일한 원본 키와 관계를 추출해야 한다. */
export function computeCrossPlatformDigests() {
  const samples = [
    { path: 'docs/rules.md', text: '# 규칙\nREQ-1: 값은 0 이상이다.' },
    { path: 'src/check.ts', text: 'export function valid(x: number) { return x >= 0; }' },
    { path: 'src/lib.rs', text: 'pub fn valid(n: i32) -> bool { n >= 0 }\n#[test]\nfn zero() { assert!(valid(0)); }' },
    { path: 'tests/test_check.py', text: 'def valid(n):\n    return n >= 0\n\ndef test_zero():\n    assert valid(0)\n' },
    { path: 'Proof/Check.lean', text: 'def valid (n : Nat) := n ≥ 0\ntheorem zero_valid : valid 0 := Nat.le_refl 0\n' },
  ];
  const extraction = extractProgram(samples);
  const reversed = extractProgram(samples.toReversed().map(({ path, text }) => ({
    text, path: assertSafeRelativePosixPath(path.replaceAll('/', '\\')),
  })));

  const windowsBundle = buildSyntheticBundle({
    docPath: '.\\docs\\spec\\\\06-incremental-and-safety.md',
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
    docPath: 'docs/spec/06-incremental-and-safety.md',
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
    extraction,
    extractionMatches: canonicalJson(extraction) === canonicalJson(reversed),
    syntheticRecordCount: posixBundle.records.length,
    syntheticIssuesCount: posixBundle.review.issues.length,
    windowsMatchesPosixPayload: windowsPayloadCanonical === posixPayloadCanonical,
    windowsMatchesPosixEnv: windowsFilteredEnvCanonical === posixFilteredEnvCanonical,
    windowsBundle,
    posixBundle,
    digests: {
      extractionCanonicalSha256: sha256Hex(canonicalJson(extraction)),
      syntheticNormalizedRecordsSha256: sha256Hex(posixPayloadCanonical),
      filteredEnvCanonicalSha256: sha256Hex(posixFilteredEnvCanonical),
    },
  };
}

/**
 * 골든 SHA-256 다이제스트와 Windows/POSIX 경로·환경 변수 정규화 일관성을 모두 검증한다 (`UL-ACC-002`).
 */
export function verifyCrossPlatformDeterminism() {
  const violations = [];
  const computed = computeCrossPlatformDigests();

  if (!computed.extractionMatches) {
    violations.push('[analysis] 파일 순서와 경로 구분자에 따라 분석 항목 또는 관계가 달라졌습니다.');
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
    itemCount: computed.extraction.items.length,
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
  const result = verifyCrossPlatformDeterminism();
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
    `verify:determinism OK (${result.platform}-${result.arch}, ${result.nodeVersion}; items=${result.itemCount}, synthetic=${result.syntheticRecordCount} records)`,
  );
  for (const [name, digest] of Object.entries(result.digests)) {
    console.log(`  ${name}: ${digest}`);
  }
}
