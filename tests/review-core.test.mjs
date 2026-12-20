import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SchemaError,
  defaultLinkId,
  isValidBehaviorId,
  isValidLinkId,
  reviewBehaviors,
} from '@unfold-lens/core';

const commit = 'a'.repeat(40);
const behavior = { id: 'empty-input', label: '빈 입력을 받는다' };
const spec = { id: 'spec', kind: 'doc', commit, at: { path: 'README.md', lines: [10, 10] }, limits: [] };
const code = { id: 'code', kind: 'code', commit, at: { path: 'src/main.rs', lines: [8, 11] }, limits: [] };
const run = { id: 'run', kind: 'observation', commit, at: { file: 'junit.xml', lines: [5, 5] }, limits: [] };
const specLink = { id: 'spec-link', kind: 'specification', behaviorId: behavior.id, targetId: spec.id,
  confidence: 'confirmed', evidenceIds: [spec.id], reason: '빈 입력의 결과가 명세에 적혀 있다.' };
const codeLink = { id: 'code-link', kind: 'implementation', behaviorId: behavior.id, targetId: code.id,
  confidence: 'confirmed', evidenceIds: [code.id], reason: '빈 입력을 처리하는 코드다.' };
const check = { id: 'test-check', kind: 'verdict', commit, criterion: { kind: 'test', label: 'empty_input' },
  condition: '빈 입력', evidenceIds: [run.id], outcome: 'pass', limits: [] };
const verifyLink = { id: 'test-link', kind: 'verification', behaviorId: behavior.id, targetId: check.id,
  confidence: 'confirmed', evidenceIds: [run.id], reason: '실행 결과에 테스트 통과가 기록됐다.' };
const base = { commit, behaviors: [behavior], evidence: [spec, code, run],
  verifications: [], links: [], specificationSearches: [] };

test('탐색 미완료와 범위 내 명세 미발견을 구분한다', () => {
  const search = { behaviorId: behavior.id, planned: ['README.md', 'docs/'],
    inspected: ['README.md'], state: 'partial' };
  const status = (...searches) => reviewBehaviors({ ...base, specificationSearches: searches }).behaviors[0].specification;
  assert.equal(status(), 'unknown');
  assert.equal(status(search), 'unknown');
  assert.equal(status({ ...search, state: 'complete' }), 'unknown');
  assert.equal(status({ ...search, state: 'failed', inspected: search.planned }), 'unknown');
  assert.equal(status({ behaviorId: behavior.id, planned: [], inspected: [], state: 'complete' }), 'unknown');
  assert.equal(status({ ...search, state: 'complete', inspected: search.planned }), 'not-found-in-scope');
});

test('테스트 통과, 추론한 명세 연결, 확인된 명세 부합은 서로 다르다', () => {
  const input = { ...base, verifications: [check], links: [specLink, verifyLink] };
  const row = reviewBehaviors(input).behaviors[0];
  assert.equal(row.verifications[0].outcome, 'pass');
  assert.deepEqual(row.conformance, []);
  const specCheck = { ...check, criterion: { kind: 'specification', specificationId: spec.id }, outcome: 'fail' };
  const actual = { ...input, verifications: [specCheck] };
  const inferred = reviewBehaviors({ ...actual, links: [{ ...specLink, confidence: 'inferred' }, verifyLink] }).behaviors[0];
  assert.equal(inferred.specification, 'unconfirmed');
  assert.deepEqual(inferred.conformance, []);
  assert.deepEqual(reviewBehaviors(actual).behaviors[0].conformance, [
    { verificationId: check.id, specificationId: spec.id, condition: '빈 입력', outcome: 'fail' },
  ]);
});

test('양방향 탐색은 같은 연결과 동일 커밋 원본을 사용한다', () => {
  const stale = { ...spec, id: 'stale', commit: 'b'.repeat(40) };
  const bad = { ...specLink, id: 'stale-link', targetId: stale.id, evidenceIds: [stale.id] };
  const input = { ...base, evidence: [...base.evidence, stale], links: [specLink, codeLink, bad] };
  const result = reviewBehaviors(input);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(reviewBehaviors(input), result);
  const reverseLink = result.bySpecification[0].links[0];
  const forward = result.behaviors.find(item => item.id === reverseLink.behaviorId);
  assert.strictEqual(forward.links[0], reverseLink);
  assert.deepEqual(forward.links, [reverseLink, codeLink]);
  assert.deepEqual(result.evidence.find(item => item.id === reverseLink.targetId).at, spec.at);
  assert.deepEqual(result.issues, [{ linkId: 'stale-link', problem: 'invalid-target' }]);
  assert.ok(!result.evidence.some(item => item.id === stale.id));
});

