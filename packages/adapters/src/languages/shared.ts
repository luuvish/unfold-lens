import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  ToolUnavailableError,
  type AnyRecord,
  type Behavior,
  type CodeRecord,
} from '@unfold-lens/core';
import type {
  AdapterContext,
  ExecutionResult,
  ResolvedToolchain,
} from '@unfold-lens/plugin-sdk';
import {
  assertSafeRelativePosixPath,
  formatRunTimestamp,
  getRunsDir,
  gitListCommitFiles,
  toPosixPath,
} from '@unfold-lens/store';
import { toBehaviorSlug } from '../records.js';

export interface StoreBackedAdapterContext extends AdapterContext {
  readonly listCommitFiles?: () => Promise<readonly string[]>;
  readonly listCommitRecords?: () => Promise<readonly AnyRecord[]>;
}

/**
 * `context`에서 현재 커밋의 `code` 테스트 정의 레코드 목록을 안전하게 조회한다.
 */
export async function listCommitTestCodeRecords(
  context: AdapterContext,
): Promise<readonly CodeRecord[]> {
  const storeCtx = context as StoreBackedAdapterContext;
  if (typeof storeCtx.listCommitRecords !== 'function') {
    return [];
  }
  try {
    const all = await storeCtx.listCommitRecords();
    return all.filter(
      (rec): rec is CodeRecord =>
        rec.kind === 'code' && rec.at.roles?.includes('test') === true,
    );
  } catch {
    return [];
  }
}

