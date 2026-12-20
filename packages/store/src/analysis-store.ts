import { randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  assertAnalysis, canonicalJson, evaluateAnalysis, IntegrityError, SchemaError, validateAnalysis, type AnalysisSnapshot,
} from '@unfold-lens/core';
import { assertGitRepo } from './git.js';
import { acquireWriteLock, assertCleanBeforeRun, verifyAfterRunAndCleanup } from './integrity.js';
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

/** 실행 중의 원시 출력은 임시 디렉터리에서만 읽고 검토 가능한 사건만 별도 결과로 저장한다. */
export async function captureAnalysisOutput<T>(
  root: string, commit: string, execute: (outputDir: string) => Promise<T>,
): Promise<{ execution: T; stdout: string; stderr: string }> {
  const dir = await directory(root, false);
  assertAnalysis(dir, '저장된 분석 결과가 없습니다.');
  const lock = await acquireWriteLock(root);
  try {
    const before = await assertCleanBeforeRun(root, commit);
    const temp = await mkdtemp(join(dir, '.run-'));
    try {
      const execution = await execute(temp);
      const processDir = join(temp, 'process');
      assertAnalysis((await statEntry(processDir))?.isDirectory(), '실행 출력 경로를 확인할 수 없습니다.');
      async function output(stream: string) {
        const path = join(processDir, stream);
        const stat = await statEntry(path);
        assertAnalysis(stat?.isFile() && stat.size <= 8 * 1024 * 1024, '실행 출력은 스트림마다 최대 8 MiB입니다.');
        const text = await readFile(path, 'utf8');
        rejectSensitiveAnalysis(text);
        return text;
      }
      return { execution, stdout: await output('stdout'), stderr: await output('stderr') };
    } finally {
      try {
        await rm(temp, { recursive: true, force: true });
      } finally {
        await verifyAfterRunAndCleanup(root, before);
      }
    }
  } finally {
    await lock.release();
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

export async function saveAnalysis(root: string, result: AnalysisSnapshot): Promise<void> {
  verify(result);
  const content = canonicalJson(result) + '\n';
  const dir = await directory(root, true);
  assertAnalysis(dir, '분석 저장 경로를 만들 수 없습니다.');
  const lock = await acquireWriteLock(root);
  try {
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
      return;
    }
    const temp = join(dir, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temp, content, { flag: 'wx', mode: 0o600 });
      // 링크 생성은 완성된 파일만 공개하며 기존 결과를 덮어쓸 수 없다.
      await link(temp, file);
    } finally {
      await unlink(temp).catch(() => undefined);
    }
  } finally {
    await lock.release();
  }
}