test('구현 연결은 확인, 추론, 범위 내 미발견, 미확인이 서로 다르다 (UL-DATA-016 / UL-ACC-001 rev 3)', () => {
  const implSearch = {
    behaviorId: behavior.id,
    planned: ['src/main.rs', 'src/parser.rs'],
    inspected: ['src/main.rs'],
    state: 'partial',
  };
  const completeSearch = { ...implSearch, inspected: implSearch.planned, state: 'complete' };
  const review = (links, implementationSearches) =>
    reviewBehaviors({ ...base, links, ...(implementationSearches !== undefined ? { implementationSearches } : {}) }).behaviors[0];

  assert.equal(review([], undefined).implementation, 'unknown');
  assert.deepEqual(review([], undefined).implementationSearches, []);
  assert.equal(review([], [implSearch]).implementation, 'unknown');
  assert.equal(review([], [{ ...implSearch, state: 'complete' }]).implementation, 'unknown');
  assert.equal(review([], [{ ...completeSearch, state: 'failed' }]).implementation, 'unknown');
  assert.equal(review([], [{ behaviorId: behavior.id, planned: [], inspected: [], state: 'complete' }]).implementation, 'unknown');
  assert.equal(review([], [completeSearch]).implementation, 'not-found-in-scope');
  assert.deepEqual(review([], [completeSearch]).implementationSearches, [completeSearch]);
  // 추론 후보가 있으면 범위 완료보다 unconfirmed가 우선한다.
  assert.equal(review([{ ...codeLink, confidence: 'inferred' }], [completeSearch]).implementation, 'unconfirmed');
  assert.equal(review([codeLink], [completeSearch]).implementation, 'linked');
});

test('검증 정의의 실행, 미실행 기록, 실행 여부 미확인을 구분한다', () => {
  const definition = { id: 'test-def', kind: 'code', commit, at: { path: 'tests/empty.rs', lines: [3, 9] }, limits: [] };
  const checkLink = { id: 'check-link', kind: 'check', behaviorId: behavior.id, targetId: definition.id,
    confidence: 'confirmed', evidenceIds: [definition.id], reason: '빈 입력을 넣고 결과를 검사하는 테스트다.' };
  const specCheck = { ...check, criterion: { kind: 'specification', specificationId: spec.id } };
  const row = (...verdicts) => reviewBehaviors({ ...base, evidence: [...base.evidence, definition],
    verifications: verdicts, links: [specLink, checkLink, ...(verdicts.length ? [verifyLink] : [])] }).behaviors[0];
  assert.deepEqual(row().checks, [{ definitionId: definition.id, state: 'unknown', verificationIds: [] }]);
  // 정의와 이어지지 않은 판정은 그 정의의 실행으로 세지 않는다.
  assert.equal(row(specCheck).checks[0].state, 'unknown');
  const skipped = row({ ...specCheck, definitionId: definition.id, outcome: 'not-run' });
  assert.deepEqual(skipped.checks, [{ definitionId: definition.id, state: 'not-run', verificationIds: [check.id] }]);
  assert.deepEqual(skipped.conformance, []);
  const executed = row({ ...specCheck, definitionId: definition.id });
  assert.equal(executed.checks[0].state, 'executed');
  assert.equal(executed.conformance[0].outcome, 'pass');
});

