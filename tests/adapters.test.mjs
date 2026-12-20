import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EnvironmentError,
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  isValidBehaviorId,
  recordId,
  reviewBehaviors,
  validateBehavior,
  validateRecord,
} from '@unfold-lens/core';
import { LensStore } from '@unfold-lens/store';
import {
  ADAPTERS_PACKAGE,
  AdapterRegistry,
  DYNAMIC_FALLBACK_ORDER,
  IMPLEMENTED_BY_OR_EXTERN_LIMIT,
  ImplementationSearchTracker,
  LCOV_UNINSTRUMENTED_LIMIT,
  PROCESS_BOUNDARY_ONLY_LIMIT,
  STATIC_FALLBACK_ORDER,
  applyDynamicFallbackProvenance,
  applyStaticFallbackProvenance,
  buildJsTsCommandSpecs,
  buildLeanDriverScript,
  buildPythonCommandSpecs,
  buildRustCommandSpecs,
  createDefaultAdapterRegistry,
  createImplementationSearch,
  createJsTsDynamicAdapter,
  createJsTsStaticAdapter,
  createLeanProofAdapter,
  createLeanStaticAdapter,
  createPythonDynamicAdapter,
  createPythonStaticAdapter,
  createRustDynamicAdapter,
  createRustStaticAdapter,
  createStoreAdapterContext,
  detectLanguages,
  normalizeDynamicStage,
  normalizeLspDocumentSymbols,
  normalizeLspItems,
  normalizeLspLocations,
  parseAppMap,
  parseCargoTestOutput,
  parseDapTranscript,
  parseJunitXml,
  parseLcov,
  parseLeanEvalOutput,
  parseLeanPrintAxioms,
  parseNodeTestOutput,
  parsePythonTestOutput,
  parseScipJson,
  parseScipSymbol,
  parseV8Coverage,
  resolveV8ExecutedLines,
  runDynamicFallbackLadder,
  runStaticFallbackLadder,
  searchCommitText,
} from '@unfold-lens/adapters';

const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const RUN_ID = `ev_${'a'.repeat(64)}`;
const INDEX_ID = `ev_${'b'.repeat(64)}`;
const DEF_ID = `ev_${'c'.repeat(64)}`;

function assertAllRecordsStrict(records) {
  for (const rec of records) {
    validateRecord(rec, { verifyId: true, strictIds: true });
    assert.equal(rec.id, recordId(rec));
  }
}

function createTempGitRepo(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-adapters-'));
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@unfold-lens.local'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Unfold Lens Test'], { cwd: dir, stdio: 'pipe' });

  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, ...relPath.split('/'));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init fixture'], { cwd: dir, stdio: 'pipe' });
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return {
    dir,
    commit,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function createMockRunner(options) {
  const capturedRequests = [];
  const runner = {
    kind: 'local',
    name: 'mock-runner',
    async probe() {
      return { kind: 'local', available: true, platform: 'darwin-arm64' };
    },
    async execute(req) {
      capturedRequests.push(req);
      const processDir = path.join(req.outputDir, 'process');
      mkdirSync(processDir, { recursive: true });
      const stdoutPath = path.join(processDir, 'stdout');
      const stderrPath = path.join(processDir, 'stderr');
      writeFileSync(stdoutPath, options.stdout ?? '', 'utf8');
      writeFileSync(stderrPath, options.stderr ?? '', 'utf8');
      if (options.writeExtraFiles) {
        options.writeExtraFiles(req.outputDir, req);
      }
      return {
        exitCode: options.exitCode ?? 0,
        timedOut: false,
        startedAt: '2026-12-20T06:00:00.000Z',
        finishedAt: '2026-12-20T06:00:01.000Z',
        stdoutPath,
        stderrPath,
        environment: {
          os: 'darwin',
          arch: 'arm64',
          runner: 'local',
          emulated: false,
          toolchains: options.toolchains ?? {
            cargo: '1.97.1',
            node: 'v24.0.0',
            python3: '3.13.0',
            lean: '4.14.0',
          },
        },
        recordedEnv: req.env ?? {},
        limits: options.limits ?? [],
      };
    },
  };
  return { runner, capturedRequests };
}

// ---------------------------------------------------------------------------
// 1. 단계적 대체 사다리 & implementationSearches (`UL-ARCH-011`, `UL-COL-001..003`, `UL-COL-006`)
// ---------------------------------------------------------------------------

test('정적 4단계 대체 사다리는 SCIP→LSP→text-search→source-read로 강등하며 source-read에서 from을 생략한다', async () => {
  assert.equal(ADAPTERS_PACKAGE, '@unfold-lens/adapters');
  assert.deepEqual(STATIC_FALLBACK_ORDER, ['scip', 'lsp', 'text-search', 'source-read']);

  const res = await runStaticFallbackLadder({
    handlers: {
      scip: () => {
        throw new ToolUnavailableError('scip-typescript not installed', { tool: 'scip-typescript' });
      },
      lsp: () => ({ available: false, reason: 'LSP 서버 미구동' }),
      'text-search': () => {
        throw new EnvironmentError('검색 인덱스 비활성');
      },
      'source-read': () => ({
        available: true,
        producerId: INDEX_ID, // source-read에서는 무시되어야 함
        value: { path: 'src/auth.ts', lines: [10, 25] },
      }),
    },
  });

  assert.equal(res.stage, 'source-read');
  assert.equal(res.degraded, true);
  assert.equal(res.from, undefined);
  assert.equal(res.degradations.length, 3);
  assert.ok(res.limits.some(l => l.includes('scip-typescript not installed')));
  assert.ok(res.limits.some(l => l.includes('LSP 서버 미구동')));
  assert.ok(res.limits.some(l => l.includes('source-read')));

  // source-read 적용 시 기존 from이 제거되고 레코드 ID가 재계산된다.
  const baseCode = {
    id: recordId({ kind: 'code', commit: COMMIT, from: INDEX_ID, at: { path: 'src/auth.ts', lines: [10, 25] }, limits: [] }),
    kind: 'code',
    commit: COMMIT,
    from: INDEX_ID,
    at: { path: 'src/auth.ts', lines: [10, 25] },
    limits: [],
  };
  const decorated = applyStaticFallbackProvenance(baseCode, 'source-read', {
    from: INDEX_ID,
    degradations: res.degradations,
  });
  assert.equal(decorated.from, undefined);
  assertAllRecordsStrict([decorated]);

  // IntegrityError / SchemaError는 강등하지 않고 즉시 전파해야 한다.
  await assert.rejects(
    () =>
      runStaticFallbackLadder({
        handlers: {
          scip: () => {
            throw new IntegrityError('tracked file modified');
          },
          'source-read': () => ({ available: true, value: 'never' }),
        },
      }),
    err => err instanceof IntegrityError,
  );
});

test('동적 4단계 대체 사다리는 native-trace 별칭을 지원하고 process-boundary에서 내부 호출 검증을 주장하지 않는다', async () => {
  assert.deepEqual(DYNAMIC_FALLBACK_ORDER, ['appmap', 'dap', 'runtime-trace', 'process-boundary']);
  assert.equal(normalizeDynamicStage('native-trace'), 'runtime-trace');

  // native-trace 별칭으로 3단계 성공
  const nativeRes = await runDynamicFallbackLadder({
    preferredStage: 'native-trace',
    handlers: {
      'native-trace': () => ({
        available: true,
        producerId: RUN_ID,
        value: 'traced',
      }),
    },
  });
  assert.equal(nativeRes.stage, 'runtime-trace');
  assert.equal(nativeRes.from, RUN_ID);
  assert.equal(nativeRes.internalCallsVerified, true);

  // 최하위 process-boundary 강등 시 내부 호출 미검증 한계와 inferred 권고를 명시
  const boundaryRes = await runDynamicFallbackLadder({
    handlers: {
      appmap: () => ({ available: false, reason: 'AppMap 미설치' }),
      dap: () => {
        throw new ToolUnavailableError('lldb-dap missing', { tool: 'lldb-dap' });
      },
      'runtime-trace': () => ({ available: false, reason: '내장 추적 미사용' }),
      'process-boundary': () => ({
        available: true,
        producerId: RUN_ID,
        value: { exitCode: 0 },
      }),
    },
  });
  assert.equal(boundaryRes.stage, 'process-boundary');
  assert.equal(boundaryRes.degraded, true);
  assert.equal(boundaryRes.internalCallsVerified, false);
  assert.equal(boundaryRes.recommendedImplementationConfidence, 'inferred');
  assert.ok(boundaryRes.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
  assert.equal(boundaryRes.degradations.length, 3);

  // 모든 단계가 불가하면 ToolUnavailableError
  await assert.rejects(
    () =>
      runDynamicFallbackLadder({
        handlers: {
          appmap: () => ({ available: false, reason: 'no appmap' }),
        },
      }),
    err => err instanceof ToolUnavailableError,
  );
});

test('ImplementationSearchTracker가 planned/inspected/state를 추적하고 reviewBehaviors의 not-found-in-scope와 연동된다 (UL-COL-006)', () => {
  const tracker = new ImplementationSearchTracker();
  tracker.plan('auth/login', ['src/auth.rs', 'src/session.rs']);
  tracker.markInspected('auth/login', ['src/auth.rs']);
  assert.equal(tracker.snapshot('auth/login')?.state, 'partial');
  assert.equal(tracker.isNotFoundInScopeEligible('auth/login'), false);

  tracker.markInspected('auth/login', ['src/session.rs']);
  assert.equal(tracker.snapshot('auth/login')?.state, 'complete');
  assert.equal(tracker.isNotFoundInScopeEligible('auth/login'), true);

  tracker.plan('auth/logout', ['src/auth.rs', 'src/logout.rs']);
  tracker.markInspected('auth/logout', ['src/auth.rs']);
  tracker.markFailed('auth/logout', 'scip crashed');
  assert.equal(tracker.snapshot('auth/logout')?.state, 'failed');
  assert.deepEqual(tracker.getFailureReasons('auth/logout'), ['scip crashed']);

  // 예정 범위를 다 살피지 않고 state: 'complete'를 강제 지정하면 거부
  assert.throws(
    () =>
      createImplementationSearch({
        behaviorId: 'auth/login',
        planned: ['src/a.ts', 'src/b.ts'],
        inspected: ['src/a.ts'],
        state: 'complete',
      }),
    err => err instanceof SchemaError,
  );

  // @unfold-lens/core reviewBehaviors와 실제 연동 검증
  const review = reviewBehaviors({
    commit: COMMIT,
    behaviors: [
      { id: 'auth/login', label: '로그인' },
      { id: 'auth/logout', label: '로그아웃' },
    ],
    evidence: [],
    verifications: [],
    links: [],
    specificationSearches: [],
    implementationSearches: tracker.toArray(),
  });
  assert.equal(review.behaviors[0].implementation, 'not-found-in-scope');
  assert.equal(review.behaviors[1].implementation, 'unknown');
});

// ---------------------------------------------------------------------------
// 2. 포맷 파서 7종 (LCOV, JUnit, AppMap, SCIP, LSP, DAP, V8 coverage)
// ---------------------------------------------------------------------------

test('LCOV 파서는 TN: 시나리오 분리, SF: POSIX 정규화, DA: 실행 줄, 계측 범위 밖 기록 없음 한계를 방출한다 (UL-COL-007)', () => {
  const lcov = [
    'TN:login-ok',
    'SF:/workspace/repo/src/auth.rs',
    'DA:10,2',
    'DA:11,0',
    'DA:12,1',
    'LF:3',
    'LH:2',
    'end_of_record',
    'TN:login-fail',
    'SF:C:\\workspace\\repo\\src\\auth.rs',
    'DA:10,1',
    'DA:11,3',
    'DA:15,0',
    'end_of_record',
    'TN:login-fail',
    'SF:./src\\unused.rs',
    'DA:1,0',
    'end_of_record',
    'SF:/usr/include/stdio.h',
    'DA:42,1',
    'end_of_record',
  ].join('\n');

  const parsed = parseLcov(lcov, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'cargo-llvm-cov/lcov.info',
    targetRoot: '/workspace/repo',
  });

  // Note: Windows absolute path C:\workspace\repo\... won't match POSIX /workspace/repo; let's test POSIX & relative separately too!
  assert.deepEqual(parsed.scenarios, ['login-ok', 'login-fail']);
  assert.ok(parsed.skippedPaths.includes('/usr/include/stdio.h'));
  assert.deepEqual(parsed.unexecutedFiles, ['src/unused.rs']);
  assert.ok(parsed.limits.includes(LCOV_UNINSTRUMENTED_LIMIT));

  // 두 시나리오가 같은 상대 경로를 가리키는 LCOV 연결 케이스
  const twoScenarios = [
    'TN:scenario-a',
    'SF:.\\src\\core\\calc.rs',
    'DA:5,1',
    'DA:8,2',
    'DA:5,3',
    'end_of_record',
    'TN:scenario-b',
    'SF:./src/core/calc.rs',
    'DA:5,1',
    'DA:8,1',
    'end_of_record',
  ].join('\n');

  const multi = parseLcov(twoScenarios, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'lcov/merged.info',
  });
  assert.equal(multi.observations.length, 2);
  assert.equal(multi.observations[0].at.coveredPath, 'src/core/calc.rs');
  assert.deepEqual(multi.observations[0].at.coveredLines, [5, 8]);
  assert.equal(multi.files[0].lineHits[5], 4);
  assert.notEqual(multi.observations[0].id, multi.observations[1].id);
  assert.ok(multi.observations[0].limits.includes(LCOV_UNINSTRUMENTED_LIMIT));
  assert.ok(multi.observations[0].limits.some(l => l.includes('scenario-a')));
  assert.ok(multi.observations[1].limits.some(l => l.includes('scenario-b')));

  // Windows targetRoot 기준 절대 경로 정규화
  const winParsed = parseLcov('TN:win-case\nSF:C:\\workspace\\repo\\src\\win.rs\nDA:3,1\nend_of_record\n', {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'lcov/win.info',
    targetRoot: 'C:\\workspace\\repo',
  });
  assert.equal(winParsed.observations.length, 1);
  assert.equal(winParsed.observations[0].at.coveredPath, 'src/win.rs');
  assertAllRecordsStrict([...parsed.observations, ...multi.observations, ...winParsed.observations]);
});

