import type { analysisPage } from '@unfold-lens/store';
import type { AnalysisView } from '@unfold-lens/core';
import { escapeHtml } from './report-html.js';
import { renderAnalysisGraph } from './analysis-graph.js';

const terms: Readonly<Record<string, string>> = {
  program: '프로그램', component: '구성 요소', feature: '기능', scenario: '시나리오',
  accepted: '채택', proposed: '제안', deferred: '보류', reference: '참고', 'missing-check': '단언 채택 근거 필요',
  check: '검사', proof: '증명', audit: '감사', example: '예제 기반', property: '속성 기반', snapshot: '스냅샷 비교', fuzz: '퍼징',
  unit: '단위', integration: '통합', e2e: '종단 간',
  spec: '명세', implementation: '구현', verification: '검증',
  met: '충족', unmet: '불충족', unknown: '미확인', conflict: '상충', confirmed: '확인', candidate: '후보',
  executed: '수행 확인', skipped: '미수행', error: '조사 실패', passed: '통과', failed: '실패',
  unlinked: '절차 미연결', 'missing-run': '수행 미확인', 'no-applicable-run': '적용 가능한 수행 없음',
  inconclusive: '근거 부족', contradiction: '상충하는 근거', 'missing-observation': '관찰값 누락',
  commit: '판본 불일치', environment: '환경 불일치', condition: '조건 불일치', load: '부하 불일치',
  eligible: '진입 가능', blocked: '진입 불가', unresolved: '선행 단계 미확인',
  included: '계획에 포함', goal: '상위 목표', held: '보류', excluded: '제외', current: '적용',
  superseded: '대체됨', outside: '범위 밖', 'missing-baseline': '기준 측정 없음',
  'zero-baseline': '기준값이 0', 'missing-target': '유효한 대상 측정 없음',
  'incomplete-scope': '전체 범위 미확인', 'unlinked-obligations': '필수 절차 수 미확인',
  'no-targets': '대상 없음', 'no-instrumentation': '코드 계측 자료 없음',
  'incomplete-proof': '증명 미완료', 'partial-sample': '일부 표본만 감사',
  observation: '관찰값 대조', 'procedure-verdict': '절차 판정', 'missing-premises': '증명 전제 미확인',
  'missing-sample': '감사 표본 미확인', 'sample-count': '표본 수 불일치', 'sample-errors': '측정 오류',
  'not-applicable': '비적용', 'unreviewed': '미검토', 'ambiguous-target': '대상 측정이 여러 건',
  'ambiguous-baseline': '기준 측정이 여러 건', performance: '성능 인수 범위',
};
function term(value?: string | null): string {
  return value && Object.hasOwn(terms, value) ? terms[value] : value ?? '—';
}
function list(values?: string[]): string {
  return values?.join(' · ') || '—';
}

type Link = { target: string; text: string };
type Cell = string | number | undefined | null | Link | Link[];
interface Table {
  key: string;
  title: string;
  headers: string[];
  rows: Cell[][];
}

