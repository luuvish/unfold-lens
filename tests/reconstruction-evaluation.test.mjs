import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAnalysisReview, buildAnalysis, evaluateAnalysis, SchemaError } from '@unfold-lens/core';

const commit = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const spec = id => ({ id, area: 'spec', kind: 'requirement', name: id });
const verification = (id, kind = 'test') => ({ id, area: 'verification', kind, name: id });
const items = [
  ...['S2', 'S3', 'S4', 'PERF-1', 'PERF-2'].map(spec),
  { id: 'I3', area: 'implementation', kind: 'behavior', name: '거절' },
  { id: 'I4', area: 'implementation', kind: 'behavior', name: '승인' },
  verification('V1'), verification('V2'), verification('V4'),
  verification('A1', 'assertion'), verification('rule', 'check'),
  verification('theorem', 'proof'), verification('review', 'audit'),
];
const source = '검증 계획 1판 D';
const scope = { source: '인수 계획 J', complete: true };
const run = (id, itemId, options = {}) => ({
  id, itemId, commit, environment: 'H', status: 'passed', report: '보고서 8', event: '12', ...options,
});
const e1 = run('E1', 'V1', { observed: '거절', condition: '6' });
const e2 = run('E2', 'V2', { observed: '승인', condition: '5', report: '보고서 9', event: '4' });
const duty = (id, specId, procedureIds, options = {}) => ({
  id, specId, procedureIds, method: 'test', environment: 'H', source, ...options,
});
const obligations = [
  duty('O1', 'S2', ['V1'], { expected: '거절', condition: '6' }),
  duty('O2', 'S3', [], { condition: '6' }),
  duty('O3', 'S4', ['V2'], { expected: '승인', condition: '5' }),
];
const plan = {
  scope, obligations,
  decisions: [
    { id: 'D1', subject: '같은 수량', source: 'G', choice: '거절' },
    { id: 'D2', subject: '같은 수량', source: 'G', choice: '승인', supersedes: 'D1', commits: [commit] },
  ],
  criteria: [
    { id: 'C1', obligationIds: ['O1'], implementationIds: ['I3'], rule: 'all', source },
    { id: 'C2', obligationIds: ['O3'], implementationIds: ['I4'], decisionId: 'D2', rule: 'all', source },
    { id: 'C3', obligationIds: ['O2'], candidateIds: ['I3'], rule: 'all', source },
  ],
  stages: [
    { id: 'G2', after: ['G1'], criterionIds: ['C3'], rule: 'all', source },
    { id: 'G1', criterionIds: ['C1', 'C2'], rule: 'all', source },
  ],
  tasks: [
    { id: 'W0', title: '목표', scope: 'goal', stageIds: [], source },
    { id: 'W1', title: '응답', scope: 'included', stageIds: ['G1'], rule: 'all', source, reported: '구현 완료' },
    { id: 'W2', title: '기록 보호', scope: 'included', stageIds: ['G2'], rule: 'all', source },
    { id: 'W3', title: '고객 알림', scope: 'held', stageIds: [], source: '발송 정책 미결정' },
  ],
};
const evaluate = (runs, p = plan) => evaluateAnalysis({ items, commit, runs, plan: p });
const ratio = metric => [metric.numerator, metric.denominator];

test('AT-07 절차 정의, 미수행, 시작 오류, 시험 결과와 명세 판정을 구별한다', () => {
  const empty = evaluateAnalysis({ items, commit, runs: [] });
  assert.ok(empty.procedures.every(p => p.execution === 'unknown' && p.method !== 'assertion'));
  assert.equal(empty.coverage.linked.denominator, null);
  const records = [run('skip', 'V2', { status: 'skipped' }), run('err', 'rule', { status: 'error' }),
    { ...e1, expected: '승인', status: 'failed' }];
  const result = evaluate(records);
  assert.equal(result.procedures.find(p => p.itemId === 'V2').execution, 'skipped');
  assert.equal(result.procedures.find(p => p.itemId === 'rule').execution, 'error');
  assert.equal(result.obligations[0].status, 'met');
  assert.deepEqual(ratio(result.coverage.tests), [0, 1]);
  assert.equal(result.obligations[1].reason, 'unlinked');
  assert.equal(result.obligations[2].status, 'unknown');
  assert.equal(evaluate([{ ...e1, observed: '승인' }]).obligations[0].status, 'unmet');
  assert.equal(evaluate([{ ...e1, observed: undefined }]).obligations[0].status, 'unknown');
});

