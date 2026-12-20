import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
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
  EXIT_CODES,
  SCHEMA_VERSIONS,
  recordId,
  reviewBehaviors,
  verifyRecordId,
} from '@unfold-lens/core';
import { getHostPlatform, openLensStore } from '@unfold-lens/store';
import {
  VIEW_MODEL_SCHEMA_VERSION,
  behaviorAnchorId,
  evidenceAnchorId,
  specAnchorId,
  startExplorerServer,
} from '@unfold-lens/explorer';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLI_BIN = join(REPO_ROOT, 'packages', 'cli', 'dist', 'bin.js');

const SPEC_FILES = [
  { path: 'doc/spec/01-system-architecture.md', expectedCount: 16 },
  { path: 'doc/spec/02-features-and-cli.md', expectedCount: 19 },
  { path: 'doc/spec/03-data-and-schema.md', expectedCount: 19 },
  { path: 'doc/spec/04-collectors-and-runners.md', expectedCount: 19 },
  { path: 'doc/spec/05-explanation-and-explorer.md', expectedCount: 14 },
  { path: 'doc/spec/06-incremental-and-safety.md', expectedCount: 15 },
];

const EXPECTED_PREFIX_COUNTS = {
  'UL-ARCH': 16,
  'UL-FEAT': 10,
  'UL-CLI': 9,
  'UL-DATA': 19,
  'UL-RUN': 7,
  'UL-TOOL': 5,
  'UL-COL': 7,
  'UL-EXP': 7,
  'UL-UI': 7,
  'UL-INC': 5,
  'UL-SAFE': 5,
  'UL-ACC': 5,
};

const EXPECTED_TOTAL_SPECS = 102;
const STATIC_CODE_READ_LIMIT =
  '정적 소스 읽기(source-read)로 확인한 TypeScript 심볼 위치이며 동적 호출 경로는 계측하지 않았다.';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function getGitStatusLines(repoDir) {
  const raw = runGit(repoDir, 'status', '--porcelain', '--ignored');
  return raw
    .split(/\r?\n/)
    .map(line => line.trimEnd())
    .filter(line => line.length > 0);
}

function assertOnlyUnfoldLensIgnored(repoDir, contextLabel) {
  const lines = getGitStatusLines(repoDir);
  assert.deepEqual(
    lines,
    ['!! .unfold-lens/'],
    `${contextLabel}: git status --porcelain --ignored must contain ONLY "!! .unfold-lens/", got ${JSON.stringify(lines)}`,
  );
}

/**
 * 현재 저장소의 `HEAD`를 `git bundle` → `git clone`으로 임시 디렉터리에 깨끗하게 복제한다.
 * - 원본 작업 저장소(`REPO_ROOT`)는 절대 수정하지 않는다.
 * - 일반 브랜치, worktree, detached HEAD, GitHub Actions shallow checkout 모두에서
 *   동일한 40자 `HEAD` 커밋 해시를 보존한다.
 */
function cloneHeadToTemp(parentDir) {
  const headCommit = runGit(REPO_ROOT, 'rev-parse', 'HEAD').trim();
  const bundlePath = join(parentDir, 'head.bundle');
  const cloneDir = join(parentDir, 'repo');

  runGit(REPO_ROOT, 'bundle', 'create', bundlePath, 'HEAD');
  try {
    execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'clone', '--quiet', bundlePath, cloneDir],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } finally {
    rmSync(bundlePath, { force: true });
  }

  const clonedCommit = runGit(cloneDir, 'rev-parse', 'HEAD').trim();
  assert.equal(clonedCommit, headCommit, 'Temp clone HEAD must match repository HEAD');
  assert.deepEqual(
    getGitStatusLines(cloneDir),
    [],
    'Fresh temp clone must start with an empty git status',
  );
  return { cloneDir, headCommit };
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
        maxBuffer: 32 * 1024 * 1024,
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

function parseSingleJsonOutput(res, label) {
  assert.equal(
    res.exitCode,
    EXIT_CODES.OK,
    `${label} failed (exit=${res.exitCode}): stderr=${res.stderr}`,
  );
  const trimmed = res.stdout.trim();
  assert.ok(trimmed.length > 0, `${label} must emit non-empty JSON on stdout`);
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    assert.fail(`${label} stdout is not a single valid JSON document: ${String(err)}\n${trimmed.slice(0, 400)}`);
  }
  return parsed;
}

/**
 * `git show <commit>:<path>` 원문에서 `UL-*-NNN` 명세 조항 행을 1-indexed 줄 번호와 함께 파싱한다.
 */
async function parseAllSpecDefinitionsFromCommit(store, commit) {
  const rowPattern =
    /^\|\s*`?(UL-[A-Z]+-\d{3,})`?\s*\|\s*(\d+)\s*\|\s*`?(MUST|SHOULD|MAY)`?\s*\|\s*([^|]+)\|/;
  const specs = [];
  const countsByFile = {};

  for (const { path: specPath } of SPEC_FILES) {
    const fileContent = await store.readCommitFile(commit, specPath);
    assert.equal(fileContent.encoding, 'utf8', `${specPath} must decode as UTF-8`);
    const lines = fileContent.text
      .split('\n')
      .map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
    if (fileContent.text.endsWith('\n')) {
      lines.pop();
    }

    let fileCount = 0;
    let currentSection;
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      const headingMatch = /^#{1,6}\s+(.+)$/.exec(trimmed);
      if (headingMatch) {
        currentSection = headingMatch[1].trim();
        continue;
      }
      const match = rowPattern.exec(trimmed);
      if (!match) continue;
      const lineNo = i + 1;
      const specId = match[1];
      const specRevision = Number.parseInt(match[2], 10);
      assert.ok(lineNo >= 1 && lineNo <= lines.length, `${specId} line ${lineNo} out of bounds`);
      assert.ok(lines[lineNo - 1].includes(specId), `${specPath}:${lineNo} must contain ${specId}`);
      assert.ok(
        Number.isSafeInteger(specRevision) && specRevision >= 1,
        `${specId} must have positive integer specRevision`,
      );
      specs.push({
        path: specPath,
        lines: [lineNo, lineNo],
        specId,
        specRevision,
        normLevel: match[3],
        status: match[4].trim(),
        section: currentSection,
      });
      fileCount += 1;
    }
    countsByFile[specPath] = fileCount;
  }

  return { specs, countsByFile };
}

/**
 * 커밋 원문에서 지정 TypeScript 심볼 선언의 정확한 1-indexed 줄 범위를 찾아 `code` 레코드를 생성·저장한다.
 */
async function createAndStoreCodeRecord(store, commit, posixPath, symbolNeedle, symbolName) {
  const content = await store.readCommitFile(commit, posixPath);
  assert.equal(content.encoding, 'utf8', `${posixPath} must be UTF-8`);
  const lines = content.text
    .split('\n')
    .map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
  if (content.text.endsWith('\n')) {
    lines.pop();
  }
  const idx = lines.findIndex(line => line.includes(symbolNeedle));
  assert.ok(
    idx >= 0,
    `Expected symbol needle '${symbolNeedle}' in ${posixPath} at commit ${commit}`,
  );
  const startLine = idx + 1;
  const endLine = Math.min(lines.length, startLine + 4);
  const body = {
    kind: 'code',
    commit,
    at: {
      path: posixPath,
      lines: [startLine, endLine],
      symbol: symbolName,
      roles: ['definition'],
    },
    limits: [STATIC_CODE_READ_LIMIT],
  };
  const rec = { id: recordId(body), ...body };
  const storedId = await store.putRecord(rec);
  assert.equal(storedId, rec.id);
  return rec;
}

function findCheckRecordByTestPath(records, testPath) {
  const match = records.find(
    rec =>
      rec.kind === 'code' &&
      'path' in rec.at &&
      rec.at.path === testPath &&
      Array.isArray(rec.at.roles) &&
      rec.at.roles.includes('test'),
  );
  assert.ok(
    match,
    `Expected L1-collected test check code record for '${testPath}'`,
  );
  return match;
}

function mintVerdictDraft(commit, draft) {
  const fields = {
    kind: 'verdict',
    commit,
    criterion: draft.criterion,
    condition: draft.condition,
    evidenceIds: draft.evidenceIds,
    ...(draft.definitionId !== undefined ? { definitionId: draft.definitionId } : {}),
    ...(draft.platform !== undefined ? { platform: draft.platform } : {}),
    outcome: draft.outcome,
    limits: draft.limits,
  };
  return { id: recordId(fields), ...fields };
}

