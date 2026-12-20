import { SchemaError, type CodeRecord, type CodeRole } from '@unfold-lens/core';
import {
  createCodeRecord,
  dedupeLimits,
  toRepoRelativePosixPath,
} from '../records.js';

export const SCIP_INDEX_LIMIT =
  'SCIP 색인은 정적 심볼·참조 위치만 제공하며 조건 분기와 런타임 값의 흐름은 담지 않는다.';

/** SCIP `SymbolRole` 비트마스크 (`scip.proto`). */
export const SCIP_SYMBOL_ROLE_BITS = {
  DEFINITION: 1 << 0, // 1
  IMPORT: 1 << 1, // 2
  WRITE_ACCESS: 1 << 2, // 4
  READ_ACCESS: 1 << 3, // 8
  GENERATED: 1 << 4, // 16
  TEST: 1 << 5, // 32
  FORWARD_DEFINITION: 1 << 6, // 64
} as const;

export interface ParseScipOptions {
  readonly commit: string;
  readonly indexId?: string;
  readonly targetRoot?: string;
  readonly symbolFilter?: readonly string[];
  readonly includeReferences?: boolean;
  readonly preferEnclosingRange?: boolean;
  readonly extraLimits?: readonly string[];
}

export interface ParsedScipSymbolDescriptor {
  readonly raw: string;
  readonly isLocal: boolean;
  readonly localId?: string;
  readonly scheme?: string;
  readonly manager?: string;
  readonly packageName?: string;
  readonly version?: string;
  readonly descriptor?: string;
}

export interface ParsedScipOccurrence {
  readonly path: string;
  readonly symbol: string;
  readonly parsedSymbol: ParsedScipSymbolDescriptor;
  readonly range: readonly [number, number];
  readonly enclosingRange?: readonly [number, number];
  readonly roles: readonly CodeRole[];
}

export interface ParsedScipResult {
  readonly toolName?: string;
  readonly toolVersion?: string;
  readonly projectRoot?: string;
  readonly symbols: readonly string[];
  readonly occurrences: readonly ParsedScipOccurrence[];
  readonly records: readonly CodeRecord[];
  readonly skippedPaths: readonly string[];
  readonly limits: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * SCIP 문자열 심볼 식별자를 구조화 파싱한다 (`docs/decisions/02-evidence-source-formats.md` 2절).
 * 예: `rust-analyzer cargo elk 0.1.0 layout/run().`, `local 0`
 */
export function parseScipSymbol(symbol: string): ParsedScipSymbolDescriptor {
  const trimmed = symbol.trim();
  if (trimmed.startsWith('local ')) {
    return {
      raw: trimmed,
      isLocal: true,
      localId: trimmed.slice('local '.length).trim(),
    };
  }
  const parts = trimmed.split(' ');
  if (parts.length >= 5) {
    return {
      raw: trimmed,
      isLocal: false,
      scheme: parts[0],
      manager: parts[1],
      packageName: parts[2],
      version: parts[3],
      descriptor: parts.slice(4).join(' '),
    };
  }
  return {
    raw: trimmed,
    isLocal: false,
  };
}

/**
 * SCIP 0-indexed 반열린 범위(`[line, startCol, endCol]` 또는 `[startLine, startCol, endLine, endCol]`)를
 * 1-indexed 양끝 포함 줄 범위(`[start, end]`)로 변환한다.
 */
export function scipRangeToLines(rawRange: unknown): readonly [number, number] | null {
  if (!Array.isArray(rawRange)) return null;
  if (rawRange.length === 3) {
    const [line] = rawRange;
    if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0) return null;
    return [line + 1, line + 1];
  }
  if (rawRange.length === 4) {
    const [startLine, _startChar, endLine, endChar] = rawRange;
    if (
      typeof startLine !== 'number' ||
      typeof endLine !== 'number' ||
      typeof endChar !== 'number' ||
      !Number.isSafeInteger(startLine) ||
      !Number.isSafeInteger(endLine) ||
      !Number.isSafeInteger(endChar) ||
      startLine < 0 ||
      endLine < startLine
    ) {
      return null;
    }
    const start1 = startLine + 1;
    const end1 = endLine > startLine && endChar === 0 ? endLine : endLine + 1;
    return [start1, Math.max(start1, end1)];
  }
  return null;
}