test('AT-07 증명 전제와 미완료 상태, 감사 표본 밖의 미확인 범위를 유지한다', () => {
  const evidence = [
    { runId: 'P', source, proof: { assumptions: ['모델 A'], remaining: ['정리 B'] } },
    { runId: 'A', source, audit: { population: 10, sampled: 3, selection: '최근 세 건' } },
  ];
  const result = evaluate([run('P', 'theorem'), run('A', 'review')], {
    scope, evidence, obligations: [
      duty('theorem', 'S2', ['theorem'], { method: 'proof' }),
      duty('population', 'S2', ['review'], { method: 'audit' }),
      duty('sample', 'S2', ['review'], { method: 'audit', auditScope: 'sample' }),
      duty('extra', 'S2', ['review'], { method: 'audit', requirement: 'not-applicable' }),
      duty('pending', 'S2', [], { method: 'proof', requirement: 'unreviewed' }),
    ],
  });
  assert.deepEqual(result.evidence, evidence);
  assert.equal(result.obligations[0].assessments[0].reason, 'incomplete-proof');
  assert.equal(result.obligations[1].assessments[0].reason, 'partial-sample');
  assert.equal(result.obligations[2].status, 'met');
  assert.deepEqual(ratio(result.coverage.satisfied), [1, 3]);
});

test('AT-08 다른 판본, 환경, 조건의 수행과 같은 조건에서 상충한 사건을 보존한다', () => {
  const history = [{ ...e1, commit: previous }, { ...e1, id: 'os', environment: 'other' },
    { ...e1, id: 'input', condition: '7' }];
  const duty = evaluate(history).obligations[0];
  assert.equal(duty.status, 'unknown');
  assert.equal(duty.reason, 'no-applicable-run');
  assert.deepEqual(duty.excluded.map(e => e.reason), ['commit', 'environment', 'condition']);
  assert.equal(history[0].status, 'passed');
  const conflict = evaluate([e1, { ...e1, id: 'opposite', event: '13', observed: '승인' }, e2]);
  assert.equal(conflict.obligations[0].status, 'conflict');
  assert.deepEqual(conflict.obligations[0].runIds, ['E1', 'opposite']);
  assert.equal(conflict.tasks[1].status, 'conflict');
});

test('AT-09 적용 판본과 단계별 선행 조건을 평가하고 보고·진입·수행·통과를 구분한다', () => {
  const a1 = evaluate([e1]);
  const a2 = evaluate([e1, e2]);
  assert.deepEqual(a1.decisions.map(d => d.status), ['superseded', 'current']);
  assert.equal(a1.tasks[1].reported, '구현 완료');
  assert.equal(a1.tasks[1].status, 'unknown');
  assert.equal(a1.stages[0].entry, 'unknown');
  assert.equal(a2.tasks[1].status, 'met');
  assert.equal(a2.stages[0].entry, 'eligible');
  assert.equal(a2.stages[0].execution, 'unknown');
  assert.equal(a2.tasks[2].status, 'unknown');
  const later = structuredClone(plan);
  later.decisions[1].commits = [previous];
  const revision = evaluate([e1, e2], later);
  assert.deepEqual(revision.decisions.map(d => d.status), ['current', 'outside']);
  assert.deepEqual(revision.criteria[0], a2.criteria[0]);
  assert.equal(revision.criteria[1].status, 'unknown');
  assert.equal(revision.tasks[1].status, 'unknown');
  const cycle = structuredClone(plan);
  cycle.stages[1].after = ['G2'];
  assert.ok(evaluate([e1, e2], cycle).stages.every(s => s.entry === 'unresolved' && s.status === 'unknown'));
});

