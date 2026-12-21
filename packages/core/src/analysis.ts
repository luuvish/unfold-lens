import { createHash } from 'node:crypto';
import { SchemaError } from './errors.js';
import { canonicalJson } from './record.js';
import { isValidCommitHash } from './schema.js';

export interface AnalysisFile { path: string; text: string }
export type AnalysisArea = 'spec' | 'implementation' | 'verification';

export const criterionStates = ['accepted', 'proposed', 'deferred', 'superseded', 'reference', 'unknown'] as const;
export type CriterionState = typeof criterionStates[number];
export interface ItemDraft {
  references?: string[];
  criterion?: { state: CriterionState; reason: string };
  practice?: 'example' | 'property' | 'snapshot' | 'fuzz';
  testScope?: 'unit' | 'integration' | 'e2e';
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
  externalId?: string;
  performedAt?: string;
  importedAt?: string;
  event: string;
  status: 'passed' | 'failed' | 'skipped' | 'error';
  expected?: string;
  observed?: string;
  /** 보고서의 사건 출력. 명세에서 요구한 관측값과 구분한다. */
  output?: string;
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

export interface AnalysisComparison {
  base: string;
  reviewBase?: string;
  added: string[];
  removed: string[];
  changed: string[];
  moved: string[];
  planChanged: boolean;
  scopeChanged: boolean;
  differentSchema: boolean;
  impact?: { obligations: string[]; criteria: string[]; stages: string[]; tasks: string[]; metrics: string[] };
  sources: { itemId: string; area: AnalysisArea; before?: string; after?: string }[];
  evidence: { id: string; reason: string }[];
  reviews: { id: string; reason: string; itemIds: string[]; before: string[]; after: string[] }[];
}

export interface AnalysisSnapshot {
  comparison?: AnalysisComparison;
  schema: 'unfold-lens/analysis/1' | 'unfold-lens/analysis/2';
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
  const { area, kind, name, condition, externalId, externalRevision, criterion, practice, testScope, references } = item;
  return analysisId('revision', { area, kind, name, condition, externalId, externalRevision, digest, criterion, practice, testScope, references });
}

export function buildAnalysis(
  commit: string, files: readonly AnalysisFile[], data: Extraction,
  excluded: AnalysisScope['excluded'] = [],
  cached?: Pick<AnalysisSnapshot, 'items' | 'groups' | 'memberships'> & Pick<AnalysisScope, 'files'>,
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
  return connectReferences({
    schema: 'unfold-lens/analysis/2', commit, createdAt: new Date().toISOString(),
    reason: 'Git 커밋 정적 분석',
    scope: {
      files: [...[...sources].map(([path, source]) => ({ path, digest: source.digest, lines: source.lines.length })),
        ...(cached?.files ?? [])],
      excluded, limits: data.limits,
    },
    items: [...byKey.values(), ...(cached?.items ?? [])], groups: [...groups.values(), ...(cached?.groups ?? [])],
    memberships: [...memberships, ...(cached?.memberships ?? [])],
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
  assertAnalysis(s && !Object.hasOwn(s, 'legacy') && ['unfold-lens/analysis/1','unfold-lens/analysis/2'].includes(s.schema) && text(s.commit) && isValidCommitHash(s.commit)
    && text(s.reason) && text(s.createdAt) && Number.isFinite(Date.parse(s.createdAt))
    && (s.parent === undefined || /^result_[a-f0-9]{64}$/.test(s.parent)), '분석 결과의 형식 또는 판본이 잘못되었습니다.');
  for (const entries of [s.items, s.groups, s.memberships, s.relations, s.runs, s.lineage,
    s.scope?.files, s.scope?.excluded, s.scope?.limits]) {
    assertAnalysis(Array.isArray(entries), '분석 결과에 필요한 목록이 없습니다.');
  }
  assertAnalysis(s.id === snapshotId(s), '분석 결과 내용 ID가 일치하지 않습니다.');
  if (s.comparison) {
    const c = s.comparison;
    assertAnalysis(c.base === s.parent && !!s.parent && (!c.reviewBase || /^result_[a-f0-9]{64}$/.test(c.reviewBase))
      && [c.added, c.removed, c.changed, c.moved].every(a => Array.isArray(a) && a.every(text))
      && (!c.impact || [c.impact.obligations, c.impact.criteria, c.impact.stages, c.impact.tasks, c.impact.metrics]
        .every(a => Array.isArray(a) && a.every(text)))
      && Array.isArray(c.sources) && c.sources.every(r => text(r.itemId) && (text(r.before) || text(r.after)))
      && Array.isArray(c.evidence) && c.evidence.every(r => text(r.id) && text(r.reason))
      && Array.isArray(c.reviews) && c.reviews.every(r => text(r.id) && text(r.reason)
        && [r.itemIds, r.before, r.after].every(a => Array.isArray(a) && a.every(text))),
      '비교 기준과 변경 사유를 확인하세요.');
  }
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
      && (item.references === undefined || (Array.isArray(item.references) && item.references.every(text)))
      && (item.criterion === undefined || (area === 'spec' && criterionStates.includes(item.criterion?.state) && text(item.criterion.reason)))
      && (item.practice === undefined || (area === 'verification' && ['example','property','snapshot','fuzz'].includes(item.practice)))
      && (item.testScope === undefined || (area === 'verification' && ['unit','integration','e2e'].includes(item.testScope)))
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
    assertAnalysis(item?.area === 'verification' && ['test','check','proof','audit'].includes(item.kind)
      && text(run.commit) && isValidCommitHash(run.commit) && text(run.environment) && text(run.report) && text(run.event)
      && ['passed','failed','skipped','error'].includes(run.status)
      && [run.performedAt, run.importedAt].every(v => v === undefined || (text(v) &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v))))
      && [run.externalId, run.expected, run.observed, run.output, run.condition].every(v => v === undefined || text(v)),
      '수행 대상, 보고서, 환경 또는 관측 내용이 잘못되었습니다.');
  }
  for (const line of s.lineage) {
    assertAnalysis(s.parent && items.has(line.itemId) && text(line.previousId) && text(line.reason),
      '항목 변경 이력의 참조가 잘못되었습니다.');
  }
}