/** SCIP `symbol_roles` 비트마스크 또는 문자열 배열을 `@unfold-lens/core` `CodeRole[]`로 매핑한다. */
export function decodeScipSymbolRoles(rawRoles: unknown): readonly CodeRole[] {
  const roles = new Set<CodeRole>();

  if (typeof rawRoles === 'number' && Number.isSafeInteger(rawRoles) && rawRoles >= 0) {
    const isDef =
      (rawRoles & SCIP_SYMBOL_ROLE_BITS.DEFINITION) !== 0 ||
      (rawRoles & SCIP_SYMBOL_ROLE_BITS.FORWARD_DEFINITION) !== 0;
    if (isDef) {
      roles.add('definition');
    } else {
      roles.add('reference');
    }
    if ((rawRoles & SCIP_SYMBOL_ROLE_BITS.READ_ACCESS) !== 0) roles.add('read');
    if ((rawRoles & SCIP_SYMBOL_ROLE_BITS.WRITE_ACCESS) !== 0) roles.add('write');
    if ((rawRoles & SCIP_SYMBOL_ROLE_BITS.TEST) !== 0) roles.add('test');
    if ((rawRoles & SCIP_SYMBOL_ROLE_BITS.GENERATED) !== 0) roles.add('generated');
    return Array.from(roles);
  }

  if (Array.isArray(rawRoles)) {
    for (const item of rawRoles) {
      if (typeof item !== 'string') continue;
      const lower = item.trim().toLowerCase();
      if (lower === 'definition' || lower === 'forwarddefinition' || lower === 'forward_definition') {
        roles.add('definition');
      } else if (lower === 'reference' || lower === 'import') {
        roles.add('reference');
      } else if (lower === 'read' || lower === 'readaccess' || lower === 'read_access') {
        roles.add('read');
      } else if (lower === 'write' || lower === 'writeaccess' || lower === 'write_access') {
        roles.add('write');
      } else if (lower === 'test') {
        roles.add('test');
      } else if (lower === 'generated') {
        roles.add('generated');
      }
    }
    if (!roles.has('definition') && !roles.has('reference')) {
      roles.add('reference');
    }
    return Array.from(roles);
  }

  return ['reference'];
}

/**
 * SCIP JSON 표현(예: `scip print --json` 또는 protobuf JSON)을 파싱해 `code` 레코드로 정규화한다 (`UL-COL-001`).
 */
