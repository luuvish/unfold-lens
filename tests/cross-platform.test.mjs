import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  SchemaError,
  canonicalJson,
  normalizePosixRelativePath,
  recordId,
  reviewBehaviors,
} from '@unfold-lens/core';
import {
  assertSafeRelativePosixPath,
  filterRecordedEnv,
  isSensitiveEnvKey,
  toExtendedWindowsPath,
  toFsPath,
  toHostPath,
  toPosixPath,
} from '@unfold-lens/store';
import {
  GOLDEN_DIGESTS,
  computeCrossPlatformDigests,
  verifyCrossPlatformDeterminism,
} from '../scripts/verify-cross-platform.mjs';
import { checkDocs, extractMarkdownLinks } from '../scripts/check-docs.mjs';

const repoRoot = resolve(import.meta.dirname, '..');

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function reverseObjectKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map(item => reverseObjectKeysDeep(item));
  }
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).reverse()) {
      out[key] = reverseObjectKeysDeep(value[key]);
    }
    return out;
  }
  return value;
}

test('verifyCrossPlatformDeterminism은 골든 SHA-256 다이제스트와 바이트 단위 일치를 검증한다 (UL-ACC-002)', () => {
  const result = verifyCrossPlatformDeterminism(repoRoot);
  assert.equal(result.ok, true, result.violations.join('\n'));
  assert.equal(result.elkRecordCount, 36);
  assert.equal(result.syntheticRecordCount, 5);
  assert.deepEqual(result.digests, GOLDEN_DIGESTS);
});

test('elk-rs review-input.json의 reviewBehaviors() 및 전 레코드 recordId()는 키 순서와 무관하게 골든 SHA-256과 일치한다 (UL-ACC-002)', () => {
  const elkPath = join(repoRoot, 'examples', 'elk-rs-layered', 'review-input.json');
  const elkInput = JSON.parse(readFileSync(elkPath, 'utf8'));
  const reversedElkInput = reverseObjectKeysDeep(elkInput);

  const reviewOriginal = reviewBehaviors(elkInput);
  const reviewReversed = reviewBehaviors(reversedElkInput);
  assert.deepEqual(reviewOriginal.issues, []);
  assert.equal(canonicalJson(reviewOriginal), canonicalJson(reviewReversed));
  assert.equal(
    sha256Hex(canonicalJson(reviewOriginal)),
    GOLDEN_DIGESTS.elkReviewCanonicalSha256,
  );

  const allRecords = [...elkInput.evidence, ...elkInput.verifications];
  const reversedRecords = [...reversedElkInput.evidence, ...reversedElkInput.verifications];
  assert.equal(allRecords.length, 36);

  const recomputedIds = allRecords.map((rec, idx) => {
    const idA = recordId(rec);
    const idB = recordId(reversedRecords[idx]);
    assert.equal(idA, rec.id);
    assert.equal(idB, rec.id);
    return idA;
  });
  assert.equal(sha256Hex(canonicalJson(recomputedIds)), GOLDEN_DIGESTS.elkRecordIdsSha256);
});

test('합성 Windows/POSIX 경로 정규화 레코드는 바이트 수준 동일한 recordId()와 reviewBehaviors() 결과를 산출한다 (UL-ACC-002)', () => {
  const computed = computeCrossPlatformDigests(repoRoot);
  assert.equal(computed.windowsMatchesPosixPayload, true);
  assert.equal(computed.windowsMatchesPosixEnv, true);
  assert.deepEqual(computed.windowsBundle.recordIds, computed.posixBundle.recordIds);
  assert.equal(
    computed.digests.syntheticNormalizedRecordsSha256,
    GOLDEN_DIGESTS.syntheticNormalizedRecordsSha256,
  );

  // 직접 Windows 경로 vs POSIX 경로 레코드 쌍의 recordId() 동일성 검증
  const commit = '0123456789abcdef0123456789abcdef01234567';
  const winRecord = {
    kind: 'code',
    commit,
    at: { path: assertSafeRelativePosixPath('a\\b\\c.ts'), lines: [10, 20] },
    limits: [],
  };
  const posixRecord = {
    kind: 'code',
    commit,
    at: { path: assertSafeRelativePosixPath('a/b/c.ts'), lines: [10, 20] },
    limits: [],
  };
  assert.equal(winRecord.at.path, 'a/b/c.ts');
  assert.equal(recordId(winRecord), recordId(posixRecord));
  assert.equal(canonicalJson(winRecord), canonicalJson(posixRecord));
});

