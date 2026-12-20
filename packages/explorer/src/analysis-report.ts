import type { AnalysisView } from '@unfold-lens/core';
import { escapeHtml } from './report-html.js';
import { renderAnalysisGraph } from './analysis-graph.js';

const terms: Readonly<Record<string, string>> = {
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

type Cell = string | number | undefined | null | { target: string; text: string };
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
      o.id, ref(o.specId), [o.environment, o.condition].filter(Boolean).join(' · '), list(o.procedureIds),
      term(o.status), [o.reason, ...o.excluded.map(x => x.reason)].filter(Boolean).map(term).join(' · '),
      [...o.assessments.map(a => [a.runId, term(a.status), term(a.reason)].join(' ')), o.source].join(' · '),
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
      r.expected, r.observed, term(r.status), r.output, r.report + ' · 사건 ' + r.event,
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
  return [
    '결과 ' + view.id, '커밋 ' + view.commit,
    view.createdAt + ' · ' + view.reason,
    '표시 항목 ' + view.items.length + '건 · 관계 ' + view.relations.length + '건 · 수행 기록 ' + view.runs.length + '건',
    ...('selected' in view ? ['선택 항목 ' + view.selected + ' · 지표의 기준은 전체 계획입니다.'] : []),
    ...('find' in view ? ['검색 결과 · ' + view.find + ' · 지표의 기준은 전체 계획입니다.'] : []),
    view.evaluation.coverage.scope?.source ?? '계획 범위 미확인',
  ];
}

function markdown(value: Cell): string {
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

function htmlCell(value: Cell): string {
  if (value && typeof value === 'object') {
    return '<a href="#' + escapeHtml(value.target) + '">' + escapeHtml(value.text) + '</a>' +
      '<small>' + escapeHtml(value.target.slice(0, 14)) + '…</small>';
  }
  return escapeHtml(String(value || value === 0 ? value : '—'));
}

function htmlTable(table: Table, page?: string): string {
  const { key, title, headers, rows } = table;
  const head = headers.map(h => '<th scope="col">' + h + '</th>').join('');
  const body = rows.map(row => {
    const id = key === 'items' ? ' id="' + escapeHtml(String(row[6])) + '"' : '';
    const cells = row.map((cell, n) => {
      const value = htmlCell(cell);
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
@media print{.table{max-height:none;overflow:visible}nav{display:none}table{font-size:9pt}}
`;

export function renderAnalysisIndex(ids: string[]): string {
  const rows = ids.map(id => '<li><a href="/results/' + escapeHtml(id) + '">' + escapeHtml(id) + '</a></li>');
  return '<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Unfold Lens 분석 목록</title><style>' + css + 'li{overflow-wrap:anywhere;margin:1rem 0}</style>' +
    '<header><div><h1>Unfold Lens</h1><p>저장된 분석 결과 ' + ids.length + '건</p></div></header><main>' +
    (rows.length ? '<ul>' + rows.join('') + '</ul>' : '먼저 CLI에서 <code>unfold-lens analysis scan</code>을 실행하세요.') +
    '</main></html>';
}

export function renderAnalysisHtml(view: AnalysisView, online = false): string {
  const tables = reportTables(view);
  const graph = renderAnalysisGraph(view);
  const page = online ? '/results/' + escapeHtml(view.id) : undefined;
  const controls = page ? '<nav><a href="/results">결과 목록</a><a href="' + page + '">전체 결과</a></nav>' +
    '<form action="' + page + '" method="get"><input type="search" name="q" aria-label="항목 검색" maxlength="256" ' +
    'placeholder="항목 이름, 그룹, 문서 번호, 경로 검색" value="' +
    escapeHtml('find' in view ? String(view.find) : '') + '"><button>검색</button></form>' : '';
  const links = tables.map(t => '<a href="#' + t.key + '">' + t.title + '</a>').join('');
  return '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Unfold Lens 분석 결과</title>' +
    '<style>' + css + '</style></head><body><header><div><h1>Unfold Lens 분석 결과</h1>' +
    summary(view).map(s => '<p>' + escapeHtml(s) + '</p>').join('') +
    '</div></header><main>' + controls + '<nav>' + (graph ? '<a href="#graph">관계 그래프</a>' : '') + links + '</nav>' +
    graph + tables.map(table => htmlTable(table, page)).join('') + '</main></body></html>';
}