export function parseScipJson(
  input: string | Readonly<Record<string, unknown>>,
  options: ParseScipOptions,
): ParsedScipResult {
  let doc: unknown;
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input) as unknown;
    } catch (err) {
      throw new SchemaError('SCIP JSON could not be parsed', { path: 'scip', cause: err });
    }
  } else {
    doc = input;
  }

  if (!isPlainObject(doc) || !Array.isArray(doc.documents)) {
    throw new SchemaError('SCIP JSON must be an object containing a documents array', {
      path: 'scip.documents',
    });
  }

  const metadata = isPlainObject(doc.metadata) ? doc.metadata : undefined;
  const toolInfo = metadata
    ? ((isPlainObject(metadata.tool_info) ? metadata.tool_info : undefined) ??
      (isPlainObject(metadata.toolInfo) ? metadata.toolInfo : undefined))
    : undefined;
  const toolName =
    toolInfo && typeof toolInfo.name === 'string' && toolInfo.name.length > 0
      ? toolInfo.name
      : undefined;
  const toolVersion =
    toolInfo && typeof toolInfo.version === 'string' && toolInfo.version.length > 0
      ? toolInfo.version
      : undefined;
  const projectRoot =
    metadata && typeof (metadata.project_root ?? metadata.projectRoot) === 'string'
      ? String(metadata.project_root ?? metadata.projectRoot)
      : undefined;

  const includeReferences = options.includeReferences ?? true;
  const preferEnclosingRange = options.preferEnclosingRange ?? true;
  const symbolFilter =
    options.symbolFilter !== undefined && options.symbolFilter.length > 0
      ? new Set(options.symbolFilter)
      : null;

  const occurrences: ParsedScipOccurrence[] = [];
  const records: CodeRecord[] = [];
  const seenRecordIds = new Set<string>();
  const symbolSet = new Set<string>();
  const skippedPaths: string[] = [];
  const skippedPathSet = new Set<string>();

  for (const rawDoc of doc.documents) {
    if (!isPlainObject(rawDoc)) continue;
    const rawRelPath =
      typeof rawDoc.relative_path === 'string'
        ? rawDoc.relative_path
        : typeof rawDoc.relativePath === 'string'
          ? rawDoc.relativePath
          : undefined;
    if (rawRelPath === undefined) continue;

    const normalizedPath = toRepoRelativePosixPath(
      rawRelPath,
      options.targetRoot ?? projectRoot,
    );
    if (normalizedPath === null) {
      if (!skippedPathSet.has(rawRelPath)) {
        skippedPathSet.add(rawRelPath);
        skippedPaths.push(rawRelPath);
      }
      continue;
    }

    const rawOccurrences = Array.isArray(rawDoc.occurrences) ? rawDoc.occurrences : [];
    for (const rawOcc of rawOccurrences) {
      if (!isPlainObject(rawOcc)) continue;
      const symbol = typeof rawOcc.symbol === 'string' ? rawOcc.symbol.trim() : '';
      if (symbol.length === 0) continue;
      if (symbolFilter !== null && !symbolFilter.has(symbol)) continue;

      const rangeLines = scipRangeToLines(rawOcc.range);
      if (rangeLines === null) continue;

      const enclosingLines =
        scipRangeToLines(rawOcc.enclosing_range ?? rawOcc.enclosingRange) ?? undefined;
      const roles = decodeScipSymbolRoles(rawOcc.symbol_roles ?? rawOcc.symbolRoles);
      if (!includeReferences && !roles.includes('definition')) {
        continue;
      }

      const parsedSymbol = parseScipSymbol(symbol);
      symbolSet.add(symbol);

      occurrences.push({
        path: normalizedPath,
        symbol,
        parsedSymbol,
        range: rangeLines,
        ...(enclosingLines !== undefined ? { enclosingRange: enclosingLines } : {}),
        roles,
      });

      const effectiveLines =
        preferEnclosingRange && enclosingLines !== undefined ? enclosingLines : rangeLines;

      const codeRecord = createCodeRecord({
        commit: options.commit,
        path: normalizedPath,
        lines: effectiveLines,
        symbol,
        roles,
        from: options.indexId,
        limits: [SCIP_INDEX_LIMIT, ...(options.extraLimits ?? [])],
      });

      if (!seenRecordIds.has(codeRecord.id)) {
        seenRecordIds.add(codeRecord.id);
        records.push(codeRecord);
      }
    }
  }

  const limits: string[] = [SCIP_INDEX_LIMIT, ...(options.extraLimits ?? [])];
  if (skippedPaths.length > 0) {
    limits.push(
      `대상 저장소 밖이거나 상대 경로로 정규화할 수 없는 SCIP 문서 경로 ${skippedPaths.length}건은 제외했다.`,
    );
  }

  return {
    ...(toolName !== undefined ? { toolName } : {}),
    ...(toolVersion !== undefined ? { toolVersion } : {}),
    ...(projectRoot !== undefined ? { projectRoot } : {}),
    symbols: Array.from(symbolSet),
    occurrences,
    records,
    skippedPaths,
    limits: dedupeLimits(limits),
  };
}
