import {
  analysisId, analysisView, applyAnalysisReview, assertAnalysis, buildAnalysis, sealAnalysis,
  type AnalysisFile, type AnalysisScope, type AnalysisSnapshot,
} from '@unfold-lens/core';
import {
  gitDiffNameStatus, gitListCommitFiles, listAnalysisIds, readAnalysis, readCommitFile,
  readExternalJsonFile, rejectSensitiveAnalysis, resolveCommit, saveAnalysis, scanSecretPatterns,
} from '@unfold-lens/store';
import { extractProgram, supportsAnalysisFile } from '@unfold-lens/adapters';
import { compareAnalysis, continueAnalysis } from '@unfold-lens/incremental';

export { listAnalysisIds };

const MAX_SOURCE = 2 * 1024 * 1024;
// 추출 규칙이 바뀌면 이전 문장의 분류를 재사용하지 않는다.
const EXTRACTOR = 'markdown-js-ts/2';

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
export async function scanAnalysis(root: string, rev?: string, baseId?: string): Promise<AnalysisSnapshot> {
  const commit = await resolveCommit(root, rev);
  const base = baseId ? await readAnalysis(root, baseId) : undefined;
  assertAnalysis(!base?.legacy, '1차 변환 자료는 증분 분석의 기준으로 사용할 수 없습니다.');
  const changes = base ? await gitDiffNameStatus(root, base.commit, commit) : [];
  const changed = new Set(changes.map(c => c.path));
  const paths = await gitListCommitFiles(root, commit);
  const reused = new Set<string>();
  if (base && !base.parent && base.scope.extractor === EXTRACTOR) {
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
  extraction.limits.push('정적 분석만 수행했습니다. 수행 여부와 명세 대응은 별도 근거로 확인합니다.');
  let result = buildAnalysis(commit, files, extraction, excluded);
  result = sealAnalysis({ ...result, scope: { ...result.scope, extractor: EXTRACTOR } });
  if (base && reused.size) {
    const kept = base.items.filter(item => reused.has(item.path));
    const ids = new Set(kept.map(item => item.id));
    const memberships = base.memberships.filter(m => ids.has(m.itemId));
    const groupIds = new Set(memberships.map(m => m.groupId));
    const scope = { ...result.scope, files: [...result.scope.files, ...base.scope.files.filter(f => reused.has(f.path))] };
    // 원본 내용과 항목 판본은 유지하되 근거의 커밋은 새로 지정한다.
    const digests = new Map(scope.files.map(f => [f.path, f.digest]));
    const items = kept.map(item => ({
      ...item, evidence: { ...item.evidence,
        id: analysisId('source', [commit, item.path, digests.get(item.path), item.start, item.end]) },
    }));
    result = sealAnalysis({
      ...result, scope, items: [...result.items, ...items],
      groups: [...result.groups, ...base.groups.filter(g => groupIds.has(g.id))],
      memberships: [...result.memberships, ...memberships],
    });
  }
  if (base) result = continueAnalysis(base, result, changes);
  await saveAnalysis(root, result);
  return result;
}

export async function reviewAnalysisFile(root: string, resultId: string, filePath: string) {
  const base = await readAnalysis(root, resultId);
  const patch = await readExternalJsonFile(filePath);
  rejectSensitiveAnalysis(patch);
  const result = applyAnalysisReview(base, patch);
  if (result.id !== base.id) await saveAnalysis(root, result);
  return result;
}

export async function queryAnalysis(root: string, id: string, item?: string, find?: string) {
  return analysisView(await readAnalysis(root, id), item, find);
}

export async function diffAnalysis(root: string, base: string, head: string) {
  const before = await readAnalysis(root, base);
  const after = await readAnalysis(root, head);
  return {
    ...compareAnalysis(before, after),
    before: analysisView(before).evaluation,
    after: analysisView(after).evaluation,
  };
}
