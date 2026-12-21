import type { AnalysisRun } from './analysis.js';
import { byId, parseEvaluationPlan, type EvaluationInput, type ParsedPlan } from './evaluation-plan.js';
import { evaluatePerformance } from './evaluation-performance.js';

export type { EvaluationInput, EvaluationPlan } from './evaluation-plan.js';

type Verdict = 'met' | 'unmet' | 'unknown' | 'conflict';
type Execution = 'executed' | 'skipped' | 'error' | 'unknown';
type Obligation = ParsedPlan['obligations'][number];
type Evidence = ParsedPlan['evidence'][number];
type Judgment = { id: string; status: Verdict; runIds: string[] };

function execution(runs: AnalysisRun[]): Execution {
  if (runs.some(r => r.status === 'passed' || r.status === 'failed')) return 'executed';
  if (runs.some(r => r.status === 'error')) return 'error';
  return runs.length ? 'skipped' : 'unknown';
}

function assess(run: AnalysisRun, duty: Obligation, evidence?: Evidence) {
  const unknown = (reason: string) => ({ runId: run.id, status: 'unknown' as const, reason });
  if (run.status === 'skipped' || run.status === 'error') return unknown(run.status);
  if (duty.method === 'proof') {
    if (!evidence?.proof) return unknown('missing-premises');
    if (evidence.proof.remaining.length) return unknown('incomplete-proof');
  }
  if (duty.method === 'audit') {
    if (!evidence?.audit) return unknown('missing-sample');
    const { sampled, population } = evidence.audit;
    if (duty.auditScope !== 'sample' && sampled < population) return unknown('partial-sample');
  }
  // 절차 자체의 통과 여부와 명세가 기대한 관찰값의 일치 여부를 구분한다.
  if (duty.expected !== undefined && run.observed === undefined) return unknown('missing-observation');
  const met = duty.expected === undefined ? run.status === 'passed' : run.observed === duty.expected;
  return {
    runId: run.id, status: met ? 'met' as const : 'unmet' as const,
    reason: duty.expected === undefined ? 'procedure-verdict' : 'observation',
  };
}

function evaluateVerification(input: EvaluationInput, plan: ParsedPlan) {
  const annotations = new Map(plan.evidence.map(e => [e.runId, e]));
  const grouped = new Map<string, AnalysisRun[]>();
  for (const run of input.runs) {
    const rows = grouped.get(run.itemId) ?? [];
    rows.push(run);
    grouped.set(run.itemId, rows);
  }
  const procedures = input.items
    .filter(i => i.area === 'verification' && ['test', 'check', 'proof', 'audit'].includes(i.kind))
    .map(item => {
      const runs = grouped.get(item.id) ?? [];
      const current = runs.filter(r => r.commit === input.commit);
      return {
        itemId: item.id, method: item.kind, execution: execution(current),
        runIds: current.map(r => r.id),
        excluded: runs.filter(r => r.commit !== input.commit).map(r => ({ runId: r.id, reason: 'commit' })),
      };
    });
  const obligations = plan.obligations.map(o => {
    const required = o.requirement ?? 'required';
    const excluded: { runId: string; reason: string }[] = [];
    const applicable = o.procedureIds.flatMap(id => grouped.get(id) ?? []).filter(run => {
      const reason = run.commit !== input.commit ? 'commit'
        : run.environment !== o.environment ? 'environment'
        : o.condition !== undefined && o.condition !== run.condition ? 'condition' : null;
      if (reason) excluded.push({ runId: run.id, reason });
      return !reason;
    });
    const assessments = applicable.map(r =>
      input.schema === 'unfold-lens/analysis/2' && o.method === 'test' && o.expected === undefined
        && (r.status === 'passed' || r.status === 'failed') && !o.checks?.some(c => c.procedureId === r.itemId)
        ? { runId: r.id, status: 'unknown' as const, reason: 'missing-check' }
        : assess(r, o, annotations.get(r.id)));
    const verdicts = new Set(assessments.map(a => a.status));
    const eligible = required === 'required' || required === 'supplemental';
    let status: Verdict = 'unknown';
    if (eligible && verdicts.has('met')) status = verdicts.has('unmet') ? 'conflict' : 'met';
    else if (eligible && verdicts.has('unmet')) status = 'unmet';
    const reason = !eligible ? required : !o.procedureIds.length ? 'unlinked'
      : !applicable.length ? excluded.length ? 'no-applicable-run' : 'missing-run'
      : status === 'conflict' ? 'contradiction' : status === 'unknown' ? 'inconclusive' : null;
    return {
      ...o, requirement: required, status, reason, execution: execution(applicable),
      runIds: applicable.map(r => r.id), excluded, assessments,
    };
  });
  return { procedures, obligations, evidence: plan.evidence };
}