test('JUnit XML 파서는 pass/fail(failure·error)/skipped(not-run)와 따옴표 안 > 문자를 정확히 처리한다', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites>
  <testsuite name="auth-suite" tests="4" failures="1" errors="1" skipped="1">
    <testcase classname="auth.LoginTest" name="passes_valid_token" time="0.012"/>
    <testcase classname="auth.LoginTest" name="rejects_expired" time="0.025">
      <failure type="AssertionError" message="expected count > 0 &amp; status == 401"><![CDATA[at login.ts:42]]></failure>
    </testcase>
    <testcase classname="auth.LoginTest" name="handles_db_error" time="0.005">
      <error type="RuntimeError" message="connection refused"/>
    </testcase>
    <testcase classname="auth.LoginTest" name="oauth_pkce" time="0.000">
      <skipped message="network disabled"/>
    </testcase>
  </testsuite>
</testsuites>`;

  const parsed = parseJunitXml(xml, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'junit/results.xml',
    platform: 'linux-amd64',
    definitionIds: { 'auth.LoginTest::passes_valid_token': DEF_ID },
  });

  assert.equal(parsed.suites.length, 1);
  assert.equal(parsed.suites[0].tests, 4);
  assert.equal(parsed.suites[0].failures, 1);
  assert.equal(parsed.suites[0].errors, 1);
  assert.equal(parsed.suites[0].skipped, 1);
  assert.equal(parsed.observations.length, 4);
  assert.equal(parsed.verdicts.length, 4);

  assert.equal(parsed.verdicts[0].outcome, 'pass');
  assert.equal(parsed.verdicts[0].definitionId, DEF_ID);
  assert.equal(parsed.verdicts[0].platform, 'linux-amd64');
  assert.deepEqual(parsed.verdicts[0].criterion, {
    kind: 'test',
    label: 'auth.LoginTest::passes_valid_token',
  });

  assert.equal(parsed.verdicts[1].outcome, 'fail');
  assert.equal(parsed.testCases[1].message, 'expected count > 0 & status == 401');
  assert.equal(parsed.testCases[1].body, 'at login.ts:42');

  assert.equal(parsed.verdicts[2].outcome, 'fail');
  assert.equal(parsed.testCases[2].detailKind, 'error');

  assert.equal(parsed.verdicts[3].outcome, 'not-run');
  assert.equal(parsed.testCases[3].detailKind, 'skipped');
  assert.deepEqual(parsed.observations[0].at.lines, [4, 4]);
  assert.deepEqual(parsed.observations[1].at.lines, [5, 7]);
  assertAllRecordsStrict([...parsed.observations, ...parsed.verdicts]);

  assert.throws(
    () => parseJunitXml('not xml at all', { commit: COMMIT, runId: RUN_ID, file: 'a.xml' }),
    err => err instanceof SchemaError,
  );
});

test('AppMap JSON 파서는 call/return 쌍, 예외, HTTP/SQL 요약과 eventId/eventIds 레코드를 추출한다 (UL-COL-002)', () => {
  const appmap = {
    version: '1.9',
    metadata: { name: 'POST /login' },
    events: [
      {
        id: 1,
        event: 'call',
        thread_id: 1,
        http_server_request: { request_method: 'POST', path_info: '/login' },
      },
      {
        id: 2,
        event: 'call',
        thread_id: 1,
        defined_class: 'AuthService',
        method_id: 'verify',
        path: '/repo/src/auth.ts',
        lineno: 18,
        parameters: [{ name: 'user', class: 'String', value: 'alice' }],
      },
      {
        id: 3,
        event: 'call',
        thread_id: 1,
        sql_query: { sql: 'SELECT id FROM users WHERE name = ?', database_type: 'sqlite' },
      },
      { id: 4, event: 'return', parent_id: 3, thread_id: 1, elapsed: 0.002 },
      {
        id: 5,
        event: 'return',
        parent_id: 2,
        thread_id: 1,
        exceptions: [{ class: 'AuthError', message: 'invalid token', path: '/repo/src/auth.ts', lineno: 27 }],
      },
      {
        id: 6,
        event: 'return',
        parent_id: 1,
        thread_id: 1,
        http_server_response: { status_code: 401 },
      },
      { id: 7, event: 'call', thread_id: 1, defined_class: 'Audit', method_id: 'flush' }, // 미종료 call
      { id: 8, event: 'return', parent_id: 999, thread_id: 1 }, // 고아 return
    ],
  };

  const parsed = parseAppMap(appmap, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'appmap/login.appmap.json',
    targetRoot: '/repo',
  });

  assert.equal(parsed.pairs.length, 4);
  assert.equal(parsed.exceptions.length, 1);
  assert.equal(parsed.exceptions[0].class, 'AuthError');
  assert.equal(parsed.exceptions[0].path, 'src/auth.ts');
  assert.equal(parsed.httpSummaries.length, 1);
  assert.deepEqual(parsed.httpSummaries[0], {
    callEventId: 1,
    returnEventId: 6,
    direction: 'server',
    method: 'POST',
    pathOrUrl: '/login',
    statusCode: 401,
  });
  assert.equal(parsed.sqlSummaries.length, 1);
  assert.equal(parsed.sqlSummaries[0].databaseType, 'sqlite');
  assert.deepEqual(parsed.unclosedCallIds, [7]);
  assert.deepEqual(parsed.orphanReturnIds, [8]);

  // paired events use eventIds, unpaired events use eventId
  assert.deepEqual(parsed.observations[0].at.eventIds, [1, 6]);
  assert.deepEqual(parsed.observations[1].at.eventIds, [2, 5]);
  assert.equal(parsed.observations[3].at.eventId, 7);
  assert.equal(parsed.observations[4].at.eventId, 8);
  assertAllRecordsStrict(parsed.observations);
});

test('SCIP JSON 파서는 심볼 기술자, 반열린 범위/enclosing_range, 6종 role 비트를 code 레코드로 정규화한다 (UL-COL-001)', () => {
  const sym = parseScipSymbol('rust-analyzer cargo elk 0.1.0 layout/run().');
  assert.equal(sym.isLocal, false);
  assert.equal(sym.manager, 'cargo');
  assert.equal(sym.packageName, 'elk');
  assert.equal(sym.descriptor, 'layout/run().');
  assert.equal(parseScipSymbol('local 42').isLocal, true);

  const scip = {
    metadata: {
      tool_info: { name: 'rust-analyzer', version: '0.3.2000' },
      project_root: 'file:///repo',
    },
    documents: [
      {
        relative_path: 'src\\layout.rs',
        occurrences: [
          {
            symbol: 'rust-analyzer cargo elk 0.1.0 layout/run().',
            range: [9, 7, 10],
            enclosing_range: [9, 0, 24, 1],
            symbol_roles: 1, // Definition
          },
          {
            symbol: 'rust-analyzer cargo elk 0.1.0 layout/STATE.',
            range: [12, 4, 9],
            symbol_roles: 4 | 8, // WriteAccess | ReadAccess
          },
          {
            symbol: 'rust-analyzer cargo elk 0.1.0 layout/test_run().',
            range: [30, 3, 11],
            symbol_roles: 1 | 32, // Definition | Test
          },
          {
            symbol: 'rust-analyzer cargo elk 0.1.0 layout/gen_helper().',
            range: [40, 0, 42, 0], // endChar=0 -> 1-indexed [41, 42]
            symbol_roles: ['Definition', 'Generated'],
          },
        ],
      },
    ],
  };

  const parsed = parseScipJson(scip, {
    commit: COMMIT,
    indexId: INDEX_ID,
  });

  assert.equal(parsed.toolName, 'rust-analyzer');
  assert.equal(parsed.records.length, 4);
  assert.equal(parsed.records[0].from, INDEX_ID);
  assert.equal(parsed.records[0].at.path, 'src/layout.rs');
  assert.deepEqual(parsed.records[0].at.lines, [10, 25]); // enclosing_range 우선
  assert.deepEqual(parsed.records[0].at.roles, ['definition']);

  assert.deepEqual(parsed.records[1].at.roles, ['reference', 'read', 'write']);
  assert.deepEqual(parsed.records[2].at.roles, ['definition', 'test']);
  assert.deepEqual(parsed.records[3].at.lines, [41, 42]);
  assert.deepEqual(parsed.records[3].at.roles, ['definition', 'generated']);
  assertAllRecordsStrict(parsed.records);
});

test('LSP 정규화기는 Location, LocationLink, SymbolInformation, 계층형 DocumentSymbol을 code 레코드로 변환한다', () => {
  const locRes = normalizeLspLocations(
    [
      {
        uri: 'file:///C:/repo/src/parser.ts',
        range: { start: { line: 4, character: 0 }, end: { line: 8, character: 0 } },
      },
      {
        targetUri: 'file:///C:/repo/src/lexer.ts',
        targetRange: { start: { line: 0, character: 0 }, end: { line: 2, character: 10 } },
      },
      {
        uri: 'file:///C:/external/lib.d.ts',
        range: { start: { line: 0, character: 0 }, end: { line: 1, character: 0 } },
      },
    ],
    {
      commit: COMMIT,
      targetRoot: 'C:\\repo',
      indexId: INDEX_ID,
    },
  );
  assert.equal(locRes.records.length, 2);
  assert.equal(locRes.records[0].at.path, 'src/parser.ts');
  assert.deepEqual(locRes.records[0].at.lines, [5, 8]);
  assert.equal(locRes.records[1].at.path, 'src/lexer.ts');
  assert.deepEqual(locRes.records[1].at.lines, [1, 3]);
  assert.deepEqual(locRes.skippedUris, ['file:///C:/external/lib.d.ts']);

  const symRes = normalizeLspDocumentSymbols(
    [
      {
        name: 'AuthController',
        kind: 5,
        range: { start: { line: 0, character: 0 }, end: { line: 29, character: 1 } },
        selectionRange: { start: { line: 0, character: 6 }, end: { line: 0, character: 20 } },
        children: [
          {
            name: 'login',
            kind: 6,
            range: { start: { line: 5, character: 2 }, end: { line: 15, character: 3 } },
            selectionRange: { start: { line: 5, character: 2 }, end: { line: 5, character: 7 } },
          },
        ],
      },
    ],
    {
      commit: COMMIT,
      defaultPath: 'src/auth.ts',
    },
  );
  assert.equal(symRes.records.length, 2);
  assert.equal(symRes.records[0].at.symbol, 'AuthController');
  assert.equal(symRes.records[1].at.symbol, 'AuthController.login');
  assert.deepEqual(symRes.records[1].at.lines, [6, 16]);

  const mixed = normalizeLspItems(
    [
      {
        name: 'verify',
        containerName: 'Token',
        kind: 12,
        location: {
          uri: 'file:///repo/src/token.ts',
          range: { start: { line: 10, character: 0 }, end: { line: 12, character: 5 } },
        },
      },
    ],
    { commit: COMMIT, targetRoot: '/repo' },
  );
  assert.equal(mixed.records[0].at.symbol, 'Token.verify');
  assertAllRecordsStrict([...locRes.records, ...symRes.records, ...mixed.records]);
});

test('DAP JSONL 파서는 stopped/stackTrace/variables/evaluate 메시지를 줄 번호·인덱스 기반 observation으로 정규화한다 (UL-COL-003)', () => {
  const transcript = [
    JSON.stringify({ seq: 1, type: 'request', command: 'initialize' }),
    JSON.stringify({
      direction: 'in',
      timestamp: '2026-12-20T06:00:00Z',
      message: { seq: 2, type: 'event', event: 'stopped', body: { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [1] } },
    }),
    JSON.stringify({
      seq: 3,
      type: 'response',
      request_seq: 2,
      success: true,
      command: 'stackTrace',
      body: { stackFrames: [{ id: 10, name: 'login', source: { path: '/repo/src/auth.ts' }, line: 24, column: 5 }] },
    }),
    JSON.stringify({
      seq: 4,
      type: 'response',
      request_seq: 3,
      success: true,
      command: 'variables',
      body: { variables: [{ name: 'expired', value: 'true', type: 'boolean' }] },
    }),
    JSON.stringify({
      direction: 'outbound',
      timestamp: '2026-12-20T06:00:00Z',
      message: { seq: 5, type: 'request', command: 'evaluate', arguments: { expression: 'user.role' } },
    }),
    JSON.stringify({
      direction: 'inbound',
      timestamp: '2026-12-20T06:00:01Z',
      message: {
        seq: 6,
        type: 'response',
        request_seq: 5,
        success: true,
        command: 'evaluate',
        body: { result: '"admin"', type: 'string' },
      },
    }),
  ].join('\n');

  const parsed = parseDapTranscript(transcript, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'dap/session.jsonl',
    targetRoot: '/repo',
  });

  assert.equal(parsed.messages.length, 6);
  assert.equal(parsed.messages[1].direction, 'in');
  assert.equal(parsed.messages[4].direction, 'out');
  assert.equal(parsed.messages[5].direction, 'in');
  assert.equal(parsed.stops.length, 1);
  assert.equal(parsed.stops[0].reason, 'breakpoint');
  assert.equal(parsed.stackFrames[0].path, 'src/auth.ts');
  assert.equal(parsed.variables[0].name, 'expired');
  assert.equal(parsed.evaluations[0].expression, 'user.role');
  assert.equal(parsed.evaluations[0].result, '"admin"');

  // initialize/evaluate request는 기본 제외, stopped(2) + stackTrace(3) + variables(4) + evaluate resp(6) 4건 관찰
  assert.equal(parsed.observations.length, 4);
  assert.deepEqual(parsed.observations.map(o => o.at.lines), [
    [2, 2],
    [3, 3],
    [4, 4],
    [6, 6],
  ]);
  assert.ok(parsed.observations[3].limits.some(l => l.includes('#5') && l.includes('seq=6')));
  assertAllRecordsStrict(parsed.observations);
});

test('Node V8 커버리지 파서는 중첩 블록(count: 0)과 멀티바이트 주석 오프셋을 1-indexed 실행 줄로 정확히 변환한다', () => {
  const source = [
    '// 한글 주석',
    'export function classify(x) {',
    '  if (x > 0) {',
    '    return "positive";',
    '  } else {',
    '    return "non-positive";',
    '  }',
    '}',
    'export function unused() {',
    '  return 99;',
    '}',
    'classify(5);',
  ].join('\n');

  const elseStart = source.indexOf('else {') + 'else {'.length;
  const elseEnd = source.indexOf('\n  }', elseStart) + '\n  }'.length;
  const unusedStart = source.indexOf('export function unused');
  const unusedEnd = source.indexOf('\nclassify(5);');

  const v8Payload = {
    result: [
      {
        scriptId: '1',
        url: 'node:internal/bootstrap/realm',
        functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: 100, count: 1 }], isBlockCoverage: true }],
      },
      {
        scriptId: '2',
        url: 'file:///repo/node_modules/pkg/index.js',
        functions: [{ functionName: '', ranges: [{ startOffset: 0, endOffset: 20, count: 1 }], isBlockCoverage: true }],
      },
      {
        scriptId: '3',
        url: 'file:///repo/src/classify.mjs',
        functions: [
          {
            functionName: '',
            ranges: [{ startOffset: 0, endOffset: source.length, count: 1 }],
            isBlockCoverage: true,
          },
          {
            functionName: 'classify',
            ranges: [
              { startOffset: source.indexOf('export function classify'), endOffset: unusedStart, count: 1 },
              { startOffset: elseStart, endOffset: elseEnd, count: 0 },
            ],
            isBlockCoverage: true,
          },
          {
            functionName: 'unused',
            ranges: [{ startOffset: unusedStart, endOffset: unusedEnd, count: 0 }],
            isBlockCoverage: true,
          },
        ],
      },
    ],
  };

  const resolved = resolveV8ExecutedLines(source, v8Payload.result[2].functions);
  // 실행 줄: 1, 2, 3, 4, 5(`} else {`), 8(`}`), 12(`classify(5);`)
  // 미실행 줄: 6(`return "non-positive";`), 7(`  }`), 9, 10, 11(`unused`)
  assert.ok(resolved.executedLines.includes(2));
  assert.ok(resolved.executedLines.includes(4));
  assert.ok(resolved.executedLines.includes(12));
  assert.ok(!resolved.executedLines.includes(6));
  assert.ok(!resolved.executedLines.includes(10));
  assert.ok(resolved.unexecutedLines.includes(6));
  assert.ok(resolved.unexecutedLines.includes(10));

  const parsed = parseV8Coverage(v8Payload, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'v8-coverage/cov-1.json',
    targetRoot: '/repo',
    sourceTexts: { 'src/classify.mjs': source },
  });
  assert.equal(parsed.observations.length, 1);
  assert.equal(parsed.observations[0].at.coveredPath, 'src/classify.mjs');
  assert.deepEqual(parsed.observations[0].at.coveredLines, resolved.executedLines);
  assert.equal(parsed.skippedUrls.length, 1);
  assertAllRecordsStrict(parsed.observations);

  // 실제 Node 프로세스의 NODE_V8_COVERAGE 출력으로 끝단 검증
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'unfold-lens-v8-live-'));
  try {
    const srcRel = 'src/live.mjs';
    const srcFull = path.join(tmpDir, 'src', 'live.mjs');
    const covDir = path.join(tmpDir, 'cov');
    mkdirSync(path.dirname(srcFull), { recursive: true });
    const liveSrc = [
      '// 한글 주석 테스트',
      'export function branch(flag) {',
      '  if (flag) {',
      '    return 10;',
      '  } else {',
      '    return 20;',
      '  }',
      '}',
      'branch(true);',
      '',
    ].join('\n');
    writeFileSync(srcFull, liveSrc, 'utf8');
    const run = spawnSync(process.execPath, [srcFull], {
      env: { ...process.env, NODE_V8_COVERAGE: covDir },
      encoding: 'utf8',
    });
    assert.equal(run.status, 0);
    const covFile = readdirSync(covDir).find(f => f.endsWith('.json'));
    assert.ok(covFile);
    const liveParsed = parseV8Coverage(readFileSync(path.join(covDir, covFile), 'utf8'), {
      commit: COMMIT,
      runId: RUN_ID,
      file: `v8-coverage/${covFile}`,
      targetRoot: tmpDir,
      sourceTexts: { [srcRel]: liveSrc },
    });
    assert.equal(liveParsed.observations.length, 1);
    assert.equal(liveParsed.observations[0].at.coveredPath, srcRel);
    assert.ok(liveParsed.observations[0].at.coveredLines.includes(4));
    assert.ok(!liveParsed.observations[0].at.coveredLines.includes(6));
    assertAllRecordsStrict(liveParsed.observations);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. 1차 우선 5개 언어 어댑터 (Rust, Lean, JS/TS, Python)
// ---------------------------------------------------------------------------

test('Rust 어댑터는 Cargo.toml/toolchain 감지, suggested behaviors, CARGO_TARGET_DIR+--locked 명령, cargo test 파싱, #[cfg(target_os)] 한계를 지원한다', async () => {
  const repo = createTempGitRepo({
    'Cargo.toml': [
      '[workspace]',
      'members = ["crates/core", "crates/cli"]',
      '',
      '[package]',
      'name = "demo-rust"',
      'version = "0.1.0"',
      '',
      '[[bin]]',
      'name = "demo-cli"',
      'path = "src/main.rs"',
    ].join('\n'),
    'Cargo.lock': '# lockfile\nversion = 3\n',
    'rust-toolchain.toml': '[toolchain]\nchannel = "1.85.0"\n',
    'src/main.rs': [
      '#[cfg(target_os = "linux")]',
      'pub fn platform_tag() -> &\'static str { "linux" }',
      '',
      'fn main() {',
      '    println!("ok");',
      '}',
    ].join('\n'),
    'tests/smoke.rs': [
      '#[test]',
      'fn computes_sum() {',
      '    assert_eq!(1 + 1, 2);',
      '}',
    ].join('\n'),
  });

  try {
    const store = new LensStore(repo.dir);
    await store.init();
    const ctx = createStoreAdapterContext(store, repo.commit, { platform: 'darwin-arm64' });

    const staticAdapter = createRustStaticAdapter();
    const det = await staticAdapter.detect(ctx);
    assert.equal(det.detected, true);
    assert.equal(det.language, 'rust');
    assert.equal(det.confidence, 'high');
    assert.ok(det.notes?.some(n => n.includes('cfg(target_os)')));

    const staticRes = await staticAdapter.collect({
      context: ctx,
      behaviorIds: ['rust/unimplemented-feature'],
    });
    assert.equal(staticRes.stage, 'text-search');
    assert.ok(staticRes.suggestedBehaviors.length >= 4);
    for (const b of staticRes.suggestedBehaviors) {
      validateBehavior(b);
      assert.ok(isValidBehaviorId(b.id));
      assert.ok(b.origin?.recordId);
    }
    assert.ok(staticRes.limits.some(l => l.includes('cfg(target_os)')));
    assert.equal(staticRes.implementationSearches[0].state, 'complete');
    assertAllRecordsStrict(staticRes.records);

    // 명령 명세 검증 (CARGO_TARGET_DIR + --locked + RUSTUP_TOOLCHAIN 미덮어쓰기)
    const specs = buildRustCommandSpecs({
      commit: repo.commit,
      platform: 'darwin-arm64',
      packageName: 'demo-rust',
      testFilter: 'computes_sum',
    });
    assert.equal(
      specs.build.env.CARGO_TARGET_DIR,
      `.unfold-lens/build/${repo.commit}/darwin-arm64/default`,
    );
    assert.equal(specs.build.env.RUSTUP_TOOLCHAIN, undefined);
    assert.ok(specs.build.command.includes('--locked'));
    assert.ok(specs.test.command.includes('--locked'));
    assert.ok(specs.llvmCov.command.includes('--lcov'));

    // cargo test stdout 파싱 (ok / FAILED / ignored -> not-run)
    const cargoStdout = [
      'running 4 tests',
      'test math::adds_positive ... ok',
      'test math::handles_overflow - should panic ... ok',
      'test math::divides_by_zero ... FAILED',
      'test math::slow_bench ... ignored, expensive',
      '',
      'test result: FAILED. 2 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out',
    ].join('\n');

    const parsed = parseCargoTestOutput(cargoStdout, {
      commit: repo.commit,
      runId: RUN_ID,
      file: 'process/stdout',
      platform: 'darwin-arm64',
      hasCfgTargetOs: true,
    });
    assert.equal(parsed.tests.length, 4);
    assert.deepEqual(
      parsed.verdicts.map(v => v.outcome),
      ['pass', 'pass', 'fail', 'not-run'],
    );
    assert.equal(parsed.tests[1].shouldPanic, true);
    assert.equal(parsed.summary?.failed, 1);
    assert.ok(parsed.limits.some(l => l.includes('cfg(target_os)')));
    assertAllRecordsStrict([...parsed.observations, ...parsed.verdicts]);

    // DynamicAdapter + 실패 테스트(TargetRuntimeFailure) 정상 레코드화 검증
    const { runner, capturedRequests } = createMockRunner({
      stdout: cargoStdout,
      exitCode: 101,
    });
    const dynAdapter = createRustDynamicAdapter();
    const dynRes = await dynAdapter.collect({
      context: createStoreAdapterContext(store, repo.commit, { platform: 'darwin-arm64', runner }),
      scenario: {
        schemaVersion: 'unfold-lens/scenario/1',
        id: 'cargo-unit',
        label: 'Cargo 단위 테스트',
        command: specs.test.command,
      },
    });
    assert.equal(dynRes.stage, 'process-boundary');
    assert.ok(dynRes.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    assert.equal(capturedRequests[0].env?.CARGO_TARGET_DIR, specs.test.env.CARGO_TARGET_DIR);
    const rustRuns = dynRes.records.filter(r => r.kind === 'run');
    const rustObs = dynRes.records.filter(r => r.kind === 'observation');
    const rustVerdicts = dynRes.records.filter(r => r.kind === 'verdict');
    assert.equal(rustRuns.length, 1);
    assert.equal(rustVerdicts.length, 4);
    // 동적 대체 한계(PROCESS_BOUNDARY_ONLY_LIMIT)가 영속 run/observation 레코드에 보존되고 ID 참조가 일치한다.
    assert.ok(rustRuns[0].limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    for (const obs of rustObs) {
      assert.equal(obs.from, rustRuns[0].id);
      assert.ok(obs.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    }
    const rustObsIds = new Set(rustObs.map(o => o.id));
    for (const v of rustVerdicts) {
      assert.equal(v.from, rustRuns[0].id);
      assert.ok(v.evidenceIds.every(id => rustObsIds.has(id)));
    }
    assertAllRecordsStrict(dynRes.records);

    // 경로 탈출 scenario.id는 runner.execute 호출 전에 SchemaError로 즉시 차단한다.
    const { runner: escapeRunner, capturedRequests: escapeReqs } = createMockRunner({ stdout: '' });
    await assert.rejects(
      () =>
        dynAdapter.collect({
          context: createStoreAdapterContext(store, repo.commit, {
            platform: 'darwin-arm64',
            runner: escapeRunner,
          }),
          scenario: {
            schemaVersion: 'unfold-lens/scenario/1',
            id: '../../../escaped',
            label: '경로 탈출 시도',
            command: specs.test.command,
          },
        }),
      err => err instanceof SchemaError,
    );
    assert.equal(escapeReqs.length, 0);
  } finally {
    repo.cleanup();
  }
});

test('Lean 어댑터는 #print axioms(sorryAx -> complete:false, implemented_by/extern 분리 경고)와 #eval을 수집한다 (UL-COL-004, UL-DATA-014)', async () => {
  const leanSource = [
    'theorem pure_add_comm (a b : Nat) : a + b = b + a := by',
    '  exact Nat.add_comm a b',
    '',
    '@[implemented_by fastAddImpl]',
    'def fastAdd (a b : Nat) : Nat := a + b',
    '',
    'theorem fastAdd_comm (a b : Nat) : fastAdd a b = fastAdd b a := by',
    '  simp [fastAdd, Nat.add_comm]',
    '',
    '@[extern "c_fast_hash"]',
    'def fastHash (x : Nat) : Nat := x + 1',
    '',
    'theorem fastHash_pos (x : Nat) : fastHash x > 0 := by',
    '  simp [fastHash]',
    '',
    'theorem unfinished_prop (n : Nat) : n = n + 0 := by',
    '  sorry',
  ].join('\n');

  const axiomsStdout = [
    "'pure_add_comm' does not depend on any axioms",
    "'fastAdd_comm' depends on axioms: [propext, Quot.sound]",
    "'fastHash_pos' depends on axioms: [propext]",
    "'unfinished_prop' depends on axioms: [propext, sorryAx]",
  ].join('\n');

  const parsedAxioms = parseLeanPrintAxioms(axiomsStdout, {
    commit: COMMIT,
    runId: RUN_ID,
    sourceTexts: { 'Demo/Basic.lean': leanSource },
  });

  assert.equal(parsedAxioms.proofs.length, 4);
  const [pureProof, implByProof, externProof, sorryProof] = parsedAxioms.proofs;

  // 1. 순수 정리: complete: true, implemented_by 오탐 없음
  assert.equal(pureProof.at.theorem, 'pure_add_comm');
  assert.deepEqual(pureProof.at.axioms, []);
  assert.equal(pureProof.at.complete, true);
  assert.equal(pureProof.at.usesImplementedByOrExtern, undefined);

  // 2. implemented_by / extern 참조 정리: usesImplementedByOrExtern: true + "증명됨" vs "그렇게 실행됨" 경고
  assert.equal(implByProof.at.theorem, 'fastAdd_comm');
  assert.equal(implByProof.at.complete, true);
  assert.equal(implByProof.at.usesImplementedByOrExtern, true);
  assert.ok(implByProof.limits.includes(IMPLEMENTED_BY_OR_EXTERN_LIMIT));
  assert.ok(implByProof.limits.some(l => l.includes('증명됨') && l.includes('그렇게 실행됨')));

  assert.equal(externProof.at.theorem, 'fastHash_pos');
  assert.equal(externProof.at.complete, true);
  assert.equal(externProof.at.usesImplementedByOrExtern, true);
  assert.ok(externProof.limits.includes(IMPLEMENTED_BY_OR_EXTERN_LIMIT));

  // 3. sorryAx 포함 정리: complete: false 강제
  assert.equal(sorryProof.at.theorem, 'unfinished_prop');
  assert.equal(sorryProof.at.complete, false);
  assert.ok(sorryProof.at.axioms.includes('sorryAx'));
  assert.ok(sorryProof.limits.some(l => l.includes('sorryAx')));
  assertAllRecordsStrict(parsedAxioms.proofs);

  // #eval 마커 블록 + 드라이버 스크립트 검증
  const driver = buildLeanDriverScript({
    modules: ['Demo.Basic'],
    theorems: ['pure_add_comm', 'fastAdd_comm'],
    evalExpressions: [{ label: 'sum', expr: 'fastAdd 2 3' }],
  });
  assert.ok(driver.includes('import Demo.Basic'));
  assert.ok(driver.includes('#print axioms fastAdd_comm'));

  const evalStdout = [
    "'pure_add_comm' does not depend on any axioms",
    'UNFOLD_LENS_EVAL:sum:begin',
    '5',
    'UNFOLD_LENS_EVAL:sum:end',
  ].join('\n');
  const parsedEval = parseLeanEvalOutput(evalStdout, {
    commit: COMMIT,
    runId: RUN_ID,
    file: 'process/stdout',
  });
  assert.equal(parsedEval.entries.length, 1);
  assert.equal(parsedEval.entries[0].label, 'sum');
  assert.equal(parsedEval.entries[0].output, '5');
  assert.deepEqual(parsedEval.observations[0].at.lines, [3, 3]);
  assertAllRecordsStrict(parsedEval.observations);

  // 실제 임시 git 저장소에서 LeanStaticAdapter + LeanProofAdapter 검증
  const repo = createTempGitRepo({
    'lakefile.toml': 'name = "demo"\ndefaultTargets = ["Demo"]\n',
    'lean-toolchain': 'leanprover/lean4:v4.14.0\n',
    'Demo/Basic.lean': leanSource,
  });
  try {
    const store = new LensStore(repo.dir);
    await store.init();
    const { runner } = createMockRunner({
      stdout: `${axiomsStdout}\nUNFOLD_LENS_EVAL:sum:begin\n5\nUNFOLD_LENS_EVAL:sum:end\n`,
    });
    const ctx = createStoreAdapterContext(store, repo.commit, { runner });

    const staticAdapter = createLeanStaticAdapter();
    const det = await staticAdapter.detect(ctx);
    assert.equal(det.detected, true);
    assert.equal(det.language, 'lean');
    const staticRes = await staticAdapter.collect({ context: ctx });
    assert.equal(staticRes.stage, 'text-search');
    assert.ok(staticRes.suggestedBehaviors.length >= 3);
    assertAllRecordsStrict(staticRes.records);

    const proofAdapter = createLeanProofAdapter();
    const proofRes = await proofAdapter.collect({
      context: ctx,
      modules: ['Demo.Basic'],
      theorems: ['pure_add_comm', 'fastAdd_comm', 'fastHash_pos', 'unfinished_prop'],
    });
    assert.equal(proofRes.records.filter(r => r.kind === 'run').length, 1);
    assert.equal(proofRes.records.filter(r => r.kind === 'proof').length, 4);
    assert.equal(proofRes.records.filter(r => r.kind === 'observation').length, 1);
    assertAllRecordsStrict(proofRes.records);
  } finally {
    repo.cleanup();
  }
});

test('JS/TS 어댑터는 package.json/tsconfig 감지, bin/exports/scripts/test 후보, node --test + NODE_V8_COVERAGE, TAP/spec 파싱을 지원한다', async () => {
  const srcCode = [
    'export function double(n) {',
    '  if (n < 0) return 0;',
    '  return n * 2;',
    '}',
  ].join('\n');

  const repo = createTempGitRepo({
    'package.json': JSON.stringify(
      {
        name: 'demo-ts',
        version: '1.0.0',
        type: 'module',
        bin: { 'demo-ts': './dist/cli.js' },
        exports: { '.': './dist/index.js', './math': { default: './dist/math.js' } },
        scripts: { build: 'tsc -b', test: 'node --test' },
      },
      null,
      2,
    ),
    'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
    'src/math.mjs': srcCode,
    'tests/math.test.mjs': [
      "import { test } from 'node:test';",
      "test('doubles positive numbers', () => {});",
      "test.skip('negative clamp', () => {});",
    ].join('\n'),
  });

  try {
    const store = new LensStore(repo.dir);
    await store.init();
    const ctx = createStoreAdapterContext(store, repo.commit, { platform: 'darwin-arm64' });

    const staticAdapter = createJsTsStaticAdapter();
    const det = await staticAdapter.detect(ctx);
    assert.equal(det.detected, true);
    assert.equal(det.language, 'typescript');
    const staticRes = await staticAdapter.collect({ context: ctx });
    assert.ok(staticRes.suggestedBehaviors.some(b => b.id === 'bin/demo-ts'));
    assert.ok(staticRes.suggestedBehaviors.some(b => b.id === 'export/math'));
    assert.ok(staticRes.suggestedBehaviors.some(b => b.id === 'script/test'));
    assert.ok(staticRes.suggestedBehaviors.some(b => b.origin?.kind === 'test'));
    assertAllRecordsStrict(staticRes.records);

    // 명령 명세 검증
    const specs = buildJsTsCommandSpecs({
      commit: repo.commit,
      scenarioId: 'unit-math',
      runStamp: '20261220T060000Z',
    });
    assert.ok(specs.testWithCoverage.command.includes('--test'));
    assert.equal(
      specs.testWithCoverage.env.NODE_V8_COVERAGE,
      `.unfold-lens/runs/${repo.commit}/unit-math/20261220T060000Z/v8-coverage`,
    );

    // TAP 출력 파싱
    const tapStdout = [
      'TAP version 13',
      'ok 1 - doubles positive numbers',
      'not ok 2 - rejects NaN',
      '  ---',
      '  error: AssertionError',
      '  ...',
      'ok 3 - negative clamp # SKIP not enabled',
      'ok 4 - future feature # TODO planned',
      '1..4',
    ].join('\n');
    const parsedTap = parseNodeTestOutput(tapStdout, {
      commit: repo.commit,
      runId: RUN_ID,
      file: 'process/stdout',
      platform: 'darwin-arm64',
    });
    assert.deepEqual(
      parsedTap.verdicts.map(v => v.outcome),
      ['pass', 'fail', 'not-run', 'not-run'],
    );
    assertAllRecordsStrict([...parsedTap.observations, ...parsedTap.verdicts]);

    // Node spec 리포터 파싱
    const specStdout = [
      '✔ doubles positive numbers (0.812ms)',
      '✖ rejects NaN (1.004ms)',
      '﹣ negative clamp (0.100ms) # SKIP',
    ].join('\n');
    const parsedSpec = parseNodeTestOutput(specStdout, {
      commit: repo.commit,
      runId: RUN_ID,
      file: 'process/stdout',
    });
    assert.deepEqual(
      parsedSpec.verdicts.map(v => v.outcome),
      ['pass', 'fail', 'not-run'],
    );
    assertAllRecordsStrict([...parsedSpec.observations, ...parsedSpec.verdicts]);

    // DynamicAdapter + NODE_V8_COVERAGE 산출물 수집
    const { runner, capturedRequests } = createMockRunner({
      stdout: tapStdout,
      exitCode: 1,
      writeExtraFiles(outputDir) {
        const covDir = path.join(outputDir, 'v8-coverage');
        mkdirSync(covDir, { recursive: true });
        writeFileSync(
          path.join(covDir, 'coverage-1.json'),
          JSON.stringify({
            result: [
              {
                scriptId: '1',
                url: `file://${path.join(repo.dir, 'src/math.mjs')}`,
                functions: [
                  {
                    functionName: '',
                    ranges: [{ startOffset: 0, endOffset: srcCode.length, count: 1 }],
                    isBlockCoverage: true,
                  },
                ],
              },
            ],
          }),
          'utf8',
        );
      },
    });
    const dynAdapter = createJsTsDynamicAdapter();
    const dynRes = await dynAdapter.collect({
      context: createStoreAdapterContext(store, repo.commit, { platform: 'darwin-arm64', runner }),
      scenario: {
        schemaVersion: 'unfold-lens/scenario/1',
        id: 'unit-math',
        label: 'Math 테스트',
        command: ['node', '--test', '--test-reporter=tap'],
      },
    });
    assert.equal(dynRes.stage, 'runtime-trace');
    assert.ok(capturedRequests[0].env?.NODE_V8_COVERAGE);
    assert.ok(dynRes.records.some(r => r.kind === 'observation' && r.at.coveredPath === 'src/math.mjs'));
    assert.equal(dynRes.records.filter(r => r.kind === 'verdict').length, 4);
    assertAllRecordsStrict(dynRes.records);

    // V8 커버리지 산출물이 없으면 1회만 실행하고 process-boundary로 강등해 내부 호출 미검증 한계를
    // 영속 run/observation 레코드에 남기며 커밋 JS/TS 파일을 불필요하게 선행 읽기하지 않는다.
    const { runner: noCovRunner, capturedRequests: noCovReqs } = createMockRunner({
      stdout: tapStdout,
      exitCode: 0,
    });
    let readCommitFileCalls = 0;
    const baseCtx = createStoreAdapterContext(store, repo.commit, {
      platform: 'darwin-arm64',
      runner: noCovRunner,
    });
    const trackedCtx = {
      ...baseCtx,
      readCommitFile: async posixPath => {
        readCommitFileCalls += 1;
        return baseCtx.readCommitFile(posixPath);
      },
    };
    const degradedDyn = await dynAdapter.collect({
      context: trackedCtx,
      scenario: {
        schemaVersion: 'unfold-lens/scenario/1',
        id: 'unit-no-cov',
        label: '커버리지 없는 실행',
        command: ['node', '--test', '--test-reporter=tap'],
      },
    });
    assert.equal(noCovReqs.length, 1);
    assert.equal(readCommitFileCalls, 0);
    assert.equal(degradedDyn.stage, 'process-boundary');
    assert.ok(degradedDyn.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    const degradedRuns = degradedDyn.records.filter(r => r.kind === 'run');
    const degradedObs = degradedDyn.records.filter(r => r.kind === 'observation');
    const degradedVerdicts = degradedDyn.records.filter(r => r.kind === 'verdict');
    assert.ok(degradedRuns[0].limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    assert.ok(degradedObs.every(o => o.from === degradedRuns[0].id && o.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT)));
    const degradedObsIds = new Set(degradedObs.map(o => o.id));
    assert.ok(degradedVerdicts.every(v => v.from === degradedRuns[0].id && v.evidenceIds.every(id => degradedObsIds.has(id))));
    assertAllRecordsStrict(degradedDyn.records);

    // applyDynamicFallbackProvenance 단독 호출 시 run/observation/verdict ID 재매핑 정합성 검증
    const remapped = applyDynamicFallbackProvenance(degradedDyn.records, 'process-boundary', {
      degradations: [{ stage: 'appmap', reason: 'test' }],
    });
    assertAllRecordsStrict(remapped);
  } finally {
    repo.cleanup();
  }
});