test('증명은 검증 연결의 대상이 되며 sorryAx 포함 시 complete: false를 강제한다 (UL-DATA-014)', () => {
  const proof = { id: 'proof', kind: 'proof', commit, at: { theorem: 'Empty.returns_error', axioms: [], complete: true }, limits: [] };
  const proofLink = { ...verifyLink, id: 'proof-link', targetId: proof.id, evidenceIds: [proof.id],
    reason: '빈 입력의 결과를 명제로 증명했다.' };
  const wrong = { ...proofLink, id: 'wrong-link', targetId: code.id };
  const result = reviewBehaviors({ ...base, evidence: [...base.evidence, proof], links: [proofLink, wrong] });
  assert.deepEqual(result.behaviors[0].proofs, [proof]);
  assert.deepEqual(result.behaviors[0].verifications, []);
  assert.deepEqual(result.issues, [{ linkId: 'wrong-link', problem: 'invalid-target' }]);

  // 증명이 어떤 명세 조항에 부합하는지는 그 증명을 근거로 든 판정이 적는다.
  const byProof = { ...check, id: 'proof-check', criterion: { kind: 'specification', specificationId: spec.id },
    evidenceIds: [proof.id] };
  const row = reviewBehaviors({ ...base, evidence: [...base.evidence, proof], verifications: [byProof],
    links: [specLink, { ...verifyLink, targetId: byProof.id }] }).behaviors[0];
  assert.equal(row.conformance[0].outcome, 'pass');

  // sorryAx가 포함된 증명은 complete: false여야만 허용된다.
  const incompleteProof = {
    id: 'proof-sorry', kind: 'proof', commit,
    at: { theorem: 'Empty.partial', axioms: ['sorryAx'], complete: false }, limits: [],
  };
  const incompleteRow = reviewBehaviors({
    ...base,
    evidence: [...base.evidence, incompleteProof],
    links: [{ ...proofLink, id: 'proof-sorry-link', targetId: incompleteProof.id, evidenceIds: [incompleteProof.id] }],
  }).behaviors[0];
  assert.deepEqual(incompleteRow.proofs, [incompleteProof]);

  const invalidTrueProof = {
    id: 'proof-bad-true', kind: 'proof', commit,
    at: { theorem: 'Empty.lying', axioms: ['propext', 'sorryAx'], complete: true }, limits: [],
  };
  assert.throws(() => reviewBehaviors({ ...base, evidence: [...base.evidence, invalidTrueProof] }), SchemaError);

  const invalidMissingCompleteProof = {
    id: 'proof-bad-missing', kind: 'proof', commit,
    at: { theorem: 'Empty.missing', axioms: ['sorryAx'] }, limits: [],
  };
  assert.throws(() => reviewBehaviors({ ...base, evidence: [...base.evidence, invalidMissingCompleteProof] }), SchemaError);
});

test('verdict.platform을 verifications와 conformance에 그대로 보존·전달한다 (UL-DATA-008)', () => {
  const darwinVerdict = {
    ...check,
    id: 'v-darwin',
    criterion: { kind: 'specification', specificationId: spec.id },
    platform: 'darwin-arm64',
    outcome: 'pass',
  };
  const linuxVerdict = {
    ...check,
    id: 'v-linux',
    criterion: { kind: 'specification', specificationId: spec.id },
    platform: 'linux-amd64',
    outcome: 'fail',
  };
  const result = reviewBehaviors({
    ...base,
    verifications: [darwinVerdict, linuxVerdict],
    links: [
      specLink,
      { ...verifyLink, id: 'verify-darwin', targetId: darwinVerdict.id },
      { ...verifyLink, id: 'verify-linux', targetId: linuxVerdict.id },
    ],
  });
  const row = result.behaviors[0];
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.deepEqual(row.verifications.map(v => v.platform), ['darwin-arm64', 'linux-amd64']);
  assert.deepEqual(row.conformance, [
    { verificationId: 'v-darwin', specificationId: spec.id, condition: '빈 입력', platform: 'darwin-arm64', outcome: 'pass' },
    { verificationId: 'v-linux', specificationId: spec.id, condition: '빈 입력', platform: 'linux-amd64', outcome: 'fail' },
  ]);
  // 플랫폼이 서로 다르면 conformanceConflicts로 취급하지 않는다.
  assert.deepEqual(row.conformanceConflicts, []);

  // 빈 문자열 및 비문자열 platform은 SchemaError로 거부한다.
  assert.throws(() => reviewBehaviors({
    ...base,
    verifications: [{ ...darwinVerdict, platform: '   ' }],
  }), SchemaError);
  assert.throws(() => reviewBehaviors({
    ...base,
    verifications: [{ ...darwinVerdict, platform: /** @type {any} */ (123) }],
  }), SchemaError);
});

test('동일 (specificationId, condition, platform)의 pass/fail 공존 시 conformanceConflicts를 산출한다 (UL-DATA-007 rev 3)', () => {
  const passLinux = {
    ...check, id: 'v-pass-linux',
    criterion: { kind: 'specification', specificationId: spec.id },
    platform: 'linux-amd64', outcome: 'pass',
  };
  const failLinux = {
    ...check, id: 'v-fail-linux',
    criterion: { kind: 'specification', specificationId: spec.id },
    platform: 'linux-amd64', outcome: 'fail',
  };
  const passAgnostic = {
    ...check, id: 'v-pass-any',
    criterion: { kind: 'specification', specificationId: spec.id },
    outcome: 'pass',
  };
  const failAgnostic = {
    ...check, id: 'v-fail-any',
    criterion: { kind: 'specification', specificationId: spec.id },
    outcome: 'fail',
  };
  const notRunLinux = {
    ...check, id: 'v-not-run-linux',
    criterion: { kind: 'specification', specificationId: spec.id },
    platform: 'linux-amd64', outcome: 'not-run',
  };

  const result = reviewBehaviors({
    ...base,
    verifications: [passLinux, failLinux, passAgnostic, failAgnostic, notRunLinux],
    links: [
      specLink,
      { ...verifyLink, id: 'l-1', targetId: passLinux.id },
      { ...verifyLink, id: 'l-2', targetId: failLinux.id },
      { ...verifyLink, id: 'l-3', targetId: passAgnostic.id },
      { ...verifyLink, id: 'l-4', targetId: failAgnostic.id },
      { ...verifyLink, id: 'l-5', targetId: notRunLinux.id },
    ],
  });
  const row = result.behaviors[0];
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  // 모든 개별 pass/fail conformance를 덮어쓰지 않고 보존한다.
  assert.equal(row.conformance.length, 4);
  assert.deepEqual(row.conformanceConflicts, [
    {
      specificationId: spec.id,
      condition: '빈 입력',
      platform: 'linux-amd64',
      passVerificationIds: ['v-pass-linux'],
      failVerificationIds: ['v-fail-linux'],
    },
    {
      specificationId: spec.id,
      condition: '빈 입력',
      passVerificationIds: ['v-pass-any'],
      failVerificationIds: ['v-fail-any'],
    },
  ]);
});

