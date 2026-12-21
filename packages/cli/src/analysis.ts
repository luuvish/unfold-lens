import { analysisView, type AnalysisView } from '@unfold-lens/core';
import {
  diffAnalysis, listAnalysisIds, queryAnalysis, reviewAnalysisFile, scanAnalysis,
} from '@unfold-lens/app';
import { renderAnalysisHtml, renderAnalysisMarkdown } from '@unfold-lens/explorer';
import type { AnalysisAction, GlobalCliOptions } from './parse.js';
import { formatJson } from './format.js';

const verdict = { met: '충족', unmet: '불충족', conflict: '상충', unknown: '미확인' };
const execution = { executed: '수행 기록 있음', skipped: '미실행', error: '조사 실패', unknown: '수행 미확인' };
const area = { spec: '명세', implementation: '구현', verification: '검증' };

const aspects = { program: '프로그램', component: '구성 요소', feature: '기능', scenario: '시나리오' };
const states = { accepted: '채택', proposed: '제안', deferred: '보류', superseded: '대체', reference: '참고', unknown: '미확인' };

function summary(view: AnalysisView, compact = false): string {
  const { evaluation: e } = view;
  const lines = [
    '분석 결과 ' + view.id,
    '커밋 ' + view.commit + ' · ' + view.reason,
    '원본 ' + view.scope.files.length + '개 · 제외 ' + view.scope.excluded.length + '개',
    '표시 중인 항목 ' + view.items.length + '개 · 관계 ' + view.relations.length + '개',
  ];
  const { overview: d, groups, conditions, unresolved, methods } = view.diagnosis;
  lines.push('전체 진단 · 프로그램 ' + d.programs + ' · 구성 요소 ' + d.components + ' · 접점 ' + d.interfaces +
    ' · 파일 간 정적 참조 ' + d.dependencies,
    '적용 기준 ' + (d.applicable ? d.applicable + ' · 구현 근거 있음 ' + d.implemented + ' · 공백 있음 ' + d.gaps : '미확인') +
      ' · 기준 대응을 검토할 구현 ' + d.unresolved,
    '검증 정의 ' + d.procedures + ' · 설정 연결 후보 ' + d.configured + ' · 현재 판본 수행 확인 ' + d.executed,
    Object.entries(states).map(([key, label]) => label + ' ' + d.states[key]).join(' · '));
  for (const p of view.diagnosis.byPractice) {
    lines.push('  ' + (p.kind === 'unknown' ? '방식 미확인' : p.kind) + ' · 정의 ' + p.procedureIds.length +
      ' · 설정 후보 ' + p.configurationIds.length + ' · 수행 확인 ' + p.executedIds.length);
  }
  if (!view.plan) lines.push('진행·검증·성능 계획 범위 미확인');
  if (view.comparison) {
    const c = view.comparison;
    lines.push('비교 기준 ' + c.base, '추가 ' + c.added.length + ' · 삭제 ' + c.removed.length +
      ' · 변경 ' + c.changed.length + ' · 이동 ' + c.moved.length + ' · 재검토 ' + c.reviews.length);
    if (c.impact) lines.push('이전 계획 영향 후보 · 작업 ' + (c.impact.tasks.join(', ') || '없음') +
      ' · 단계 ' + (c.impact.stages.join(', ') || '없음'));
    for (const row of c.evidence) lines.push('  ' + row.id + ' · ' + row.reason);
    for (const row of c.reviews) lines.push('  ' + row.id + ' · ' + row.reason + ' · ' +
      row.before.join(', ') + ' → ' + row.after.join(', '));
  }
  const visible = new Set(view.items.map(i => i.id));
  const focused = 'selected' in view || 'find' in view || 'group' in view;
  for (const group of groups) {
    if (focused && !('group' in view && view.group === group.id)) continue;
    if (compact && group.aspect !== 'program' && group.aspect !== 'scenario') continue;
    lines.push('  [' + aspects[group.aspect] + '] ' + group.name + ' · ' + group.reason +
      ' · 적용 기준 ' + group.applicable + ' · 공백 ' + group.gaps.length + ' · ' + group.id);
  }
  if (compact) {
    if (view.plan) {
      for (const [name, metric] of Object.entries({ '작업 완료': e.coverage.tasks, '검증 의무 충족': e.coverage.satisfied,
        '성능 충족': e.coverage.performance })) {
        lines.push(name + ' ' + (metric.denominator === null ? '분모 미확인' : metric.denominator ?
          metric.numerator + '/' + metric.denominator : '대상 없음'));
      }
    }
    lines.push('조회  unfold-lens analysis show --result ' + view.id + ' --group <묶음 ID>');
    return lines.join('\n') + '\n';
  }
  const gaps = new Map(conditions.filter(c => visible.has(c.itemId)).map(c => [c.itemId,
    [states[c.state], c.basis === 'plan' ? '검토 계획 적용' : c.reason, ...c.gaps].join(' · ')]));
  for (const row of unresolved) gaps.set(row.itemId, row.reason);
  const procedures = new Map(methods.map(p => [p.itemId, p]));
  const names = new Map(view.items.map(i => [i.id, i.name]));
  for (const item of view.items) {
    const procedure = procedures.get(item.id);
    const title = [item.externalId, item.externalRevision && '판본 ' + item.externalRevision, item.name].filter(Boolean).join(' · ');
    lines.push('', '  [' + area[item.area] + ' · ' + item.kind + '] ' + title +
      (procedure ? ' · ' + execution[procedure.execution] + ' · 방식 ' +
        (procedure.practices.map(p => p.kind + ' (' + p.state + ')').join(', ') || '미확인') +
        ' · 범위 ' + (procedure.scopes.length ? procedure.scopes.map(s => s.scope + ' ' + s.source).join(', ')
          : procedure.scopeCandidate ? procedure.scopeCandidate + ' 후보' : '미확인') : '') +
      (gaps.has(item.id) ? ' · ' + gaps.get(item.id) : ''),
      '  ' + item.id + '  ' + item.path + ':' + item.start + '-' + item.end);
    if ('selected' in view) lines.push('  ' + item.evidence.excerpt.replaceAll('\n', '\n  '));
  }
  if (view.relations.length) lines.push('', '관계와 근거');
  for (const link of view.relations) {
    lines.push('  ' + names.get(link.from) + ' → ' + names.get(link.to) +
      ' [' + link.kind + ' · ' + (link.state === 'confirmed' ? '확인' : '후보') + '] ' + link.reason +
      (link.condition ? ' (' + link.condition + ')' : ''));
  }
  for (const run of view.runs) {
    lines.push('  ' + names.get(run.itemId) + ' · ' + run.report + ' 사건 ' + run.event +
      ' · ' + run.environment + ' · ' + run.status + ' · 관찰 ' + (run.observed ?? '미확인') +
      ' · 수행 시각 ' + (run.performedAt ?? '미확인') + ' · 반입 ' + (run.importedAt ?? '미확인') +
      (run.output ? ' · 출력 ' + run.output : '') +
      (run.commit === view.commit ? '' : ' (다른 판본)'));
  }
  if (view.plan) {
    lines.push('', '전체 계획 기준');
    for (const o of e.obligations) {
      const gap = o.reason === 'unlinked' ? '절차 미연결' : o.reason === 'missing-run' ? '수행 미확인' : o.reason;
      lines.push('  ' + o.id + ' ' + verdict[o.status] + ' · ' + o.source + (gap ? ' · ' + gap : '') +
        ' · ' + [o.environment, o.condition, ...o.assessments.map(a => a.runId + ' ' + a.reason),
          ...o.excluded.map(a => a.runId + ' 제외 ' + a.reason)].filter(Boolean).join(' · '));
    }
    for (const p of e.performance) {
      lines.push('  ' + p.id + ' ' + verdict[p.status] + ' · ' + (p.value ?? p.reason) +
        ' (' + p.basis + ' ' + p.operator + ' ' + p.limit + ')');
    }
    for (const task of e.tasks) lines.push('  ' + task.title + ' · ' + verdict[task.status]);
    const c = e.coverage;
    const metrics = { '작업 완료': c.tasks, '구현 근거': c.implementation, '절차 연결': c.linked,
      '검증 의무 충족': c.satisfied, '시험 통과': c.tests, '측정 근거': c.measured, '성능 충족': c.performance };
    for (const [name, meter] of Object.entries(metrics)) {
      lines.push('  ' + name + ' ' + (meter.denominator
        ? meter.numerator + '/' + meter.denominator : meter.denominator === 0 ? '대상 없음' : '분모 미확인'));
    }
  }
  for (const limit of view.scope.limits) lines.push('조사 한계 · ' + limit);
  return lines.join('\n') + '\n';
}