test('Unfold Lens 자기 적용(Dogfooding, UL-ACC-003) 실 CLI·API 종단 간 검증', async t => {
  assert.equal(
    existsSync(CLI_BIN),
    true,
    `Built CLI binary must exist at ${CLI_BIN} (run npm run build first)`,
  );

  const workspaceTmp = mkdtempSync(join(tmpdir(), 'unfold-lens-dogfood-'));
  const batchDir = join(workspaceTmp, 'batch');
  const reportOutDir = join(workspaceTmp, 'reports');
  mkdirSync(batchDir, { recursive: true });
  mkdirSync(reportOutDir, { recursive: true });

  t.after(() => {
    rmSync(workspaceTmp, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });

  const initialRepoStatus = getGitStatusLines(REPO_ROOT);
  const { cloneDir, headCommit } = cloneHeadToTemp(workspaceTmp);
  const store = openLensStore(cloneDir);
  const hostPlatform = getHostPlatform();

  let parsedSpecs = [];
  const parsedSpecById = new Map();
  const docRecordBySpecId = new Map();
  const codeRecords = {};
  const checkRecords = {};
  const verdicts = {};
  let expectedBehaviors = [];
  let expectedLinks = [];

  // -------------------------------------------------------------------------
  // 1. doc/spec/01..06 전체 102개 UL-* 명세 조항 파싱 검증
  // -------------------------------------------------------------------------
  await t.test('1. doc/spec/01..06 전체 102개 UL-* 명세 정의(path, 1-indexed lines, specId, specRevision) 파싱', async () => {
    const { specs, countsByFile } = await parseAllSpecDefinitionsFromCommit(store, headCommit);
    parsedSpecs = specs;

    assert.equal(
      specs.length,
      EXPECTED_TOTAL_SPECS,
      `Expected exactly ${EXPECTED_TOTAL_SPECS} UL-* specs across doc/spec/01..06`,
    );

    for (const { path: specPath, expectedCount } of SPEC_FILES) {
      assert.equal(
        countsByFile[specPath],
        expectedCount,
        `${specPath} spec count mismatch`,
      );
    }

    const prefixCounts = {};
    for (const spec of specs) {
      assert.equal(
        parsedSpecById.has(spec.specId),
        false,
        `Duplicate UL-* specId found: ${spec.specId}`,
      );
      parsedSpecById.set(spec.specId, spec);
      const prefix = spec.specId.split('-').slice(0, 2).join('-');
      prefixCounts[prefix] = (prefixCounts[prefix] ?? 0) + 1;
    }

    assert.deepEqual(prefixCounts, EXPECTED_PREFIX_COUNTS);

    // 판본 2·3 상향 명세 조항들이 정확한 정수로 파싱되는지 Spot-check
    assert.equal(parsedSpecById.get('UL-ARCH-008')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-CLI-001')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-DATA-007')?.specRevision, 3);
    assert.equal(parsedSpecById.get('UL-TOOL-003')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-COL-005')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-EXP-005')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-UI-003')?.specRevision, 2);
    assert.equal(parsedSpecById.get('UL-ACC-001')?.specRevision, 3);
  });

  // -------------------------------------------------------------------------
  // 2. 실 CLI init -> doctor -> collect --level L1 실행 및 102개 doc 레코드 대조
  // -------------------------------------------------------------------------
  await t.test('2. 실 CLI init/doctor/collect --level L1 --json 실행, 102개 UL-* 레코드 일치 및 대상 비수정 확인', async () => {
    // 2a. init --json
    const initRes = await spawnCli(['init', '--target', cloneDir, '--json']);
    assert.equal(initRes.stderr, '', `init --json stderr should be empty, got: ${initRes.stderr}`);
    const initJson = parseSingleJsonOutput(initRes, 'init --json');
    assert.equal(initJson.commit, headCommit);
    assert.equal(
      readFileSync(join(cloneDir, '.unfold-lens', '.gitignore'), 'utf8'),
      '*\n',
    );
    assert.ok(
      initJson.detectedLanguages.some(lang => lang.language === 'typescript'),
      'init must detect typescript on unfold-lens itself',
    );
    assertOnlyUnfoldLensIgnored(cloneDir, 'after init');

    // 2b. doctor --json
    const doctorRes = await spawnCli(['doctor', '--target', cloneDir, '--json']);
    const doctorJson = parseSingleJsonOutput(doctorRes, 'doctor --json');
    assert.equal(doctorJson.git.isGitRepo, true);
    assert.equal(doctorJson.git.clean, true);
    assert.equal(doctorJson.git.commit, headCommit);
    assert.ok(doctorJson.runners.some(r => r.kind === 'local' && r.available === true));
    assert.ok(doctorJson.runners.some(r => r.kind === 'import' && r.available === true));
    assert.ok(doctorJson.toolchains.some(tc => tc.name === 'ambient' && tc.available === true));
    assert.ok(doctorJson.languages.some(lang => lang.language === 'typescript'));
    assertOnlyUnfoldLensIgnored(cloneDir, 'after doctor');

    // 2c. collect --level L1 --json
    const collectRes = await spawnCli([
      'collect',
      '--level',
      'L1',
      '--target',
      cloneDir,
      '--json',
    ]);
    const collectJson = parseSingleJsonOutput(collectRes, 'collect --level L1 --json');
    assert.equal(collectJson.commit, headCommit);
    assert.equal(collectJson.level, 'L1');
    assert.ok(collectJson.adaptersUsed.includes('js-ts-static'));
    assert.ok(
      (collectJson.recordsByKind.doc ?? 0) >= EXPECTED_TOTAL_SPECS,
      `Expected >= ${EXPECTED_TOTAL_SPECS} doc records, got ${collectJson.recordsByKind.doc}`,
    );
    assert.ok((collectJson.recordsByKind.code ?? 0) > 0);
    assert.ok(collectJson.suggestedBehaviorsCount > 0);
    assert.ok(collectJson.limits.length > 0, 'L1 collect must record static fallback limits');

    // 저장된 doc 레코드와 독립 파싱한 102개 UL-* 조항을 1:1 전수 대조
    const recordSet = await store.loadCommitRecords(headCommit);
    for (const rec of recordSet.records) {
      if (rec.kind === 'doc' && 'specId' in rec.at && typeof rec.at.specId === 'string') {
        docRecordBySpecId.set(rec.at.specId, rec);
      }
    }

    assert.equal(
      docRecordBySpecId.size,
      EXPECTED_TOTAL_SPECS,
      `collect --level L1 must persist all ${EXPECTED_TOTAL_SPECS} UL-* doc records`,
    );

    for (const spec of parsedSpecs) {
      const docRec = docRecordBySpecId.get(spec.specId);
      assert.ok(docRec, `Missing L1 doc record for ${spec.specId}`);
      verifyRecordId(docRec);
      assert.equal(docRec.at.path, spec.path, `${spec.specId} path mismatch`);
      assert.deepEqual(docRec.at.lines, spec.lines, `${spec.specId} lines mismatch`);
      assert.equal(
        docRec.at.specRevision,
        spec.specRevision,
        `${spec.specId} specRevision mismatch`,
      );
    }

    assertOnlyUnfoldLensIgnored(cloneDir, 'after collect --level L1');
  });

  // -------------------------------------------------------------------------
  // 3. 6개 명세 문서 전체를 아우르는 동작·근거·탐색 범위·판정 annotate --from-file --json
  // -------------------------------------------------------------------------
  await t.test('3. 6개 명세 영역 대표 동작·doc/code/check/verdict·탐색 범위·빈칸 노출을 annotate --from-file --json으로 등록', async () => {
    const recordSet = await store.loadCommitRecords(headCommit);

    // 실제 packages/*/src/*.ts 심볼에 대한 불변 code 레코드 등록 (git show 줄 범위 검증 통과)
    codeRecords.reviewCore = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/core/src/review-core.ts',
      'export function reviewBehaviors',
      'reviewBehaviors',
    );
    codeRecords.recordId = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/core/src/record.ts',
      'export function recordId',
      'recordId',
    );
    codeRecords.cliMain = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/cli/src/main.ts',
      'export async function runCli',
      'runCli',
    );
    codeRecords.cliParse = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/cli/src/parse.ts',
      'export function parseCliArgs',
      'parseCliArgs',
    );
    codeRecords.cliFormat = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/cli/src/format.ts',
      'export function formatReviewResult',
      'formatReviewResult',
    );
    codeRecords.containerRunner = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/runners/src/container.ts',
      'export class ContainerRunner',
      'ContainerRunner',
    );
    codeRecords.uvProvider = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/toolchains/src/uv.ts',
      'export class UvToolchainProvider',
      'UvToolchainProvider',
    );
    codeRecords.fallback = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/adapters/src/fallback.ts',
      'export async function runStaticFallbackLadder',
      'runStaticFallbackLadder',
    );
    codeRecords.explainCheck = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/core/src/explain-check.ts',
      'export function validateExplanation',
      'validateExplanation',
    );
    codeRecords.viewModel = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/explorer/src/view-model.ts',
      'export function buildViewModel',
      'buildViewModel',
    );
    codeRecords.server = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/explorer/src/server.ts',
      'export async function startExplorerServer',
      'startExplorerServer',
    );
    codeRecords.staleness = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/incremental/src/staleness.ts',
      'export async function analyzeCommitStaleness',
      'analyzeCommitStaleness',
    );
    codeRecords.diff = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/incremental/src/diff.ts',
      'export async function diffCommits',
      'diffCommits',
    );
    codeRecords.integrity = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/store/src/integrity.ts',
      'export async function verifyAfterRunAndCleanup',
      'verifyAfterRunAndCleanup',
    );
    codeRecords.dogfoodWorkflow = await createAndStoreCodeRecord(
      store,
      headCommit,
      'packages/app/src/workflows.ts',
      'export async function runDogfoodCheck',
      'runDogfoodCheck',
    );

    // L1 수집기가 tests/*.test.mjs에서 실제 추출한 check 레코드 확보
    checkRecords.reviewCore = findCheckRecordByTestPath(recordSet.records, 'tests/review-core.test.mjs');
    checkRecords.cli = findCheckRecordByTestPath(recordSet.records, 'tests/cli.test.mjs');
    checkRecords.record = findCheckRecordByTestPath(recordSet.records, 'tests/record.test.mjs');
    checkRecords.runners = findCheckRecordByTestPath(recordSet.records, 'tests/runners.test.mjs');
    checkRecords.adapters = findCheckRecordByTestPath(recordSet.records, 'tests/adapters.test.mjs');
    checkRecords.explainCheck = findCheckRecordByTestPath(recordSet.records, 'tests/explain-check.test.mjs');
    checkRecords.explorer = findCheckRecordByTestPath(recordSet.records, 'tests/explorer.test.mjs');
    checkRecords.incremental = findCheckRecordByTestPath(recordSet.records, 'tests/incremental.test.mjs');
    checkRecords.store = findCheckRecordByTestPath(recordSet.records, 'tests/store.test.mjs');

    const doc = id => {
      const rec = docRecordBySpecId.get(id);
      assert.ok(rec, `Spec doc record missing: ${id}`);
      return rec;
    };

    // 수동 검증 판정 레코드 초안 (specification 부합 3건 + test 단독 1건)
    const verdictLimit =
      '단일 호스트 자기 적용 검증 기준 판정이며 Linux·Windows 크로스 OS 실호스트 실행은 별도 CI 검증 대상이다.';

    verdicts.archCoreSpec = mintVerdictDraft(headCommit, {
      criterion: { kind: 'specification', specificationId: doc('UL-ARCH-002').id },
      condition: '순수 검토 코어 reviewBehaviors() 결정성·I/O 비의존 검증',
      evidenceIds: [codeRecords.reviewCore.id, checkRecords.reviewCore.id],
      definitionId: checkRecords.reviewCore.id,
      platform: hostPlatform,
      outcome: 'pass',
      limits: [verdictLimit],
    });
    verdicts.cliTestOnly = mintVerdictDraft(headCommit, {
      criterion: { kind: 'test', label: 'CLI 11개 명령 및 --json 스트림 분리 단위·통합 검증' },
      condition: 'node --test tests/cli.test.mjs 기준 실행',
      evidenceIds: [codeRecords.cliMain.id, checkRecords.cli.id],
      definitionId: checkRecords.cli.id,
      platform: hostPlatform,
      outcome: 'pass',
      limits: [verdictLimit],
    });
    verdicts.explorerApiSpec = mintVerdictDraft(headCommit, {
      criterion: { kind: 'specification', specificationId: doc('UL-UI-007').id },
      condition: 'startExplorerServer 127.0.0.1 GET 읽기 전용(POST 405) 검증',
      evidenceIds: [codeRecords.server.id, checkRecords.explorer.id],
      definitionId: checkRecords.explorer.id,
      platform: hostPlatform,
      outcome: 'pass',
      limits: [verdictLimit],
    });
    verdicts.incrementalSpec = mintVerdictDraft(headCommit, {
      criterion: { kind: 'specification', specificationId: doc('UL-INC-005').id },
      condition: '다중 커밋 변경 시 실행 판정(observation/verdict) 비승계 안전선 검증',
      evidenceIds: [codeRecords.staleness.id, checkRecords.incremental.id],
      definitionId: checkRecords.incremental.id,
      platform: hostPlatform,
      outcome: 'pass',
      limits: [verdictLimit],
    });

    expectedBehaviors = [
      {
        id: 'arch/pure-review-core',
        label: '순수 도메인 검토 코어 (UL-ARCH-002)',
        origin: { kind: 'doc', recordId: doc('UL-ARCH-002').id, note: 'doc/spec/01' },
      },
      {
        id: 'cli/json-and-exit-codes',
        label: '11개 CLI 명령·--json 출력 분리·양방향 검토 (UL-FEAT/UL-CLI)',
        origin: { kind: 'doc', recordId: doc('UL-CLI-001').id, note: 'doc/spec/02' },
      },
      {
        id: 'data/deterministic-record-id',
        label: '정규 JSON SHA-256 recordId 및 판본 3 검토 규칙 (UL-DATA)',
        origin: { kind: 'doc', recordId: doc('UL-DATA-002').id, note: 'doc/spec/03' },
      },
      {
        id: 'exec/container-and-fallback-pipeline',
        label: '컨테이너 격리·uv 비수정·정적 4단계 대체 (UL-RUN/UL-TOOL/UL-COL)',
        origin: { kind: 'doc', recordId: doc('UL-COL-001').id, note: 'doc/spec/04' },
      },
      {
        id: 'exec/remote-vm-runner',
        label: '2차 원격/VM Runner git bundle 실행 (UL-RUN-004, M6 미구현 빈칸)',
        origin: { kind: 'doc', recordId: doc('UL-RUN-004').id, note: 'doc/spec/04 M6 gap' },
      },
      {
        id: 'explorer/hybrid-explanation-and-readonly-api',
        label: '하이브리드 설명 기계 검증 및 읽기 전용 /api/v1 탐색기 (UL-EXP/UL-UI)',
        origin: { kind: 'doc', recordId: doc('UL-EXP-005').id, note: 'doc/spec/05' },
      },
      {
        id: 'explorer/a2ui-output-adapter',
        label: '2차 선택 A2UI 출력 어댑터 (UL-UI-005 추론 후보·미구현 빈칸)',
        origin: { kind: 'manual', note: 'doc/spec/05 2차 M6 후보' },
      },
      {
        id: 'ops/incremental-staleness-and-safety',
        label: '증분 노후화·판정 비승계·대상 비수정·자기 적용 (UL-INC/UL-SAFE/UL-ACC)',
        origin: { kind: 'doc', recordId: doc('UL-ACC-003').id, note: 'doc/spec/06' },
      },
      {
        id: 'ops/human-format-helper',
        label: 'CLI 사람용 표 포맷터 보조 함수 (명세 범위 내 미발견 빈칸)',
        origin: { kind: 'code', recordId: codeRecords.cliFormat.id, note: 'internal formatter' },
      },
    ];

    expectedLinks = [
      // 1) arch/pure-review-core (confirmed spec + code + check + spec verdict)
      {
        id: 'dogfood:arch:spec-002',
        behaviorId: 'arch/pure-review-core',
        kind: 'specification',
        targetId: doc('UL-ARCH-002').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-ARCH-002').id],
        reason: 'doc/spec/01-system-architecture.md UL-ARCH-002 확정 명세 연결',
      },
      {
        id: 'dogfood:arch:impl-review-core',
        behaviorId: 'arch/pure-review-core',
        kind: 'implementation',
        targetId: codeRecords.reviewCore.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.reviewCore.id],
        reason: 'packages/core/src/review-core.ts reviewBehaviors 순수 계산 구현',
      },
      {
        id: 'dogfood:arch:check-review-core',
        behaviorId: 'arch/pure-review-core',
        kind: 'check',
        targetId: checkRecords.reviewCore.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.reviewCore.id],
        reason: 'tests/review-core.test.mjs 단위 검증 정의',
      },
      {
        id: 'dogfood:arch:verdict-spec',
        behaviorId: 'arch/pure-review-core',
        kind: 'verification',
        targetId: verdicts.archCoreSpec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.reviewCore.id, checkRecords.reviewCore.id],
        reason: 'UL-ARCH-002 명세 부합 판정 연결',
      },

      // 2) cli/json-and-exit-codes (doc/spec/02 UL-FEAT + UL-CLI, test-only verdict -> conformance=[])
      {
        id: 'dogfood:cli:spec-feat-002',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'specification',
        targetId: doc('UL-FEAT-002').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-FEAT-002').id],
        reason: 'UL-FEAT-002 양방향 완결성 검토 요구사항 연결',
      },
      {
        id: 'dogfood:cli:spec-cli-001',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'specification',
        targetId: doc('UL-CLI-001').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-CLI-001').id],
        reason: 'UL-CLI-001 11개 최상위 CLI 명령 체계 연결',
      },
      {
        id: 'dogfood:cli:spec-cli-006',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'specification',
        targetId: doc('UL-CLI-006').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-CLI-006').id],
        reason: 'UL-CLI-006 --json stdout 단일 JSON 및 stderr 분리 규약 연결',
      },
      {
        id: 'dogfood:cli:impl-main',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'implementation',
        targetId: codeRecords.cliMain.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.cliMain.id],
        reason: 'packages/cli/src/main.ts runCli 진입 구현',
      },
      {
        id: 'dogfood:cli:impl-parse',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'implementation',
        targetId: codeRecords.cliParse.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.cliParse.id],
        reason: 'packages/cli/src/parse.ts parseCliArgs 명령 파서 구현',
      },
      {
        id: 'dogfood:cli:check-cli',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'check',
        targetId: checkRecords.cli.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.cli.id],
        reason: 'tests/cli.test.mjs CLI 종단 간 검증 정의',
      },
      {
        id: 'dogfood:cli:verdict-test',
        behaviorId: 'cli/json-and-exit-codes',
        kind: 'verification',
        targetId: verdicts.cliTestOnly.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.cliMain.id, checkRecords.cli.id],
        reason: 'test 기준 판정(명세 부합과 분리 확인용)',
      },

      // 3) data/deterministic-record-id (doc/spec/03 UL-DATA, shared review-core code, unexecuted check -> state='unknown')
      {
        id: 'dogfood:data:spec-002',
        behaviorId: 'data/deterministic-record-id',
        kind: 'specification',
        targetId: doc('UL-DATA-002').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-DATA-002').id],
        reason: 'UL-DATA-002 정규 JSON SHA-256 recordId 명세 연결',
      },
      {
        id: 'dogfood:data:spec-007',
        behaviorId: 'data/deterministic-record-id',
        kind: 'specification',
        targetId: doc('UL-DATA-007').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-DATA-007').id],
        reason: 'UL-DATA-007 판본 3 검토 코어 진리표·conformanceConflicts 명세 연결',
      },
      {
        id: 'dogfood:data:impl-record',
        behaviorId: 'data/deterministic-record-id',
        kind: 'implementation',
        targetId: codeRecords.recordId.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.recordId.id],
        reason: 'packages/core/src/record.ts recordId 구현',
      },
      {
        id: 'dogfood:data:impl-shared-review-core',
        behaviorId: 'data/deterministic-record-id',
        kind: 'implementation',
        targetId: codeRecords.reviewCore.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.reviewCore.id],
        reason: 'packages/core/src/review-core.ts 공유 구현(sharedCodeIds 노출 확인)',
      },
      {
        id: 'dogfood:data:check-record',
        behaviorId: 'data/deterministic-record-id',
        kind: 'check',
        targetId: checkRecords.record.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.record.id],
        reason: 'tests/record.test.mjs 검증 정의(연결된 판정 없어 checks[].state=unknown 유지)',
      },

      // 4) exec/container-and-fallback-pipeline (doc/spec/04 UL-RUN + UL-TOOL + UL-COL)
      {
        id: 'dogfood:exec:spec-run-003',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'specification',
        targetId: doc('UL-RUN-003').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-RUN-003').id],
        reason: 'UL-RUN-003 컨테이너 :ro/:rw 격리 마운트 명세 연결',
      },
      {
        id: 'dogfood:exec:spec-tool-003',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'specification',
        targetId: doc('UL-TOOL-003').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-TOOL-003').id],
        reason: 'UL-TOOL-003 도구별 비수정 격리 규칙 명세 연결',
      },
      {
        id: 'dogfood:exec:spec-col-001',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'specification',
        targetId: doc('UL-COL-001').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-COL-001').id],
        reason: 'UL-COL-001 정적 4단계 대체 사다리 명세 연결',
      },
      {
        id: 'dogfood:exec:impl-container-inferred',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'implementation',
        targetId: codeRecords.containerRunner.id,
        confidence: 'inferred',
        evidenceIds: [codeRecords.containerRunner.id],
        reason: 'packages/runners/src/container.ts 구현 존재(실 Docker 데몬 PoC-1 미실증으로 inferred 유지)',
      },
      {
        id: 'dogfood:exec:impl-uv',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'implementation',
        targetId: codeRecords.uvProvider.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.uvProvider.id],
        reason: 'packages/toolchains/src/uv.ts UvToolchainProvider 구현',
      },
      {
        id: 'dogfood:exec:impl-fallback',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'implementation',
        targetId: codeRecords.fallback.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.fallback.id],
        reason: 'packages/adapters/src/fallback.ts 정적 4단계 대체 사다리 구현',
      },
      {
        id: 'dogfood:exec:check-runners',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'check',
        targetId: checkRecords.runners.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.runners.id],
        reason: 'tests/runners.test.mjs 실행 백엔드 검증 정의',
      },
      {
        id: 'dogfood:exec:check-adapters',
        behaviorId: 'exec/container-and-fallback-pipeline',
        kind: 'check',
        targetId: checkRecords.adapters.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.adapters.id],
        reason: 'tests/adapters.test.mjs 단계적 대체 검증 정의',
      },

      // 5) exec/remote-vm-runner (UL-RUN-004 confirmed spec + NO impl link + complete impl search -> not-found-in-scope!)
      {
        id: 'dogfood:remote:spec-run-004',
        behaviorId: 'exec/remote-vm-runner',
        kind: 'specification',
        targetId: doc('UL-RUN-004').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-RUN-004').id],
        reason: 'UL-RUN-004 2차 원격/VM Runner 명세 연결(구현은 M6 예정 스텁만 존재)',
      },

      // 6) explorer/hybrid-explanation-and-readonly-api (doc/spec/05 UL-EXP + UL-UI)
      {
        id: 'dogfood:exp:spec-exp-005',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'specification',
        targetId: doc('UL-EXP-005').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-EXP-005').id],
        reason: 'UL-EXP-005 설명 JSON 문장·비교표·흐름도 기계 검증 명세 연결',
      },
      {
        id: 'dogfood:exp:spec-ui-001',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'specification',
        targetId: doc('UL-UI-001').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-UI-001').id],
        reason: 'UL-UI-001 정적 리포트·HTTP API 공유 ExplorerViewModel 명세 연결',
      },
      {
        id: 'dogfood:exp:spec-ui-007',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'specification',
        targetId: doc('UL-UI-007').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-UI-007').id],
        reason: 'UL-UI-007 127.0.0.1 GET 읽기 전용 탐색 API 경계 명세 연결',
      },
      {
        id: 'dogfood:exp:impl-explain-check',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'implementation',
        targetId: codeRecords.explainCheck.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.explainCheck.id],
        reason: 'packages/core/src/explain-check.ts validateExplanation 구현',
      },
      {
        id: 'dogfood:exp:impl-view-model',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'implementation',
        targetId: codeRecords.viewModel.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.viewModel.id],
        reason: 'packages/explorer/src/view-model.ts buildViewModel 구현',
      },
      {
        id: 'dogfood:exp:impl-server',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'implementation',
        targetId: codeRecords.server.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.server.id],
        reason: 'packages/explorer/src/server.ts startExplorerServer 구현',
      },
      {
        id: 'dogfood:exp:check-explain',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'check',
        targetId: checkRecords.explainCheck.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.explainCheck.id],
        reason: 'tests/explain-check.test.mjs 설명 검증 단위 테스트',
      },
      {
        id: 'dogfood:exp:check-explorer',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'check',
        targetId: checkRecords.explorer.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.explorer.id],
        reason: 'tests/explorer.test.mjs 뷰모델·리포트·API 테스트',
      },
      {
        id: 'dogfood:exp:verdict-ui-007',
        behaviorId: 'explorer/hybrid-explanation-and-readonly-api',
        kind: 'verification',
        targetId: verdicts.explorerApiSpec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.server.id, checkRecords.explorer.id],
        reason: 'UL-UI-007 읽기 전용 API 명세 부합 판정 연결',
      },

      // 7) explorer/a2ui-output-adapter (inferred spec candidate ONLY -> specification='unconfirmed', partial impl search -> implementation='unknown')
      {
        id: 'dogfood:a2ui:spec-ui-005-inferred',
        behaviorId: 'explorer/a2ui-output-adapter',
        kind: 'specification',
        targetId: doc('UL-UI-005').id,
        confidence: 'inferred',
        evidenceIds: [doc('UL-UI-005').id],
        reason: 'UL-UI-005 2차 선택 A2UI 어댑터 후보(확정 연결 전 inferred 유지)',
      },

      // 8) ops/incremental-staleness-and-safety (doc/spec/06 UL-INC + UL-SAFE + UL-ACC)
      {
        id: 'dogfood:ops:spec-inc-003',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'specification',
        targetId: doc('UL-INC-003').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-INC-003').id],
        reason: 'UL-INC-003 정적 연결 copy-on-verify 및 노후화 판별 명세 연결',
      },
      {
        id: 'dogfood:ops:spec-inc-005',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'specification',
        targetId: doc('UL-INC-005').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-INC-005').id],
        reason: 'UL-INC-005 실행 관찰·판정 자동 승계 금지 안전선 명세 연결',
      },
      {
        id: 'dogfood:ops:spec-safe-001',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'specification',
        targetId: doc('UL-SAFE-001').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-SAFE-001').id],
        reason: 'UL-SAFE-001 대상 저장소 비수정 및 예외 뒤처리 명세 연결',
      },
      {
        id: 'dogfood:ops:spec-acc-003',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'specification',
        targetId: doc('UL-ACC-003').id,
        confidence: 'confirmed',
        evidenceIds: [doc('UL-ACC-003').id],
        reason: 'UL-ACC-003 Unfold Lens 자기 적용(Dogfooding) 수용 기준 명세 연결',
      },
      {
        id: 'dogfood:ops:impl-staleness',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'implementation',
        targetId: codeRecords.staleness.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.staleness.id],
        reason: 'packages/incremental/src/staleness.ts 노후화 판별 구현',
      },
      {
        id: 'dogfood:ops:impl-diff',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'implementation',
        targetId: codeRecords.diff.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.diff.id],
        reason: 'packages/incremental/src/diff.ts 통합 diff 구현',
      },
      {
        id: 'dogfood:ops:impl-integrity',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'implementation',
        targetId: codeRecords.integrity.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.integrity.id],
        reason: 'packages/store/src/integrity.ts 실행 전후 무결성 대조 구현',
      },
      {
        id: 'dogfood:ops:impl-dogfood',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'implementation',
        targetId: codeRecords.dogfoodWorkflow.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.dogfoodWorkflow.id],
        reason: 'packages/app/src/workflows.ts runDogfoodCheck 구현',
      },
      {
        id: 'dogfood:ops:check-incremental',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'check',
        targetId: checkRecords.incremental.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.incremental.id],
        reason: 'tests/incremental.test.mjs 증분 노후화·비승계 테스트',
      },
      {
        id: 'dogfood:ops:check-store',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'check',
        targetId: checkRecords.store.id,
        confidence: 'confirmed',
        evidenceIds: [checkRecords.store.id],
        reason: 'tests/store.test.mjs 무결성·경로 정규화 테스트',
      },
      {
        id: 'dogfood:ops:verdict-inc-005',
        behaviorId: 'ops/incremental-staleness-and-safety',
        kind: 'verification',
        targetId: verdicts.incrementalSpec.id,
        confidence: 'confirmed',
        evidenceIds: [codeRecords.staleness.id, checkRecords.incremental.id],
        reason: 'UL-INC-005 실행 판정 비승계 명세 부합 판정 연결',
      },

      // 9) ops/human-format-helper (NO spec link + complete specificationSearches -> not-found-in-scope; inferred impl -> unconfirmed)
      {
        id: 'dogfood:fmt:impl-inferred',
        behaviorId: 'ops/human-format-helper',
        kind: 'implementation',
        targetId: codeRecords.cliFormat.id,
        confidence: 'inferred',
        evidenceIds: [codeRecords.cliFormat.id],
        reason: 'packages/cli/src/format.ts 내부 포맷터 구현 추론 연결',
      },
    ];

    const specificationSearches = [
      {
        behaviorId: 'ops/human-format-helper',
        planned: SPEC_FILES.map(f => f.path),
        inspected: SPEC_FILES.map(f => f.path),
        state: 'complete',
      },
    ];

    const implementationSearches = [
      {
        behaviorId: 'exec/remote-vm-runner',
        planned: ['packages/runners/src/remote.ts', 'packages/runners/src/index.ts'],
        inspected: ['packages/runners/src/remote.ts', 'packages/runners/src/index.ts'],
        state: 'complete',
      },
      {
        behaviorId: 'explorer/a2ui-output-adapter',
        planned: ['packages/explorer/src/index.ts', 'packages/explorer/src/a2ui.ts'],
        inspected: ['packages/explorer/src/index.ts'],
        state: 'partial',
      },
    ];

    // 연결된 명세 레코드가 6개 명세 문서(01..06)와 12개 UL-* 접두사 전체를 포괄하는지 검증
    const coveredSpecFiles = new Set();
    const coveredPrefixes = new Set();
    for (const link of expectedLinks) {
      if (link.kind !== 'specification') continue;
      const docRec = recordSet.byId.get(link.targetId);
      assert.ok(docRec && docRec.kind === 'doc');
      coveredSpecFiles.add(docRec.at.path);
      coveredPrefixes.add(docRec.at.specId.split('-').slice(0, 2).join('-'));
    }
    assert.equal(coveredSpecFiles.size, SPEC_FILES.length, 'Linked specs must span all 6 spec docs');
    assert.equal(
      coveredPrefixes.size,
      Object.keys(EXPECTED_PREFIX_COUNTS).length,
      'Linked specs must span all 12 UL-* prefixes',
    );

    const batchPayload = {
      commit: headCommit,
      verdicts: [
        verdicts.archCoreSpec,
        verdicts.cliTestOnly,
        verdicts.explorerApiSpec,
        verdicts.incrementalSpec,
      ],
      behaviors: expectedBehaviors,
      links: expectedLinks,
      specificationSearches,
      implementationSearches,
    };

    const batchPath = join(batchDir, 'dogfood-annotations.json');
    writeFileSync(batchPath, JSON.stringify(batchPayload, null, 2));

    const annotateRes = await spawnCli([
      'annotate',
      '--from-file',
      batchPath,
      '--target',
      cloneDir,
      '--json',
    ]);
    const annotateJson = parseSingleJsonOutput(annotateRes, 'annotate --from-file --json');
    assert.equal(annotateJson.kind, 'from-file');
    assert.equal(annotateJson.commit, headCommit);
    assert.equal(annotateJson.summary.behaviors.added, expectedBehaviors.length);
    assert.equal(annotateJson.summary.links.added, expectedLinks.length);
    assert.equal(annotateJson.summary.specificationSearches.added, specificationSearches.length);
    assert.equal(annotateJson.summary.implementationSearches.added, implementationSearches.length);
    assert.equal(annotateJson.verdictsAdded.length, 4);

    // 동일 파일 재적용 시 멱등성 확인 (`UL-CLI-009`)
    const annotateIdempotentRes = await spawnCli([
      'annotate',
      '--from-file',
      batchPath,
      '--target',
      cloneDir,
      '--json',
    ]);
    const annotateIdempotentJson = parseSingleJsonOutput(
      annotateIdempotentRes,
      'annotate --from-file --json (idempotent)',
    );
    assert.equal(annotateIdempotentJson.summary.behaviors.added, 0);
    assert.equal(annotateIdempotentJson.summary.behaviors.unchanged, expectedBehaviors.length);
    assert.equal(annotateIdempotentJson.summary.links.added, 0);
    assert.equal(annotateIdempotentJson.summary.links.unchanged, expectedLinks.length);
  });

  // -------------------------------------------------------------------------
  // 4. review --json: issues=[], 양방향 동일 Link 객체, 4축 상태 비병합 보존 검증
  // -------------------------------------------------------------------------
  await t.test('4. review --json 검증: issues 빈 배열, bySpecification 역방향 동일 Link, 4축 상태 비병합 보존', async () => {
    const reviewRes = await spawnCli(['review', '--target', cloneDir, '--json']);
    const reviewJson = parseSingleJsonOutput(reviewRes, 'review --json');

    assert.equal(reviewJson.commit, headCommit);
    assert.deepEqual(reviewJson.issues, [], 'Self-dogfood review must have 0 issues');
    assert.equal(reviewJson.behaviors.length, expectedBehaviors.length);

    // 단일 종합 점수로 합쳐지지 않음을 확인 (`UL-FEAT-002`, `UL-UI-003`)
    assert.equal('score' in reviewJson, false);
    assert.equal('overallScore' in reviewJson, false);
    for (const b of reviewJson.behaviors) {
      assert.equal('score' in b, false);
      assert.equal('overallStatus' in b, false);
      assert.ok(typeof b.specification === 'string');
      assert.ok(typeof b.implementation === 'string');
      assert.ok(Array.isArray(b.checks));
      assert.ok(Array.isArray(b.conformance));
      assert.ok(Array.isArray(b.verifications));
      assert.ok(Array.isArray(b.conformanceConflicts));
    }

    // 정방향 behaviors[].links(specification) vs 역방향 bySpecification[].links 1:1 동등성 검증
    const forwardSpecById = new Map();
    for (const behavior of reviewJson.behaviors) {
      for (const link of behavior.links) {
        if (link.kind === 'specification') {
          forwardSpecById.set(link.id, link);
        }
      }
    }

    const reverseSpecById = new Map();
    for (const entry of reviewJson.bySpecification) {
      assert.ok(entry.links.length > 0);
      for (const link of entry.links) {
        assert.equal(link.kind, 'specification');
        assert.equal(link.targetId, entry.specificationId);
        reverseSpecById.set(link.id, link);
      }
    }

    assert.equal(
      reverseSpecById.size,
      forwardSpecById.size,
      'bySpecification must index every valid specification link exactly once',
    );
    for (const [linkId, forwardLink] of forwardSpecById.entries()) {
      const reverseLink = reverseSpecById.get(linkId);
      assert.ok(reverseLink, `bySpecification missing forward spec link ${linkId}`);
      assert.deepEqual(reverseLink, forwardLink);
    }

    // 인프로세스 reviewBehaviors()에서 bySpecification[].links가 정방향과 동일한 객체 참조(===)임을 확인
    const [recordSet, reviews] = await Promise.all([
      store.loadCommitRecords(headCommit),
      store.loadReviews(headCommit),
    ]);
    const inProcessReview = reviewBehaviors({
      commit: headCommit,
      behaviors: reviews.behaviors,
      evidence: recordSet.evidence,
      verifications: recordSet.verifications,
      links: reviews.links,
      specificationSearches: reviews.specificationSearches,
      implementationSearches: reviews.implementationSearches,
    });
    const inProcessForwardMap = new Map(
      inProcessReview.behaviors
        .flatMap(b => b.links)
        .filter(l => l.kind === 'specification')
        .map(l => [l.id, l]),
    );
    for (const specEntry of inProcessReview.bySpecification) {
      for (const revLink of specEntry.links) {
        assert.strictEqual(
          revLink,
          inProcessForwardMap.get(revLink.id),
          `bySpecification link ${revLink.id} must be the exact same Link object reference as forward behaviors[].links`,
        );
      }
    }

    // 각 동작의 4축 상태와 빈칸 노출이 정확히 보존되었는지 확인
    const byId = new Map(reviewJson.behaviors.map(b => [b.id, b]));

    const arch = byId.get('arch/pure-review-core');
    assert.equal(arch.specification, 'linked');
    assert.equal(arch.implementation, 'linked');
    assert.equal(arch.checks.length, 1);
    assert.equal(arch.checks[0].state, 'executed');
    assert.equal(arch.conformance.length, 1);
    assert.equal(arch.conformance[0].outcome, 'pass');
    assert.equal(arch.conformance[0].platform, hostPlatform);

    const cli = byId.get('cli/json-and-exit-codes');
    assert.equal(cli.specification, 'linked');
    assert.equal(cli.implementation, 'linked');
    assert.equal(cli.checks[0].state, 'executed');
    assert.equal(cli.verifications.length, 1);
    assert.equal(cli.verifications[0].criterion.kind, 'test');
    assert.equal(cli.conformance.length, 0, 'test verdict must not create specification conformance');

    const data = byId.get('data/deterministic-record-id');
    assert.equal(data.specification, 'linked');
    assert.equal(data.implementation, 'linked');
    assert.equal(data.checks[0].state, 'unknown', 'check definition without verdict must stay unknown');

    const remote = byId.get('exec/remote-vm-runner');
    assert.equal(remote.specification, 'linked');
    assert.equal(remote.implementation, 'not-found-in-scope');
    assert.equal(remote.conformance.length, 0);

    const a2ui = byId.get('explorer/a2ui-output-adapter');
    assert.equal(a2ui.specification, 'unconfirmed', 'inferred spec candidate must not close specification gap');
    assert.equal(a2ui.implementation, 'unknown', 'partial impl search must stay unknown');

    const fmt = byId.get('ops/human-format-helper');
    assert.equal(fmt.specification, 'not-found-in-scope');
    assert.equal(fmt.implementation, 'unconfirmed', 'inferred impl link must not become linked');
  });

  // -------------------------------------------------------------------------
  // 5. 하이브리드 설명 JSON 작성 및 explain --validate --json 위반 0건 검증
  // -------------------------------------------------------------------------
  const explanationName = 'dogfood-overview';
  const explanationTitle = 'Unfold Lens 자기 적용(UL-ACC-003) 명세·구현·빈칸 검토 설명';

  await t.test('5. 하이브리드 설명 JSON(sentences + ComparisonTable/ComparisonCell.unknown + FlowDiagram + spec/code/verdict) 작성 및 explain --validate --json 통과', async () => {
    const doc = id => docRecordBySpecId.get(id);
    const citedDocLimits = Array.from(
      new Set([
        ...doc('UL-ARCH-002').limits,
        ...doc('UL-RUN-004').limits,
        ...doc('UL-UI-005').limits,
        ...doc('UL-UI-007').limits,
        ...doc('UL-INC-005').limits,
        ...doc('UL-ACC-003').limits,
      ]),
    );
    const citedCodeLimits = Array.from(
      new Set([
        ...codeRecords.reviewCore.limits,
        ...codeRecords.server.limits,
        ...codeRecords.staleness.limits,
        ...codeRecords.dogfoodWorkflow.limits,
      ]),
    );
    const citedVerdictLimits = Array.from(
      new Set([
        ...verdicts.archCoreSpec.limits,
        ...verdicts.explorerApiSpec.limits,
        ...verdicts.incrementalSpec.limits,
      ]),
    );

    const combinedLimitDisclosure = [
      ...citedDocLimits,
      ...citedCodeLimits,
      ...citedVerdictLimits,
    ].join(' ');

    const hybridExplanation = {
      schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
      title: explanationTitle,
      commit: headCommit,
      behaviorIds: [
        'arch/pure-review-core',
        'exec/remote-vm-runner',
        'explorer/hybrid-explanation-and-readonly-api',
        'explorer/a2ui-output-adapter',
        'ops/incremental-staleness-and-safety',
      ],
      sentences: [
        {
          text: 'Unfold Lens 순수 검토 코어(reviewBehaviors)는 UL-ARCH-002 명세에 따라 I/O 없이 결정적으로 동작하며, 자기 적용 검토에서 명세 부합(pass) 판정을 확인했다.',
          evidence: [
            { id: doc('UL-ARCH-002').id, basis: 'spec' },
            { id: codeRecords.reviewCore.id, basis: 'code' },
            { id: verdicts.archCoreSpec.id, basis: 'verdict' },
          ],
        },
        {
          text: '읽기 전용 탐색 API(startExplorerServer, UL-UI-007)와 증분 실행 판정 비승계(analyzeCommitStaleness, UL-INC-005) 및 자기 적용 점검(runDogfoodCheck, UL-ACC-003)은 구현과 명세 부합 근거를 연결했으나, 정적 스캔과 단일 호스트 관측 한계를 함께 보존한다.',
          evidence: [
            { id: doc('UL-UI-007').id, basis: 'spec' },
            { id: doc('UL-INC-005').id, basis: 'spec' },
            { id: doc('UL-ACC-003').id, basis: 'spec' },
            { id: codeRecords.server.id, basis: 'code' },
            { id: codeRecords.staleness.id, basis: 'code' },
            { id: codeRecords.dogfoodWorkflow.id, basis: 'code' },
            { id: verdicts.explorerApiSpec.id, basis: 'verdict' },
            { id: verdicts.incrementalSpec.id, basis: 'verdict' },
          ],
          unknown: `인용 레코드의 관측 한계: ${combinedLimitDisclosure}`,
        },
        {
          text: '2차(M6) 범위인 원격/VM Runner(UL-RUN-004)와 선택 A2UI 출력 어댑터(UL-UI-005)는 구현 완료로 간주하지 않고 빈칸(not-found-in-scope / unconfirmed·unknown)으로 그대로 드러낸다.',
          evidence: [
            { id: doc('UL-RUN-004').id, basis: 'spec' },
            { id: doc('UL-UI-005').id, basis: 'spec' },
          ],
          unknown:
            '지정된 구현 탐색 범위(packages/runners/src/remote.ts, packages/runners/src/index.ts) 안에서 UL-RUN-004 원격 실행 구현을 찾지 못했고, explorer/a2ui-output-adapter는 packages/explorer/src/a2ui.ts 확인이 남아 있어 범위 밖 존재 여부를 단정하지 않는다.',
        },
      ],
      comparisons: [
        {
          id: 'dogfood-coverage-comparison',
          title: '자기 적용 영역별 명세·구현·검증 판정 비교',
          columns: [
            { id: 'pure-core', label: 'arch/pure-review-core (확인됨)' },
            { id: 'remote-runner', label: 'exec/remote-vm-runner (범위 내 미구현)' },
            { id: 'a2ui-adapter', label: 'explorer/a2ui-output-adapter (후보·미확인)' },
          ],
          rows: [
            {
              label: '명세 근거 (UL-*)',
              cells: {
                'pure-core': {
                  text: 'UL-ARCH-002 확정 연결 (linked)',
                  evidence: [{ id: doc('UL-ARCH-002').id, basis: 'spec' }],
                },
                'remote-runner': {
                  text: 'UL-RUN-004 확정 연결 (linked)',
                  evidence: [{ id: doc('UL-RUN-004').id, basis: 'spec' }],
                },
                'a2ui-adapter': {
                  text: 'UL-UI-005 추론 후보만 존재 (unconfirmed)',
                  evidence: [{ id: doc('UL-UI-005').id, basis: 'spec' }],
                  unknown: '2차 M6 선택 어댑터 후보로 확정 승격되지 않았다.',
                },
              },
            },
            {
              label: '구현 확인 상태',
              cells: {
                'pure-core': {
                  text: 'packages/core/src/review-core.ts 확인 (linked)',
                  evidence: [{ id: codeRecords.reviewCore.id, basis: 'code' }],
                },
                'remote-runner': {
                  text: '검사 범위 내 구현 미발견 (not-found-in-scope)',
                  evidence: [],
                  unknown:
                    'packages/runners/src/remote.ts와 index.ts를 모두 확인했으나 2차 원격 실행 구현은 없고 스텁만 존재한다.',
                },
                'a2ui-adapter': {
                  text: '부분 탐색으로 미확인 (unknown)',
                  evidence: [],
                  unknown:
                    'packages/explorer/src/a2ui.ts 등 예정 탐색 범위가 완료되지 않아 구현 여부를 단정할 수 없다.',
                },
              },
            },
            {
              label: '명세 부합 판정 (conformance)',
              cells: {
                'pure-core': {
                  text: `specification 기준 pass (${hostPlatform})`,
                  evidence: [{ id: verdicts.archCoreSpec.id, basis: 'verdict' }],
                },
                'remote-runner': {
                  text: '명세 부합 판정 없음 (none)',
                  evidence: [],
                  unknown: '실제 원격/VM 실행 환경과 구현이 없어 실행 판정을 생성하지 않았다.',
                },
                'a2ui-adapter': {
                  text: '명세 부합 판정 없음 (none)',
                  evidence: [],
                  unknown: '명세 연결이 unconfirmed이고 실행 검증이 없어 conformance를 계산하지 않았다.',
                },
              },
            },
          ],
        },
      ],
      diagrams: [
        {
          id: 'dogfood-review-flow',
          title: 'Unfold Lens 자기 적용 검토 분기 흐름',
          kind: 'branch',
          nodes: [
            {
              id: 'spec-scan',
              label: 'doc/spec/01..06 102개 UL-* 정적 추출',
              evidence: [{ id: doc('UL-ACC-003').id, basis: 'spec' }],
            },
            {
              id: 'review-core',
              label: 'reviewBehaviors() 4축 상태 계산',
              evidence: [{ id: codeRecords.reviewCore.id, basis: 'code' }],
            },
            {
              id: 'confirmed-branch',
              label: '확인된 명세·구현·부합 판정(pass)',
              evidence: [{ id: verdicts.archCoreSpec.id, basis: 'verdict' }],
            },
            {
              id: 'gap-branch',
              label: '빈칸 노출 (not-found-in-scope / unconfirmed / unknown)',
              evidence: [{ id: doc('UL-RUN-004').id, basis: 'spec' }],
            },
          ],
          edges: [
            {
              from: 'spec-scan',
              to: 'review-core',
              label: 'annotate --from-file 연결 입력',
              evidence: [{ id: doc('UL-ARCH-002').id, basis: 'spec' }],
            },
            {
              from: 'review-core',
              to: 'confirmed-branch',
              label: 'confirmed 연결 + specification verdict',
              diverged: true,
              evidence: [{ id: verdicts.archCoreSpec.id, basis: 'verdict' }],
            },
            {
              from: 'review-core',
              to: 'gap-branch',
              label: 'inferred 후보 또는 탐색 범위 내 미구현',
              diverged: true,
              evidence: [{ id: doc('UL-RUN-004').id, basis: 'spec' }],
            },
          ],
        },
      ],
    };

    await store.saveExplanation(headCommit, explanationName, hybridExplanation);

    const validateRes = await spawnCli([
      'explain',
      '--validate',
      '--target',
      cloneDir,
      '--json',
    ]);
    const validateJson = parseSingleJsonOutput(validateRes, 'explain --validate --json');

    assert.equal(validateJson.mode, 'validate');
    assert.equal(validateJson.commit, headCommit);
    assert.equal(validateJson.ok, true);
    assert.deepEqual(validateJson.violations, [], 'Hybrid explanation must have 0 violations');
    assert.deepEqual(
      validateJson.warnings,
      [],
      `Expected 0 UL-EXP-007 consistency warnings, got: ${JSON.stringify(validateJson.warnings)}`,
    );
    assert.equal(validateJson.files.length, 1);
    assert.equal(validateJson.files[0].name, explanationName);
    assert.equal(validateJson.files[0].ok, true);
    assert.ok(validateJson.files[0].citedRecordIds.includes(doc('UL-ARCH-002').id));
    assert.ok(validateJson.files[0].citedRecordIds.includes(codeRecords.reviewCore.id));
    assert.ok(validateJson.files[0].citedRecordIds.includes(verdicts.archCoreSpec.id));
  });

  // -------------------------------------------------------------------------
  // 6. 정적 리포트(html/md) 생성 + startExplorerServer(127.0.0.1:0) 실 HTTP API 검증
  // -------------------------------------------------------------------------
  await t.test('6. report --format html/md 양방향 앵커·UL-* 포함 확인 및 startExplorerServer 127.0.0.1:0 /api/v1 검증', async () => {
    const archDoc = docRecordBySpecId.get('UL-ARCH-002');
    const archBehaviorAnchor = behaviorAnchorId('arch/pure-review-core');
    const archSpecAnchor = specAnchorId(archDoc.id);
    const archDocEvidenceAnchor = evidenceAnchorId(archDoc.id);
    const reviewCoreEvidenceAnchor = evidenceAnchorId(codeRecords.reviewCore.id);

    const expectedSpecIdsInReport = [
      'UL-ARCH-002',
      'UL-CLI-001',
      'UL-DATA-002',
      'UL-RUN-004',
      'UL-UI-007',
      'UL-ACC-003',
    ];

    // 6a. report --format html
    const htmlRes = await spawnCli([
      'report',
      '--format',
      'html',
      '--out',
      reportOutDir,
      '--target',
      cloneDir,
      '--json',
    ]);
    const htmlJson = parseSingleJsonOutput(htmlRes, 'report --format html --json');
    assert.equal(htmlJson.commit, headCommit);
    assert.equal(htmlJson.format, 'html');
    assert.equal(htmlJson.reportPath, join(reportOutDir, 'index.html'));
    assert.ok(htmlJson.byteLength > 0);
    assert.equal(htmlJson.warningsCount, 0);

    const htmlContent = readFileSync(htmlJson.reportPath, 'utf8');
    assert.ok(htmlContent.includes('unfold-lens/view-model/1'));
    assert.ok(htmlContent.includes(explanationTitle));
    assert.ok(htmlContent.includes('자기 적용 영역별 명세·구현·검증 판정 비교'));
    assert.ok(htmlContent.includes('Unfold Lens 자기 적용 검토 분기 흐름'));
    assert.ok(htmlContent.includes('data-shared-code="true"'), 'HTML report should collapse sharedCodeIds');
    for (const ulId of expectedSpecIdsInReport) {
      assert.ok(htmlContent.includes(ulId), `HTML report must contain ${ulId}`);
    }
    // 양방향 앵커 존재 확인 (동작 ↔ 명세 ↔ 근거)
    assert.ok(htmlContent.includes(`id="${archBehaviorAnchor}"`), 'HTML missing behavior anchor');
    assert.ok(htmlContent.includes(`id="${archSpecAnchor}"`), 'HTML missing spec anchor');
    assert.ok(htmlContent.includes(`id="${archDocEvidenceAnchor}"`), 'HTML missing doc evidence anchor');
    assert.ok(htmlContent.includes(`id="${reviewCoreEvidenceAnchor}"`), 'HTML missing code evidence anchor');
    assert.ok(htmlContent.includes(`href="#${archSpecAnchor}"`), 'HTML missing forward spec link');
    assert.ok(htmlContent.includes(`href="#${archBehaviorAnchor}"`), 'HTML missing reverse behavior link');
    assert.ok(htmlContent.includes(`href="#${reviewCoreEvidenceAnchor}"`), 'HTML missing code evidence link');

    // 6b. report --format md
    const mdRes = await spawnCli([
      'report',
      '--format',
      'md',
      '--out',
      reportOutDir,
      '--target',
      cloneDir,
      '--json',
    ]);
    const mdJson = parseSingleJsonOutput(mdRes, 'report --format md --json');
    assert.equal(mdJson.commit, headCommit);
    assert.equal(mdJson.format, 'md');
    assert.equal(mdJson.reportPath, join(reportOutDir, 'report.md'));
    assert.ok(mdJson.byteLength > 0);
    assert.equal(mdJson.warningsCount, 0);

    const mdContent = readFileSync(mdJson.reportPath, 'utf8');
    assert.ok(mdContent.includes(explanationTitle));
    assert.ok(mdContent.includes('자기 적용 영역별 명세·구현·검증 판정 비교'));
    assert.ok(mdContent.includes('Unfold Lens 자기 적용 검토 분기 흐름'));
    for (const ulId of expectedSpecIdsInReport) {
      assert.ok(mdContent.includes(ulId), `Markdown report must contain ${ulId}`);
    }
    assert.ok(mdContent.includes(`<a id="${archBehaviorAnchor}"></a>`), 'MD missing behavior anchor');
    assert.ok(mdContent.includes(`<a id="${archSpecAnchor}"></a>`), 'MD missing spec anchor');
    assert.ok(mdContent.includes(`<a id="${archDocEvidenceAnchor}"></a>`), 'MD missing doc evidence anchor');
    assert.ok(mdContent.includes(`(#${archSpecAnchor})`), 'MD missing forward spec link');
    assert.ok(mdContent.includes(`(#${archBehaviorAnchor})`), 'MD missing reverse behavior link');
    assert.ok(mdContent.includes(`(#${reviewCoreEvidenceAnchor})`), 'MD missing code evidence link');

    // 6c. startExplorerServer on 127.0.0.1:0
    const server = await startExplorerServer({
      store,
      host: '127.0.0.1',
      port: 0,
    });

    try {
      assert.equal(server.host, '127.0.0.1');
      assert.ok(server.port > 0);

      // GET /api/v1/commits/:commit/view-model
      const vmRes = await fetch(`${server.url}/api/v1/commits/${headCommit}/view-model`);
      assert.equal(vmRes.status, 200);
      const vmBody = await vmRes.json();
      assert.equal(vmBody.schemaVersion, VIEW_MODEL_SCHEMA_VERSION);
      assert.equal(vmBody.commit, headCommit);
      assert.equal(vmBody.statusCounts.behaviorsTotal, expectedBehaviors.length);
      assert.equal(vmBody.statusCounts.issuesCount, 0);
      assert.deepEqual(vmBody.statusCounts.specification, {
        linked: 7,
        unconfirmed: 1,
        'not-found-in-scope': 1,
        unknown: 0,
      });
      assert.deepEqual(vmBody.statusCounts.implementation, {
        linked: 6,
        unconfirmed: 1,
        'not-found-in-scope': 1,
        unknown: 1,
      });
      assert.deepEqual(vmBody.statusCounts.conformance, {
        pass: 3,
        fail: 0,
        conflict: 0,
        none: 6,
      });
      assert.equal(vmBody.explanations.length, 1);
      assert.ok(
        vmBody.sharedCodeIds.includes(codeRecords.reviewCore.id),
        'ViewModel sharedCodeIds must include shared review-core.ts code record',
      );

      // GET /api/v1/commits/:commit/specifications/:docId
      const specRes = await fetch(
        `${server.url}/api/v1/commits/${headCommit}/specifications/${encodeURIComponent(archDoc.id)}`,
      );
      assert.equal(specRes.status, 200);
      const specBody = await specRes.json();
      assert.equal(specBody.commit, headCommit);
      assert.equal(specBody.specification.specificationId, archDoc.id);
      assert.equal(specBody.specification.specId, 'UL-ARCH-002');
      assert.equal(specBody.specification.specRevision, 1);
      assert.deepEqual(specBody.specification.behaviorIds, ['arch/pure-review-core']);
      assert.ok(specBody.behaviors.some(b => b.id === 'arch/pure-review-core'));
      assert.ok(specBody.explanations.some(exp => exp.title === explanationTitle));

      // GET /api/v1/commits/:commit/evidence/:recordId/slice (doc + code)
      const docSliceRes = await fetch(
        `${server.url}/api/v1/commits/${headCommit}/evidence/${encodeURIComponent(archDoc.id)}/slice`,
      );
      assert.equal(docSliceRes.status, 200);
      const docSliceBody = await docSliceRes.json();
      assert.equal(docSliceBody.encoding, 'utf8');
      assert.equal(docSliceBody.recordId, archDoc.id);
      assert.equal(docSliceBody.kind, 'doc');
      assert.equal(docSliceBody.path, 'doc/spec/01-system-architecture.md');
      assert.deepEqual(docSliceBody.lines, parsedSpecById.get('UL-ARCH-002').lines);
      assert.ok(docSliceBody.text.includes('UL-ARCH-002'));

      const codeSliceRes = await fetch(
        `${server.url}/api/v1/commits/${headCommit}/evidence/${encodeURIComponent(codeRecords.reviewCore.id)}/slice`,
      );
      assert.equal(codeSliceRes.status, 200);
      const codeSliceBody = await codeSliceRes.json();
      assert.equal(codeSliceBody.encoding, 'utf8');
      assert.equal(codeSliceBody.recordId, codeRecords.reviewCore.id);
      assert.equal(codeSliceBody.kind, 'code');
      assert.equal(codeSliceBody.path, 'packages/core/src/review-core.ts');
      assert.ok(codeSliceBody.text.includes('export function reviewBehaviors'));

      // POST -> 405 Method Not Allowed (읽기 전용 경계 `UL-UI-007`)
      const postRes = await fetch(`${server.url}/api/v1/commits/${headCommit}/view-model`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mutate: true }),
      });
      assert.equal(postRes.status, 405);
      assert.equal(postRes.headers.get('allow'), 'GET');
      const postBody = await postRes.json();
      assert.equal(postBody.error.code, 'METHOD_NOT_ALLOWED');
    } finally {
      await server.close();
    }
  });

  // -------------------------------------------------------------------------
  // 7. 전체 작업 완료 후 임시 클론 저장소 무오염 최종 검증
  // -------------------------------------------------------------------------
  await t.test('7. 모든 CLI·API 작업 종료 후 임시 클론 git status가 !! .unfold-lens/ 단독임을 검증', () => {
    assert.equal(runGit(cloneDir, 'rev-parse', 'HEAD').trim(), headCommit);
    assertOnlyUnfoldLensIgnored(cloneDir, 'after all dogfood operations');
    assert.deepEqual(
      getGitStatusLines(REPO_ROOT),
      initialRepoStatus,
      'Dogfood test must never mutate the working repository',
    );
  });
});
