import { parseAnalysisReport } from './analysis-report.js';
import {
  SchemaError, analysisId, analysisView, evaluateAnalysis, applyAnalysisReview, buildAnalysis, sealAnalysis,
  type AnalysisFile, type AnalysisScope, type AnalysisSnapshot,
} from '@unfold-lens/core';
import {
  BranchHistoryError, localBranchHead, firstParentChanges, watchResult, gitDiffNameStatus, gitListCommitFiles,
  listAnalysisIds, readAnalysis, readCommitFile,
  readExternalJsonFile, rejectSensitiveAnalysis, resolveCommit, saveAnalysis, scanSecretPatterns,
} from '@unfold-lens/store';
import { ANALYSIS_EXTRACTOR, extractProgram, supportsAnalysisFile } from '@unfold-lens/adapters';
import { compareAnalysis, continueAnalysis } from '@unfold-lens/incremental';

export { listAnalysisIds };

const MAX_SOURCE = 2 * 1024 * 1024;

async function collectSource(root: string, commit: string, path: string) {
  if (!supportsAnalysisFile(path) || /(^|\/)(node_modules|\.unfold-lens|dist)\//.test(path)) {
    return { path, reason: '정적 분석 대상 밖의 파일' };
  }
  try {
    const source = await readCommitFile(root, commit, path);
    if (source.encoding !== 'utf8') return { path, reason: 'UTF-8 텍스트가 아님' };
    if (Buffer.byteLength(source.text) > MAX_SOURCE) return { path, reason: '파일 크기 2 MiB 초과' };
    if (scanSecretPatterns(source.text).length) return { path, reason: '민감정보 패턴 감지' };
    return { path, text: source.text };
  } catch {
    return { path, reason: 'Git 원본 읽기 실패' };
  }
}

/** 변경되지 않은 문서만 재사용한다. 코드의 파일 간 호출 관계는 전체 소스로 다시 계산한다. */
async function collectAnalysis(root: string, rev?: string, baseId?: string): Promise<AnalysisSnapshot> {
  const commit = await resolveCommit(root, rev);
  const base = baseId ? await readAnalysis(root, baseId) : undefined;
  const changes = base ? await gitDiffNameStatus(root, base.commit, commit) : [];
  const changed = new Set(changes.map(c => c.path));
  const paths = await gitListCommitFiles(root, commit);
  const reused = new Set<string>();
  if (base && !base.parent && base.scope.extractor === ANALYSIS_EXTRACTOR) {
    const existing = new Set(paths);
    for (const { path } of base.scope.files) {
      if (/\.(md|markdown)$/i.test(path) && existing.has(path) && !changed.has(path) &&
          !base.scope.limits.some(limit => limit.startsWith(path + ' '))) reused.add(path);
    }
  }
  const files: AnalysisFile[] = [];
  const excluded: AnalysisScope['excluded'] = [];
  const pending = paths.filter(path => !reused.has(path));
  for (let i = 0; i < pending.length; i += 8) {
    const rows = await Promise.all(pending.slice(i, i + 8).map(path => collectSource(root, commit, path)));
    for (const file of rows) {
      if (file.text !== undefined) files.push({ path: file.path, text: file.text });
      else excluded.push({ path: file.path, reason: file.reason });
    }
  }

  const extraction = extractProgram(files);
  extraction.limits.push('원문에서 추출한 항목의 수행 여부와 명세 대응은 별도 근거로 확인합니다.');
  let cached;
  if (base && reused.size) {
    const kept = base.items.filter(item => reused.has(item.path));
    const ids = new Set(kept.map(item => item.id));
    const memberships = base.memberships.filter(m => ids.has(m.itemId));
    const groupIds = new Set(memberships.map(m => m.groupId));
    const cachedFiles = base.scope.files.filter(f => reused.has(f.path));
    // 원본 내용과 항목 판본은 유지하되 근거의 커밋은 새로 지정한다.
    const digests = new Map(cachedFiles.map(f => [f.path, f.digest]));
    const items = kept.map(item => ({
      ...item, evidence: { ...item.evidence,
        id: analysisId('source', [commit, item.path, digests.get(item.path), item.start, item.end]) },
    }));
    cached = { files: cachedFiles, items, groups: base.groups.filter(g => groupIds.has(g.id)), memberships };
  }
  const built = buildAnalysis(commit, files, extraction, excluded, cached);
  const result = sealAnalysis({ ...built, scope: { ...built.scope, extractor: ANALYSIS_EXTRACTOR } });
  if (!base) return result;
  return withComparison(root, base, continueAnalysis(base, result, changes));
}