test('Behavior 슬러그·condition·origin, Link.id 슬러그·defaultLinkId, 중복 ID SchemaError를 검증한다', () => {
  const richBehavior = {
    id: 'cli/review-empty_input',
    label: '빈 입력을 검토한다',
    condition: '입력이 비어 있을 때',
    origin: { kind: 'doc', recordId: spec.id, note: 'README 10줄에서 추출' },
  };
  const derivedLinkId = defaultLinkId(
    richBehavior.id,
    'specification',
    'ev_32f95ad1a45f12f6d31bef545860c858b09487e4515612cd99194516bbd4a7d5',
  );
  assert.equal(derivedLinkId, 'cli/review-empty_input:specification:ev_32f95ad1a45f');
  assert.ok(isValidBehaviorId(richBehavior.id));
  assert.ok(isValidLinkId(derivedLinkId));

  const res = reviewBehaviors({
    ...base,
    behaviors: [richBehavior],
    links: [{ ...specLink, id: derivedLinkId, behaviorId: richBehavior.id }],
  });
  assert.equal(res.behaviors[0].condition, richBehavior.condition);
  assert.deepEqual(res.behaviors[0].origin, richBehavior.origin);
  assert.deepEqual(res.issues, []);

  // 잘못된 Behavior 슬러그, 빈 condition, 잘못된 origin, 잘못된 Link.id 슬러그는 SchemaError(코드 3)
  assert.throws(() => reviewBehaviors({ ...base, behaviors: [{ id: 'Bad Slug!', label: 'x' }] }), SchemaError);
  assert.throws(() => reviewBehaviors({ ...base, behaviors: [{ ...behavior, condition: '  ' }] }), SchemaError);
  assert.throws(() => reviewBehaviors({
    ...base,
    behaviors: [{ ...behavior, origin: { kind: /** @type {any} */ ('invalid') } }],
  }), SchemaError);
  assert.throws(() => reviewBehaviors({
    ...base,
    links: [{ ...specLink, id: 'Invalid Link ID' }],
  }), SchemaError);

  // 중복 ID는 SchemaError(코드 3)
  assert.throws(() => reviewBehaviors({ ...base, behaviors: [behavior, behavior] }),
    err => err instanceof SchemaError && err.exitCode === 3);
  assert.throws(() => reviewBehaviors({ ...base, evidence: [spec, spec] }), SchemaError);
  assert.throws(() => reviewBehaviors({ ...base, verifications: [check, check] }), SchemaError);
  assert.throws(() => reviewBehaviors({ ...base, links: [specLink, specLink] }), SchemaError);
});

test('연결 문제 검사 우선순위(unknown-behavior > invalid-target > invalid-evidence > missing-reason)를 따른다', () => {
  const result = reviewBehaviors({
    ...base,
    links: [
      { ...specLink, id: 'l-unknown-beh', behaviorId: 'missing-beh', targetId: 'missing', evidenceIds: [], reason: '' },
      { ...specLink, id: 'l-bad-target', targetId: code.id, evidenceIds: [], reason: '' },
      { ...specLink, id: 'l-bad-ev', evidenceIds: [], reason: '' },
      { ...specLink, id: 'l-no-reason', reason: '   ' },
    ],
  });
  assert.deepEqual(result.issues, [
    { linkId: 'l-unknown-beh', problem: 'unknown-behavior' },
    { linkId: 'l-bad-target', problem: 'invalid-target' },
    { linkId: 'l-bad-ev', problem: 'invalid-evidence' },
    { linkId: 'l-no-reason', problem: 'missing-reason' },
  ]);
});