function combine(values: Verdict[], rule?: 'all' | 'any'): Verdict {
  if (!rule || !values.length) return 'unknown';
  if (rule === 'all' && values.includes('unmet')) return 'unmet';
  if (rule === 'any' && values.includes('met')) return 'met';
  if (values.includes('conflict')) return 'conflict';
  if (values.includes('unknown')) return 'unknown';
  return rule === 'all' ? 'met' : 'unmet';
}

function evaluateDecisions(commit: string, plan: ParsedPlan) {
  const applicable = plan.decisions.filter(d => !d.commits || d.commits.includes(commit));
  const applicableIds = new Set(applicable.map(d => d.id));
  const replaced = new Set(applicable.map(d => d.supersedes));
  const active = applicable.filter(d => !replaced.has(d.id));
  const counts = new Map<string, number>();
  for (const d of active) counts.set(d.subject, (counts.get(d.subject) ?? 0) + 1);
  return plan.decisions.map(d => {
    const status = !applicableIds.has(d.id) ? 'outside' : !counts.has(d.subject) ? 'conflict'
      : replaced.has(d.id) ? 'superseded' : counts.get(d.subject) === 1 ? 'current' : 'conflict';
    return { ...d, status };
  });
}

function evaluateProgress(input: EvaluationInput, plan: ParsedPlan, judgments: Judgment[]) {
  const decisions = evaluateDecisions(input.commit, plan);
  const decisionMap = byId(decisions);
  const byDuty = byId(judgments);
  const runs = byId(input.runs);
  const criteria = plan.criteria.map(c => {
    const decision = c.decisionId ? decisionMap.get(c.decisionId)!.status : null;
    const eligible = decision === null || decision === 'current';
    const duties = c.obligationIds.map(id => byDuty.get(id)!);
    const runIds = [...new Set(duties.flatMap(d => d.runIds))];
    const status: Verdict = eligible ? combine(duties.map(d => d.status), c.rule) : 'unknown';
    return { ...c, status, decision, runIds, implemented: eligible && !!c.implementationIds?.length };
  });
  const byCriterion = byId(criteria);
  const stageResult = (s: ParsedPlan['stages'][number], parents: Verdict[], cyclic = false) => {
    const entry = cyclic ? 'unresolved' : parents.includes('unmet') ? 'blocked'
      : parents.every(p => p === 'met') ? 'eligible' : 'unknown';
    const conditions = s.criterionIds.map(id => byCriterion.get(id)!);
    const runIds = [...new Set(conditions.flatMap(c => c.runIds))];
    const status: Verdict = entry === 'eligible' ? combine(conditions.map(c => c.status), s.rule) : 'unknown';
    return { ...s, entry, runIds, execution: execution(runIds.map(id => runs.get(id)!)), status };
  };
  // 계획 배열의 순서에 의존하지 않는다. 순환 또는 그에 의존한 조건은 별도 표시한다.
  const resolved = new Map<string, ReturnType<typeof stageResult>>();
  const pending = byId(plan.stages);
  while (pending.size) {
    const before = pending.size;
    for (const [id, stage] of pending) {
      const after = stage.after ?? [];
      if (!after.every(k => resolved.has(k))) continue;
      resolved.set(id, stageResult(stage, after.map(k => resolved.get(k)!.status)));
      pending.delete(id);
    }
    if (before === pending.size) break;
  }
  const stages = plan.stages.map(s => resolved.get(s.id) ?? stageResult(s, [], true));
  const stageMap = byId(stages);
  const tasks = plan.tasks.map(t => {
    const status: Verdict = t.scope === 'included'
      ? combine(t.stageIds.map(id => stageMap.get(id)!.status), t.rule) : 'unknown';
    return { ...t, status };
  });
  return { decisions, criteria, stages, tasks };
}

