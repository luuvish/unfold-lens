import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CorruptionError,
  SCHEMA_VERSIONS,
  SchemaError,
  defaultLinkId,
  isValidBehaviorId,
  isValidLinkId,
  isValidPosixRelativePath,
  normalizePosixRelativePath,
  recordId,
  validateBehaviorsFile,
  validateEnvConfigFile,
  validateExplanationFile,
  validateImportManifest,
  validateLinksFile,
  validatePosixRelativePath,
  validateRecord,
  validateReviewInput,
  validateScenarioFile,
  validateSearchesFile,
} from '@unfold-lens/core';

const commit = 'a'.repeat(40);
const sha256 = 'f'.repeat(64);
const env = {
  os: 'darwin',
  arch: 'arm64',
  runner: 'local',
  emulated: false,
  toolchains: { node: 'v24.0.0' },
};

function makeRecord(body) {
  return { id: recordId(body), ...body };
}

test('POSIX 상대 경로 정규화 및 검증이 .. 탈출과 절대 경로를 차단한다 (UL-DATA-003)', () => {
  assert.equal(normalizePosixRelativePath('./src//core/record.ts'), 'src/core/record.ts');
  assert.equal(normalizePosixRelativePath('src\\core\\record.ts'), 'src/core/record.ts');
  assert.equal(normalizePosixRelativePath('src/sub/../record.ts/'), 'src/record.ts');

  for (const bad of ['', '.', './', '..', '../secret', 'a/../../secret', '/etc/passwd', 'C:\\repo\\a.ts', 'a\0b']) {
    assert.throws(() => normalizePosixRelativePath(bad), SchemaError);
    assert.throws(() => validatePosixRelativePath(bad), SchemaError);
  }

  assert.ok(isValidPosixRelativePath('packages/core/src/record.ts'));
  assert.equal(validatePosixRelativePath('packages/core/src/record.ts'), 'packages/core/src/record.ts');
  for (const unnormalized of ['./a.ts', 'a//b.ts', 'a/b/', 'a\\b.ts', 'a/../b.ts']) {
    assert.equal(isValidPosixRelativePath(unnormalized), false);
    assert.throws(() => validatePosixRelativePath(unnormalized), SchemaError);
  }
});

test('Behavior 및 Link 슬러그와 defaultLinkId 규칙을 검증한다 (UL-DATA-013, UL-DATA-018)', () => {
  assert.ok(isValidBehaviorId('empty-input'));
  assert.ok(isValidBehaviorId('coffman_graham_layer_bound'));
  assert.ok(isValidBehaviorId('cli/review-empty-input'));
  assert.ok(isValidBehaviorId('a'));
  assert.equal(isValidBehaviorId(''), false);
  assert.equal(isValidBehaviorId('-leading'), false);
  assert.equal(isValidBehaviorId('Upper'), false);
  assert.equal(isValidBehaviorId('has space'), false);
  assert.equal(isValidBehaviorId('a..b'), false);

  assert.ok(isValidLinkId('empty-input:specification:ev_32f95ad1a45f'));
  assert.equal(isValidLinkId(':bad'), false);
  assert.equal(isValidLinkId('bad:'), false);

  const generated = defaultLinkId('cli/review', 'verification', 'ev_084d59da61c92d4f6089c7aa96c5f5deb293094148f51c2c183edcbe42316437');
  assert.equal(generated, 'cli/review:verification:ev_084d59da61c9');
  assert.ok(isValidLinkId(generated));
  assert.throws(() => defaultLinkId('Bad Slug', 'specification', 'ev_1234'), SchemaError);
});

