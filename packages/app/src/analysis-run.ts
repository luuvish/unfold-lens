import { join } from 'node:path';
import {
  analysisId, applyAnalysisReview, assertAnalysis, sealAnalysis,
  type AnalysisItem, type AnalysisRun, type AnalysisSnapshot,
} from '@unfold-lens/core';
import {
  captureAnalysisOutput, getHostPlatform, readAnalysis, rejectSensitiveAnalysis, saveAnalysis,
} from '@unfold-lens/store';
import { LocalRunner } from '@unfold-lens/runners';
import {
  parseCargoTestOutput, parseLeanPrintAxioms, parseNodeTestOutput, parsePythonTestOutput,
} from '@unfold-lens/adapters/languages';

const extension = { tap: /\.[cm]?[jt]sx?$/i, rust: /\.rs$/i, python: /\.py$/i, lean: /\.lean$/i };
export type AnalysisRunFormat = keyof typeof extension;

interface Event {
  name: string;
  lineNumber: number;
  status: AnalysisRun['status'];
  output?: string;
}

function events(format: AnalysisRunFormat, text: string, commit: string, runId: string, file: string): Event[] {
  const options = { commit, runId, file };
  if (format === 'lean') {
    return parseLeanPrintAxioms(text, options).entries.map(entry => ({
      name: entry.theorem, lineNumber: entry.lineNumber,
      status: entry.complete && !entry.usesImplementedByOrExtern ? 'passed' : 'error',
      output: entry.theorem + ' · 공리 목록 ' + JSON.stringify(entry.axioms),
    }));
  }
  const parser = { rust: parseCargoTestOutput, python: parsePythonTestOutput, tap: parseNodeTestOutput }[format];
  return parser(text, options).tests.map(({ name, lineNumber, outcome }) => ({
    name, lineNumber, status: outcome === 'pass' ? 'passed' : outcome === 'fail' ? 'failed' : 'skipped',
  }));
}

// 보고서에 경로가 있으면 반드시 일치해야 한다. 이름 후보가 여럿이면 임의로 선택하지 않는다.
function eventMatcher(items: AnalysisItem[], format: AnalysisRunFormat) {
  const names = new Map<string, AnalysisItem[]>();
  for (const item of items) {
    const key = item.externalId ?? item.name;
    const matches = names.get(key) ?? [];
    matches.push(item);
    names.set(key, matches);
  }
  return (name: string) => {
    let key = name;
    let file: string | undefined;
    let module: string | undefined;
    if (format === 'python') {
      const unittest = /^(\w+) \(([^)]+)\)$/.exec(name);
      if (unittest) {
        const [, method, location] = unittest;
        const parts = location.split('.');
        if (parts.at(-1) === method) parts.pop();
        key = parts.pop() + '::' + method;
        if (parts.length && parts.join('.') !== '__main__') module = parts.join('/') + '.py';
      } else {
        const [path, ...parts] = name.replace(/\[.*$/, '').split('::');
        file = path.replaceAll('\\', '/').replace(/^\.\//, '');
        key = parts.join('::');
      }
    }
    const found = names.get(key)?.filter(i => (!file || i.path === file)
      && (!module || i.path === module || i.path.endsWith('/' + module)));
    return found?.length === 1 ? found[0] : undefined;
  };
}

/** 사용자가 명시한 프로그램만 실행한다. 명세 충족 여부와 측정값은 출력에서 추정하지 않는다. */
export async function executeAnalysis(
  root: string, resultId: string, format: AnalysisRunFormat, command: string[], timeoutMs?: number,
): Promise<AnalysisSnapshot> {
  const base = await readAnalysis(root, resultId);
  assertAnalysis(Object.hasOwn(extension, format) && command[0]?.trim(), '출력 형식과 실행할 명령을 지정하세요.');
  rejectSensitiveAnalysis(command);
  const { commit } = base;
  const items = base.items.filter(item => item.area === 'verification' && extension[format].test(item.path)
    && item.kind === (format === 'lean' ? 'proof' : 'test'));
  assertAnalysis(items.length, '해당 형식에 연결할 검증 항목이 없습니다.');
  // 상위 Node 시험의 내부 문맥이 독립적인 하위 시험 실행을 막지 않도록 한다.
  const { NODE_TEST_CONTEXT: _context, ...baseEnv } = process.env;
  const { execution, ...streams } = await captureAnalysisOutput(root, commit, outputDir =>
    new LocalRunner({ baseEnv }).execute({
      targetRoot: root, commit, command, outputDir, timeoutMs,
      env: format === 'python' ? { PYTHONDONTWRITEBYTECODE: '1' }
        : format === 'rust' ? { CARGO_TARGET_DIR: join(outputDir, 'target') } : {},
    }));
  assertAnalysis(!execution.timedOut && !execution.signal && execution.exitCode !== null,
    '시간 초과 또는 비정상 종료로 실행 결과를 연결하지 않았습니다.');
  const { startedAt, finishedAt, exitCode } = execution;
  const runId = analysisId('ev', [commit, command, startedAt, finishedAt, exitCode, streams]);
  const environment = getHostPlatform();
  const report = format + ' · ' + startedAt + ' · 종료 코드 ' + exitCode + ' · ' + runId;
  const match = eventMatcher(items, format);
  const runs: AnalysisRun[] = [];
  let unmatched = 0;
  for (const [stream, text] of Object.entries(streams)) {
    if (!text.trim() || (stream === 'stderr' && format !== 'python')) continue;
    const lines = text.split(/\r?\n/);
    for (const event of events(format, text, commit, runId, stream)) {
      const item = match(event.name);
      if (!item) { unmatched++; continue; }
      const line = lines[event.lineNumber - 1].trim();
      const failedCommand = exitCode !== 0 && event.status === 'passed';
      runs.push({
        id: analysisId('run', [runId, stream, event.lineNumber, item.id]),
        itemId: item.id, commit, environment, report, event: stream + ':' + event.lineNumber,
        status: failedCommand ? 'error' : event.status, output: event.output ?? line,
      });
    }
  }
  assertAnalysis(runs.length, '출력에서 검증 항목과 고유하게 대응하는 사건을 찾지 못했습니다.');
  const limits = [...base.scope.limits, ...execution.limits];
  if (unmatched) limits.push(report + ' · 항목을 특정할 수 없는 사건 ' + unmatched + '개를 제외했습니다.');
  if (exitCode !== 0) limits.push(report + ' · 명령이 실패해 통과로 표시된 사건도 조사 실패로 남깁니다.');
  if (format === 'lean') limits.push('공리 목록은 해당 명제에 대한 관측입니다. 가정과 외부 구현의 범위는 별도로 검토합니다.');
  const reviewed = applyAnalysisReview(base, { reason: format + ' 검증 출력 연결', runs });
  const result = sealAnalysis({ ...reviewed, scope: { ...reviewed.scope, limits } });
  await saveAnalysis(root, result);
  return result;
}
