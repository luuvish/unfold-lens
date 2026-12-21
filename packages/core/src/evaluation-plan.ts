import { SchemaError } from './errors.js';
import type { AnalysisItem, AnalysisRun, AnalysisRelation } from './analysis.js';

export interface EvaluationInput {
  readonly schema?: string;
  readonly relations?: readonly AnalysisRelation[];
  readonly commit: string;
  readonly items: readonly Pick<AnalysisItem, 'id' | 'area' | 'kind' | 'name' | 'criterion'>[];
  readonly runs: readonly AnalysisRun[];
  readonly plan?: unknown;
}

function invalid(path: string, reason: string): never {
  // 입력 원문과 외부 키에는 민감한 자료가 포함될 수 있다.
  throw new SchemaError(`${path}: ${reason}`, { path });
}

type Reader<T> = (value: unknown, path: string) => T;
type Fields = Record<string, Reader<unknown>>;
type ReadFields<S extends Fields> = {
  [K in keyof S as undefined extends ReturnType<S[K]> ? never : K]: ReturnType<S[K]>
} & {
  [K in keyof S as undefined extends ReturnType<S[K]> ? K : never]?: ReturnType<S[K]>
};

function record<S extends Fields>(fields: S): Reader<ReadFields<S>> {
  return (value, path) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, '객체가 필요합니다.');
    if (Object.keys(value).some(k => !Object.hasOwn(fields, k))) invalid(path, '알 수 없는 필드입니다.');
    const row = value as Record<string, unknown>;
    const entries = Object.entries(fields).map(([k, read]) =>
      [k, read(Object.hasOwn(row, k) ? row[k] : undefined, `${path}.${k}`)] as const);
    return Object.fromEntries(entries.filter(([, v]) => v !== undefined)) as ReadFields<S>;
  };
}

function optional<T>(read: Reader<T>): Reader<T | undefined> {
  return (v, p) => v === undefined ? undefined : read(v, p);
}

function list<T>(read: Reader<T>): Reader<T[]> {
  return (v, p) => {
    if (!Array.isArray(v)) invalid(p, '배열이 필요합니다.');
    return Array.from(v, (x, i) => read(x, `${p}[${i}]`));
  };
}

function rows<S extends Fields>(fields: S): Reader<ReadFields<S>[]> {
  const read = list(record(fields));
  return (v, p) => v === undefined ? [] : read(v, p);
}

function oneOf<const T extends string>(...choices: T[]): Reader<T> {
  return (v, p) => choices.find(c => c === v) ?? invalid(p, `다음 중 하나를 지정하세요. ${choices.join(', ')}`);
}

const text: Reader<string> = (v, p) =>
  typeof v === 'string' && v.trim().length > 0 ? v : invalid(p, '빈 문자열을 허용하지 않습니다.');
const finite: Reader<number> = (v, p) =>
  typeof v === 'number' && Number.isFinite(v) ? v : invalid(p, '유한한 수가 필요합니다.');
const nonNegative: Reader<number> = (v, p) => {
  const value = finite(v, p);
  return value >= 0 ? value : invalid(p, '음수는 허용하지 않습니다.');
};
const count: Reader<number> = (v, p) => {
  const value = nonNegative(v, p);
  return Number.isSafeInteger(value) ? value : invalid(p, '0 이상 정수가 필요합니다.');
};
const positiveCount: Reader<number> = (v, p) => count(v, p) || invalid(p, '양의 정수가 필요합니다.');
const bool: Reader<boolean> = (v, p) => typeof v === 'boolean' ? v : invalid(p, '참·거짓을 지정하세요.');
const ids: Reader<string[]> = (v, p) => {
  const result = list(text)(v, p);
  if (new Set(result).size !== result.length) invalid(p, '참조가 중복되었습니다.');
  return result;
};

const rule = optional(oneOf('all', 'any'));
const identified = { id: text, source: text };
const measurementConditions = { boundary: text, unit: text, load: nonNegative, warmup: count };