test('POSIX 경로 정규화는 Windows 구분자(a\\b\\c.ts -> a/b/c.ts)를 일관되게 변환하고 안전하지 않은 경로를 차단한다 (UL-ARCH-015, UL-DATA-003)', () => {
  assert.equal(toPosixPath('a\\b\\c.ts'), 'a/b/c.ts');
  assert.equal(toPosixPath('./a\\b//c.ts/'), 'a/b/c.ts');
  assert.equal(toPosixPath('a\\nested\\..\\b\\c.ts'), 'a/b/c.ts');
  assert.equal(toPosixPath('C:\\repo\\src\\index.ts'), 'C:/repo/src/index.ts');

  assert.equal(assertSafeRelativePosixPath('a\\b\\c.ts'), 'a/b/c.ts');
  assert.equal(assertSafeRelativePosixPath('.\\a\\\\b\\c.ts'), 'a/b/c.ts');
  assert.equal(normalizePosixRelativePath('a\\b\\sub\\..\\c.ts'), 'a/b/c.ts');

  for (const unsafe of [
    '',
    '.',
    '..',
    '..\\outside.ts',
    'a\\..\\..\\outside.ts',
    'C:\\repo\\a.ts',
    '/abs/path.ts',
    '\\abs\\path.ts',
    'bad\0name.ts',
  ]) {
    assert.throws(() => assertSafeRelativePosixPath(unsafe), SchemaError);
  }
});

test('toExtendedWindowsPath, toFsPath, toHostPath는 Windows \\\\?\\ 긴 경로 및 비-Windows 패스스루를 일관되게 처리한다 (UL-SAFE-004)', () => {
  assert.equal(
    toExtendedWindowsPath('C:\\Users\\ci\\workspace\\file.json', 'win32'),
    '\\\\?\\C:\\Users\\ci\\workspace\\file.json',
  );
  assert.equal(
    toExtendedWindowsPath('C:/Users/ci/workspace/file.json', 'win32'),
    '\\\\?\\C:\\Users\\ci\\workspace\\file.json',
  );
  assert.equal(
    toExtendedWindowsPath('C:\\Users\\ci\\..\\ci\\workspace\\file.json', 'win32'),
    '\\\\?\\C:\\Users\\ci\\workspace\\file.json',
  );
  assert.equal(
    toExtendedWindowsPath('\\\\?\\C:\\Users\\ci\\workspace\\file.json', 'win32'),
    '\\\\?\\C:\\Users\\ci\\workspace\\file.json',
  );
  assert.equal(
    toExtendedWindowsPath('\\\\.\\pipe\\docker_engine', 'win32'),
    '\\\\.\\pipe\\docker_engine',
  );
  assert.equal(
    toExtendedWindowsPath('\\\\fileserver\\share\\repo\\record.json', 'win32'),
    '\\\\?\\UNC\\fileserver\\share\\repo\\record.json',
  );

  // 비-Windows 플랫폼에서는 입력 경로를 변경하지 않는다.
  assert.equal(toExtendedWindowsPath('/Users/ci/workspace/file.json', 'darwin'), '/Users/ci/workspace/file.json');
  assert.equal(toExtendedWindowsPath('/home/ci/workspace/file.json', 'linux'), '/home/ci/workspace/file.json');

  // toFsPath 240자 임계치 확인
  const shortWin = 'C:\\repo\\short.json';
  const longWin = `C:\\repo\\${'deep-dir\\'.repeat(28)}record.json`;
  assert.equal(toFsPath(shortWin, 'win32'), shortWin);
  assert.equal(toFsPath(longWin, 'win32'), `\\\\?\\${longWin}`);
  assert.equal(toFsPath(longWin, 'linux'), longWin);
  assert.equal(toFsPath(longWin, 'darwin'), longWin);

  // toHostPath 자동 긴 경로 확장 및 경계 탈출 차단
  const longRel = `${'nested-segment-012345/'.repeat(12)}ev.json`;
  const winLongHost = toHostPath('C:\\repo', longRel, { platform: 'win32' });
  assert.ok(winLongHost.startsWith('\\\\?\\C:\\repo\\'));
  assert.equal(
    toHostPath('/repo', 'a\\b\\c.ts', { platform: 'linux' }),
    '/repo/a/b/c.ts',
  );
  assert.throws(() => toHostPath('C:\\repo', '../escape.ts', { platform: 'win32' }), SchemaError);
  assert.throws(() => toHostPath('/repo', '../escape.ts', { platform: 'linux' }), SchemaError);
});