function reportTables(view: AnalysisView): Table[] {
  const e = view.evaluation;
  const c = e.coverage;
  const items = new Map(view.items.map(i => [i.id, i]));
  const ref = (id: string) => {
    const item = items.get(id);
    return item ? { target: id, text: item.name } : id;
  };
  const refs = (ids: string[]) => ids.length ? ids.map(id => {
    const item = items.get(id);
    return { target: id, text: item?.name ?? id };
  }) : null;
  const groups = new Map(view.groups.map(g => [g.id, g.name]));
  const membership = new Map<string, string[]>();
  for (const { itemId, groupId } of view.memberships) {
    const group = groups.get(groupId);
    if (group) membership.set(itemId, [...(membership.get(itemId) ?? []), group]);
  }
  const tables: Table[] = [];
  function add(key: string, title: string, headers: string[], rows: Cell[][]) {
    if (rows.length) tables.push({ key, title, headers, rows });
  }
  if (view.comparison) {
    const delta = view.comparison;
    add('changes', '이전 결과와 달라진 점', ['추가', '삭제', '원문 변경', '위치 이동', '계획 차이', '조사 범위 차이', '판정 규칙'],
      [[delta.added.length, delta.removed.length, delta.changed.length, delta.moved.length,
        delta.planChanged ? '있음' : '없음', delta.scopeChanged ? '있음' : '없음',
        delta.differentSchema ? '결과 형식 다름 · 공통 조사 범위만 비교' : '같은 형식']]);
    if (delta.impact) {
      const i = delta.impact;
      add('impact', '이전 계획에서 영향을 받을 수 있는 항목', ['의무', '인수 기준', '단계', '작업', '성능 지표'],
        [[list(i.obligations), list(i.criteria), list(i.stages), list(i.tasks), list(i.metrics)]]);
    }
    add('review', '재검토할 연결', ['연결', '이유', '이전 원문', '현재 원문'],
      delta.reviews.map(r => [r.id, r.reason, list(r.before), list(r.after)]));
    add('new-runs', '추가된 수행 근거', ['사건', '구분'], delta.evidence.map(r => [r.id, r.reason]));
    add('source-changes', '원문 변경', ['영역', '항목', '이전 위치', '현재 위치'],
      delta.sources.map(r => [term(r.area), ref(r.itemId), r.before, r.after]));
  }
  const d = view.diagnosis;
  const procedures = new Map(d.methods.map(p => [p.itemId, p]));
  const duties = new Map(e.obligations.map(o => [o.id, o]));
  const targets = new Map(e.performance.map(p => [p.id, p]));
  const visible = (id: string) => items.has(id);
  const focused = 'find' in view || 'selected' in view || 'group' in view;
  for (const aspect of ['scenario','program','component','feature']) {
    add(aspect, term(aspect) + '별 현황', ['이름', '소속 근거', '적용 기준', '구현 근거', '검증 정의 / 수행 확인', '조건별 판정', '성능', '공백 있는 기준'],
      d.groups.filter(g => g.aspect === aspect && (!focused || ('group' in view && g.id === view.group))).map(g => [
        { target: g.id, text: g.name }, (g.explicit ? '명시 · ' : '추정 · ') + g.reason,
        g.applicable || '미확인', g.implemented,
        g.procedureIds.length + ' / ' + g.procedureIds.filter(id => procedures.get(id)?.execution === 'executed').length,
        list(g.obligationIds.map(id => id + ' ' + term(duties.get(id)?.status))),
        list(g.performanceIds.map(id => id + ' ' + term(targets.get(id)?.status) + ' ' + term(targets.get(id)?.reason))),
        g.gaps.length,
      ]));
  }
  add('gaps', '적용 기준과 공백', ['기준', '출처', '구현 근거', '절차', '대응 후보', '더 확인할 내용'],
    d.conditions.filter(c => visible(c.itemId) && c.basis).sort((a,b) => b.gaps.length - a.gaps.length).map(c => [
      ref(c.itemId), c.basis === 'plan' ? '검토 계획' : c.reason, refs(c.implementationIds), refs(c.procedureIds),
      refs(c.candidateIds), list(c.gaps),
    ]));
  add('unresolved', '기준 대응을 검토할 구현', ['항목', '위치', '이유'],
    d.unresolved.filter(r => visible(r.itemId)).map(r => [ref(r.itemId), items.get(r.itemId)!.path, r.reason]));
  add('sources', '문서 상태와 출처', ['원문 ID', '항목', '상태', '판단 근거', '판본'],
    d.conditions.filter(c => visible(c.itemId)).map(c => [items.get(c.itemId)!.externalId, ref(c.itemId),
      term(c.state), c.reason, items.get(c.itemId)!.externalRevision]));
  add('practice', '전체 검증 방식별 현황', ['방식', '절차', '설정 후보', '수행 확인 절차', '현재 사건', '관련 의무'],
    d.byPractice.map(p => [term(p.kind), p.procedureIds.length, p.configurationIds.length, p.executedIds.length,
      p.runIds.length, list(p.obligationIds)]));
  add('methods', '검증 방식과 설정', ['절차', '방식과 원문', '대상 범위', '설정 후보', '검사 기준', '의무', '수행'],
    d.methods.filter(m => visible(m.itemId)).map(m => [
      ref(m.itemId), list(m.practices.map(p => term(p.kind) + ' · ' + term(p.state) + ' · ' + p.reason + ' · ' + p.itemId)),
      m.scopes.length ? list(m.scopes.map(s => term(s.scope) + ' · ' + s.source)) :
        m.scopeCandidate ? term(m.scopeCandidate) + ' 후보' : '미확인', refs(m.configurationIds), refs(m.assertionIds), list(m.obligationIds), term(m.execution),
    ]));
  const coverage = {
    '작업 완료': c.tasks, '구현 근거': c.implementation, '절차 연결': c.linked,
    '검증 의무 충족': c.satisfied, '시험 통과': c.tests, '절차 수행': c.execution,
    '코드 커버리지': c.code, '유효한 측정': c.measured, '성능 요구 충족': c.performance,
  };
  if (view.plan !== undefined) {
    add('coverage', '전체 계획의 진행과 검증', ['지표', '확인 / 전체', '확인한 대상', '남은 대상', '산출 한계'],
      Object.entries(coverage).map(([name, value]) => [
        name, value.denominator ? value.numerator + '/' + value.denominator
          : value.denominator === 0 ? '대상 없음' : '분모 미확인',
        list(value.confirmed), list(value.remaining), term(value.reason),
      ]));
  }
  add('excluded', '작업 완료율에서 제외한 항목', ['ID', '이유'],
    c.excludedTasks.map(t => [t.id, term(t.reason)]));
  add('tasks', '개발 작업', ['ID', '작업', '범위', '보고 내용', '단계', '완료 기준', '근거'],
    e.tasks.map(t => [t.id, t.title, term(t.scope), t.reported, list(t.stageIds), term(t.status), t.source]));
  add('decisions', '설계 결정', ['ID', '대상', '선택', '적용', '대체한 결정', '근거'],
    e.decisions.map(d => [d.id, d.subject, d.choice, term(d.status), d.supersedes, d.source]));
  add('stages', '검증 단계', ['ID', '선행 단계', '진입', '수행', '통과 조건', '인수 기준', '근거'],
    e.stages.map(s => [s.id, list(s.after), term(s.entry), term(s.execution), term(s.status), list(s.criterionIds), s.source]));
  add('criteria', '인수 기준', ['ID', '의무', '구현', '구현 후보', '판정', '근거'],
    e.criteria.map(i => [i.id, list(i.obligationIds), list(i.implementationIds), list(i.candidateIds), term(i.status), i.source]));
  add('duties', '검증 의무', ['ID', '명세', '환경과 조건', '절차', '판정', '남은 이유', '수행과 근거'],
    e.obligations.map(o => [
      o.id, ref(o.specId), [o.environment, o.condition].filter(Boolean).join(' · '), refs(o.procedureIds),
      term(o.status), [o.reason, ...o.excluded.map(x => x.reason)].filter(Boolean).map(term).join(' · '),
      [...(o.checks ?? []).map(c => c.assertionId + ' · ' + c.reason), ...o.assessments.map(a => [a.runId, term(a.status), term(a.reason)].join(' ')), o.source].join(' · '),
    ]));
  add('metrics', '성능 측정 계획', ['지표', '구간', '환경', '조건', '부하', '예열', '표본', '통계량', '근거'],
    e.metrics.map(m => [m.id, m.boundary, m.environment, m.condition, m.load, m.warmup, m.sampleCount,
      'p' + m.percentile + ' · ' + m.unit, m.source]));
  const units = new Map(e.metrics.map(m => [m.id, m.unit]));
  add('performance', '성능 요구조건', ['ID', '명세', '지표', '대상 / 기준', '비교값', '한계', '판정', '근거'],
    e.performance.map(p => {
      const unit = p.basis === 'changePercent' ? '%' : units.get(p.metricId) ?? '';
      return [
        p.id, ref(p.specId), p.metricId, [p.targetId ?? '미확인', p.baselineId].filter(Boolean).join(' / '),
        p.value === null ? term(p.reason) : String(p.value) + unit,
        p.operator + ' ' + p.limit + unit, term(p.status), p.source,
      ];
    }));
  add('measurements', '측정 결과', ['ID', '지표', '환경', '부하', '표본', '측정값', '유효성', '수행', '근거'],
    e.measurements.map(m => [
      m.id, m.metricId, m.environment, m.load, m.sampleCount, m.value === null ? '미확인' : m.value + m.unit,
      m.valid ? '유효' : list(m.reasons.map(term)), m.runId, m.source,
    ]));
  add('procedures', '검증 절차', ['항목', '방법', '현재 판본', '수행 ID', '제외한 수행'],
    e.procedures.filter(p => items.has(p.itemId)).map(p => [
      ref(p.itemId), p.method, p.execution === 'unknown' ? '수행 미확인' : term(p.execution), list(p.runIds),
      list(p.excluded.map(x => x.runId + ' · ' + term(x.reason))),
    ]));
  add('runs', '수행 기록', ['ID', '절차', '판본', '환경과 조건', '기대값', '관찰값', '결과', '보고서 출력', '출처'],
    view.runs.map(r => [
      r.id, ref(r.itemId), r.commit, [r.environment, r.condition].filter(Boolean).join(' · '),
      r.expected, r.observed, term(r.status), r.output, r.report + ' · 사건 ' + r.event +
        ' · 수행 시각 ' + (r.performedAt ?? '미확인') + ' · 반입 ' + (r.importedAt ?? '미확인'),
    ]));
  add('evidence', '증명 전제와 감사 범위', ['수행 ID', '전제', '남은 증명', '표본 / 모집단', '선정 방법', '근거'],
    e.evidence.map(v => [
      v.runId, list(v.proof?.assumptions), list(v.proof?.remaining),
      v.audit && v.audit.sampled + '/' + v.audit.population, v.audit?.selection, v.source,
    ]));
  add('relations', '관계와 근거', ['출발', '관계', '도착', '조건', '상태', '근거', '관계 ID'],
    view.relations.map(r => [ref(r.from), r.kind, ref(r.to), r.condition, term(r.state), r.reason, r.id]));
  add('items', '항목과 원문', ['항목', '영역과 종류', '그룹', '조건', '원본 위치', '원문 발췌', '항목 ID', '근거 ID'],
    view.items.map(i => [
      [i.externalId, i.externalRevision && '판본 ' + i.externalRevision, i.name].filter(Boolean).join(' · '),
      term(i.area) + ' · ' + i.kind,
      list(membership.get(i.id)), i.condition, i.path + ':' + i.start + '–' + i.end,
      i.evidence.excerpt, i.id, i.evidence.id,
    ]));
  add('scope', '조사 한계와 제외', ['대상', '설명'], [
    ...view.scope.limits.map(reason => ['조사 한계', reason]),
    ...view.scope.excluded.map(f => [f.path, f.reason]),
  ]);
  return tables;
}

