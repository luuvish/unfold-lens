import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reviewBehaviors } from '../src/review-core.ts';

const commit = 'a'.repeat(40);
const behavior = { id: 'empty-input', label: '빈 입력을 받는다' };
const spec = { id: 'spec', kind: 'doc', commit, at: { path: 'README.md', lines: [10, 10] } };
const code = { id: 'code', kind: 'code', commit, at: { path: 'src/main.rs', lines: [8, 11] } };
const run = { id: 'run', kind: 'observation', commit, at: { file: 'junit.xml', lines: [5, 5] } };
const specLink = { id: 'spec-link', kind: 'specification', behaviorId: behavior.id, targetId: spec.id,
  confidence: 'confirmed', evidenceIds: [spec.id], reason: '빈 입력의 결과가 명세에 적혀 있다.' };
const codeLink = { id: 'code-link', kind: 'implementation', behaviorId: behavior.id, targetId: code.id,
  confidence: 'confirmed', evidenceIds: [code.id], reason: '빈 입력을 처리하는 코드다.' };
const check = { id: 'test-check', commit, criterion: { kind: 'test', label: 'empty_input' },
  condition: '빈 입력', evidenceIds: [run.id], outcome: 'pass' };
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