/** `context.readCommitFile`로 지정 경로를 읽되, 파일이 없거나 바이너리/오류면 `null`을 반환한다. */
export async function tryReadCommitText(
  context: AdapterContext,
  posixPath: string,
): Promise<string | null> {
  try {
    const text = await context.readCommitFile(posixPath);
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

/**
 * 대상 커밋의 파일 목록을 조회한다.
 * - 확장 `listCommitFiles`가 있으면 우선 사용하고, 없으면 `@unfold-lens/store`의 `gitListCommitFiles`를 호출한다.
 * - 실제 git 저장소가 없는 순수 모의 컨텍스트에서는 `null`을 반환해 호출자가 경로 프로빙으로 대체하게 한다.
 */
export async function listCommitFilesSafe(
  context: AdapterContext,
): Promise<readonly string[] | null> {
  const extended = context as StoreBackedAdapterContext;
  if (typeof extended.listCommitFiles === 'function') {
    try {
      return await extended.listCommitFiles();
    } catch {
      // git 조회로 폴백
    }
  }
  try {
    return await gitListCommitFiles(context.targetRoot, context.commit);
  } catch {
    return null;
  }
}

export async function readTextFileSafe(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

export function splitLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  const raw = text.split('\n');
  if (text.endsWith('\n')) raw.pop();
  return raw.map(line => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/**
 * 실행 산출물 디렉터리(`runs/<commit>/<scenario>/<stamp>`)의 `.unfold-lens/` 기준 상대 경로와
 * 호스트 절대 경로를 `@unfold-lens/store`의 `getRunsDir()` 검증을 거쳐 안전하게 계산한다.
 * `scenarioId`의 `..` 탈출이나 비정상 슬러그는 `runner.execute()` 호출 전에 `SchemaError`로 차단한다.
 */
export function resolveRunOutputPaths(
  targetRoot: string,
  commit: string,
  scenarioId: string,
  runStamp: string = formatRunTimestamp(),
): { readonly relativeDir: string; readonly hostDir: string; readonly runStamp: string } {
  const hostDir = getRunsDir(targetRoot, commit, scenarioId, runStamp);
  const relativeDir = assertSafeRelativePosixPath(
    `runs/${commit}/${scenarioId}/${runStamp}`,
    'run.at.directory',
  );
  return { relativeDir, hostDir, runStamp };
}

/** `run.at.directory` 기준 아티팩트 상대 POSIX 경로를 계산한다. */
export function artifactRelativeToRunDir(
  runHostDir: string,
  artifactHostPath: string,
  fallbackPosix: string,
): string {
  const rel = toPosixPath(path.relative(runHostDir, artifactHostPath));
  if (rel.length === 0 || rel.startsWith('..') || path.isAbsolute(rel)) {
    return fallbackPosix;
  }
  return rel;
}

/** 중복 `Behavior.id`를 방지하며 안정적인 고유 슬러그를 부여한다. */
export function allocateUniqueBehaviorId(raw: string, used: Set<string>, fallback = 'behavior'): string {
  const base = toBehaviorSlug(raw, fallback);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1;
  }
  const unique = `${base}-${suffix}`;
  used.add(unique);
  return unique;
}

export function dedupeBehaviors(behaviors: readonly Behavior[]): readonly Behavior[] {
  const seen = new Set<string>();
  const out: Behavior[] = [];
  for (const item of behaviors) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

// ---------------------------------------------------------------------------
// 최소 정적 TOML 파서 (Cargo.toml / pyproject.toml / lakefile.toml용, 코드 실행 없음)
// ---------------------------------------------------------------------------

export type SimpleTomlValue = string | readonly string[] | boolean | number;

export interface SimpleTomlDocument {
  readonly root: Readonly<Record<string, SimpleTomlValue>>;
  readonly sections: Readonly<Record<string, Readonly<Record<string, SimpleTomlValue>>>>;
  readonly arrayTables: Readonly<Record<string, readonly Readonly<Record<string, SimpleTomlValue>>[]>>;
}

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (ch === '\\' && quote === '"' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function unquoteTomlString(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function parseTomlStringArray(raw: string): readonly string[] | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1);
  const items: string[] = [];
  const tokenPattern = /"(?:\\.|[^"\\])*"|'[^']*'/g;
  for (const match of inner.matchAll(tokenPattern)) {
    const parsed = unquoteTomlString(match[0]);
    if (parsed !== null) items.push(parsed);
  }
  return items;
}

function parseTomlValue(raw: string): SimpleTomlValue | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const str = unquoteTomlString(trimmed);
  if (str !== null) return str;
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return parseTomlStringArray(trimmed);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return trimmed;
}

/**
 * `Cargo.toml`, `pyproject.toml`, `lakefile.toml` 등에서 정적 섹션과 키-값/배열을 안전하게 추출한다.
 */
export function parseSimpleToml(text: string): SimpleTomlDocument {
  const root: Record<string, SimpleTomlValue> = {};
  const sections: Record<string, Record<string, SimpleTomlValue>> = {};
  const arrayTables: Record<string, Record<string, SimpleTomlValue>[]> = {};

  let currentTable: Record<string, SimpleTomlValue> = root;
  const lines = splitLines(text);

  let i = 0;
  while (i < lines.length) {
    const cleaned = stripTomlComment(lines[i]).trim();
    i += 1;
    if (cleaned.length === 0) continue;

    if (cleaned.startsWith('[[') && cleaned.endsWith(']]')) {
      const name = cleaned.slice(2, -2).trim();
      if (name.length > 0) {
        if (!arrayTables[name]) arrayTables[name] = [];
        const entry: Record<string, SimpleTomlValue> = {};
        arrayTables[name].push(entry);
        currentTable = entry;
      }
      continue;
    }

    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      const name = cleaned.slice(1, -1).trim();
      if (name.length > 0) {
        if (!sections[name]) sections[name] = {};
        currentTable = sections[name];
      }
      continue;
    }

    const eqIdx = cleaned.indexOf('=');
    if (eqIdx === -1) continue;
    const rawKey = cleaned.slice(0, eqIdx).trim();
    const key = unquoteTomlString(rawKey) ?? rawKey;
    if (key.length === 0) continue;

    let rawValue = cleaned.slice(eqIdx + 1).trim();
    // 여러 줄 배열 값 `[ ... ]`을 닫는 대괄호까지 이어 붙인다.
    if (rawValue.startsWith('[') && !rawValue.endsWith(']')) {
      while (i < lines.length && !rawValue.trimEnd().endsWith(']')) {
        rawValue += ` ${stripTomlComment(lines[i]).trim()}`;
        i += 1;
      }
    }

    const parsedValue = parseTomlValue(rawValue);
    if (parsedValue !== null) {
      currentTable[key] = parsedValue;
    }
  }

  return { root, sections, arrayTables };
}

/** 중괄호(`{ ... }`) 기반 언어(Rust/JS/TS)에서 정의 시작 줄의 닫는 줄을 추정한다(1-indexed). */
export function findBraceBlockEndLine(lines: readonly string[], startIndex0: number): number {
  let depth = 0;
  let sawOpen = false;
  const limit = Math.min(lines.length, startIndex0 + 250);
  for (let i = startIndex0; i < limit; i++) {
    const line = lines[i];
    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (ch === '{') {
        depth += 1;
        sawOpen = true;
      } else if (ch === '}') {
        depth -= 1;
        if (sawOpen && depth <= 0) {
          return i + 1;
        }
      }
    }
  }
  return startIndex0 + 1;
}