test('8종 레코드 스키마 검증과 verifyId CorruptionError 검사가 동작한다', () => {
  const indexRec = makeRecord({
    kind: 'index', commit, limits: [],
    at: {
      tool: 'scip-typescript', version: '0.3.0', command: ['scip-typescript', 'index'],
      exitCode: 0, startedAt: '2026-12-20T05:00:00Z',
      directory: `index/${commit}/any/scip`, platform: 'any', environment: env,
    },
  });
  const buildRec = makeRecord({
    kind: 'build', commit, limits: [],
    at: {
      tool: 'cargo', version: '1.97.1', command: ['cargo', 'build', '--locked'],
      exitCode: 0, startedAt: '2026-12-20T05:01:00Z',
      directory: `build/${commit}/darwin-arm64/default`, platform: 'darwin-arm64',
      configuration: 'default', environment: env,
    },
  });
  const runRec = makeRecord({
    kind: 'run', commit, from: buildRec.id, limits: [],
    at: {
      tool: 'node', version: 'v24.0.0', command: ['node', 'app.js'],
      exitCode: 0, startedAt: '2026-12-20T05:02:00Z', finishedAt: '2026-12-20T05:02:01Z',
      directory: `runs/${commit}/empty/20261220T050200Z`, scenario: 'empty',
      env: { TZ: 'UTC' }, environment: env,
    },
  });
  const codeRec = makeRecord({
    kind: 'code', commit, from: indexRec.id, limits: [],
    at: { path: 'src/main.ts', lines: [1, 10], symbol: 'main', roles: ['definition'] },
  });
  const docInternal = makeRecord({
    kind: 'doc', commit, limits: [],
    at: { path: 'docs/spec/01.md', lines: [1, 5], specId: 'UL-ARCH-001', specRevision: 1 },
  });
  const docExternal = makeRecord({
    kind: 'doc', commit, limits: [],
    at: { url: 'https://example.org/spec', version: '1.0', section: '2.1' },
  });
  const obsLines = makeRecord({
    kind: 'observation', commit, from: runRec.id, limits: [],
    at: { file: 'process/stdout', lines: [1, 2] },
  });
  const obsPointer = makeRecord({
    kind: 'observation', commit, from: runRec.id, limits: [],
    at: { file: 'out.json', pointer: '/children/0' },
  });
  const obsSignal = makeRecord({
    kind: 'observation', commit, from: runRec.id, limits: [],
    at: { file: 'sim/wave.vcd', signal: 'top.clk', timeRange: [0, 100], timeUnit: 'ns' },
  });
  const obsCoverage = makeRecord({
    kind: 'observation', commit, from: runRec.id, limits: [],
    at: { file: 'cov/lcov.info', coveredPath: 'src/main.ts', coveredLines: [1, 2, 5] },
  });
  const proofComplete = makeRecord({
    kind: 'proof', commit, limits: [],
    at: { theorem: 'Main.safe', axioms: ['propext'], complete: true, path: 'Proofs/Main.lean', lines: [10, 20] },
  });
  const proofExtern = makeRecord({
    kind: 'proof', commit, limits: ['implemented_by를 사용하므로 논리 증명과 실행을 분리해 본다.'],
    at: { theorem: 'Main.fast', axioms: [], complete: true, usesImplementedByOrExtern: true },
  });
  const verdictRec = makeRecord({
    kind: 'verdict', commit, from: runRec.id, limits: [],
    criterion: { kind: 'specification', specificationId: docInternal.id },
    condition: '빈 입력', evidenceIds: [obsLines.id],
    definitionId: codeRec.id, platform: 'darwin-arm64', outcome: 'pass',
  });

  for (const rec of [
    indexRec, buildRec, runRec, codeRec, docInternal, docExternal,
    obsLines, obsPointer, obsSignal, obsCoverage, proofComplete, proofExtern, verdictRec,
  ]) {
    assert.equal(validateRecord(rec, { verifyId: true }).id, rec.id);
  }

  // 해시 변조 시 CorruptionError(종료 코드 3)
  assert.throws(
    () => validateRecord({ ...codeRec, limits: ['tampered'] }, { verifyId: true }),
    err => err instanceof CorruptionError && err.exitCode === 3,
  );
  // observation에 from 누락 또는 위치 필드 누락 시 SchemaError
  assert.throws(() => validateRecord(makeRecord({
    kind: 'observation', commit, limits: [], at: { file: 'process/stdout', lines: [1, 1] },
  })), SchemaError);
  assert.throws(() => validateRecord(makeRecord({
    kind: 'observation', commit, from: runRec.id, limits: [], at: { file: 'process/stdout' },
  })), SchemaError);
  // proof sorryAx + complete: true 거부, usesImplementedByOrExtern + 빈 limits 거부
  assert.throws(() => validateRecord(makeRecord({
    kind: 'proof', commit, limits: [], at: { theorem: 'T', axioms: ['sorryAx'], complete: true },
  })), SchemaError);
  assert.throws(() => validateRecord(makeRecord({
    kind: 'proof', commit, limits: [], at: { theorem: 'T', axioms: [], complete: true, usesImplementedByOrExtern: true },
  })), SchemaError);
  // verdict에 at 필드가 있으면 거부
  assert.throws(() => validateRecord(makeRecord({
    ...verdictRec, at: { invalid: true },
  })), SchemaError);
});

