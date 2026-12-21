import { isMap, isSeq, LineCounter, parseDocument } from 'yaml';
import type { AnalysisFile } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';

export const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i;

/** YAML 노드의 위치만 읽는다. 별칭 확장, 표현식 평가, 원격 작업 조회는 하지 않는다. */
export function extractWorkflow({ path, text }: AnalysisFile, sink: DraftSink) {
  const lineCounter = new LineCounter();
  const limit = (reason: string) => sink.limit(path + ' — ' + reason);
  try {
    const doc = parseDocument(text, { lineCounter, prettyErrors: false });
    const jobs = doc.get('jobs');
    if (doc.errors.length || doc.warnings.length || !isMap(jobs)) return limit('워크플로 작업을 해석할 수 없음');
    const on = doc.get('on');
    const triggers = isMap(on) ? on.items.map(i => String(i.key)) : isSeq(on) ? on.items.map(String)
      : typeof on === 'string' ? [on] : [];
    if (!triggers.length) limit('트리거 미확인');
    const lines = text.split(/\r\n?|\n/);
    for (const { key, value } of jobs.items) {
      if (!isMap(value) || !value.range) { limit('작업 정의 미확인'); continue; }
      const name = String(key);
      const group = path + ' › ' + name;
      const add = (title: string, range: readonly number[], condition?: unknown) => sink.add({
        path, area: 'verification', kind: 'workflow', name: title, group,
        start: lineCounter.linePos(range[0]).line,
        end: Math.min(lines.length, lineCounter.linePos(range[1] - 1).line),
        condition: [...triggers, ...(condition === undefined ? [] : [String(condition)])].join(' · ') || '미확인',
      }, group + '/' + title);
      const job = add(name, value.range, value.get('if'));
      const steps = value.get('steps');
      if (!isSeq(steps)) { limit(name + '의 외부 작업 또는 단계 미확인'); continue; }
      for (const step of steps.items) {
        if (!isMap(step) || !step.range) { limit(name + '의 단계 미확인'); continue; }
        const run = step.get('run');
        const title = String(step.get('name') ?? step.get('uses') ?? run ?? '단계').slice(0, 160);
        const key = add(title, step.range, step.get('if'));
        sink.link({ from: job, to: key, kind: 'contains', state: 'confirmed', reason: '작업에 정의된 단계' });
        if (typeof run === 'string' && !run.includes('$' + '{{')) {
          for (const token of run.split(/\s+/)) if (/\.[cm]?[jt]sx?$|\.py$|\.rs$/.test(token)) {
            sink.configure(key, token.replace(/^\.\//, ''));
          }
        } else limit(name + '의 표현식 또는 외부 단계는 해석하지 않음');
      }
    }
  } catch {
    limit('워크플로 구문 분석 실패');
  }
}