test('filterRecordedEnv는 Windows/POSIX 환경 키 순서와 무관하게 동일한 정규화 결과와 민감 키 차단을 보장한다 (UL-SAFE-002)', () => {
  const winStyleEnv = {
    USERPROFILE: 'C:\\Users\\ci',
    SYSTEMROOT: 'C:\\Windows',
    tz_unlisted: 'ignored',
    TZ: 'UTC',
    CI: 'true',
    NODE_ENV: 'test',
    CUSTOM_FLAG: 'on',
    github_token: 'ghp_lowercase_blocked',
    MY_PRIVATE_KEY: 'blocked-private-key',
    SERVICE_AUTH_HEADER: 'blocked-auth',
    DB_PASSWD: 'blocked-passwd',
    CLOUD_CREDENTIAL: 'blocked-cred',
    API_KEY_V2: 'blocked-api-key',
    SECRET_SALT: 'blocked-secret',
  };

  const posixStyleEnv = {
    SECRET_SALT: 'blocked-secret',
    API_KEY_V2: 'blocked-api-key',
    CLOUD_CREDENTIAL: 'blocked-cred',
    DB_PASSWD: 'blocked-passwd',
    SERVICE_AUTH_HEADER: 'blocked-auth',
    MY_PRIVATE_KEY: 'blocked-private-key',
    github_token: 'ghp_lowercase_blocked',
    CUSTOM_FLAG: 'on',
    NODE_ENV: 'test',
    CI: 'true',
    TZ: 'UTC',
    HOME: '/home/ci',
    PATH: '/usr/bin',
  };

  const filterOpts = {
    allowedEnvKeys: ['CUSTOM_FLAG', 'github_token', 'API_KEY_V2'],
    injectedEnvKeys: ['SECRET_SALT', 'MISSING_PASSWORD'],
  };

  const fromWin = filterRecordedEnv(winStyleEnv, filterOpts);
  const fromPosix = filterRecordedEnv(posixStyleEnv, filterOpts);

  assert.equal(canonicalJson(fromWin), canonicalJson(fromPosix));
  assert.deepEqual(fromWin.env, {
    CI: 'true',
    CUSTOM_FLAG: 'on',
    NODE_ENV: 'test',
    TZ: 'UTC',
  });

  for (const sensitiveKey of [
    'github_token',
    'MY_PRIVATE_KEY',
    'SERVICE_AUTH_HEADER',
    'DB_PASSWD',
    'CLOUD_CREDENTIAL',
    'API_KEY_V2',
    'SECRET_SALT',
    'MISSING_PASSWORD',
  ]) {
    assert.equal(isSensitiveEnvKey(sensitiveKey), true);
    assert.equal(sensitiveKey in fromWin.env, false);
    assert.ok(fromWin.blockedKeys.includes(sensitiveKey));
  }

  assert.ok(fromWin.warnings.length >= 4);
  assert.equal(
    computeCrossPlatformDigests(repoRoot).digests.filteredEnvCanonicalSha256,
    GOLDEN_DIGESTS.filteredEnvCanonicalSha256,
  );
});

test('checkDocs는 실제 저장소를 통과하고 CRLF/코드 블록 무시 및 깨진 링크·비확정 명세·미매핑 마일스톤을 차단한다', t => {
  const real = checkDocs(repoRoot);
  assert.equal(real.ok, true, real.violations.join('\n'));
  assert.equal(real.specs.definitions.size, 102);
  assert.equal(real.milestones.mappedIds.size, 102);

  // 코드 블록 및 인라인 백틱 안의 가짜 링크는 무시되어야 한다.
  const codeLinks = extractMarkdownLinks([
    '정상 링크 [ok](README.md)',
    '인라인 코드 `[ignored](does-not-exist.md)` 및 ``[also-ignored](nope.md)``',
    '```md',
    '[fenced-ignored](missing-in-fence.md)',
    '```',
    '~~~markdown',
    '[tilde-fenced](missing-in-tilde.md)',
    '~~~',
  ].join('\r\n'));
  assert.deepEqual(codeLinks.map(l => l.rawTarget), ['README.md']);

  // 임시 CRLF 저장소에서 정상/위반 시나리오 검증
  const tempDir = mkdtempSync(join(tmpdir(), 'unfold-lens-docs-check-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));

  mkdirSync(join(tempDir, 'doc', 'spec'), { recursive: true });
  mkdirSync(join(tempDir, 'doc', 'milestones'), { recursive: true });

  for (let i = 1; i <= 6; i += 1) {
    const id = `UL-TEST-00${i}`;
    const status = i === 2 ? '초안' : '확정';
    const dupRow = i === 3 ? `\r\n| \`UL-TEST-001\` | 1 | \`MUST\` | 확정 | 중복 | 없음 |` : '';
    writeFileSync(
      join(tempDir, 'doc', 'spec', `0${i}-sample.md`),
      [
        `# 0${i}`,
        '',
        '| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |',
        '| --- | --- | --- | --- | --- | --- |',
        `| \`${id}\` | 1 | \`MUST\` | ${status} | 내용 | [링크](missing-${i}.md) |${dupRow}`,
      ].join('\r\n'),
      'utf8',
    );
    const milestoneIds = i === 6 ? '`UL-TEST-999`' : `\`UL-TEST-00${i}\``;
    writeFileSync(
      join(tempDir, 'doc', 'milestones', `M${i}-sample.md`),
      [
        `# M${i}`,
        '',
        '| 항목 | 내용 |',
        '| --- | --- |',
        `| 포함 명세 ID | ${milestoneIds} |`,
      ].join('\r\n'),
      'utf8',
    );
  }

  const invalid = checkDocs(tempDir);
  assert.equal(invalid.ok, false);
  assert.ok(invalid.violations.some(v => v.includes('[link]') && v.includes('missing-1.md')));
  assert.ok(invalid.violations.some(v => v.includes('[spec-status]') && v.includes('UL-TEST-002')));
  assert.ok(invalid.violations.some(v => v.includes('[spec-duplicate]') && v.includes('UL-TEST-001')));
  assert.ok(invalid.violations.some(v => v.includes('[milestone-unknown]') && v.includes('UL-TEST-999')));
  assert.ok(invalid.violations.some(v => v.includes('[milestone-unmapped]') && v.includes('UL-TEST-006')));
});
