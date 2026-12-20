import { normalizePosixRelativePath, type ObservationRecord } from '@unfold-lens/core';
import {
  createObservationRecord,
  dedupeLimits,
  toRepoRelativePosixPath,
} from '../records.js';

export const LCOV_UNINSTRUMENTED_LIMIT =
  '계측 범위 밖 코드는 미실행이 아니라 기록 없음으로 취급한다.';

export const LCOV_COVERAGE_SCOPE_LIMIT =
  'LCOV 커버리지는 실행된 줄만 기록하며 중간 값과 호출 순서는 알 수 없다.';

export interface ParseLcovOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly targetRoot?: string;
  readonly scenario?: string;
  readonly extraLimits?: readonly string[];
}

export interface LcovFileCoverage {
  readonly testName?: string;
  readonly rawPath: string;
  readonly path: string;
  readonly lineHits: Readonly<Record<number, number>>;
  readonly executedLines: readonly number[];
  readonly unexecutedLines: readonly number[];
  readonly linesFound: number;
  readonly linesHit: number;
  readonly functionsFound?: number;
  readonly functionsHit?: number;
  readonly branchesFound?: number;
  readonly branchesHit?: number;
}

export interface ParsedLcovResult {
  readonly files: readonly LcovFileCoverage[];
  readonly scenarios: readonly string[];
  readonly observations: readonly ObservationRecord[];
  readonly skippedPaths: readonly string[];
  readonly unexecutedFiles: readonly string[];
  readonly limits: readonly string[];
}

interface MutableLcovSection {
  testName?: string;
  rawPath: string;
  normalizedPath: string;
  lineHits: Map<number, number>;
  linesFound?: number;
  linesHit?: number;
  functionsFound?: number;
  functionsHit?: number;
  branchesFound?: number;
  branchesHit?: number;
}

/**
 * LCOV 형식 텍스트를 파싱해 시나리오(`TN:`)별·파일(`SF:`)별 실행 줄(`DA:`)과
 * `observation` 레코드(`coveredPath`, `coveredLines`)로 정규화한다 (`UL-COL-007`).
 */