test('ReviewInput, EnvConfigFile, ScenarioFile, ImportManifest, ExplanationFile, reviews/* 파일을 검증한다', () => {
  const input = {
    commit, behaviors: [], links: [], evidence: [], verifications: [],
    implementationSearches: [], specificationSearches: [],
  };
  assert.equal(validateReviewInput(input).commit, commit);
  assert.throws(() => validateReviewInput({ ...input, commit: 'bad' }), SchemaError);

  const envConfig = {
    schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
    defaultProfile: 'linux-ci',
    allowedEnvKeys: ['RUST_LOG'],
    plugins: ['unfold-lens-adapter-rust'],
    cacheRoot: 'C:\\Users\\ci\\AppData\\Local\\unfold-lens\\work',
    profiles: {
      'linux-ci': {
        runner: 'container',
        platform: 'linux-amd64',
        toolchainProvider: 'uv',
        image: 'docker.io/library/rust@sha256:' + sha256,
        timeoutMs: 60000,
        env: { RUST_BACKTRACE: '1' },
      },
    },
  };
  assert.equal(validateEnvConfigFile(envConfig).defaultProfile, 'linux-ci');
  assert.throws(() => validateEnvConfigFile({ ...envConfig, defaultProfile: 'missing' }), SchemaError);
  assert.throws(() => validateEnvConfigFile({
    ...envConfig,
    profiles: { bad: { runner: 'local', timeoutMs: 0 } },
  }), SchemaError);

  const scenario = {
    schemaVersion: SCHEMA_VERSIONS.SCENARIO,
    id: 'empty-input',
    label: '빈 입력 시나리오',
    behaviorIds: ['empty-input'],
    command: ['node', 'dist/cli.js'],
    inputs: ['fixtures/empty.json'],
    expected: ['fixtures/empty.expected.json'],
    timeoutMs: 5000,
  };
  assert.equal(validateScenarioFile(scenario).id, 'empty-input');
  assert.throws(() => validateScenarioFile({ ...scenario, inputs: ['../escape.json'] }), SchemaError);
  assert.throws(() => validateScenarioFile({ ...scenario, id: 'Bad_Slug' }), SchemaError);

  const manifest = {
    schemaVersion: SCHEMA_VERSIONS.IMPORT_MANIFEST,
    commit,
    createdAt: '2026-12-20T05:00:00Z',
    platforms: ['linux-amd64'],
    records: [
      { id: 'ev_' + sha256, path: `records/${commit}/ev_${sha256}.json`, sha256 },
    ],
    artifacts: [
      { path: `runs/${commit}/empty/20261220T050000Z/process/stdout`, sha256, byteLength: 42 },
    ],
  };
  assert.equal(validateImportManifest(manifest).commit, commit);
  assert.throws(() => validateImportManifest({
    ...manifest,
    artifacts: [{ path: '../outside', sha256, byteLength: 1 }],
  }), SchemaError);
  assert.throws(() => validateImportManifest({
    ...manifest,
    createdAt: 'not-a-timestamp',
  }), SchemaError);

  const explanation = {
    schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
    title: '설명',
    commit,
    sentences: [{ text: '문장', evidence: [{ id: 'ev_' + sha256, basis: 'verdict' }] }],
  };
  assert.equal(validateExplanationFile(explanation).title, '설명');
  assert.throws(() => validateExplanationFile({
    ...explanation,
    sentences: [{ text: '문장', evidence: [{ id: 'ev_' + sha256, basis: 'invalid' }] }],
  }), SchemaError);

  assert.equal(validateBehaviorsFile({
    schemaVersion: SCHEMA_VERSIONS.BEHAVIORS,
    commit,
    behaviors: [{ id: 'empty-input', label: '빈 입력' }],
  }).behaviors.length, 1);

  assert.equal(validateLinksFile({
    schemaVersion: SCHEMA_VERSIONS.LINKS,
    commit,
    links: [{
      id: 'empty-input:specification:ev_1234',
      behaviorId: 'empty-input',
      kind: 'specification',
      targetId: 'ev_' + sha256,
      confidence: 'confirmed',
      evidenceIds: ['ev_' + sha256],
      reason: '명세에 정의됨',
    }],
  }).links.length, 1);

  assert.equal(validateSearchesFile({
    schemaVersion: SCHEMA_VERSIONS.SEARCHES,
    commit,
    specificationSearches: [],
    implementationSearches: [{ behaviorId: 'empty-input', planned: ['src/'], inspected: ['src/'], state: 'complete' }],
  }).implementationSearches.length, 1);
});
