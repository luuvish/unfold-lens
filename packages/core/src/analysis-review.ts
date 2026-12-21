import { canonicalJson } from './record.js';
import {
  analysisId, assertAnalysis, itemRevision, relationFor, sealAnalysis, type AnalysisRun, type AnalysisSnapshot,
  type RelationDraft,
} from './analysis.js';

function object(input: unknown, keys: string[]): Record<string, unknown> {
  assertAnalysis(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(k => keys.includes(k)), '검토 입력에 허용되지 않는 필드가 있습니다.');
  return input as Record<string, unknown>;
}

function entries(data: unknown, keys: string[]): Record<string, unknown>[] {
  if (data === undefined) return [];
  assertAnalysis(Array.isArray(data), '검토 항목은 배열이어야 합니다.');
  return data.map(entry => object(entry, keys));
}

function required(v: unknown): string {
  assertAnalysis(typeof v === 'string' && v.trim().length > 0, '검토 입력에 필요한 문자열이 없습니다.');
  return v;
}

/** 보고서·판단을 추가한 시점의 새 결과를 만든다. 동일한 반입은 새 수행을 만들지 않는다. */
export function applyAnalysisReview(base: AnalysisSnapshot, input: unknown): AnalysisSnapshot {
  const patch = object(input, ['reason', 'relations', 'runs', 'plan', 'renameGroups', 'lineage', 'items']);
  const reason = required(patch.reason);
  const byId = new Map(base.items.map(item => [item.id, item]));
  const groups = new Map(base.groups.map(group => [group.id, group]));
  const memberships = [...base.memberships];
  const derived: AnalysisSnapshot['lineage'] = [];
  // 자동 추출이 놓친 의미를 원래 위치에 연결한다. 검토 입력으로 임의의 파일 내용을 만들 수 없다.
  for (const row of entries(patch.items, ['sourceId','key','area','kind','name','group','condition','reason'])) {
    const source = byId.get(required(row.sourceId));
    assertAnalysis(source && base.items.includes(source), '분류의 근거가 될 원본 항목을 찾을 수 없습니다.');
    const area = row.area;
    assertAnalysis(area === 'spec' || area === 'implementation' || area === 'verification', '영역이 잘못되었습니다.');
    assertAnalysis(area === source.area || (area === 'verification' && ['check','audit'].includes(required(row.kind))),
      '원본에 없는 명세·구현·시험을 등록할 수 없습니다.');
    const group = required(row.group);
    const groupId = analysisId('group', [area, group]);
    const key = 'review/' + required(row.key);
    const id = analysisId('item', [area, key]);
    const { path, start, end, evidence } = source;
    const draft = {
      ...(area === 'spec' && source.criterion ? { criterion: source.criterion } : {}),
      path, start, end, area, key, kind: required(row.kind), name: required(row.name),
      ...(row.condition !== undefined ? { condition: required(row.condition) } : {}),
    } as const;
    const item = { ...draft, id, evidence, revision: itemRevision(draft, evidence.digest) };
    const existing = byId.get(id);
    const why = required(row.reason);
    if (existing) {
      assertAnalysis(canonicalJson(existing) === canonicalJson(item), '같은 검토 키에 다른 항목이 있습니다.');
    } else {
      byId.set(id, item);
      derived.push({ previousId: source.id, itemId: id, reason: why });
    }
    if (!groups.has(groupId)) groups.set(groupId, { id: groupId, area, name: group });
    if (!memberships.some(m => m.groupId === groupId && m.itemId === id)) {
      memberships.push({ groupId, itemId: id, reason: why });
    }
  }
  const links = new Map(base.relations.map(link => [link.id, link]));
  for (const entry of entries(patch.relations, ['from','to','kind','state','reason','condition'])) {
    const from = byId.get(required(entry.from));
    const to = byId.get(required(entry.to));
    assertAnalysis(from && to && from !== to, '관계의 출발점과 도착점을 확인하세요.');
    const link = relationFor(entry as unknown as RelationDraft, from, to, 'review');
    links.set(link.id, link);
  }
  const importedAt = new Date().toISOString();
  const runs = new Map(base.runs.map(run => [run.id, run]));
  for (const entry of entries(patch.runs, [
    'id', 'itemId', 'commit', 'environment', 'report', 'event', 'status', 'expected', 'observed', 'output', 'condition', 'externalId', 'performedAt',
  ])) {
    const id = required(entry.id);
    const existing = runs.get(id);
    assertAnalysis(!existing || canonicalJson({ ...existing, importedAt: undefined }) === canonicalJson(entry),
      '같은 수행 ID에 서로 다른 보고 내용이 있습니다.');
    if (!existing) runs.set(id, { ...entry, importedAt } as unknown as AnalysisRun);
  }
  for (const change of entries(patch.renameGroups, ['id','name'])) {
    const group = groups.get(required(change.id));
    assertAnalysis(group, '이름을 변경할 그룹이 없습니다.');
    groups.set(group.id, { ...group, name: required(change.name) });
  }
  const lineage = entries(patch.lineage, ['previousId','itemId','reason']).map(change => {
    const previousId = required(change.previousId);
    assertAnalysis(base.items.some(i => i.id === previousId), '이전 결과에서 항목을 찾을 수 없습니다.');
    return { previousId, itemId: required(change.itemId), reason: required(change.reason) };
  });
  const fields = {
    items: [...byId.values()], memberships,
    relations: [...links.values()], runs: [...runs.values()], groups: [...groups.values()],
    ...(Object.hasOwn(patch, 'plan') ? { plan: patch.plan } : base.plan === undefined ? {} : { plan: base.plan }),
  };
  const changed = Object.entries(fields).some(([key, value]) =>
    canonicalJson({ value }) !== canonicalJson({ value: base[key as keyof AnalysisSnapshot] }));
  if (!changed && !lineage.length) return base;
  return sealAnalysis({
    ...base, schema: 'unfold-lens/analysis/2', comparison: undefined, ...fields, lineage: [...derived, ...lineage], parent: base.id, reason, createdAt: new Date().toISOString(),
  });
}

