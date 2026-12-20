import { createHash } from 'node:crypto';
import { SchemaError } from './errors.js';
import { canonicalJson } from './record.js';
import { isValidCommitHash } from './schema.js';

export interface AnalysisFile { path: string; text: string }
export type AnalysisArea = 'spec' | 'implementation' | 'verification';

export interface ItemDraft {
  key: string;
  path: string;
  start: number;
  end: number;
  area: AnalysisArea;
  kind: string;
  name: string;
  group: string;
  externalId?: string;
  externalRevision?: string;
  condition?: string;
}

export interface RelationDraft {
  from: string;
  to: string;
  kind: string;
  reason: string;
  condition?: string;
  state: 'confirmed' | 'candidate';
}

export interface Extraction {
  items: ItemDraft[];
  relations: RelationDraft[];
  limits: string[];
}

export interface AnalysisRun {
  id: string;
  itemId: string;
  commit: string;
  environment: string;
  report: string;
  event: string;
  status: 'passed' | 'failed' | 'skipped' | 'error';
  expected?: string;
  observed?: string;
  condition?: string;
}

export interface AnalysisItem extends Omit<ItemDraft, 'group'> {
  id: string;
  identityKey?: string;
  revision: string;
  evidence: { id: string; digest: string; excerpt: string };
}

export interface AnalysisRelation extends RelationDraft {
  id: string;
  origin: 'extractor' | 'review';
  evidenceIds: string[];
}

export interface AnalysisGroup { id: string; name: string; area: AnalysisArea }
export interface GroupMember { groupId: string; itemId: string; reason: string }
export interface AnalysisScope {
  extractor?: string;
  files: { path: string; digest: string; lines: number }[];
  excluded: { path: string; reason: string }[];
  limits: string[];
}

export interface AnalysisSnapshot {
  schema: 'unfold-lens/analysis/1';
  id: string;
  commit: string;
  createdAt: string;
  parent?: string;
  reason: string;
  scope: AnalysisScope;
  items: AnalysisItem[];
  groups: AnalysisGroup[];
  memberships: GroupMember[];
  relations: AnalysisRelation[];
  runs: AnalysisRun[];
  legacy?: {
    sourceId: string;
    input: unknown;
    mapping: { originalId: string; itemIds: string[]; reason: string }[];
  };
  plan?: unknown;
  lineage: { previousId: string; itemId: string; reason: string }[];
}

export function analysisId(prefix: string, value: unknown): string {
  return prefix + '_' + createHash('sha256').update(canonicalJson(value)).digest('hex');
}

export function snapshotId(snapshot: Omit<AnalysisSnapshot, 'id'>): string {
  const { id: _id, ...body } = snapshot as AnalysisSnapshot;
  return analysisId('result', body);
}

