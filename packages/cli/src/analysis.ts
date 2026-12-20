import { analysisView, type AnalysisView } from '@unfold-lens/core';
import {
  executeAnalysis, diffAnalysis, listAnalysisIds, queryAnalysis, reviewAnalysisFile, scanAnalysis,
} from '@unfold-lens/app';
import { renderAnalysisHtml, renderAnalysisMarkdown } from '@unfold-lens/explorer';
import type { AnalysisAction, GlobalCliOptions } from './parse.js';
import { formatJson } from './format.js';

const verdict = { met: '충족', unmet: '불충족', conflict: '상충', unknown: '미확인' };
const execution = { executed: '수행 기록 있음', skipped: '미실행', error: '조사 실패', unknown: '수행 미확인' };
const area = { spec: '명세', implementation: '구현', verification: '검증' };

function summary(view: AnalysisView): string {
  const { evaluation: e } = view;
  const lines = [
    '분석 결과 ' + view.id,
    '커밋 ' + view.commit + ' · ' + view.reason,
    '원본 ' + view.scope.files.length + '개 · 제외 ' + view.scope.excluded.length + '개',
    '표시 중인 항목 ' + view.items.length + '개 · 관계 ' + view.relations.length + '개',
  ];
  const procedures = new Map(e.procedures.map(p => [p.itemId, p]));
  const names = new Map(view.items.map(i => [i.id, i.name]));
  for (const item of view.items) {
    const procedure = procedures.get(item.id);
    const title = [item.externalId, item.externalRevision && '판본 ' + item.externalRevision, item.name].filter(Boolean).join(' · ');
    lines.push('', '  [' + area[item.area] + ' · ' + item.kind + '] ' + title +
      (procedure ? ' · ' + execution[procedure.execution] : ''),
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
      (run.output ? ' · 출력 ' + run.output : '') +
      (run.commit === view.commit ? '' : ' (다른 판본)'));
  }
  if (view.plan) {
    lines.push('', '전체 계획 기준');
    for (const o of e.obligations) {
      const gap = o.reason === 'unlinked' ? '절차 미연결' : o.reason === 'missing-run' ? '수행 미확인' : o.reason;
      lines.push('  ' + o.id + ' ' + verdict[o.status] + ' · ' + o.source + (gap ? ' · ' + gap : ''));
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

export async function runAnalysisCommand(root: string, global: GlobalCliOptions, payload: Exclude<AnalysisAction, { action: 'serve' }>) {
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
        '검증 의무 충족 건수 ' + result.before.coverage.satisfied.numerator + ' → ' + result.after.coverage.satisfied.numerator,
      ].join('\n') + '\n';
    }
    case 'scan':
      view = analysisView(await scanAnalysis(root, global.commit, payload.base));
      break;
    case 'apply':
      view = analysisView(await reviewAnalysisFile(root, payload.result, payload.input));
      break;
    case 'run':
      view = analysisView(await executeAnalysis(root, payload.result, payload.format, payload.args, payload.timeoutMs));
      break;
    case 'show': {
      view = await queryAnalysis(root, payload.result, payload.item, payload.find);
      if (payload.format) {
        const content = payload.format === 'html' ? renderAnalysisHtml(view) : renderAnalysisMarkdown(view);
        return global.json ? formatJson({ id: view.id, format: payload.format, content }) : content;
      }
      break;
    }
  }
  if (global.json) return formatJson(view);
  if (payload.action === 'run') {
    // 새 보고서의 사건은 기존 수행 뒤에 함께 추가된다. 지난 보고서를 다시 집계하지 않는다.
    const report = view.runs.at(-1)!.report;
    const events = view.runs.filter(r => r.report === report);
    const names = new Map(view.items.map(item => [item.id, item.externalId ?? item.name]));
    const count = { passed: 0, failed: 0, skipped: 0, error: 0 };
    for (const event of events) count[event.status]++;
    const labels = { passed: '통과', failed: '실패', skipped: '건너뜀', error: '조사 오류' };
    return [
      '분석 결과 ' + view.id, report,
      '통과 ' + count.passed + ' · 실패 ' + count.failed + ' · 건너뜀 ' + count.skipped + ' · 조사 오류 ' + count.error,
      ...events.map(r => [labels[r.status], names.get(r.itemId), r.event, r.output].join(' · ')),
      ...view.scope.limits.filter(limit => limit.startsWith(report)),
      '항목 조회  unfold-lens analysis show --result ' + view.id + ' --find <검색어>',
    ].join('\n') + '\n';
  }
  if (payload.action !== 'show' && view.items.length > 100) {
    return '분석 결과 ' + view.id + '\n커밋 ' + view.commit + '\n항목 ' + view.items.length +
      '개 · 관계 ' + view.relations.length + '개 · 제외 파일 ' + view.scope.excluded.length +
      '개\n조회  unfold-lens analysis show --result ' + view.id + ' --find <검색어>\n';
  }
  return summary(view);
}