test('AT-09 대안 조건, 명시되지 않은 결합 규칙, 선행 단계 실패를 구별한다', () => {
  const failure = { ...e2, observed: '거절' };
  const changed = structuredClone(plan);
  assert.equal(evaluate([e1, failure], changed).stages[0].entry, 'blocked');
  changed.stages[1].rule = 'any';
  assert.equal(evaluate([e1, failure], changed).tasks[1].status, 'met');
  delete changed.stages[1].rule;
  assert.equal(evaluate([e1, e2], changed).tasks[1].status, 'unknown');
});

test('AT-10 A1과 A2의 모집단을 대조하고 불완전한 분모를 계산에서 제외한다', () => {
  const metrics = ['tasks', 'implementation', 'linked', 'satisfied', 'tests'];
  const a1 = evaluate([e1]).coverage;
  const a2 = evaluate([e1, e2]).coverage;
  assert.deepEqual(metrics.map(k => ratio(a1[k])), [[0,2], [2,3], [2,3], [1,3], [1,1]]);
  assert.deepEqual(metrics.map(k => ratio(a2[k])), [[1,2], [2,3], [2,3], [2,3], [2,2]]);
  assert.deepEqual(a2.excludedTasks, [{ id: 'W0', reason: 'goal' }, { id: 'W3', reason: 'held' }]);
  assert.deepEqual(a2.satisfied.remaining, ['O2']);
  assert.equal(a2.code.denominator, null);
  assert.equal(a2.execution.denominator, null);
  assert.equal(a2.execution.reason, 'unlinked-obligations');
  assert.equal(evaluate([e1], { ...plan, scope: { source, complete: false } }).coverage.tasks.denominator, null);
});

test('AT-10 같은 수행을 중복 반입하거나 여러 의무에서 인용해도 한 번만 센다', () => {
  const files = [{ path: 'doc.md', text: '규정' }, { path: 'test.ts', text: '시험' }];
  const snapshot = buildAnalysis(commit, files, {
    limits: [], relations: [], items: [spec('S2'), verification('V1')].map(({ id, ...item }, i) =>
      ({ ...item, key: id, path: files[i].path, group: '출고', start: 1, end: 1 })),
  });
  const [s, v] = snapshot.items;
  const patch = {
    reason: source, runs: [{ ...e1, itemId: v.id }],
    plan: { scope, obligations: [duty('A', s.id, [v.id], { expected: '거절' }), duty('B', s.id, [v.id], { expected: '거절' })] },
  };
  const first = applyAnalysisReview(snapshot, patch);
  const next = applyAnalysisReview(first, patch);
  assert.equal(first.id, next.id);
  assert.deepEqual(ratio(evaluateAnalysis(next).coverage.tests), [1, 1]);
  assert.deepEqual(ratio(evaluateAnalysis(next).coverage.satisfied), [2, 2]);
});

const measurement = (id, runId, low, p95, high, load = 10) => ({
  id, runId, metricId: 'LAT', source, boundary: 'client', unit: 'ms', load, warmup: 20, errors: 0,
  samples: [...Array(20).fill(999), ...Array(5).fill(high), ...Array(90).fill(low), ...Array(5).fill(p95)],
});
const measurementPlan = {
  ...plan,
  metrics: [{ id: 'LAT', source, implementationId: 'I3', procedureId: 'V4', environment: 'HP',
    condition: '6', percentile: 95, unit: 'ms', boundary: 'client', load: 10, warmup: 20, sampleCount: 100 }],
  measurements: [
    measurement('LAT-B', 'B', 130, 170, 230),
    measurement('LAT-T', 'T', 140, 190, 260),
    measurement('LAT-R', 'R', 120, 160, 220, 5),
  ],
  performance: [
    { id: 'OV1', specId: 'PERF-1', metricId: 'LAT', source, operator: '<=', limit: 200, basis: 'absolute' },
    { id: 'OV2', specId: 'PERF-2', metricId: 'LAT', source, operator: '<=', limit: 10, basis: 'changePercent', baselineCommit: previous },
  ],
  criteria: [...plan.criteria, { id: 'C4', source, obligationIds: ['OV1', 'OV2'], rule: 'all' }],
  stages: [...plan.stages, { id: 'G3', source, criterionIds: ['C4'], rule: 'all' }],
  tasks: [...plan.tasks, { id: 'W4', source, scope: 'included', category: 'performance', stageIds: ['G3'], title: '응답 시간', rule: 'all' }],
};
const measurementRuns = [e1, e2, ...['B', 'T', 'R'].map(id =>
  run(id, 'V4', { environment: 'HP', condition: '6', commit: id === 'B' ? previous : commit }))];