export function assertAnalysis(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SchemaError(message);
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export function relationFor(
  draft: RelationDraft, from: AnalysisItem, to: AnalysisItem, origin: AnalysisRelation['origin'],
): AnalysisRelation {
  const { kind, condition, state, reason } = draft;
  const endpoints = { from: from.id, to: to.id, kind, ...(condition !== undefined ? { condition } : {}) };
  return {
    ...endpoints, id: analysisId('link', endpoints), origin, state, reason,
    evidenceIds: [...new Set([from.evidence.id, to.evidence.id])],
  };
}

export function itemRevision(item: Omit<ItemDraft, 'group'>, digest: string): string {
  const { area, kind, name, condition, externalId, externalRevision } = item;
  return analysisId('revision', { area, kind, name, condition, externalId, externalRevision, digest });
}

export function buildAnalysis(
  commit: string, files: readonly AnalysisFile[], data: Extraction,
  excluded: AnalysisScope['excluded'] = [],
): AnalysisSnapshot {
  const sources = new Map(files.map(file => [file.path, {
    lines: file.text.split(/\r\n?|\n/), digest: analysisId('file', file.text),
  }]));
  const groups = new Map<string, AnalysisGroup>();
  const byKey = new Map<string, AnalysisItem>();
  const memberships: GroupMember[] = [];
  for (const { group, ...draft } of data.items) {
    const { key, path, start, end, area } = draft;
    const source = sources.get(path);
    assertAnalysis(source && !byKey.has(key), '항목 원본이 없거나 원본 키가 중복됩니다.');
    const content = source.lines.slice(start - 1, end).join('\n');
    const digest = analysisId('range', content);
    const excerpt = content.slice(0, 600);
    const evidence = { id: analysisId('source', [commit, path, source.digest, start, end]), digest, excerpt };
    const id = analysisId('item', [area, key]);
    byKey.set(key, { ...draft, id, evidence, revision: itemRevision(draft, digest) });
    const groupId = analysisId('group', [area, group]);
    groups.set(groupId, { id: groupId, area, name: group });
    memberships.push({ groupId, itemId: id, reason: '원본에서 추출한 분류' });
  }
  const relations = new Map<string, AnalysisRelation>();
  for (const draft of data.relations) {
    const from = byKey.get(draft.from);
    const to = byKey.get(draft.to);
    assertAnalysis(from && to, '관계가 가리키는 항목이 없습니다.');
    const link = relationFor(draft, from, to, 'extractor');
    relations.set(link.id, link);
  }
  return sealAnalysis({
    schema: 'unfold-lens/analysis/1', commit, createdAt: new Date().toISOString(),
    reason: 'Git 커밋 정적 분석',
    scope: {
      files: [...sources].map(([path, source]) => ({ path, digest: source.digest, lines: source.lines.length })),
      excluded, limits: data.limits,
    },
    items: [...byKey.values()], groups: [...groups.values()], memberships,
    relations: [...relations.values()], runs: [], lineage: [],
  });
}

function unique<T extends { id: string }>(entries: T[], label: string): Map<string, T> {
  const index = new Map<string, T>();
  for (const entry of entries) {
    assertAnalysis(text(entry?.id) && !index.has(entry.id), label + ' ID가 없거나 중복됩니다.');
    index.set(entry.id, entry);
  }
  return index;
}

export function validateAnalysis(s: AnalysisSnapshot): void {
  assertAnalysis(s?.schema === 'unfold-lens/analysis/1' && text(s.commit) && isValidCommitHash(s.commit)
    && text(s.reason) && text(s.createdAt) && Number.isFinite(Date.parse(s.createdAt))
    && (s.parent === undefined || /^result_[a-f0-9]{64}$/.test(s.parent)), '분석 결과의 형식 또는 판본이 잘못되었습니다.');
  for (const entries of [s.items, s.groups, s.memberships, s.relations, s.runs, s.lineage,
    s.scope?.files, s.scope?.excluded, s.scope?.limits]) {
    assertAnalysis(Array.isArray(entries), '분석 결과에 필요한 목록이 없습니다.');
  }
  assertAnalysis(s.id === snapshotId(s), '분석 결과 내용 ID가 일치하지 않습니다.');
  const items = unique(s.items, '항목');
  const groups = unique(s.groups, '그룹');
  unique(s.runs, '수행');
  unique(s.relations, '관계');
  const files = new Map(s.scope.files.map(f => [f.path, f]));
  assertAnalysis(files.size === s.scope.files.length && s.scope.limits.every(text)
    && s.scope.excluded.every(e => text(e.path) && text(e.reason)), '조사 범위를 확인할 수 없습니다.');
  for (const file of files.values()) {
    assertAnalysis(text(file.path) && /^file_[a-f0-9]{64}$/.test(file.digest)
      && Number.isSafeInteger(file.lines) && file.lines > 0, '원본 기록을 확인할 수 없습니다.');
  }
  for (const item of items.values()) {
    const { start, end, path, key, area, id, evidence } = item;
    const file = files.get(path);
    assertAnalysis(file && Number.isSafeInteger(start) && Number.isSafeInteger(end)
      && start >= 1 && end >= start && end <= file.lines && text(key) && text(item.name)
      && text(item.kind) && ['spec','implementation','verification'].includes(area)
      && id === analysisId('item', [area, item.identityKey ?? key]) && typeof evidence?.excerpt === 'string'
      && /^range_[a-f0-9]{64}$/.test(evidence.digest)
      && evidence.id === analysisId('source', [s.commit, path, file.digest, start, end])
      && item.revision === itemRevision(item, evidence.digest), '항목의 판본 또는 근거 위치가 잘못되었습니다.');
  }
  for (const g of groups.values()) {
    assertAnalysis(text(g.name) && ['spec','implementation','verification'].includes(g.area), '그룹이 잘못되었습니다.');
  }
  for (const m of s.memberships) {
    assertAnalysis(items.has(m.itemId) && items.get(m.itemId)?.area === groups.get(m.groupId)?.area
      && text(m.reason), '그룹의 소속 항목 또는 사유가 잘못되었습니다.');
  }
  for (const r of s.relations) {
    const from = items.get(r.from);
    const to = items.get(r.to);
    assertAnalysis(from && to && text(r.kind) && text(r.reason)
      && (r.condition === undefined || text(r.condition)) && ['extractor','review'].includes(r.origin)
      && ['confirmed','candidate'].includes(r.state), '관계의 항목 또는 검토 내용이 잘못되었습니다.');
    const expected = relationFor(r, from, to, r.origin);
    assertAnalysis(r.id === expected.id && canonicalJson(r.evidenceIds) === canonicalJson(expected.evidenceIds),
      '관계의 ID 또는 근거가 일치하지 않습니다.');
  }
  for (const run of s.runs) {
    const item = items.get(run.itemId);
    assertAnalysis(item?.area === 'verification' && item.kind !== 'assertion'
      && text(run.commit) && isValidCommitHash(run.commit) && text(run.environment) && text(run.report) && text(run.event)
      && ['passed','failed','skipped','error'].includes(run.status)
      && [run.expected, run.observed, run.condition].every(v => v === undefined || text(v)),
      '수행 대상, 보고서, 환경 또는 관측 내용이 잘못되었습니다.');
  }
  for (const line of s.lineage) {
    assertAnalysis(s.parent && items.has(line.itemId) && text(line.previousId) && text(line.reason),
      '항목 변경 이력의 참조가 잘못되었습니다.');
  }
  if (s.legacy) {
    assertAnalysis(s.legacy.sourceId === analysisId('legacy', s.legacy.input) && s.legacy.mapping.every(row =>
      text(row.originalId) && text(row.reason) && row.itemIds.every(id => items.has(id))),
    '변환한 원본과 항목의 대응이 잘못되었습니다.');
  }
}

export function sealAnalysis(body: Omit<AnalysisSnapshot, 'id'>): AnalysisSnapshot {
  const result = { ...body, id: snapshotId(body) };
  validateAnalysis(result);
  return result;
}
