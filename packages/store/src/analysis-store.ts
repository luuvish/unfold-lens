import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  analysisId, assertAnalysis, canonicalJson, evaluateAnalysis, IntegrityError, SchemaError, validateAnalysis, type AnalysisSnapshot,
} from '@unfold-lens/core';
import { assertGitRepo } from './git.js';
import { acquireWriteLock } from './integrity.js';
import { assertSafeRelativePosixPath, getLensRoot, toFsPath } from './paths.js';
import { scanSecretPatterns } from './secrets.js';

const resultPattern = /^result_[a-f0-9]{64}$/;

async function statEntry(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

// 읽기 요청은 분석 저장소를 만들지 않는다.
async function directory(root: string, create: boolean): Promise<string | undefined> {
  const lens = toFsPath(getLensRoot(await assertGitRepo(root)));
  const dir = join(lens, 'analysis');
  for (const part of [lens, dir]) {
    if (create) await mkdir(part, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error;
    });
    const info = await statEntry(part);
    if (!info) return undefined;
    if (!info.isDirectory()) throw new IntegrityError('분석 저장 경로는 실제 디렉터리여야 합니다.');
  }
  return dir;
}

export function rejectSensitiveAnalysis(value: unknown): void {
  if (scanSecretPatterns(JSON.stringify(value)).length > 0) {
    throw new SchemaError('민감정보 패턴을 발견해 분석 자료의 사용을 중지했습니다.');
  }
}

function verify(result: AnalysisSnapshot): void {
  try {
    validateAnalysis(result);
    for (const file of [...result.scope.files, ...result.scope.excluded]) {
      assertSafeRelativePosixPath(file.path);
    }
    rejectSensitiveAnalysis(result);
    evaluateAnalysis(result);
  } catch (err) {
    if (err instanceof SchemaError) throw err;
    throw new SchemaError('분석 자료의 구조를 확인할 수 없습니다.');
  }
}

export async function readAnalysis(root: string, id: string): Promise<AnalysisSnapshot> {
  assertAnalysis(resultPattern.test(id), '올바른 분석 결과 ID가 필요합니다.');
  const dir = await directory(root, false);
  assertAnalysis(dir, '저장된 분석 결과가 없습니다.');
  const file = join(dir, id + '.json');
  assertAnalysis((await statEntry(file))?.isFile(), '분석 결과 파일을 찾을 수 없습니다.');
  let result: AnalysisSnapshot;
  try {
    result = JSON.parse(await readFile(file, 'utf8'));
  } catch {
    throw new SchemaError('분석 결과를 읽을 수 없습니다.');
  }
  assertAnalysis(result?.id === id, '분석 결과 파일명과 ID가 일치하지 않습니다.');
  verify(result);
  return result;
}

export async function listAnalysisIds(root: string): Promise<string[]> {
  const dir = await directory(root, false);
  if (!dir) return [];
  return (await readdir(dir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => entry.name.slice(0, -5)).filter(id => resultPattern.test(id)).sort();
}

// API의 ID 순서는 유지하고 웹에서만 최근에 저장한 결과부터 한 페이지씩 읽는다.
export async function analysisPage(root: string, page: number) {
  assertAnalysis(Number.isSafeInteger(page) && page >= 1, '목록 페이지 번호가 잘못되었습니다.');
  const dir = await directory(root, false);
  const files = [];
  const size = 8;
  if (dir) for (const id of await listAnalysisIds(root)) {
    const info = await statEntry(join(dir, id + '.json'));
    if (info?.isFile()) files.push({ id, time: info.mtimeMs });
  }
  files.sort((a, b) => b.time - a.time);
  const pages = Math.max(1, Math.ceil(files.length / size));
  assertAnalysis(page <= pages, '해당 목록 페이지가 없습니다.');
  const rows = [];
  for (const { id } of files.slice((page - 1) * size, page * size)) {
    try {
      const { commit, createdAt, reason, items, runs } = await readAnalysis(root, id);
      rows.push({ id, commit, createdAt, reason, items: items.length, runs: runs.length });
    } catch (error) {
      if (!(error instanceof SchemaError)) throw error;
      rows.push({ id, reason: '저장된 결과를 읽을 수 없음' });
    }
  }
  return { rows, total: files.length, pages, page };
}

function checkpoint(dir: string, branch: string) {
  return join(dir, '.' + analysisId('watch', branch) + '.json');
}

export async function watchResult(root: string, branch: string): Promise<AnalysisSnapshot | undefined> {
  const dir = await directory(root, false);
  if (!dir) return;
  const path = checkpoint(dir, branch);
  const info = await statEntry(path);
  if (!info) return;
  assertAnalysis(info.isFile(), '추적 상태 파일이 잘못되었습니다.');
  const row = JSON.parse(await readFile(path, 'utf8'));
  assertAnalysis(row?.branch === branch && resultPattern.test(row.next)
    && (!row.previous || resultPattern.test(row.previous)), '추적 결과 참조가 잘못되었습니다.');
  // 상태 파일을 먼저 교체한다. 결과 공개가 중단되면 직전 성공 지점에서 재시작한다.
  if (await statEntry(join(dir, row.next + '.json'))) return readAnalysis(root, row.next);
  if (row.previous) return readAnalysis(root, row.previous);
}

interface WatchUpdate { branch: string; previous?: string }

async function advance(dir: string, watch: WatchUpdate, next: string) {
  const temp = join(dir, '.' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, canonicalJson({ ...watch, next }), { flag: 'wx', mode: 0o600 });
    await rename(temp, checkpoint(dir, watch.branch));
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

export async function saveAnalysis(root: string, result: AnalysisSnapshot, watch?: WatchUpdate): Promise<void> {
  verify(result);
  const content = canonicalJson(result) + '\n';
  const dir = await directory(root, true);
  assertAnalysis(dir, '분석 저장 경로를 만들 수 없습니다.');
  const lock = await acquireWriteLock(root, watch ? { timeoutMs: 10000 } : {});
  try {
    if (watch) {
      const current = await watchResult(root, watch.branch);
      if (current?.id !== watch.previous) {
        throw new IntegrityError('동시에 다른 갱신이 완료되었습니다. 마지막 성공 지점에서 다시 확인하세요.');
      }
    }
    if (result.parent) {
      const previous = await readAnalysis(root, result.parent);
      const ids = new Set(previous.items.map(item => item.id));
      assertAnalysis(result.lineage.every(change => ids.has(change.previousId)), '이전 항목을 찾을 수 없습니다.');
    }
    // 새 저장소도 분석 결과가 대상 Git의 추적 대상이 되지 않게 한다.
    const ignore = join(dir, '.gitignore');
    if (!(await statEntry(ignore))) await writeFile(ignore, '*\n', { flag: 'wx' });
    const file = join(dir, result.id + '.json');
    if (await statEntry(file)) {
      await readAnalysis(root, result.id);
      if (watch) await advance(dir, watch, result.id);
      return;
    }
    const temp = join(dir, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      if (watch) await advance(dir, watch, result.id);
      // 링크 생성은 완성된 파일만 공개하며 기존 결과를 덮어쓸 수 없다.
      await link(temp, file);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  } finally {
    await lock.release();
  }
}