export function sealAnalysis(body: Omit<AnalysisSnapshot, 'id'>): AnalysisSnapshot {
  const result = { ...body, id: snapshotId(body) };
  validateAnalysis(result);
  return result;
}

/** 문서 재사용 뒤에도 전체 식별자 색인으로 대응을 다시 구한다. 중복 번호는 자동 선택하지 않는다. */
function connectReferences(result: Omit<AnalysisSnapshot, 'id'>) {
  const specs = new Map<string, AnalysisItem | null>();
  const functions = new Map<string, AnalysisItem | null>();
  for (const item of result.items) {
    if (item.area === 'spec' && item.externalId) specs.set(item.externalId, specs.has(item.externalId) ? null : item);
    if (item.kind === 'function') functions.set(item.name, functions.has(item.name) ? null : item);
  }
  const links = new Map(result.relations.map(link => [link.id, link]));
  const limits = new Set(result.scope.limits);
  function candidate(from: AnalysisItem, to: AnalysisItem, reason: string) {
    const relation = relationFor({
      from: from.id, to: to.id, kind: from.area === 'verification' ? 'verifies' : 'implements',
      state: 'candidate', reason, condition: from.condition,
    }, from, to, 'extractor');
    if (!links.has(relation.id)) links.set(relation.id, relation);
  }
  for (const item of result.items) {
    for (const id of item.references ?? []) {
      const spec = specs.get(id);
      if (spec) candidate(item, spec, '선언 앞 주석이 원문 ID ' + id + '를 참조함');
      else limits.add(item.path + ':' + item.start + ' — 참조 ' + id + '의 원문을 하나로 특정하지 못함');
    }
    if (item.area === 'spec' && item.externalId && item.criterion?.state !== 'reference') {
      for (const match of item.name.matchAll(/\x60([A-Za-z_$][\w$.]*)(?:\(\))?\x60/g)) {
        const fn = functions.get(match[1]);
        if (fn) candidate(fn, item, '원문에 표기된 함수 이름과 일치함');
      }
    }
  }
  return sealAnalysis({ ...result, relations: [...links.values()], scope: { ...result.scope, limits: [...limits] } });
}
