import {
  analysisId, canonicalJson, relationFor, sealAnalysis,
  type AnalysisItem, type AnalysisSnapshot,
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

export function compareAnalysis(base: AnalysisSnapshot, head: AnalysisSnapshot) {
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
  for (const link of [...base.relations, ...head.relations]) {
    for (const [left, right] of [[link.from, link.to], [link.to, link.from]]) {
      const neighbors = related.get(left) ?? new Set();
      neighbors.add(right);
      related.set(left, neighbors);
    }
    const a = beforeLinks.get(link.id);
    const b = afterLinks.get(link.id);
    if (!a || !b || a.state !== b.state || a.reason !== b.reason ||
        roots.has(link.from) || roots.has(link.to)) review.add(link.id);
  }
  const affected = new Set(roots);
  for (const id of affected) for (const neighbor of related.get(id) ?? []) affected.add(neighbor);
  const ids = (result: AnalysisSnapshot) => new Set(result.runs.map(run => run.id));
  const oldRuns = ids(base);
  const newRuns = ids(head);
  return {
    base: base.id, head: head.id, added, removed, changed, moved,
    relationsToReview: [...review], possiblyAffected: [...affected].filter(id => !roots.has(id)),
    runsAdded: [...newRuns].filter(id => !oldRuns.has(id)),
    runsAbsent: [...oldRuns].filter(id => !newRuns.has(id)),
    planChanged: canonicalJson({ plan: base.plan }) !== canonicalJson({ plan: head.plan }),
    scopeChanged: analysisId('scope', base.scope) !== analysisId('scope', head.scope),
  };
}
