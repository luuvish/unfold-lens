import {
  SchemaError,
  normalizePosixRelativePath,
  type ObservationRecord,
} from '@unfold-lens/core';
import {
  createObservationRecord,
  dedupeLimits,
  toRepoRelativePosixPath,
} from '../records.js';

export const V8_UNINSTRUMENTED_LIMIT =
  '계측 범위 밖 코드는 미실행이 아니라 기록 없음으로 취급한다.';

export const V8_COVERAGE_SCOPE_LIMIT =
  'Node V8 커버리지는 실행된 줄만 기록하며 중간 값과 호출 순서는 알 수 없다.';

export interface V8CoverageRange {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly count: number;
}

export interface V8FunctionCoverage {
  readonly functionName: string;
  readonly ranges: readonly V8CoverageRange[];
  readonly isBlockCoverage: boolean;
}

export interface V8ScriptCoverage {
  readonly scriptId: string;
  readonly url: string;
  readonly functions: readonly V8FunctionCoverage[];
}

export interface V8CoveragePayload {
  readonly result: readonly V8ScriptCoverage[];
}

export interface ParseV8CoverageOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly targetRoot?: string;
  readonly sourceTexts?: Readonly<Record<string, string>>;
  readonly readSource?: (posixPath: string) => string | undefined;
  readonly includeNodeModules?: boolean;
  readonly extraLimits?: readonly string[];
}

export interface ParsedV8ScriptCoverage {
  readonly scriptId: string;
  readonly url: string;
  readonly path: string;
  readonly executedLines: readonly number[];
  readonly unexecutedLines: readonly number[];
}

export interface ParsedV8CoverageResult {
  readonly scripts: readonly ParsedV8ScriptCoverage[];
  readonly observations: readonly ObservationRecord[];
  readonly missingSources: readonly string[];
  readonly skippedUrls: readonly string[];
  readonly limits: readonly string[];
}

interface LineSpan {
  readonly lineNumber: number;
  readonly start: number;
  readonly end: number;
}

interface IndexedRange {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly count: number;
  readonly length: number;
  readonly order: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 소스 텍스트의 1-indexed 줄 시작·끝 오프셋(UTF-16 코드 유닛 기준, V8 `startOffset`/`endOffset` 규약)을 계산한다. */
export function buildLineSpans(sourceText: string): readonly LineSpan[] {
  if (sourceText.length === 0) return [];
  const spans: LineSpan[] = [];
  let lineStart = 0;
  let lineNumber = 1;

  for (let i = 0; i < sourceText.length; i++) {
    if (sourceText.charCodeAt(i) === 10) {
      // '\r\n'이면 '\r'을 제외한 콘텐츠 끝까지를 줄 범위로 본다.
      const contentEnd = i > lineStart && sourceText.charCodeAt(i - 1) === 13 ? i - 1 : i;
      spans.push({ lineNumber, start: lineStart, end: contentEnd });
      lineStart = i + 1;
      lineNumber += 1;
    }
  }
  if (lineStart < sourceText.length) {
    spans.push({ lineNumber, start: lineStart, end: sourceText.length });
  }
  return spans;
}

/** 소스 텍스트 내 오프셋을 1-indexed 줄 번호로 변환한다. */
export function offsetToLineNumber(sourceText: string, offset: number): number {
  const spans = buildLineSpans(sourceText);
  if (spans.length === 0) return 1;
  const clamped = Math.max(0, Math.min(offset, sourceText.length));
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].start <= clamped) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return spans[Math.max(0, hi)].lineNumber;
}

/**
 * V8 중첩 블록 커버리지 범위(`functions[].ranges[]`)를 소스 텍스트의 1-indexed 실행 줄 목록으로 해석한다.
 * - 내부의 좁은 범위(`count: 0` 등)가 외부 함수/모듈 범위(`count > 0`)를 정확히 덮어쓴다.
 */