export function selectAnalysis(snapshot: AnalysisSnapshot, itemId?: string, find?: string, group?: { id: string; itemIds: string[] }) {
  if (group) {
    assertAnalysis(!itemId && !find, '묶음, 항목, 검색어 중 하나만 선택하세요.');
    const ids = new Set(group.itemIds);
    return { ...subset(snapshot, ids, snapshot.relations.filter(r => ids.has(r.from) && ids.has(r.to))), group: group.id };
  }
  if (find !== undefined) {
    assertAnalysis(!itemId && find.trim() && find.length <= 256, '검색어는 1~256자로 지정하세요.');
    const word = find.trim().toLowerCase();
    const groupIds = new Set(snapshot.groups.filter(g => g.name.toLowerCase().includes(word)).map(g => g.id));
    const members = new Set(snapshot.memberships.filter(m => groupIds.has(m.groupId)).map(m => m.itemId));
    const items = snapshot.items.filter(i => members.has(i.id) ||
      [i.name, i.kind, i.externalId, i.id, i.path, i.condition].some(v => v?.toLowerCase().includes(word)));
    const ids = new Set(items.map(i => i.id));
    return { ...subset(snapshot, ids, snapshot.relations.filter(r => ids.has(r.from) && ids.has(r.to))), find };
  }
  if (!itemId) return snapshot;
  const selected = snapshot.items.find(item => item.id === itemId);
  assertAnalysis(selected, '이 결과에 해당 항목이 없습니다.');
  const relations = snapshot.relations.filter(link => link.from === itemId || link.to === itemId);
  const ids = new Set([itemId, ...relations.flatMap(r => [r.from, r.to])]);
  return { ...subset(snapshot, ids, relations), selected: itemId };
}

function subset(snapshot: AnalysisSnapshot, ids: Set<string>, relations: AnalysisSnapshot['relations']) {
  const memberships = snapshot.memberships.filter(m => ids.has(m.itemId));
  const groupIds = new Set(memberships.map(m => m.groupId));
  return {
    ...snapshot, items: snapshot.items.filter(item => ids.has(item.id)),
    groups: snapshot.groups.filter(group => groupIds.has(group.id)), memberships, relations,
    runs: snapshot.runs.filter(run => ids.has(run.itemId)),
  };
}
