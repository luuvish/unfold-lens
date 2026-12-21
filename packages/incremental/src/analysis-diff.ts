import {
  analysisId, canonicalJson, relationFor, sealAnalysis, evaluateAnalysis,
  type AnalysisComparison, type AnalysisItem, type AnalysisSnapshot,
} from '@unfold-lens/core';
import type { GitDiffNameStatusEntry } from '@unfold-lens/store';

/** Git이 확인한 파일 이동에서 양쪽의 동일한 내용이 하나씩인 경우에만 항목 ID를 이어 쓴다. */
export function continueAnalysis(
  base: AnalysisSnapshot, current: AnalysisSnapshot, changes: readonly GitDiffNameStatusEntry[],
): AnalysisSnapshot {
  const moved = new Map(changes.filter(c => c.status === 'R').map(c => [c.path, c.previousPath]));
  const byKey = new Map(base.items.map(item => [item.key, item]));
  function revisions(items: AnalysisItem[]) {
    const matches = new Map<string, AnalysisItem | null>();
    for (const item of items) {
      const key = JSON.stringify([item.path, item.revision]);
      matches.set(key, matches.has(key) ? null : item);
    }
    return matches;
  }
  const old = revisions(base.items);
  const next = revisions(current.items);
  const lineage: AnalysisSnapshot['lineage'] = [];
  const replacements = new Map<string, AnalysisItem>();
  for (const item of current.items) {
    const previous = moved.get(item.path);
    const before = previous && next.get(JSON.stringify([item.path, item.revision]))
      ? old.get(JSON.stringify([previous, item.revision])) : byKey.get(item.key);
    if (before && before.id !== item.id) {
      replacements.set(item.id, { ...item, id: before.id, identityKey: before.identityKey ?? before.key });
      lineage.push({ previousId: before.id, itemId: before.id, reason: '이동한 원본과 동일한 항목' });
    } else replacements.set(item.id, item);
  }
  return sealAnalysis({
    ...current, parent: base.id, reason: '기준 결과에서 소스 변경 조사', lineage,
    items: [...replacements.values()],
    memberships: current.memberships.map(m => ({ ...m, itemId: replacements.get(m.itemId)!.id })),
    relations: current.relations.map(r =>
      relationFor(r, replacements.get(r.from)!, replacements.get(r.to)!, r.origin)),
  });
}

function location(item?: AnalysisItem) {
  return item ? item.path + ':' + item.start + '-' + item.end : undefined;
}