export function resolveV8ExecutedLines(
  sourceText: string,
  functions: readonly V8FunctionCoverage[],
): { readonly executedLines: readonly number[]; readonly unexecutedLines: readonly number[] } {
  const spans = buildLineSpans(sourceText);
  if (spans.length === 0) {
    return { executedLines: [], unexecutedLines: [] };
  }

  const allRanges: IndexedRange[] = [];
  const boundarySet = new Set<number>();
  let order = 0;

  for (const fn of functions) {
    if (!Array.isArray(fn.ranges)) continue;
    for (const r of fn.ranges) {
      if (
        typeof r.startOffset !== 'number' ||
        typeof r.endOffset !== 'number' ||
        typeof r.count !== 'number' ||
        !Number.isFinite(r.startOffset) ||
        !Number.isFinite(r.endOffset) ||
        !Number.isFinite(r.count)
      ) {
        continue;
      }
      const startOffset = Math.max(0, Math.min(Math.floor(r.startOffset), sourceText.length));
      const endOffset = Math.max(startOffset, Math.min(Math.floor(r.endOffset), sourceText.length));
      if (endOffset <= startOffset) continue;
      allRanges.push({
        startOffset,
        endOffset,
        count: r.count,
        length: endOffset - startOffset,
        order,
      });
      order += 1;
      boundarySet.add(startOffset);
      boundarySet.add(endOffset);
    }
  }

  if (allRanges.length === 0) {
    return { executedLines: [], unexecutedLines: [] };
  }

  const boundaries = Array.from(boundarySet).sort((a, b) => a - b);

  // 각 기본 구간 [a, b)의 가장 구체적인(길이가 가장 짧은) 포함 범위를 결정한다.
  const segments: { readonly start: number; readonly end: number; readonly count: number }[] = [];
  for (let i = 0; i + 1 < boundaries.length; i++) {
    const start = boundaries[i];
    const end = boundaries[i + 1];
    if (end <= start) continue;

    let best: IndexedRange | null = null;
    for (const range of allRanges) {
      if (range.startOffset <= start && range.endOffset >= end) {
        if (
          best === null ||
          range.length < best.length ||
          (range.length === best.length && range.order > best.order)
        ) {
          best = range;
        }
      }
    }
    if (best !== null) {
      segments.push({ start, end, count: best.count });
    }
  }

  const executedSet = new Set<number>();
  const instrumentedSet = new Set<number>();

  let segIdx = 0;
  for (const span of spans) {
    const lineContent = sourceText.slice(span.start, span.end);
    if (lineContent.trim().length === 0) continue;

    while (segIdx < segments.length && segments[segIdx].end <= span.start) {
      segIdx += 1;
    }

    let k = segIdx;
    let lineHasHit = false;
    let lineHasZero = false;
    while (k < segments.length && segments[k].start < span.end) {
      const overlapStart = Math.max(span.start, segments[k].start);
      const overlapEnd = Math.min(span.end, segments[k].end);
      if (overlapEnd > overlapStart) {
        const piece = sourceText.slice(overlapStart, overlapEnd);
        if (piece.trim().length > 0) {
          if (segments[k].count > 0) {
            lineHasHit = true;
          } else {
            lineHasZero = true;
          }
        }
      }
      k += 1;
    }

    if (lineHasHit) {
      executedSet.add(span.lineNumber);
      instrumentedSet.add(span.lineNumber);
    } else if (lineHasZero) {
      instrumentedSet.add(span.lineNumber);
    }
  }

  const executedLines = Array.from(executedSet).sort((a, b) => a - b);
  const unexecutedLines = Array.from(instrumentedSet)
    .filter(lineNo => !executedSet.has(lineNo))
    .sort((a, b) => a - b);

  return { executedLines, unexecutedLines };
}

/**
 * Node `NODE_V8_COVERAGE` JSON을 파싱해 오프셋 범위를 1-indexed 실행 줄 번호로 변환하고
 * `observation` 레코드(`coveredPath`, `coveredLines`)를 생성한다.
 */
