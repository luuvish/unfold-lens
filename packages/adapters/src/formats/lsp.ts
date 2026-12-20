import { SchemaError, type CodeRecord, type CodeRole } from '@unfold-lens/core';
import {
  createCodeRecord,
  dedupeLimits,
  toRepoRelativePosixPath,
} from '../records.js';

export const LSP_QUERY_LIMIT =
  'LSP 정적 질의 결과이며 런타임 실행 경로와 값은 검증하지 않았다.';

export interface LspPosition {
  readonly line: number;
  readonly character: number;
}

export interface LspRange {
  readonly start: LspPosition;
  readonly end: LspPosition;
}

export interface LspLocation {
  readonly uri: string;
  readonly range: LspRange;
}

export interface LspLocationLink {
  readonly originSelectionRange?: LspRange;
  readonly targetUri: string;
  readonly targetRange: LspRange;
  readonly targetSelectionRange?: LspRange;
}

export interface LspDocumentSymbol {
  readonly name: string;
  readonly detail?: string;
  readonly kind: number;
  readonly range: LspRange;
  readonly selectionRange: LspRange;
  readonly children?: readonly LspDocumentSymbol[];
}

export interface LspSymbolInformation {
  readonly name: string;
  readonly kind: number;
  readonly location: LspLocation;
  readonly containerName?: string;
}

export type LspItem = LspLocation | LspLocationLink | LspDocumentSymbol | LspSymbolInformation;

export interface NormalizeLspOptions {
  readonly commit: string;
  readonly targetRoot?: string;
  readonly indexId?: string;
  readonly defaultPath?: string;
  readonly locationRole?: CodeRole;
  readonly extraLimits?: readonly string[];
}

export interface NormalizedLspEntry {
  readonly kind: 'location' | 'location-link' | 'document-symbol' | 'symbol-information';
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly symbol?: string;
  readonly symbolKind?: number;
  readonly roles: readonly CodeRole[];
}