function summary(view: AnalysisView): string[] {
  const o = view.diagnosis.overview;
  return [
    '전체 구성 요소 ' + o.components + '개 · 접점 ' + o.interfaces + '개 · 파일 간 정적 참조 ' + o.dependencies + '건',
    '적용 기준 ' + (o.applicable || '미확인') + ' · 구현 근거 있음 ' + o.implemented + ' · 공백 있음 ' + o.gaps +
      ' · 기준 대응을 검토할 구현 ' + o.unresolved,
    '검증 정의 ' + o.procedures + ' · 설정 연결 후보 ' + o.configured + ' · 현재 판본 수행 확인 ' + o.executed,
    '조사 파일 ' + view.scope.files.length + ' · 조사 제외 ' + view.scope.excluded.length +
      ' · 한계 ' + view.scope.limits.length,
    ...(view.parent ? ['비교 기준 ' + view.parent] : []),
    ...('group' in view ? ['선택 묶음 ' + view.group + ' · 지표의 기준은 전체 계획입니다.'] : []),
    '결과 ' + view.id, '커밋 ' + view.commit,
    view.createdAt + ' · ' + view.reason,
    '표시 항목 ' + view.items.length + '건 · 관계 ' + view.relations.length + '건 · 수행 기록 ' + view.runs.length + '건',
    ...('selected' in view ? ['선택 항목 ' + view.selected + ' · 지표의 기준은 전체 계획입니다.'] : []),
    ...('find' in view ? ['검색 결과 · ' + view.find + ' · 지표의 기준은 전체 계획입니다.'] : []),
    view.evaluation.coverage.scope?.source ?? '계획 범위 미확인',
  ];
}