export function parseV8Coverage(
  input: string | V8CoveragePayload | readonly V8ScriptCoverage[],
  options: ParseV8CoverageOptions,
): ParsedV8CoverageResult {
  const normalizedArtifactFile = normalizePosixRelativePath(options.file, 'v8Coverage.file');
  const includeNodeModules = options.includeNodeModules ?? false;

  let parsed: unknown;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input) as unknown;
    } catch (err) {
      throw new SchemaError('NODE_V8_COVERAGE JSON could not be parsed', {
        path: 'v8Coverage',
        cause: err,
      });
    }
  } else {
    parsed = input;
  }

  let rawScripts: readonly unknown[];
  if (Array.isArray(parsed)) {
    rawScripts = parsed;
  } else if (isPlainObject(parsed) && Array.isArray(parsed.result)) {
    rawScripts = parsed.result;
  } else {
    throw new SchemaError('NODE_V8_COVERAGE JSON must have a result array of ScriptCoverage entries', {
      path: 'v8Coverage.result',
    });
  }

  // 동일 파일 URL에 대한 여러 ScriptCoverage 엔트리가 있으면 함수를 합쳐 해석한다.
  const mergedByPath = new Map<
    string,
    { scriptId: string; url: string; functions: V8FunctionCoverage[] }
  >();
  const skippedUrls: string[] = [];
  const skippedUrlSet = new Set<string>();

  for (const item of rawScripts) {
    if (!isPlainObject(item) || typeof item.url !== 'string' || !Array.isArray(item.functions)) {
      continue;
    }
    const url = item.url.trim();
    if (url.length === 0 || url.startsWith('node:') || url.startsWith('internal/')) {
      continue;
    }

    const relPath = toRepoRelativePosixPath(url, options.targetRoot);
    if (relPath === null) {
      if (!skippedUrlSet.has(url)) {
        skippedUrlSet.add(url);
        skippedUrls.push(url);
      }
      continue;
    }

    if (
      !includeNodeModules &&
      (relPath === 'node_modules' ||
        relPath.startsWith('node_modules/') ||
        relPath.includes('/node_modules/'))
    ) {
      if (!skippedUrlSet.has(url)) {
        skippedUrlSet.add(url);
        skippedUrls.push(url);
      }
      continue;
    }

    const scriptId = typeof item.scriptId === 'string' ? item.scriptId : '';
    const funcs = item.functions as V8FunctionCoverage[];
    const existing = mergedByPath.get(relPath);
    if (!existing) {
      mergedByPath.set(relPath, { scriptId, url, functions: [...funcs] });
    } else {
      existing.functions.push(...funcs);
    }
  }

  const scripts: ParsedV8ScriptCoverage[] = [];
  const observations: ObservationRecord[] = [];
  const missingSources: string[] = [];

  for (const [relPath, entry] of mergedByPath.entries()) {
    const sourceText =
      options.sourceTexts?.[relPath] ??
      (options.readSource !== undefined ? options.readSource(relPath) : undefined);

    if (typeof sourceText !== 'string') {
      missingSources.push(relPath);
      continue;
    }

    const { executedLines, unexecutedLines } = resolveV8ExecutedLines(sourceText, entry.functions);
    scripts.push({
      scriptId: entry.scriptId,
      url: entry.url,
      path: relPath,
      executedLines,
      unexecutedLines,
    });

    if (executedLines.length > 0) {
      observations.push(
        createObservationRecord({
          commit: options.commit,
          from: options.runId,
          file: normalizedArtifactFile,
          coveredPath: relPath,
          coveredLines: executedLines,
          limits: [
            V8_UNINSTRUMENTED_LIMIT,
            V8_COVERAGE_SCOPE_LIMIT,
            ...(options.extraLimits ?? []),
          ],
        }),
      );
    }
  }

  const limits: string[] = [
    V8_UNINSTRUMENTED_LIMIT,
    V8_COVERAGE_SCOPE_LIMIT,
    ...(options.extraLimits ?? []),
  ];
  if (missingSources.length > 0) {
    limits.push(
      `소스 원문이 제공되지 않아 V8 오프셋을 줄 번호로 변환하지 못한 파일 ${missingSources.length}건: ${missingSources.join(', ')}`,
    );
  }
  if (skippedUrls.length > 0) {
    limits.push(
      `대상 저장소 밖이거나 node_modules에 속한 V8 커버리지 URL ${skippedUrls.length}건은 제외했다.`,
    );
  }

  return {
    scripts,
    observations,
    missingSources,
    skippedUrls,
    limits: dedupeLimits(limits),
  };
}