// 분석 대상의 동작에 대한 추론을 허용하지 않는다. 이 표는 검토한 대응과 그 근거만 받는다.
const readPlan = record({
  scope: optional(record({ source: text, complete: bool })),
  obligations: rows({
    ...identified, specId: text, method: oneOf('test', 'check', 'proof', 'audit'),
    environment: text, condition: optional(text), expected: optional(text), procedureIds: ids,
    requirement: optional(oneOf('required', 'supplemental', 'not-applicable', 'unreviewed', 'unknown')),
    testScope: optional(oneOf('unit', 'integration', 'e2e')),
    checks: optional(list(record({ procedureId: text, assertionId: text, reason: text }))),
    auditScope: optional(oneOf('sample', 'population')),
  }),
  evidence: rows({
    runId: text, source: text,
    proof: optional(record({ assumptions: list(text), remaining: list(text) })),
    audit: optional(record({ population: positiveCount, sampled: positiveCount, selection: text })),
  }),
  decisions: rows({
    ...identified, subject: text, choice: text, commits: optional(ids), supersedes: optional(text),
  }),
  criteria: rows({
    ...identified, obligationIds: ids, rule, decisionId: optional(text),
    implementationIds: optional(ids), candidateIds: optional(ids),
  }),
  stages: rows({ ...identified, criterionIds: ids, after: optional(ids), rule }),
  tasks: rows({
    ...identified, title: text, scope: oneOf('included', 'goal', 'held', 'excluded'),
    category: optional(oneOf('feature', 'performance')), stageIds: ids, rule, reported: optional(text),
  }),
  metrics: rows({
    ...identified, ...measurementConditions, implementationId: text, procedureId: text,
    environment: text, condition: text, percentile: positiveCount, sampleCount: positiveCount,
  }),
  measurements: rows({
    ...identified, ...measurementConditions, metricId: text, runId: text,
    samples: list(nonNegative), errors: count, reported: optional(nonNegative),
  }),
  performance: rows({
    ...identified, specId: text, metricId: text, operator: oneOf('<=', '>='), limit: finite,
    basis: oneOf('absolute', 'changePercent'), baselineCommit: optional(text),
  }),
});

export type ParsedPlan = ReturnType<typeof readPlan>;
/** 공개 JSON 계약에서는 생략한 목록을 빈 배열로 해석한다. */
export type EvaluationPlan = Partial<ParsedPlan>;

export function byId<T extends { id: string }>(entries: readonly T[]): Map<string, T> {
  const map = new Map(entries.map(row => [row.id, row]));
  if (map.size !== entries.length) invalid('evaluation', '같은 종류의 ID가 중복되었습니다.');
  return map;
}

function checked<T>(index: ReadonlyMap<string, T>, id: string, field: string): T {
  return index.get(id) ?? invalid(field, '존재하지 않는 ID입니다.');
}