test('AT-11 예열 제외 후 백분위, 절대 판정과 증가율, 기능·성능 집계를 분리한다', () => {
  const before = structuredClone(measurementPlan);
  const result = evaluate(measurementRuns, measurementPlan);
  assert.deepEqual(measurementPlan, before);
  assert.deepEqual(result.measurements.map(m => m.value), [170, 190, 160]);
  assert.equal(result.measurements[1].rank, 95);
  assert.deepEqual(result.measurements[2].reasons, ['load']);
  assert.deepEqual(result.performance.map(r => r.status), ['met', 'unmet']);
  assert.equal(result.performance[1].value.toFixed(1), '11.8');
  assert.equal(result.tasks[4].status, 'unmet');
  assert.deepEqual(ratio(result.coverage.measured), [2, 2]);
  assert.deepEqual(ratio(result.coverage.performance), [1, 2]);
  assert.deepEqual(result.coverage.tasks, evaluate([e1, e2]).coverage.tasks);
  assert.deepEqual(ratio(result.coverage.implementation), [2, 3]);
});

test('AT-12 기준 없음·0, 부하 차이, 예열 제외 후 표본 누락이나 오류를 따로 판정한다', () => {
  for (const reason of ['missing-baseline', 'zero-baseline']) {
    const variant = structuredClone(measurementPlan);
    if (reason === 'missing-baseline') variant.measurements.shift();
    else variant.measurements[0].samples.fill(0);
    const result = evaluate(measurementRuns, variant);
    assert.deepEqual(result.performance.map(r => r.status), ['met', 'unknown']);
    assert.equal(result.performance[1].reason, reason);
  }
  for (const reason of ['sample-count', 'sample-errors', 'unit', 'boundary', 'warmup']) {
    const variant = structuredClone(measurementPlan);
    const target = variant.measurements[1];
    if (reason === 'sample-count') target.samples.pop();
    else if (reason === 'sample-errors') target.errors++;
    else if (reason === 'warmup') target.warmup--;
    else target[reason] = 'other';
    const result = evaluate(measurementRuns, variant);
    assert.ok(result.measurements[1].reasons.includes(reason));
    assert.deepEqual(result.performance.map(r => r.status), ['unknown', 'unknown']);
    assert.deepEqual(ratio(result.coverage.measured), [0, 2]);
  }
});

test('잘못된 참조·자료형·단언 단독 수행을 거부하고 외부 입력값을 오류에 노출하지 않는다', () => {
  const bad = [
    null, { obligations: true }, { token: 'private-value' }, { obligations: [obligations[0], obligations[0]] },
    { obligations: [duty('X', 'V1', ['V2'])] }, { obligations: [duty('X', 'S2', ['A1'])] },
    { tasks: [{ ...plan.tasks[0], stageIds: ['private-value'] }] },
    { ...measurementPlan, measurements: [{ ...measurementPlan.measurements[0], samples: [-5] }] },
    { ...measurementPlan, metrics: [{ ...measurementPlan.metrics[0], percentile: 101 }] },
  ];
  for (const p of bad) assert.throws(() => evaluate(measurementRuns, p),
    err => err instanceof SchemaError && !err.message.includes('private-value'));
  assert.throws(() => evaluate([run('invalid', 'A1')]), SchemaError);
});