function coverage(
  complete: boolean,
  totals: string[],
  hits: string[],
  reason = 'incomplete-scope',
) {
  const members = [...new Set(totals)];
  const selected = new Set(hits);
  const confirmed = members.filter(id => selected.has(id));
  return {
    members, confirmed, remaining: members.filter(id => !selected.has(id)),
    numerator: confirmed.length, denominator: complete ? members.length : null,
    reason: !complete ? reason : members.length ? null : 'no-targets',
  };
}

function evaluateCoverage(
  input: EvaluationInput,
  plan: ParsedPlan,
  duties: ReturnType<typeof evaluateVerification>['obligations'],
  progress: ReturnType<typeof evaluateProgress>,
  performance: ReturnType<typeof evaluatePerformance>['performance'],
) {
  const complete = plan.scope?.complete === true;
  const tasks = progress.tasks.filter(t => t.scope === 'included' && t.category !== 'performance');
  const featureStages = new Set(tasks.flatMap(t => t.stageIds));
  const featureCriteria = new Set(progress.stages.filter(s => featureStages.has(s.id)).flatMap(s => s.criterionIds));
  const criteria = progress.criteria.filter(c => featureCriteria.has(c.id));
  const required = duties.filter(o => o.requirement === 'required');
  const linked = required.filter(o => o.procedureIds.length > 0);
  const trials = new Set(required.filter(o => o.method === 'test').flatMap(o => o.runIds));
  const tests = input.runs.filter(r => trials.has(r.id) && (r.status === 'passed' || r.status === 'failed'));
  const combination = (id: string, env: string) => JSON.stringify([id, env]);
  const procedureIds = linked.flatMap(o => o.procedureIds.map(id => combination(id, o.environment)));
  const runs = byId(input.runs);
  const executed = linked.flatMap(o => o.runIds.map(id => runs.get(id)!)
    .filter(r => r.status === 'passed' || r.status === 'failed')
    .map(r => combination(r.itemId, r.environment)));
  const ids = (rows: { id: string }[]) => rows.map(r => r.id);
  return {
    scope: plan.scope ?? null,
    excludedTasks: progress.tasks.filter(t => !tasks.includes(t))
      .map(t => ({ id: t.id, reason: t.scope === 'included' ? 'performance' : t.scope })),
    tasks: coverage(complete, ids(tasks), ids(tasks.filter(t => t.status === 'met'))),
    implementation: coverage(complete, ids(criteria), ids(criteria.filter(c => c.implemented))),
    linked: coverage(complete, ids(required), ids(linked)),
    satisfied: coverage(complete, ids(required), ids(required.filter(o => o.status === 'met'))),
    tests: coverage(complete, ids(tests), ids(tests.filter(r => r.status === 'passed'))),
    execution: coverage(complete && linked.length === required.length, procedureIds, executed,
      complete ? 'unlinked-obligations' : 'incomplete-scope'),
    code: coverage(false, [], [], 'no-instrumentation'),
    measured: coverage(complete, ids(performance), ids(performance.filter(p => p.measured))),
    performance: coverage(complete, ids(performance), ids(performance.filter(p => p.status === 'met'))),
  };
}

/** 현재 분석 판본에 적용할 수 있는 근거를 판정한다. 입력과 과거 기록은 수정하지 않는다. */
export function evaluateAnalysis(input: EvaluationInput) {
  const plan = parseEvaluationPlan(input);
  const verification = evaluateVerification(input, plan);
  const perf = evaluatePerformance(input, plan);
  const progress = evaluateProgress(input, plan, [...verification.obligations, ...perf.performance]);
  return {
    ...verification, ...perf, ...progress,
    coverage: evaluateCoverage(input, plan, verification.obligations, progress, perf.performance),
  };
}