export function parseEvaluationPlan(input: EvaluationInput): ParsedPlan {
  const plan = readPlan(input.plan === undefined ? {} : input.plan, 'plan');
  const items = byId(input.items);
  const runs = byId(input.runs);
  const decisions = byId(plan.decisions);
  const obligations = byId([...plan.obligations, ...plan.performance]);
  const metrics = byId(plan.metrics);
  const criteria = byId(plan.criteria);
  const stages = byId(plan.stages);
  byId(plan.tasks);
  byId(plan.measurements);
  const item = (id: string, area: AnalysisItem['area']) => {
    const result = checked(items, id, area);
    if (result.area !== area) invalid(area, '항목의 영역이 맞지 않습니다.');
    return result;
  };
  const requireApplicable = (id: string) => {
    const state = item(id, 'spec').criterion?.state;
    if (input.schema === 'unfold-lens/analysis/2' && state && !['accepted', 'unknown'].includes(state)) {
      invalid('specId', '참고·제안·보류·대체 원문을 필수 조건으로 집계할 수 없습니다.');
    }
  };
  const method = (id: string) => item(id, 'verification').kind;
  for (const run of input.runs) {
    if (!['test', 'check', 'proof', 'audit'].includes(method(run.itemId))) {
      invalid('runs.itemId', '검증 절차가 필요합니다.');
    }
  }
  for (const o of plan.obligations) {
    if (!o.requirement || o.requirement === 'required') requireApplicable(o.specId);
    else item(o.specId, 'spec');
    if (o.procedureIds.some(id => method(id) !== o.method)) invalid('obligations', '검증 방법이 맞지 않습니다.');
    if (o.testScope && o.method !== 'test') invalid('testScope', '시험의 대상 범위만 지정할 수 있습니다.');
    for (const check of o.checks ?? []) {
      if (o.method !== 'test' || !o.procedureIds.includes(check.procedureId) || method(check.assertionId) !== 'assertion'
        || !input.relations?.some(r => r.kind === 'contains' && r.origin === 'extractor' && r.state === 'confirmed'
          && r.from === check.procedureId && r.to === check.assertionId)) {
        invalid('obligations.checks', '해당 시험에 속한 단언과 채택 사유가 필요합니다.');
      }
    }
    if (o.auditScope && o.method !== 'audit') invalid('auditScope', '감사 의무에만 적용할 수 있습니다.');
  }
  const annotated = new Set<string>();
  for (const e of plan.evidence) {
    const kind = method(checked(runs, e.runId, 'evidence').itemId);
    if (annotated.has(e.runId) || (!e.proof && !e.audit) || (e.proof && kind !== 'proof') ||
        (e.audit && (kind !== 'audit' || e.audit.sampled > e.audit.population))) {
      invalid('evidence', '증명 전제 또는 감사 표본과 수행 기록을 확인하세요.');
    }
    annotated.add(e.runId);
  }
  for (const d of plan.decisions) {
    if (d.supersedes && checked(decisions, d.supersedes, 'supersedes').subject !== d.subject) {
      invalid('supersedes', '같은 적용 대상에서만 결정을 대체할 수 있습니다.');
    }
  }
  for (const c of plan.criteria) {
    for (const id of c.obligationIds) checked(obligations, id, 'criterion.obligationIds');
    if (c.decisionId) checked(decisions, c.decisionId, 'criterion.decisionId');
    for (const id of [...(c.implementationIds ?? []), ...(c.candidateIds ?? [])]) item(id, 'implementation');
    if (c.candidateIds?.some(id => c.implementationIds?.includes(id))) {
      invalid('criteria', '같은 구현을 후보와 확정으로 동시에 지정할 수 없습니다.');
    }
  }
  for (const s of plan.stages) {
    for (const id of s.criterionIds) checked(criteria, id, 'stage.criterionIds');
    for (const id of s.after ?? []) checked(stages, id, 'stage.after');
  }
  for (const t of plan.tasks) for (const id of t.stageIds) checked(stages, id, 'task.stageIds');
  for (const metric of plan.metrics) {
    item(metric.implementationId, 'implementation');
    if (method(metric.procedureId) !== 'test' || metric.percentile > 100) {
      invalid('metrics', '시험 절차와 백분위 1~100을 지정하세요.');
    }
  }
  for (const m of plan.measurements) {
    const run = checked(runs, m.runId, 'measurement.runId');
    if (checked(metrics, m.metricId, 'measurement.metricId').procedureId !== run.itemId) {
      invalid('measurements', '측정 대상과 수행 절차가 맞지 않습니다.');
    }
  }
  for (const r of plan.performance) {
    requireApplicable(r.specId);
    checked(metrics, r.metricId, 'performance.metricId');
    if ((r.basis === 'changePercent') !== Boolean(r.baselineCommit)) {
      invalid('performance', '증가율 기준일 때만 기준 판본을 지정하세요.');
    }
  }
  return plan;
}