export function compareAnalysis(base: AnalysisSnapshot, head: AnalysisSnapshot, reviewed = base) {
  const old = new Map(base.items.map(item => [item.id, item]));
  const now = new Map(head.items.map(item => [item.id, item]));
  const added = [...now.keys()].filter(id => !old.has(id));
  const removed = [...old.keys()].filter(id => !now.has(id));
  const changed: string[] = [];
  const moved: string[] = [];
  for (const item of head.items) {
    const before = old.get(item.id);
    if (!before) continue;
    if (item.revision !== before.revision) changed.push(item.id);
    if (item.path !== before.path || item.start !== before.start) moved.push(item.id);
  }
  const roots = new Set([...added, ...removed, ...changed]);
  const related = new Map<string, Set<string>>();
  const beforeLinks = new Map(base.relations.map(link => [link.id, link]));
  const afterLinks = new Map(head.relations.map(link => [link.id, link]));
  const review = new Set<string>();
  const reviews: AnalysisComparison['reviews'] = [];
  const linkIds = new Set([...beforeLinks.keys(), ...afterLinks.keys()]);
  const addReview = (id: string, reason: string, itemIds: string[], before = old) => {
    if (review.has(id)) return;
    review.add(id);
    const locations = (index: Map<string, AnalysisItem>) => itemIds.flatMap(key => {
      const path = location(index.get(key));
      return path ? [path] : [];
    });
    reviews.push({ id, reason, itemIds, before: locations(before), after: locations(now) });
  };
  for (const id of linkIds) {
    const a = beforeLinks.get(id);
    const b = afterLinks.get(id);
    const link = b ?? a!;
    if (link.origin === 'extractor' && ['contains','provides','entry'].includes(link.kind)) continue;
    for (const [left, right] of [[link.from, link.to], [link.to, link.from]]) {
      const neighbors = related.get(left) ?? new Set();
      neighbors.add(right);
      related.set(left, neighbors);
    }
    // 정적 재조사에 이전 검토가 없는 사실만으로 관계가 바뀌었다고 보지 않는다.
    if (a?.origin === 'review' && b?.origin !== 'review') continue;
    const endpoints = [link.from, link.to];
    if (endpoints.some(key => roots.has(key))) addReview(id, '연결된 원본 변경', endpoints);
    else if (!a || !b || a.state !== b.state || a.origin !== b.origin ||
      (b.origin === 'review' && a.reason !== b.reason)) addReview(id, '관계 변경', endpoints);
  }
  const previous = new Map(reviewed.items.map(i => [i.id, i]));
  const revised = (id: string) => previous.get(id)?.revision !== now.get(id)?.revision;
  for (const r of reviewed.relations) {
    if (r.origin !== 'review' || afterLinks.get(r.id)?.origin === 'review') continue;
    const endpoints = [r.from, r.to];
    if (endpoints.some(revised)) addReview(r.id, '이전 검토의 원문 변경 또는 삭제', endpoints, previous);
  }
  let impact: AnalysisComparison['impact'];
  if (reviewed.plan) {
    const plan = evaluateAnalysis(reviewed);
    const obligations = new Set<string>();
    for (const duty of plan.obligations) {
      const ids = [duty.specId, ...duty.procedureIds, ...(duty.checks ?? []).map(c => c.assertionId)];
      if (ids.some(revised)) {
        obligations.add(duty.id);
        if (!head.plan) addReview(duty.id, '조건 또는 검사 기준 변경', ids, previous);
      }
    }
    const metrics = plan.metrics.filter(m => revised(m.implementationId) || revised(m.procedureId)).map(m => m.id);
    for (const goal of plan.performance) {
      if (revised(goal.specId) || metrics.includes(goal.metricId)) obligations.add(goal.id);
    }
    const criteria = new Set(plan.criteria.filter(c => c.obligationIds.some(id => obligations.has(id))
      || c.implementationIds?.some(revised)).map(c => c.id));
    const stages = new Set(plan.stages.filter(s => s.criterionIds.some(id => criteria.has(id))).map(s => s.id));
    const tasks = plan.tasks.filter(t => t.stageIds.some(id => stages.has(id))).map(t => t.id);
    impact = { obligations: [...obligations], metrics, criteria: [...criteria], stages: [...stages], tasks };
  }
  const affected = new Set<string>();
  for (const id of roots) for (const neighbor of related.get(id) ?? []) affected.add(neighbor);
  const ids = (result: AnalysisSnapshot) => new Set(result.runs.map(run => run.id));
  const oldRuns = ids(base);
  const newRuns = ids(head);
  const evidence = head.runs.filter(r => !oldRuns.has(r.id)).map(r => ({
    id: r.id, reason: !r.performedAt ? '기록 추가, 수행 시점 미확인'
      : Date.parse(r.performedAt) <= Date.parse(base.createdAt) ? '이전 수행 기록 반입' : '기준 결과 이후 수행 기록 반입',
  }));
  const sources = [...new Set([...roots, ...moved])].map(itemId => ({
    itemId, area: (now.get(itemId) ?? old.get(itemId))!.area, before: location(old.get(itemId)), after: location(now.get(itemId)),
  }));
  const comparison: AnalysisComparison = {
    base: base.id, added, removed, changed, moved, sources, reviews, evidence,
    ...(reviewed.plan || reviewed.relations.some(r => r.origin === 'review') ? { reviewBase: reviewed.id } : {}),
    ...(impact ? { impact } : {}),
    differentSchema: base.schema !== head.schema,
    planChanged: canonicalJson({ plan: base.plan }) !== canonicalJson({ plan: head.plan }),
    scopeChanged: analysisId('scope', base.scope) !== analysisId('scope', head.scope),
  };
  return {
    ...comparison, head: head.id,
    relationsToReview: [...review], possiblyAffected: [...affected].filter(id => !roots.has(id)),
    runsAdded: [...newRuns].filter(id => !oldRuns.has(id)),
    runsAbsent: [...oldRuns].filter(id => !newRuns.has(id)),
  };
}