function markdown(value: Cell): string {
  if (Array.isArray(value)) return value.map(markdown).join(' · ');
  const text = value && typeof value === 'object' ? value.text + ' · ' + value.target : value;
  return escapeHtml(String(text || text === 0 ? text : '—'))
    .replace(/[\\|[\]*!~]/g, c => '&#' + c.charCodeAt(0) + ';')
    .replace(/[\r\n]+/g, ' ');
}

export function renderAnalysisMarkdown(view: AnalysisView): string {
  const lines = ['# Unfold Lens 분석 결과', '', ...summary(view).map(s => '- ' + markdown(s)), ''];
  for (const { title, headers, rows } of reportTables(view)) {
    lines.push('## ' + title, '', '| ' + headers.join(' | ') + ' |', '| ' + headers.map(() => '---').join(' | ') + ' |');
    for (const row of rows) lines.push('| ' + row.map(markdown).join(' | ') + ' |');
    lines.push('');
  }
  return lines.join('\n');
}

function htmlCell(value: Cell, page: string | undefined, groups: Map<string, string[]>): string {
  if (Array.isArray(value)) return value.map(link => htmlCell(link, page, groups)).join('');
  if (value && typeof value === 'object') {
    if (value.target.startsWith('view_')) {
      const href = page ? page + '?group=' + value.target : '#' +
        (groups.get(value.target)?.[0] ?? 'items');
      return '<a href="' + escapeHtml(href) + '">' + escapeHtml(value.text) + '</a>';
    }
    const href = page && value.target.startsWith('item_') ? page + '/items/' + value.target : '#' + value.target;
    return '<a href="' + escapeHtml(href) + '">' + escapeHtml(value.text) + '</a>' +
      '<small>' + escapeHtml(value.target.slice(0, 14)) + '…</small>';
  }
  return escapeHtml(String(value || value === 0 ? value : '—'));
}

