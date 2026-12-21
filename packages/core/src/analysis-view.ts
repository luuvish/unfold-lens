import { diagnose } from './diagnosis.js';
import { assertAnalysis, type AnalysisSnapshot } from './analysis.js';
import { selectAnalysis } from './analysis-review.js';
import { evaluateAnalysis } from './evaluation.js';

/** 지표의 분모는 전체 결과의 계획 범위다. 항목 필터로 달라지지 않는다. */
export function analysisView(snapshot: AnalysisSnapshot, itemId?: string, find?: string, groupId?: string) {
  const evaluation = evaluateAnalysis(snapshot);
  const diagnosis = diagnose(snapshot, evaluation);
  const group = groupId === undefined ? undefined : diagnosis.groups.find(g => g.id === groupId);
  assertAnalysis(groupId === undefined || group, '해당 결과에 진단 묶음이 없습니다.');
  return { ...selectAnalysis(snapshot, itemId, find, group), evaluation, diagnosis };
}
export type AnalysisView = ReturnType<typeof analysisView>;
