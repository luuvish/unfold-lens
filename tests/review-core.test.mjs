import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewBehaviors } from '../src/review-core.ts';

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
  const search = { behaviorId: behavior.id, planned: ['README.md', 'doc/'],
    inspected: ['README.md'], state: 'partial' };
  const status = (...searches) => reviewBehaviors({ ...base, specificationSearches: searches }).behaviors[0].specification;
  assert.equal(status(), 'unknown');
  assert.equal(status(search), 'unknown');
  assert.equal(status({ ...search, state: 'complete' }), 'unknown');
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
  assert.deepEqual(forward.links, [reverseLink, codeLink]);
  assert.deepEqual(result.evidence.find(item => item.id === reverseLink.targetId).at, spec.at);
  assert.deepEqual(result.issues, [{ linkId: 'stale-link', problem: 'invalid-target' }]);
  assert.ok(!result.evidence.some(item => item.id === stale.id));
});

test('구현 연결은 확인, 추론, 없음이 서로 다르다', () => {
  const status = (...links) => reviewBehaviors({ ...base, links }).behaviors[0].implementation;
  assert.equal(status(), 'unknown');
  assert.equal(status({ ...codeLink, confidence: 'inferred' }), 'unconfirmed');
  assert.equal(status(codeLink), 'linked');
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

test('증명은 검증 연결의 대상이 된다', () => {
  const proof = { id: 'proof', kind: 'proof', commit, at: { theorem: 'Empty.returns_error', axioms: [] }, limits: [] };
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
});