export async function runAnalysisCommand(root: string, global: GlobalCliOptions, payload: Exclude<AnalysisAction, { action: 'serve' | 'watch' }>) {
  let view: AnalysisView;
  switch (payload.action) {
    case 'list': {
      const results = await listAnalysisIds(root);
      return global.json ? formatJson({ results }) : results.join('\n') + '\n';
    }
    case 'diff': {
      const result = await diffAnalysis(root, payload.base, payload.result);
      if (global.json) return formatJson(result);
      return [
        result.base + ' → ' + result.head,
        '항목 추가 ' + result.added.length + ' · 삭제 ' + result.removed.length +
          ' · 변경 ' + result.changed.length + ' · 이동 ' + result.moved.length,
        '관계 재검토 ' + result.relationsToReview.length + ' · 영향 후보 ' + result.possiblyAffected.length,
        '수행 추가 ' + result.runsAdded.length + ' · 현재 결과에 없는 수행 ' + result.runsAbsent.length,
        '계획 차이 ' + (result.planChanged ? '있음' : '없음') + ' · 조사 범위 차이 ' + (result.scopeChanged ? '있음' : '없음'),
        ...(result.impact ? ['이전 계획 영향 후보 · 작업 ' + (result.impact.tasks.join(', ') || '없음') +
          ' · 단계 ' + (result.impact.stages.join(', ') || '없음')] : []),
        ...result.evidence.map(r => r.id + ' · ' + r.reason),
        ...result.reviews.map(r => r.id + ' · ' + r.reason + ' · ' + r.before.join(', ') + ' → ' + r.after.join(', ')),
        ...(result.differentSchema ? ['결과 형식 다름 · 공통 조사 범위만 비교'] : []),
        '검증 의무 충족 건수 ' + result.before.coverage.satisfied.numerator + ' → ' + result.after.coverage.satisfied.numerator,
      ].join('\n') + '\n';
    }
    case 'scan':
      view = analysisView(await scanAnalysis(root, global.commit, payload.base));
      break;
    case 'apply':
      view = analysisView(await reviewAnalysisFile(root, payload.result, payload.input));
      break;
    case 'show': {
      view = await queryAnalysis(root, payload.result, payload.item, payload.find, payload.group);
      if (payload.format) {
        const content = payload.format === 'html' ? renderAnalysisHtml(view) : renderAnalysisMarkdown(view);
        return global.json ? formatJson({ id: view.id, format: payload.format, content }) : content;
      }
      break;
    }
  }
  if (global.json) return formatJson(view);
  return summary(view, payload.action !== 'show' && view.items.length > 100);
}
