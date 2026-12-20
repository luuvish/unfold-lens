import type { AnalysisSnapshot } from './analysis.js';
import { selectAnalysis } from './analysis-review.js';
import { evaluateAnalysis } from './evaluation.js';

/** 지표의 분모는 전체 결과의 계획 범위다. 항목 필터로 달라지지 않는다. */
export function analysisView(snapshot: AnalysisSnapshot, itemId?: string, find?: string) {
  return { ...selectAnalysis(snapshot, itemId, find), evaluation: evaluateAnalysis(snapshot) };
}
export type AnalysisView = ReturnType<typeof analysisView>;