/** 들여쓰기 기반 언어(Python)에서 `def` 시작 줄의 끝 줄을 추정한다(1-indexed). */
export function findIndentedBlockEndLine(lines: readonly string[], startIndex0: number): number {
  const startLine = lines[startIndex0] ?? '';
  const baseIndent = startLine.length - startLine.trimStart().length;
  let lastNonEmpty = startIndex0 + 1;
  const limit = Math.min(lines.length, startIndex0 + 250);
  for (let i = startIndex0 + 1; i < limit; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const indent = line.length - line.trimStart().length;
    if (indent <= baseIndent && !trimmed.startsWith('#')) {
      break;
    }
    lastNonEmpty = i + 1;
  }
  return lastNonEmpty;
}

/**
 * 도구체인 래퍼(`mise exec` 등) 자체가 실행 실패(예: `mise ERROR ... is not a valid shim`)했을 때
 * 대상 프로그램의 테스트 실패(`verdict: fail`)로 오분류하지 않고 `ToolUnavailableError`(종료 코드 5)를 던진다.
 */
export async function assertNoToolchainWrapperFailure(
  toolchain: ResolvedToolchain | undefined,
  execResult: ExecutionResult,
): Promise<void> {
  if (execResult.exitCode === 0 || execResult.exitCode === null) return;
  if (toolchain?.provider !== 'mise') return;
  const stderrText = (await readTextFileSafe(execResult.stderrPath)) ?? '';
  if (/^mise ERROR\b/m.test(stderrText)) {
    const firstErrorLine =
      stderrText
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line.startsWith('mise ERROR')) ?? 'mise exec failed';
    throw new ToolUnavailableError(
      `mise toolchain wrapper failed before target command execution: ${firstErrorLine}`,
      {
        tool: 'mise',
        details: {
          exitCode: execResult.exitCode,
          stderrPath: execResult.stderrPath,
        },
      },
    );
  }
}

/**
 * 테스트 실행 결과의 테스트 이름(예: Rust `all::compaction_termination_test::foo`, Python `tests.test_a.TestCase.test_x`)을
 * 이미 수집된 `code` 테스트 정의 레코드(`roles`에 `'test'` 포함)와 모호성 없이 매칭한다.
 */
export function matchTestDefinitionIds(
  testNames: readonly string[],
  testCodeRecords: readonly CodeRecord[],
): Readonly<Record<string, string>> {
  if (testNames.length === 0 || testCodeRecords.length === 0) return {};

  const bySymbol = new Map<string, CodeRecord[]>();
  for (const rec of testCodeRecords) {
    const sym = rec.at.symbol?.trim();
    if (!sym) continue;
    const list = bySymbol.get(sym) ?? [];
    list.push(rec);
    bySymbol.set(sym, list);
  }

  const matched: Record<string, string> = {};
  for (const rawName of testNames) {
    // Rust: `mod_a::mod_b::fn_name`, Python unittest/pytest: `pkg.mod.Class.test_fn` or `mod.py::test_fn`
    const normalized = rawName.replaceAll('::', '/').replaceAll('.', '/');
    const segments = normalized
      .split('/')
      .map(s => s.trim())
      .filter(s => s.length > 0);
    if (segments.length === 0) continue;

    const fnName = segments[segments.length - 1];
    const candidates = bySymbol.get(fnName) ?? bySymbol.get(rawName);
    if (!candidates || candidates.length === 0) continue;

    if (candidates.length === 1) {
      matched[rawName] = candidates[0].id;
      continue;
    }

    // 모듈/파일명 세그먼트로 유일 후보까지 좁힌다 (추측 매칭 금지).
    const moduleHints = segments
      .slice(0, -1)
      .map(s => s.toLowerCase())
      .filter(s => s.length > 0);
    if (moduleHints.length === 0) continue;

    const narrowed = candidates.filter(rec => {
      const lowerPath = rec.at.path.toLowerCase();
      return moduleHints.some(
        hint =>
          lowerPath.endsWith(`/${hint}.rs`) ||
          lowerPath.endsWith(`/${hint}.py`) ||
          lowerPath.endsWith(`/${hint}.ts`) ||
          lowerPath.endsWith(`/${hint}.js`) ||
          lowerPath.endsWith(`/${hint}.mjs`) ||
          lowerPath.includes(`/${hint}/`),
      );
    });
    if (narrowed.length === 1) {
      matched[rawName] = narrowed[0].id;
    }
  }

  return matched;
}
