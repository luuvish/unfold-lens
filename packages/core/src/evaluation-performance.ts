import { byId, type EvaluationInput, type ParsedPlan } from './evaluation-plan.js';

/** 계획의 조건과 실제 측정 조건을 각각 보존한다. 유효성 검사는 한계값과 독립적이다. */
export function evaluatePerformance(input: EvaluationInput, plan: ParsedPlan) {
  const runs = byId(input.runs);
  const metrics = byId(plan.metrics);
  const measurements = plan.measurements.map(({ samples, ...m }) => {
    const run = runs.get(m.runId)!;
    const metric = metrics.get(m.metricId)!;
    const reasons: string[] = [];
    if (run.status === 'error' || run.status === 'skipped') reasons.push(run.status);
    if (run.environment !== metric.environment) reasons.push('environment');
    if (run.condition !== metric.condition) reasons.push('condition');
    for (const key of ['unit', 'load', 'boundary', 'warmup'] as const) {
      if (metric[key] !== m[key]) reasons.push(key);
    }
    const values = samples.slice(m.warmup).sort((a, b) => a - b);
    if (values.length !== metric.sampleCount) reasons.push('sample-count');
    if (m.errors) reasons.push('sample-errors');
    // 가장 가까운 순위 방식. 유효성 판정에서 제외한 측정도 계산 근거를 추적할 수 있다.
    const rank = Math.ceil(metric.percentile * values.length / 100);
    const value = rank > 0 ? values[rank - 1] : null;
    return {
      ...m, commit: run.commit, environment: run.environment, condition: run.condition ?? null,
      sampleCount: values.length, rank, value, reasons, valid: reasons.length === 0,
      reportedMatches: m.reported === undefined || value === null ? null : m.reported === value,
    };
  });
  const performance = plan.performance.map(r => {
    const rows = measurements.filter(m => m.metricId === r.metricId);
    const targets = rows.filter(m => m.valid && m.commit === input.commit);
    const bases = rows.filter(m => m.valid && m.commit === r.baselineCommit);
    const target = targets.length === 1 ? targets[0] : null;
    const base = bases.length === 1 ? bases[0] : null;
    // 측정이 여러 번이면 채택 규칙 없이 임의로 고르거나 백분위를 평균하지 않는다.
    let value = target?.value ?? null;
    let reason = target ? null : targets.length ? 'ambiguous-target' : 'missing-target';
    if (r.basis === 'changePercent' && value !== null) {
      if (!base || base.value === null || base.value === 0) {
        reason = base ? 'zero-baseline' : bases.length ? 'ambiguous-baseline' : 'missing-baseline';
        value = null;
      } else {
        value = (value - base.value) / base.value * 100;
        if (!Number.isFinite(value)) {
          reason = 'non-finite-change';
          value = null;
        }
      }
    }
    const met = value !== null && (r.operator === '<=' ? value <= r.limit : value >= r.limit);
    const status = value === null ? 'unknown' as const : met ? 'met' as const : 'unmet' as const;
    const runIds = [...new Set(rows.filter(m => m.commit === input.commit).map(m => m.runId))];
    return {
      ...r, runIds, measurementIds: rows.map(m => m.id),
      targetId: target?.id ?? null, baselineId: base?.id ?? null,
      value, reason, status, measured: value !== null,
    };
  });
  return { metrics: plan.metrics, measurements, performance };
}