function htmlTable(table: Table, groups: Map<string, string[]>, page?: string): string {
  const { key, title, headers, rows } = table;
  const head = headers.map(h => '<th scope="col">' + h + '</th>').join('');
  const body = rows.map(row => {
    const id = key === 'items' ? ' id="' + escapeHtml(String(row[6])) + '"' : '';
    const cells = row.map((cell, n) => {
      const value = htmlCell(cell, page, groups);
      const link = page && key === 'items' && n === 0
        ? '<a href="' + page + '/items/' + escapeHtml(String(row[6])) + '">' + value + '</a>' : value;
      return '<td>' + link + '</td>';
    }).join('');
    return '<tr' + id + '>' + cells + '</tr>';
  }).join('');
  return '<section id="' + key + '"><h2>' + title + '</h2><div class="table"><table><thead><tr>' +
    head + '</tr></thead><tbody>' + body + '</tbody></table></div></section>';
}

const css = `
:root{font:16px/1.6 system-ui,sans-serif;color:#152a34;background:#f2f6f7}
body{margin:0}main{max-width:1280px;padding:0 4vw 3rem;margin:auto}
header{background:#123038;color:white;padding:2rem 4vw}header>div{max-width:1280px;margin:auto}
h1,h2{line-height:1.3;letter-spacing:-.04em}h1{margin:0 0 .8rem}h2{font-size:1.2rem}
p{overflow-wrap:anywhere;font-size:.88rem;margin:.25rem 0;color:#d0e2e3}
nav{display:flex;gap:.5rem;flex-wrap:wrap;margin:1.4rem 0}
a{color:#09634f;text-underline-offset:3px}nav a{background:#dcedea;padding:.3rem .75rem;border-radius:4px;text-decoration:none}
form{margin:1rem 0;display:flex;gap:.6rem;flex-wrap:wrap}
input,button{font:inherit;border-radius:5px;padding:.4rem .75rem}
input{background:white;border:1px solid #94a9ae;flex:1;min-width:12rem}
button{cursor:pointer;background:#09634f;color:white;border:none}
section{margin:2rem 0}.table{overflow:auto;max-height:70vh;border-radius:8px;background:white}
table{border-collapse:collapse;width:100%;font-size:.875rem;text-align:left}
th,td{padding:.7rem;vertical-align:top;min-width:5rem;max-width:30rem;overflow-wrap:anywhere;border-bottom:1px solid #dde6e8}
td{white-space:pre-wrap}th{background:#e0e9eb;position:sticky;top:0}
small{display:block;color:#48616a;font:12px/1.8 monospace}
tr:target,tbody tr:hover{background:#fff1c7}tr:target{scroll-margin-block:4rem}
#items td:nth-child(6){font:12px/1.6 monospace;min-width:22rem}
svg{display:block;margin:auto}svg text{font:13px system-ui,sans-serif;fill:#183842}svg a:hover rect{stroke:#087f69;stroke-width:2}
dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(12rem,1fr));margin:1.5rem 0;gap:.75rem}
dl div{border-top:3px solid #138566;border-radius:6px;padding:1rem;background:white;box-shadow:0 2px 4px #1230380a}
dt{font-size:.875rem;font-weight:600;color:#31545e}dd{margin:.25rem 0 0;font-size:1.45rem;font-weight:700}
dd.hint{font-size:.8rem;font-weight:400;color:#48616a}#gaps td:last-child{color:#873d10;min-width:12rem}
#methods td:first-child,#gaps td:first-child{min-width:12rem}a:focus-visible{outline:3px solid #e69731}
@media(max-width:620px){dl{grid-template-columns:repeat(2,minmax(0,1fr))}dl div:last-child{grid-column:span 2}}
@media print{.table{max-height:none;overflow:visible}nav{display:none}table{font-size:9pt}}
`;

