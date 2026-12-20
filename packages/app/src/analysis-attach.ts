import { applyAnalysisReview, assertAnalysis, type AnalysisRun } from '@unfold-lens/core';
import {
  openLensStore, readAnalysis, readExternalJsonFile, rejectSensitiveAnalysis, saveAnalysis,
} from '@unfold-lens/store';

/** collect의 출력은 조회할 레코드 목록으로만 쓴다. 판정·환경·위치는 저장소의 검증된 자료에서 읽는다. */
export async function attachAnalysis(root: string, resultId: string, filePath: string) {
  const base = await readAnalysis(root, resultId);
  const raw = await readExternalJsonFile(filePath);
  rejectSensitiveAnalysis(raw);
  assertAnalysis(raw && typeof raw === 'object' && 'commit' in raw && raw.commit === base.commit
    && 'recordIds' in raw && Array.isArray(raw.recordIds), '같은 커밋의 collect --json 결과가 필요합니다.');
  const records = await openLensStore(root).loadCommitRecords(base.commit);
  const selected = new Set<string>(raw.recordIds);
  for (const id of selected) assertAnalysis(records.byId.has(id), '수집 결과의 레코드를 찾을 수 없습니다.');
  const runs: AnalysisRun[] = [];
  for (const verdict of records.verifications) {
    if (!selected.has(verdict.id) || verdict.criterion.kind !== 'test') continue;
    const producer = verdict.from && records.byId.get(verdict.from);
    const definition = verdict.definitionId && records.byId.get(verdict.definitionId);
    assertAnalysis(producer && producer.kind === 'run' && selected.has(producer.id)
      && !producer.at.timedOut && definition && definition.kind === 'code' && definition.at.lines,
      '실행과 시험 정의를 확인할 수 없습니다. 해당 기록을 개별 검토하세요.');
    const { path, symbol, lines } = definition.at;
    const candidates = base.items.filter(item => item.kind === 'test' && item.area === 'verification'
      && item.path === path && item.name === symbol && item.start === lines[0]);
    assertAnalysis(candidates.length === 1, '시험의 경로·선언 위치·이름이 하나의 정의와 일치하지 않습니다.');
    const evidence = verdict.evidenceIds.map(id => records.byId.get(id));
    assertAnalysis(evidence.length && evidence.every(e => e && e.kind === 'observation'
      && e.from === producer.id && selected.has(e.id)), '시험을 관찰한 원본 레코드가 없습니다.');
    const { os, arch } = producer.at.environment;
    const environment = verdict.platform ?? (os + '-' + arch);
    assertAnalysis(environment, '시험 환경 기록이 없습니다.');
    runs.push({
      id: verdict.id, itemId: candidates[0].id, commit: verdict.commit,
      report: producer.id, event: verdict.evidenceIds.join(', '), condition: verdict.condition,
      environment, status: verdict.outcome === 'pass' ? 'passed' : verdict.outcome === 'fail' ? 'failed' : 'skipped',
    });
  }
  assertAnalysis(runs.length, '현재 결과에 연결할 시험 판정이 없습니다.');
  const result = applyAnalysisReview(base, { reason: '수집한 실행과 시험 정의 대조', runs });
  if (base.id !== result.id) await saveAnalysis(root, result);
  return result;
}
