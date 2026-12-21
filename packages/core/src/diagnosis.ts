import { analysisId, criterionStates, type AnalysisSnapshot } from './analysis.js';
import type { evaluateAnalysis } from './evaluation.js';

type Evaluation = ReturnType<typeof evaluateAnalysis>;
type Aspect = 'program' | 'component' | 'feature' | 'scenario';

function index<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (!map.has(id)) map.set(id, []);
    map.get(id)!.push(row);
  }
  return (id: string) => map.get(id) ?? [];
}

const unique = (values: string[]) => [...new Set(values)];

/** 원문 판본과 외부 계획은 별도 근거다. 단순 포함·호출 관계를 의미 대응으로 전파하지 않는다. */
export function diagnose(snapshot: AnalysisSnapshot, evaluation: Evaluation) {
  const { items, relations } = snapshot;
  const { obligations, criteria, performance, procedures } = evaluation;
  const byId = new Map(items.map(i => [i.id, i]));
  const from = index(relations, r => r.from);
  const to = index(relations, r => r.to);
  const duties = index(obligations, o => o.specId);
  const goals = index(performance, p => p.specId);
  const metrics = new Map(evaluation.metrics.map(m => [m.id, m]));
  const criteriaFor = index(criteria.flatMap(c => c.obligationIds.map(id => ({ id, c }))), row => row.id);
  const byProcedure = index(obligations.flatMap(o => o.procedureIds.map(id => ({ id, o }))), row => row.id);
  const methods = procedures.map(p => {
    const item = byId.get(p.itemId)!;
    const checks = from(item.id).filter(r => r.kind === 'contains').map(r => byId.get(r.to)!)
      .filter(i => i.kind === 'assertion');
    const practices = [item, ...checks].flatMap(i => i.practice ? [{
      kind: i.practice, itemId: i.id, evidenceId: i.evidence.id,
      state: i.practice === 'example' || i.practice === 'fuzz' ? 'candidate' : 'confirmed',
      reason: { example: '리터럴 기대값 대조', property: 'fast-check 생성기와 속성 검사',
        snapshot: '스냅샷 대조 구문', fuzz: 'Rust 퍼징 진입 매크로' }[i.practice],
    }] : []);
    return {
      ...p, practices, scopeCandidate: item.testScope ?? null,
      scopes: byProcedure(item.id).flatMap(({ o }) => o.testScope
        ? [{ scope: o.testScope, source: o.source, obligationId: o.id }] : []),
      assertionIds: checks.map(i => i.id), obligationIds: byProcedure(item.id).map(d => d.o.id),
      configurationIds: to(item.id).filter(r => r.kind === 'configures').map(r => r.from),
    };
  });
  const methodsByPractice = index(methods.flatMap(method => {
    const names = unique(method.practices.map(p => p.kind));
    if (!names.length) names.push(method.method === 'test' ? 'unknown' : method.method);
    return names.map(name => ({ name, method }));
  }), r => r.name);
  const byPractice = ['example','property','snapshot','fuzz','check','proof','audit','unknown'].flatMap(kind => {
    const rows = methodsByPractice(kind).map(r => r.method);
    if (!rows.length) return [];
    return [{
      kind, procedureIds: rows.map(r => r.itemId), configurationIds: unique(rows.flatMap(r => r.configurationIds)),
      executedIds: rows.filter(r => r.execution === 'executed').map(r => r.itemId),
      runIds: unique(rows.flatMap(r => r.runIds)), obligationIds: unique(rows.flatMap(r => r.obligationIds)),
    }];
  });
  const linked = new Set<string>();
  const matched = new Set<string>();
  const specifications = items.filter(i => i.area === 'spec');
  specifications.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.start - b.start);
  const conditions = specifications.map(item => {
    const links = to(item.id).filter(r => (r.kind === 'implements' && byId.get(r.from)?.area === 'implementation')
      || (r.kind === 'verifies' && byId.get(r.from)?.area === 'verification'));
    const required = duties(item.id).filter(o => o.requirement === 'required');
    const targets = goals(item.id);
    const planned = [...required, ...targets].flatMap(o => criteriaFor(o.id).map(row => row.c));
    const criterion = item.criterion ?? { state: 'unknown', reason: snapshot.schema.endsWith('/1')
      ? '당시 미조사' : '원문에서 채택 상태를 확인할 수 없음' };
    const basis = criterion.state === 'accepted' ? 'document'
      : criterion.state === 'unknown' && (required.length || targets.length) ? 'plan' : null;
    const implementationIds = unique([
      ...links.filter(r => r.kind === 'implements' && r.state === 'confirmed').map(r => r.from),
      ...targets.map(t => metrics.get(t.metricId)!.implementationId),
      ...planned.flatMap(c => c.implemented ? c.implementationIds ?? [] : []),
    ]);
    const procedureIds = unique([
      ...links.filter(r => r.kind === 'verifies' && r.state === 'confirmed').map(r => r.from),
      ...required.flatMap(o => o.procedureIds), ...targets.map(t => metrics.get(t.metricId)!.procedureId),
    ]);
    const candidateIds = unique([
      ...links.filter(r => r.state === 'candidate').map(r => r.from), ...planned.flatMap(c => c.candidateIds ?? []),
    ]).filter(id => !implementationIds.includes(id) && !procedureIds.includes(id));
    const gaps: string[] = [];
    if (basis) {
      for (const id of [...implementationIds, ...procedureIds]) matched.add(id);
      for (const id of candidateIds) linked.add(id);
      if (!implementationIds.length) gaps.push('구현 근거 미확인');
      if (!required.length && !targets.length) gaps.push('검증 계획 미확인');
      if (planned.some(c => c.decision === 'conflict')) gaps.push('적용 결정 상충');
      for (const duty of required) {
        if (duty.status === 'met') continue;
        const why = duty.status === 'conflict' ? '근거 상충' : duty.status === 'unmet' ? '기준 불충족'
          : !duty.procedureIds.length ? '절차 미연결' : duty.execution === 'error' ? '조사 실패'
          : duty.execution === 'skipped' ? '미실행' : duty.assessments.some(a => a.reason === 'missing-check')
            ? '단언 채택 근거 필요' : duty.assessments.some(a => a.reason === 'missing-observation')
              ? '관찰값 필요' : duty.runIds.length ? '판정 근거 부족' : duty.excluded.length
                ? '판본·환경·조건이 맞는 기록 필요' : '수행 기록 미확인';
        gaps.push(duty.id + ' · ' + why);
      }
      for (const goal of targets) if (goal.status !== 'met') gaps.push(goal.id + ' · ' + (goal.reason ?? '성능 불충족'));
    }
    return {
      itemId: item.id, ...criterion, basis, implementationIds, procedureIds, candidateIds, gaps,
      relationIds: links.map(r => r.id), obligationIds: required.map(o => o.id), performanceIds: targets.map(p => p.id),
    };
  });
  const applicable = conditions.filter(c => c.basis);
  const bySpec = new Map(conditions.map(c => [c.itemId, c]));
  const forMember = index(conditions.flatMap(c =>
    [...c.implementationIds, ...c.procedureIds, ...c.candidateIds].map(id => ({ id, specId: c.itemId }))), r => r.id);
  const unresolved = items.filter(i => i.area === 'implementation' && ['function','interface','behavior','algorithm'].includes(i.kind)
    && !matched.has(i.id)).map(i => ({ itemId: i.id, reason: linked.has(i.id) ? '대응 후보만 있음' : '적용 기준 미확인' }));
  const dependencies = relations.filter(r => r.kind === 'calls' && byId.get(r.from)!.path !== byId.get(r.to)!.path);
  const stages = new Map(evaluation.stages.map(s => [s.id, s]));
  const rules = new Map(criteria.map(c => [c.id, c]));
  const requirements = new Map([...obligations, ...performance].map(o => [o.id, o.specId]));
  const groups: {
    id: string; aspect: Aspect; name: string; explicit: boolean; reason: string; itemIds: string[];
    applicable: number; implemented: number; gaps: string[]; procedureIds: string[];
    obligationIds: string[]; performanceIds: string[];
  }[] = [];
  function add(aspect: Aspect, key: string, name: string, seeds: string[], reason: string, explicit = false) {
    const members = new Set(seeds);
    const specs = new Set<string>();
    for (const id of seeds) {
      if (bySpec.has(id)) specs.add(id);
      if (aspect !== 'scenario') for (const r of forMember(id)) specs.add(r.specId);
    }
    const rows = [...specs].map(id => bySpec.get(id)!);
    for (const row of rows) {
      members.add(row.itemId);
      for (const id of [...row.implementationIds, ...row.procedureIds, ...row.candidateIds]) members.add(id);
    }
    for (const id of [...members]) if (procedureSet.has(id)) {
      for (const r of from(id)) if (r.kind === 'contains' && byId.get(r.to)?.kind === 'assertion') members.add(r.to);
      for (const r of to(id)) if (r.kind === 'configures') members.add(r.from);
    }
    const applicable = rows.filter(c => c.basis);
    const itemIds = [...members];
    groups.push({
      id: analysisId('view', [aspect, key]), aspect, name, explicit, reason, itemIds,
      applicable: applicable.length, implemented: applicable.filter(c => c.implementationIds.length).length,
      gaps: applicable.filter(c => c.gaps.length).map(c => c.itemId),
      procedureIds: itemIds.filter(id => procedureSet.has(id)),
      obligationIds: unique(applicable.flatMap(c => c.obligationIds)),
      performanceIds: unique(applicable.flatMap(c => c.performanceIds)),
    });
  }
  const procedureSet = new Set(procedures.map(p => p.itemId));
  for (const t of evaluation.tasks) {
    const selected = t.stageIds.flatMap(id => stages.get(id)!.criterionIds).map(id => rules.get(id)!);
    add('scenario', t.id, t.title, unique(selected.flatMap(c => [
      ...c.obligationIds.map(id => requirements.get(id)!), ...(c.implementationIds ?? []), ...(c.candidateIds ?? []),
    ])), t.id + ' · ' + t.source + ' · ' + t.scope, true);
  }
  const code = items.filter(i => i.area !== 'spec' && i.kind !== 'workflow');
  const pathIndex = index(code, i => i.path);
  const program = (path: string) => /^(?:packages|apps|crates|services)\/[^/]+/.exec(path)?.[0] ?? '.';
  const packages = index(code, i => program(i.path));
  for (const key of unique(code.map(i => program(i.path)))) {
    add('program', key, key === '.' ? '저장소 루트' : key, packages(key).map(i => i.id), '디렉터리 경계로 추정');
  }
  for (const path of unique(code.map(i => i.path))) {
    add('component', path, path, pathIndex(path).map(i => i.id), '같은 원본 파일에서 추출', true);
  }
  for (const fn of code.filter(i => i.kind === 'function')) {
    const ids = [fn.id, ...from(fn.id).filter(r => r.kind === 'contains').map(r => r.to),
      ...to(fn.id).filter(r => r.kind === 'entry').map(r => r.from)];
    add('feature', fn.id, fn.name, ids, fn.path + ':' + fn.start + ' · 함수와 처리 경로로 추정');
  }
  const states = Object.fromEntries(criterionStates.map(key => [key, conditions.filter(c => c.state === key).length]));
  return {
    overview: {
      programs: groups.filter(g => g.aspect === 'program').length,
      components: groups.filter(g => g.aspect === 'component').length,
      interfaces: code.filter(i => i.kind === 'interface').length, dependencies: dependencies.length, states,
      applicable: applicable.length, implemented: applicable.filter(c => c.implementationIds.length).length,
      gaps: applicable.filter(c => c.gaps.length).length, unresolved: unresolved.length,
      procedures: methods.length, configured: methods.filter(m => m.configurationIds.length).length,
      executed: methods.filter(m => m.execution === 'executed').length,
      workflows: items.filter(i => i.kind === 'workflow').length,
    },
    groups, conditions, unresolved, methods, byPractice, dependencyIds: dependencies.map(r => r.id),
  };
}