export function renderAnalysisIndex(input: Awaited<ReturnType<typeof analysisPage>> | string[]): string {
  const { rows, total, page, pages }: Awaited<ReturnType<typeof analysisPage>> = Array.isArray(input)
    ? { rows: input.map(id => ({ id, reason: '저장 결과' })), total: input.length, page: 1, pages: 1 } : input;
  const body = rows.map(row => {
    const path = '/results/' + escapeHtml(row.id);
    const detail = row.commit ? '<small>' + escapeHtml(row.createdAt!) + ' · ' + escapeHtml(row.commit) +
      '</small>항목 ' + row.items + '건 · 수행 기록 ' + row.runs + '건' : '';
    return '<li><a href="' + path + '"><strong>' + escapeHtml(row.reason) + '</strong></a>' +
      detail + '<small>' + escapeHtml(row.id) + '</small></li>';
  }).join('');
  const pager = '<nav>' + (page > 1 ? '<a href="/results?page=' + (page - 1) + '">이전</a>' : '') +
    page + ' / ' + pages + (page < pages ? '<a href="/results?page=' + (page + 1) + '">다음</a>' : '') + '</nav>';
  return '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Unfold Lens 분석 목록</title><style>' + css +
    'ul{padding:0}li{list-style:none;overflow-wrap:anywhere;background:white;padding:1.2rem;margin:1rem 0;border-radius:8px}</style>' +
    '<header><div><h1>Unfold Lens</h1><p>저장된 분석 결과 ' + total + '건 · 최근 저장 순</p></div></header><main>' +
    (rows.length ? '<ul>' + body + '</ul>' + pager : '먼저 CLI에서 <code>unfold-lens analysis scan</code>을 실행하세요.') +
    '</main></html>';
}

export function renderAnalysisHtml(view: AnalysisView, online = false): string {
  const tables = reportTables(view);
  const graph = renderAnalysisGraph(view);
  const groups = new Map(view.diagnosis.groups.map(g => [g.id, g.itemIds]));
  const page = online ? '/results/' + escapeHtml(view.id) : undefined;
  const d = view.diagnosis.overview;
  const coverage = view.evaluation.coverage;
  const meter = (c: typeof coverage.tasks) => c.denominator === null ? '미확인'
    : c.denominator ? c.numerator + ' / ' + c.denominator : '대상 없음';
  const cards = [
    ['적용 기준', d.applicable || '미확인', d.applicable ? '공백이 있는 기준 ' + d.gaps + '건' : '채택 근거 필요'],
    ['구현 근거', d.implemented + '건', '대응 검토가 필요한 구현 ' + d.unresolved + '건'],
    ['작업 완료', meter(coverage.tasks), '전체 계획 기준'],
    ['검증 의무 충족', meter(coverage.satisfied), '절차 ' + d.procedures + '건 중 수행 확인 ' + d.executed + '건'],
    ['성능 목표 충족', meter(coverage.performance), '유효한 측정 ' + coverage.measured.numerator + '건'],
  ].map(([label, value, hint]) => '<div><dt>' + label + '</dt><dd>' + value +
    '</dd><dd class="hint">' + hint + '</dd></div>').join('');
  const controls = page ? '<nav><a href="/results">결과 목록</a><a href="' + page + '">전체 결과</a></nav>' +
    '<form action="' + page + '" method="get"><input type="search" name="q" aria-label="항목 검색" maxlength="256" ' +
    'placeholder="항목 이름, 그룹, 문서 번호, 경로 검색" value="' +
    escapeHtml('find' in view ? String(view.find) : '') + '"><button>검색</button></form>' : '';
  const links = tables.map(t => '<a href="#' + t.key + '">' + t.title + '</a>').join('');
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Unfold Lens 분석 결과</title>' +
    '<style>' + css + '</style></head><body><header><div><h1>Unfold Lens 분석 결과</h1>' +
    summary(view).map(s => '<p>' + escapeHtml(s) + '</p>').join('') +
    '</div></header><main><dl aria-label="전체 현황">' + cards + '</dl>' + controls +
    '<nav>' + links + (graph ? '<a href="#graph">관계 그래프</a>' : '') + '</nav>' +
    tables.map(table => htmlTable(table, groups, page)).join('') + graph + '</main></body></html>';
}