export function parseLcov(lcovText: string, options: ParseLcovOptions): ParsedLcovResult {
  const normalizedArtifactFile = normalizePosixRelativePath(options.file, 'lcov.file');
  const lines = lcovText.split(/\r?\n/);

  let activeTestName: string | undefined;
  let current: MutableLcovSection | null = null;
  let skipCurrentSection = false;

  const mergedByKey = new Map<string, MutableLcovSection>();
  const skippedPaths: string[] = [];
  const skippedSet = new Set<string>();
  const scenariosSet = new Set<string>();

  const flushCurrent = (): void => {
    if (current === null) {
      skipCurrentSection = false;
      return;
    }
    const effectiveTestName = current.testName ?? options.scenario;
    if (effectiveTestName !== undefined && effectiveTestName.length > 0) {
      scenariosSet.add(effectiveTestName);
    }
    const key = `${effectiveTestName ?? ''}\0${current.normalizedPath}`;
    const existing = mergedByKey.get(key);
    if (!existing) {
      mergedByKey.set(key, {
        ...current,
        testName: effectiveTestName,
      });
    } else {
      for (const [lineNo, hits] of current.lineHits.entries()) {
        existing.lineHits.set(lineNo, (existing.lineHits.get(lineNo) ?? 0) + hits);
      }
      if (current.linesFound !== undefined) {
        existing.linesFound = Math.max(existing.linesFound ?? 0, current.linesFound);
      }
      if (current.linesHit !== undefined) {
        existing.linesHit = Math.max(existing.linesHit ?? 0, current.linesHit);
      }
      if (current.functionsFound !== undefined) {
        existing.functionsFound = Math.max(existing.functionsFound ?? 0, current.functionsFound);
      }
      if (current.functionsHit !== undefined) {
        existing.functionsHit = Math.max(existing.functionsHit ?? 0, current.functionsHit);
      }
      if (current.branchesFound !== undefined) {
        existing.branchesFound = Math.max(existing.branchesFound ?? 0, current.branchesFound);
      }
      if (current.branchesHit !== undefined) {
        existing.branchesHit = Math.max(existing.branchesHit ?? 0, current.branchesHit);
      }
    }
    current = null;
    skipCurrentSection = false;
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.length === 0) continue;

    if (line.startsWith('TN:')) {
      const name = line.slice(3).trim();
      activeTestName = name.length > 0 ? name : undefined;
      if (current !== null && current.testName === undefined && activeTestName !== undefined) {
        current.testName = activeTestName;
      }
      continue;
    }

    if (line.startsWith('SF:')) {
      if (current !== null) {
        flushCurrent();
      }
      const rawSf = line.slice(3).trim();
      const normalized = toRepoRelativePosixPath(rawSf, options.targetRoot);
      if (normalized === null) {
        skipCurrentSection = true;
        if (!skippedSet.has(rawSf)) {
          skippedSet.add(rawSf);
          skippedPaths.push(rawSf);
        }
        continue;
      }
      skipCurrentSection = false;
      current = {
        testName: activeTestName,
        rawPath: rawSf,
        normalizedPath: normalized,
        lineHits: new Map(),
      };
      continue;
    }

    if (line === 'end_of_record') {
      flushCurrent();
      continue;
    }

    if (skipCurrentSection || current === null) {
      continue;
    }

    if (line.startsWith('DA:')) {
      const parts = line.slice(3).split(',');
      const lineNo = Number.parseInt(parts[0] ?? '', 10);
      const hits = Number.parseInt(parts[1] ?? '', 10);
      if (Number.isSafeInteger(lineNo) && lineNo >= 1 && Number.isSafeInteger(hits) && hits >= 0) {
        current.lineHits.set(lineNo, (current.lineHits.get(lineNo) ?? 0) + hits);
      }
      continue;
    }

    if (line.startsWith('LF:')) {
      const val = Number.parseInt(line.slice(3).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.linesFound = val;
      continue;
    }

    if (line.startsWith('LH:')) {
      const val = Number.parseInt(line.slice(3).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.linesHit = val;
      continue;
    }

    if (line.startsWith('FNF:')) {
      const val = Number.parseInt(line.slice(4).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.functionsFound = val;
      continue;
    }

    if (line.startsWith('FNH:')) {
      const val = Number.parseInt(line.slice(4).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.functionsHit = val;
      continue;
    }

    if (line.startsWith('BRF:')) {
      const val = Number.parseInt(line.slice(4).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.branchesFound = val;
      continue;
    }

    if (line.startsWith('BRH:')) {
      const val = Number.parseInt(line.slice(4).trim(), 10);
      if (Number.isSafeInteger(val) && val >= 0) current.branchesHit = val;
      continue;
    }
  }

  flushCurrent();

  const files: LcovFileCoverage[] = [];
  const observations: ObservationRecord[] = [];
  const unexecutedFiles: string[] = [];

  for (const section of mergedByKey.values()) {
    const sortedLines = Array.from(section.lineHits.keys()).sort((a, b) => a - b);
    const lineHitsObj: Record<number, number> = {};
    const executedLines: number[] = [];
    const unexecutedLines: number[] = [];

    for (const lineNo of sortedLines) {
      const hits = section.lineHits.get(lineNo) ?? 0;
      lineHitsObj[lineNo] = hits;
      if (hits > 0) {
        executedLines.push(lineNo);
      } else {
        unexecutedLines.push(lineNo);
      }
    }

    const fileEntry: LcovFileCoverage = {
      ...(section.testName !== undefined ? { testName: section.testName } : {}),
      rawPath: section.rawPath,
      path: section.normalizedPath,
      lineHits: lineHitsObj,
      executedLines,
      unexecutedLines,
      linesFound: section.linesFound ?? sortedLines.length,
      linesHit: section.linesHit ?? executedLines.length,
      ...(section.functionsFound !== undefined ? { functionsFound: section.functionsFound } : {}),
      ...(section.functionsHit !== undefined ? { functionsHit: section.functionsHit } : {}),
      ...(section.branchesFound !== undefined ? { branchesFound: section.branchesFound } : {}),
      ...(section.branchesHit !== undefined ? { branchesHit: section.branchesHit } : {}),
    };
    files.push(fileEntry);

    if (executedLines.length > 0) {
      const obsLimits: string[] = [
        LCOV_UNINSTRUMENTED_LIMIT,
        LCOV_COVERAGE_SCOPE_LIMIT,
      ];
      if (section.testName !== undefined) {
        obsLimits.push(`시나리오 식별자(LCOV TN): ${section.testName}`);
      }
      if (options.extraLimits !== undefined) {
        obsLimits.push(...options.extraLimits);
      }
      observations.push(
        createObservationRecord({
          commit: options.commit,
          from: options.runId,
          file: normalizedArtifactFile,
          coveredPath: section.normalizedPath,
          coveredLines: executedLines,
          limits: obsLimits,
        }),
      );
    } else {
      unexecutedFiles.push(section.normalizedPath);
    }
  }

  const topLimits: string[] = [
    LCOV_UNINSTRUMENTED_LIMIT,
    LCOV_COVERAGE_SCOPE_LIMIT,
    ...(options.extraLimits ?? []),
  ];
  if (skippedPaths.length > 0) {
    topLimits.push(
      `대상 저장소 밖이거나 상대 경로로 정규화할 수 없는 LCOV SF 경로 ${skippedPaths.length}건은 제외했다.`,
    );
  }
  if (unexecutedFiles.length > 0) {
    topLimits.push(
      `실행된 줄이 0개인 계측 파일 ${unexecutedFiles.length}건은 coveredLines가 비어 있어 observation 레코드를 생성하지 않았다.`,
    );
  }

  return {
    files,
    scenarios: Array.from(scenariosSet),
    observations,
    skippedPaths,
    unexecutedFiles,
    limits: dedupeLimits(topLimits),
  };
}