export interface NormalizedLspResult {
  readonly entries: readonly NormalizedLspEntry[];
  readonly records: readonly CodeRecord[];
  readonly skippedUris: readonly string[];
  readonly limits: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidPosition(value: unknown): value is LspPosition {
  return (
    isPlainObject(value) &&
    typeof value.line === 'number' &&
    Number.isSafeInteger(value.line) &&
    value.line >= 0 &&
    typeof value.character === 'number' &&
    Number.isSafeInteger(value.character) &&
    value.character >= 0
  );
}

function isValidRange(value: unknown): value is LspRange {
  return isPlainObject(value) && isValidPosition(value.start) && isValidPosition(value.end);
}

/** LSP 0-indexed `Range`를 1-indexed 양끝 포함 줄 범위(`[start, end]`)로 변환한다. */
export function lspRangeToLines(range: LspRange): readonly [number, number] {
  if (!isValidRange(range) || range.end.line < range.start.line) {
    throw new SchemaError('Invalid LSP Range object', { path: 'lsp.range' });
  }
  const start1 = range.start.line + 1;
  const end1 =
    range.end.line > range.start.line && range.end.character === 0
      ? range.end.line
      : range.end.line + 1;
  return [start1, Math.max(start1, end1)];
}

function isLocationLink(item: Record<string, unknown>): item is Record<string, unknown> & LspLocationLink {
  return typeof item.targetUri === 'string' && isValidRange(item.targetRange);
}

function isLocation(item: Record<string, unknown>): item is Record<string, unknown> & LspLocation {
  return typeof item.uri === 'string' && isValidRange(item.range);
}

function isSymbolInformation(
  item: Record<string, unknown>,
): item is Record<string, unknown> & LspSymbolInformation {
  return (
    typeof item.name === 'string' &&
    typeof item.kind === 'number' &&
    isPlainObject(item.location) &&
    isLocation(item.location)
  );
}

function isDocumentSymbol(
  item: Record<string, unknown>,
): item is Record<string, unknown> & LspDocumentSymbol {
  return (
    typeof item.name === 'string' &&
    typeof item.kind === 'number' &&
    isValidRange(item.range) &&
    isValidRange(item.selectionRange)
  );
}

/**
 * LSP `Location` / `LocationLink` 응답을 `code` 레코드로 정규화한다 (`UL-COL-001`).
 */
export function normalizeLspLocations(
  input: LspLocation | LspLocationLink | readonly (LspLocation | LspLocationLink)[],
  options: NormalizeLspOptions,
): NormalizedLspResult {
  const items = Array.isArray(input) ? input : [input];
  return normalizeLspItems(items, options);
}

/**
 * LSP `DocumentSymbol` (계층형 `children` 포함) 또는 `SymbolInformation` 목록을 `code` 레코드로 정규화한다 (`UL-COL-001`).
 */
export function normalizeLspDocumentSymbols(
  input: readonly (LspDocumentSymbol | LspSymbolInformation)[],
  options: NormalizeLspOptions,
): NormalizedLspResult {
  return normalizeLspItems(input, options);
}

/**
 * 임의의 LSP `Location` / `LocationLink` / `DocumentSymbol` / `SymbolInformation` 결과를
 * POSIX 상대 경로 기반 `code` 레코드로 통합 정규화한다 (`UL-COL-001`).
 */
export function normalizeLspItems(
  input: LspItem | readonly LspItem[],
  options: NormalizeLspOptions,
): NormalizedLspResult {
  const items = Array.isArray(input) ? input : [input];
  const entries: NormalizedLspEntry[] = [];
  const records: CodeRecord[] = [];
  const seenRecordIds = new Set<string>();
  const skippedUris: string[] = [];
  const skippedUriSet = new Set<string>();

  const defaultPosixPath =
    options.defaultPath !== undefined
      ? toRepoRelativePosixPath(options.defaultPath, options.targetRoot)
      : null;

  const pushEntry = (entry: NormalizedLspEntry): void => {
    entries.push(entry);
    const codeRec = createCodeRecord({
      commit: options.commit,
      path: entry.path,
      lines: entry.lines,
      symbol: entry.symbol,
      roles: entry.roles,
      from: options.indexId,
      limits: [LSP_QUERY_LIMIT, ...(options.extraLimits ?? [])],
    });
    if (!seenRecordIds.has(codeRec.id)) {
      seenRecordIds.add(codeRec.id);
      records.push(codeRec);
    }
  };

  const visitDocumentSymbol = (sym: LspDocumentSymbol, prefix?: string): void => {
    if (defaultPosixPath === null) {
      throw new SchemaError(
        'normalizeLspItems requires options.defaultPath when normalizing DocumentSymbol items',
        { path: 'options.defaultPath' },
      );
    }
    const qualifiedName = prefix ? `${prefix}.${sym.name}` : sym.name;
    const lines = lspRangeToLines(sym.range);
    pushEntry({
      kind: 'document-symbol',
      path: defaultPosixPath,
      lines,
      symbol: qualifiedName,
      symbolKind: sym.kind,
      roles: ['definition'],
    });
    if (Array.isArray(sym.children)) {
      for (const child of sym.children) {
        if (isPlainObject(child) && isDocumentSymbol(child)) {
          visitDocumentSymbol(child, qualifiedName);
        }
      }
    }
  };

  for (let i = 0; i < items.length; i++) {
    const raw = items[i];
    if (!isPlainObject(raw)) {
      throw new SchemaError(`LSP item at index ${i} must be an object`, { path: `lsp[${i}]` });
    }

    if (isSymbolInformation(raw)) {
      const normalizedPath = toRepoRelativePosixPath(raw.location.uri, options.targetRoot);
      if (normalizedPath === null) {
        if (!skippedUriSet.has(raw.location.uri)) {
          skippedUriSet.add(raw.location.uri);
          skippedUris.push(raw.location.uri);
        }
        continue;
      }
      const qualified = raw.containerName ? `${raw.containerName}.${raw.name}` : raw.name;
      pushEntry({
        kind: 'symbol-information',
        path: normalizedPath,
        lines: lspRangeToLines(raw.location.range),
        symbol: qualified,
        symbolKind: raw.kind,
        roles: ['definition'],
      });
      continue;
    }

    if (isDocumentSymbol(raw)) {
      visitDocumentSymbol(raw);
      continue;
    }

    if (isLocationLink(raw)) {
      const normalizedPath = toRepoRelativePosixPath(raw.targetUri, options.targetRoot);
      if (normalizedPath === null) {
        if (!skippedUriSet.has(raw.targetUri)) {
          skippedUriSet.add(raw.targetUri);
          skippedUris.push(raw.targetUri);
        }
        continue;
      }
      pushEntry({
        kind: 'location-link',
        path: normalizedPath,
        lines: lspRangeToLines(raw.targetRange),
        roles: [options.locationRole ?? 'definition'],
      });
      continue;
    }

    if (isLocation(raw)) {
      const normalizedPath = toRepoRelativePosixPath(raw.uri, options.targetRoot);
      if (normalizedPath === null) {
        if (!skippedUriSet.has(raw.uri)) {
          skippedUriSet.add(raw.uri);
          skippedUris.push(raw.uri);
        }
        continue;
      }
      pushEntry({
        kind: 'location',
        path: normalizedPath,
        lines: lspRangeToLines(raw.range),
        roles: [options.locationRole ?? 'reference'],
      });
      continue;
    }

    throw new SchemaError(`Unsupported LSP item shape at index ${i}`, { path: `lsp[${i}]` });
  }

  const limits: string[] = [LSP_QUERY_LIMIT, ...(options.extraLimits ?? [])];
  if (skippedUris.length > 0) {
    limits.push(
      `대상 저장소 밖이거나 상대 경로로 정규화할 수 없는 LSP URI ${skippedUris.length}건은 제외했다.`,
    );
  }

  return {
    entries,
    records,
    skippedUris,
    limits: dedupeLimits(limits),
  };
}