test('Python 어댑터는 pyproject.toml/uv.lock/requirements 감지, PYTHONDONTWRITEBYTECODE=1 + pytest cache_dir 격리, pytest/unittest + coverage LCOV 파싱을 지원한다', async () => {
  const repo = createTempGitRepo({
    'pyproject.toml': [
      '[build-system]',
      'requires = ["setuptools>=68"]',
      'build-backend = "setuptools.build_meta"',
      '',
      '[project]',
      'name = "demo-py"',
      '',
      '[project.scripts]',
      'demo-py = "demo_py.cli:main"',
    ].join('\n'),
    'uv.lock': 'version = 1\n',
    'requirements-dev.txt': 'pytest==8.3.0\n',
    'src/demo_py/auth.py': 'def verify(tok):\n    return tok == "ok"\n',
    'tests/test_auth.py': [
      'class TestAuth:',
      '    def test_valid_token(self):',
      '        assert True',
      '',
      'def test_expired_token():',
      '    assert False',
    ].join('\n'),
  });

  try {
    const store = new LensStore(repo.dir);
    await store.init();
    const ctx = createStoreAdapterContext(store, repo.commit, { platform: 'linux-amd64' });

    const staticAdapter = createPythonStaticAdapter();
    const det = await staticAdapter.detect(ctx);
    assert.equal(det.detected, true);
    assert.equal(det.language, 'python');
    assert.ok(det.notes?.some(n => n.includes('setuptools')));

    const staticRes = await staticAdapter.collect({ context: ctx });
    assert.ok(staticRes.suggestedBehaviors.some(b => b.id === 'python/script/demo-py'));
    assert.ok(staticRes.suggestedBehaviors.some(b => b.label.includes('TestAuth::test_valid_token')));
    assert.ok(staticRes.suggestedBehaviors.some(b => b.label.includes('test_expired_token')));
    assertAllRecordsStrict(staticRes.records);

    // 명령 명세: PYTHONDONTWRITEBYTECODE=1 + pytest -o cache_dir=... + COVERAGE_FILE 격리
    const specs = buildPythonCommandSpecs({
      commit: repo.commit,
      platform: 'linux-amd64',
      scenarioId: 'py-auth',
      runStamp: '20261220T060000Z',
    });
    assert.equal(specs.pytest.env.PYTHONDONTWRITEBYTECODE, '1');
    assert.equal(specs.unittest.env.PYTHONDONTWRITEBYTECODE, '1');
    assert.ok(specs.pytest.command.includes('-o'));
    assert.ok(
      specs.pytest.command.some(arg =>
        arg.startsWith(`cache_dir=.unfold-lens/env/${repo.commit}/linux-amd64/pytest-cache`),
      ),
    );
    assert.ok(specs.coverageRunPytest.env.COVERAGE_FILE?.includes('.unfold-lens/runs/'));

    // pytest -v 출력 파싱 (공백 포함 parametrized ID 및 short summary 포함)
    const pytestStdout = [
      'tests/test_auth.py::TestAuth::test_valid_token PASSED [ 25%]',
      'tests/test_auth.py::test_login[valid user] PASSED [ 50%]',
      'tests/test_auth.py::test_expired_token FAILED [ 75%]',
      'tests/test_auth.py::test_network_call SKIPPED (offline) [100%]',
      'PASSED tests/test_auth.py::test_summary_only[admin user]',
    ].join('\n');
    const parsedPytest = parsePythonTestOutput(pytestStdout, {
      commit: repo.commit,
      runId: RUN_ID,
      file: 'process/stdout',
      platform: 'linux-amd64',
    });
    assert.deepEqual(
      parsedPytest.verdicts.map(v => v.outcome),
      ['pass', 'pass', 'fail', 'not-run', 'pass'],
    );
    assert.equal(parsedPytest.tests[1].name, 'tests/test_auth.py::test_login[valid user]');
    assert.equal(parsedPytest.tests[4].name, 'tests/test_auth.py::test_summary_only[admin user]');
    assertAllRecordsStrict([...parsedPytest.observations, ...parsedPytest.verdicts]);

    // unittest -v 출력 파싱
    const unittestStderr = [
      'test_valid_token (tests.test_auth.TestAuth.test_valid_token) ... ok',
      'test_expired_token (tests.test_auth.TestAuth.test_expired_token) ... FAIL',
      "test_skip_case (tests.test_auth.TestAuth.test_skip_case) ... skipped 'requires redis'",
    ].join('\n');
    const parsedUnittest = parsePythonTestOutput(unittestStderr, {
      commit: repo.commit,
      runId: RUN_ID,
      file: 'process/stderr',
    });
    assert.deepEqual(
      parsedUnittest.verdicts.map(v => v.outcome),
      ['pass', 'fail', 'not-run'],
    );
    assertAllRecordsStrict([...parsedUnittest.observations, ...parsedUnittest.verdicts]);

    // DynamicAdapter + coverage.py LCOV 결합 검증
    const { runner, capturedRequests } = createMockRunner({
      stdout: pytestStdout,
      exitCode: 1,
      writeExtraFiles(outputDir) {
        const covDir = path.join(outputDir, 'coverage');
        mkdirSync(covDir, { recursive: true });
        writeFileSync(
          path.join(covDir, 'lcov.info'),
          'TN:py-auth\nSF:src/demo_py/auth.py\nDA:1,1\nDA:2,1\nend_of_record\n',
          'utf8',
        );
      },
    });
    const dynAdapter = createPythonDynamicAdapter();
    const dynRes = await dynAdapter.collect({
      context: createStoreAdapterContext(store, repo.commit, { platform: 'linux-amd64', runner }),
      scenario: {
        schemaVersion: 'unfold-lens/scenario/1',
        id: 'py-auth',
        label: 'Python 인증 테스트',
        command: ['python3', '-m', 'coverage', 'run', '-m', 'pytest', '-v'],
      },
    });
    assert.equal(dynRes.stage, 'runtime-trace');
    assert.equal(capturedRequests[0].env?.PYTHONDONTWRITEBYTECODE, '1');
    assert.ok(
      dynRes.records.some(
        r => r.kind === 'observation' && r.at.coveredPath === 'src/demo_py/auth.py',
      ),
    );
    assert.equal(dynRes.records.filter(r => r.kind === 'verdict').length, 5);
    assertAllRecordsStrict(dynRes.records);

    // Python coverage 미생성 시 process-boundary 강등 + 영속 run/observation limits 기록 검증
    const { runner: pyBoundaryRunner } = createMockRunner({
      stdout: pytestStdout,
      exitCode: 0,
    });
    const pyDegraded = await dynAdapter.collect({
      context: createStoreAdapterContext(store, repo.commit, {
        platform: 'linux-amd64',
        runner: pyBoundaryRunner,
      }),
      scenario: {
        schemaVersion: 'unfold-lens/scenario/1',
        id: 'py-boundary',
        label: 'Python 경계 테스트',
        command: ['python3', '-m', 'pytest', '-v'],
      },
    });
    assert.equal(pyDegraded.stage, 'process-boundary');
    const pyRuns = pyDegraded.records.filter(r => r.kind === 'run');
    const pyObs = pyDegraded.records.filter(r => r.kind === 'observation');
    assert.ok(pyRuns[0].limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT));
    assert.ok(pyObs.every(o => o.from === pyRuns[0].id && o.limits.includes(PROCESS_BOUNDARY_ONLY_LIMIT)));
    assertAllRecordsStrict(pyDegraded.records);
  } finally {
    repo.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 4. 레지스트리, detectLanguages(store, commit), store 기반 text-search 정적 대체
// ---------------------------------------------------------------------------

test('AdapterRegistry, detectLanguages(store, commit), searchCommitText가 다언어 실제 git 저장소에서 동작하고 레코드를 Store에 저장할 수 있다', async () => {
  const registry = createDefaultAdapterRegistry();
  assert.equal(registry.list().length, 8);
  assert.equal(registry.getStaticAdapters('rust').length, 1);
  assert.equal(registry.getDynamicAdapters('rust').length, 1);
  assert.equal(registry.getProofAdapters('lean').length, 1);
  assert.equal(registry.getStaticAdapters('typescript').length, 1);
  assert.equal(registry.getStaticAdapters('javascript').length, 1);
  assert.equal(registry.getDynamicAdapters('python').length, 1);
  assert.throws(
    () => registry.register(createRustStaticAdapter()),
    err => err instanceof SchemaError,
  );
  // replace: true 허용 및 커스텀 어댑터 등록
  const customReg = new AdapterRegistry().registerAll(registry.list());
  customReg.register(createRustStaticAdapter(), { replace: true });

  const repo = createTempGitRepo({
    'Cargo.toml': '[package]\nname = "polyglot"\nversion = "0.1.0"\n',
    'src/lib.rs': 'pub fn authenticate_token(tok: &str) -> bool { !tok.is_empty() }\n',
    'lakefile.toml': 'name = "Polyglot"\n',
    'Proof.lean': 'theorem auth_sound : True := trivial\n',
    'package.json': '{"name":"polyglot-web","type":"module"}\n',
    'tsconfig.json': '{"compilerOptions":{"strict":true}}\n',
    'web/app.ts': 'export const authenticate_token = (t: string) => t.length > 0;\n',
    'web/legacy.js': 'export function helper() { return 1; }\n',
    'pyproject.toml': '[project]\nname = "polyglot-py"\n',
    'py/auth.py': 'def authenticate_token(tok):\n    return bool(tok)\n',
    'assets/logo.bin': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
  });

  try {
    const store = new LensStore(repo.dir);
    await store.init();

    // 1. detectLanguages: 1차 5개 언어 모두 우선순위 순으로 감지, 대상 작업 트리 무수정
    const detected = await detectLanguages(store, repo.commit);
    assert.deepEqual(
      detected.map(d => d.language),
      ['rust', 'lean', 'javascript', 'typescript', 'python'],
    );

    // 2. searchCommitText: 전체 범위 완료(complete) + 바이너리 안전 건너뛰기
    const fullSearch = await searchCommitText(store, repo.commit, {
      query: 'authenticate_token',
      behaviorId: 'auth/verify-token',
    });
    assert.equal(fullSearch.stage, 'text-search');
    assert.equal(fullSearch.matches.length, 3);
    assert.deepEqual(
      fullSearch.matches.map(m => m.path).sort(),
      ['py/auth.py', 'src/lib.rs', 'web/app.ts'],
    );
    assert.deepEqual(fullSearch.skippedBinaryFiles, ['assets/logo.bin']);
    assert.equal(fullSearch.truncated, false);
    assert.equal(fullSearch.implementationSearch?.state, 'complete');
    assert.equal(
      fullSearch.implementationSearch?.planned.length,
      fullSearch.implementationSearch?.inspected.length,
    );
    assertAllRecordsStrict(fullSearch.records);

    // 3. searchCommitText: maxFiles 절단 시 partial 상태 강제(거짓 complete 방지)
    const partialSearch = await searchCommitText(store, repo.commit, {
      query: 'nonexistent_symbol_xyz',
      behaviorId: 'auth/missing-feature',
      maxFiles: 2,
    });
    assert.equal(partialSearch.truncated, true);
    assert.equal(partialSearch.implementationSearch?.state, 'partial');
    assert.equal(partialSearch.implementationSearch?.inspected.length, 2);

    // 4. 생성된 레코드들이 실제 LensStore.putRecord() + loadCommitRecords() + readArtifactSlice()와 완벽 호환된다.
    for (const rec of fullSearch.records) {
      await store.putRecord(rec);
    }
    const runDirRel = `runs/${repo.commit}/smoke/20261220T060000Z`;
    const runDirHost = path.join(repo.dir, '.unfold-lens', ...runDirRel.split('/'));
    mkdirSync(path.join(runDirHost, 'appmap'), { recursive: true });
    mkdirSync(path.join(runDirHost, 'lcov'), { recursive: true });
    const appmapBody = JSON.stringify({
      version: '1.9',
      events: [
        { id: 1, event: 'call', defined_class: 'Auth', method_id: 'check' },
        { id: 2, event: 'return', parent_id: 1, return_value: { value: 'true' } },
      ],
    });
    writeFileSync(path.join(runDirHost, 'appmap', 'trace.json'), appmapBody, 'utf8');
    writeFileSync(
      path.join(runDirHost, 'lcov', 'cov.info'),
      'TN:smoke\nSF:src/lib.rs\nDA:1,2\nend_of_record\n',
      'utf8',
    );
    const runRecordFields = {
      kind: 'run',
      commit: repo.commit,
      at: {
        tool: 'node',
        version: 'v24.0.0',
        command: ['node', '--test'],
        exitCode: 0,
        startedAt: '2026-12-20T06:00:00.000Z',
        directory: runDirRel,
        scenario: 'smoke',
        env: {},
        environment: { os: 'darwin', arch: 'arm64', runner: 'local', emulated: false },
      },
      limits: [],
    };
    const runRecord = { id: recordId(runRecordFields), ...runRecordFields };
    await store.putRecord(runRecord);

    const parsedAppMapForStore = parseAppMap(appmapBody, {
      commit: repo.commit,
      runId: runRecord.id,
      file: 'appmap/trace.json',
    });
    const parsedLcovForStore = parseLcov('TN:smoke\nSF:src/lib.rs\nDA:1,2\nend_of_record\n', {
      commit: repo.commit,
      runId: runRecord.id,
      file: 'lcov/cov.info',
    });
    await store.putRecord(parsedAppMapForStore.observations[0]);
    await store.putRecord(parsedLcovForStore.observations[0]);

    const appmapSlice = await store.readArtifactSlice(
      repo.commit,
      parsedAppMapForStore.observations[0].id,
    );
    assert.equal(appmapSlice.encoding, 'utf8');
    assert.equal(Array.isArray(appmapSlice.value), true);
    assert.equal(appmapSlice.value.length, 2);

    const lcovSlice = await store.readArtifactSlice(
      repo.commit,
      parsedLcovForStore.observations[0].id,
    );
    assert.equal(lcovSlice.encoding, 'utf8');
    assert.ok(lcovSlice.text.includes('SF:src/lib.rs'));

    const loaded = await store.loadCommitRecords(repo.commit);
    assert.equal(loaded.records.length, fullSearch.records.length + 3);

    // 5. 작업 트리 무결성 확인 (`.unfold-lens/` 제외 변경 0건)
    const cleanliness = await store.checkCleanliness();
    assert.equal(cleanliness.clean, true);
  } finally {
    repo.cleanup();
  }
});