async function reviewBase(root: string, base: AnalysisSnapshot) {
  if (base.plan || base.relations.some(r => r.origin === 'review') || !base.comparison?.reviewBase) return base;
  return readAnalysis(root, base.comparison.reviewBase);
}

async function withComparison(root: string, base: AnalysisSnapshot, result: AnalysisSnapshot) {
  const { head, possiblyAffected, relationsToReview, runsAdded, runsAbsent, ...comparison } =
    compareAnalysis(base, result, await reviewBase(root, base));
  return sealAnalysis({ ...result, comparison });
}

export async function scanAnalysis(root: string, rev?: string, baseId?: string): Promise<AnalysisSnapshot> {
  const result = await collectAnalysis(root, rev, baseId);
  await saveAnalysis(root, result);
  return result;
}

export async function reviewAnalysisFile(root: string, resultId: string, filePath: string) {
  const base = await readAnalysis(root, resultId);
  const patch = await readExternalJsonFile(filePath);
  rejectSensitiveAnalysis(patch);
  let result;
  if (patch && typeof patch === 'object' && 'report' in patch) {
    const { report, ...rest } = patch;
    const { runs, limits } = parseAnalysisReport(base, report);
    if ('runs' in rest) throw new SchemaError('report와 runs는 한 번에 하나만 지정하세요.');
    const reviewed = applyAnalysisReview(base, { ...rest, runs });
    result = sealAnalysis({ ...reviewed, scope: { ...reviewed.scope,
      limits: [...new Set([...reviewed.scope.limits, ...limits])] } });
  } else result = applyAnalysisReview(base, patch);
  if (result.id !== base.id) {
    result = await withComparison(root, base, result);
    await saveAnalysis(root, result);
  }
  return result;
}

export async function queryAnalysis(root: string, id: string, item?: string, find?: string, group?: string) {
  return analysisView(await readAnalysis(root, id), item, find, group);
}

export async function diffAnalysis(root: string, base: string, head: string) {
  const before = await readAnalysis(root, base);
  const after = await readAnalysis(root, head);
  return {
    ...compareAnalysis(before, after, await reviewBase(root, before)),
    before: evaluateAnalysis(before),
    after: evaluateAnalysis(after),
  };
}

/** 한 번 확인한 브랜치 끝까지 순서대로 저장한다. 작업 트리와 원격 저장소는 건드리지 않는다. */
export async function updateBranch(root: string, branch: string, baseId?: string) {
  const head = await localBranchHead(root, branch);
  let previous = await watchResult(root, branch);
  const updates = [];
  if (baseId && baseId !== previous?.id) {
    const chosen = await readAnalysis(root, baseId);
    if (previous) {
      let cursor = chosen;
      while (cursor.id !== previous.id && cursor.commit === previous.commit && cursor.parent) {
        cursor = await readAnalysis(root, cursor.parent);
      }
      if (chosen.commit !== previous.commit || cursor.id !== previous.id) {
        // 이력이 끊어진 경우에만 명시한 새 기준을 허용한다. 새 기준의 이력도 아래에서 대조한다.
        try {
          await firstParentChanges(root, previous.commit, head);
          throw new SchemaError('마지막 처리 결과와 같은 커밋의 후속 검토만 기준으로 지정하세요.');
        } catch (error) {
          if (!(error instanceof BranchHistoryError)) throw error;
        }
      }
    }
    await firstParentChanges(root, chosen.commit, head);
    await saveAnalysis(root, chosen, { branch, previous: previous?.id });
    previous = chosen;
  }
  const commits = previous ? await firstParentChanges(root, previous.commit, head) : [head];
  for (const commit of commits) {
    const result = await collectAnalysis(root, commit, previous?.id);
    await saveAnalysis(root, result, { branch, previous: previous?.id });
    updates.push({ commit, id: result.id, base: previous?.id, reviews: result.comparison?.reviews ?? [] });
    previous = result;
  }
  return { branch, head, result: previous!.id, updates };
}
