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

export const APPMAP_TRACE_LIMIT =
  'AppMap 호출·반환 사건 기록은 해당 시나리오 실행 한 번에서 계측된 범위만 보여 준다.';

export interface ParseAppMapOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly targetRoot?: string;
  readonly extraLimits?: readonly string[];
}

export interface AppMapParameterSummary {
  readonly name?: string;
  readonly class?: string;
  readonly value?: string;
}

export interface AppMapExceptionSummary {
  readonly callEventId?: number;
  readonly returnEventId: number;
  readonly class?: string;
  readonly message?: string;
  readonly path?: string;
  readonly lineno?: number;
}

export interface AppMapHttpSummary {
  readonly callEventId: number;
  readonly returnEventId?: number;
  readonly direction: 'server' | 'client';
  readonly method?: string;
  readonly pathOrUrl?: string;
  readonly statusCode?: number;
}

export interface AppMapSqlSummary {
  readonly callEventId: number;
  readonly returnEventId?: number;
  readonly sql: string;
  readonly databaseType?: string;
}

export interface AppMapCallReturnPair {
  readonly callEventId: number;
  readonly returnEventId?: number;
  readonly threadId?: number;
  readonly functionName?: string;
  readonly path?: string;
  readonly lineno?: number;
  readonly parameters?: readonly AppMapParameterSummary[];
  readonly returnValue?: { readonly class?: string; readonly value?: string };
  readonly elapsed?: number;
  readonly exceptions: readonly AppMapExceptionSummary[];
  readonly http?: AppMapHttpSummary;
  readonly sql?: AppMapSqlSummary;
}

export interface ParsedAppMapResult {
  readonly version?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly pairs: readonly AppMapCallReturnPair[];
  readonly exceptions: readonly AppMapExceptionSummary[];
  readonly httpSummaries: readonly AppMapHttpSummary[];
  readonly sqlSummaries: readonly AppMapSqlSummary[];
  readonly unclosedCallIds: readonly number[];
  readonly orphanReturnIds: readonly number[];
  readonly observations: readonly ObservationRecord[];
  readonly limits: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function formatFunctionName(event: Record<string, unknown>): string | undefined {
  const definedClass = asString(event.defined_class);
  const methodId = asString(event.method_id);
  if (definedClass && methodId) {
    const sep = event.static === true ? '.' : '#';
    return `${definedClass}${sep}${methodId}`;
  }
  return methodId ?? definedClass;
}

function parseParameters(raw: unknown): readonly AppMapParameterSummary[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const params: AppMapParameterSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    params.push({
      ...(asString(item.name) !== undefined ? { name: asString(item.name) } : {}),
      ...(asString(item.class) !== undefined ? { class: asString(item.class) } : {}),
      ...(typeof item.value === 'string' ? { value: item.value } : {}),
    });
  }
  return params.length > 0 ? params : undefined;
}

function parseExceptions(
  raw: unknown,
  returnEventId: number,
  callEventId: number | undefined,
  targetRoot?: string,
): readonly AppMapExceptionSummary[] {
  if (!Array.isArray(raw)) return [];
  const results: AppMapExceptionSummary[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const rawPath = asString(item.path);
    const normalizedPath =
      rawPath !== undefined ? (toRepoRelativePosixPath(rawPath, targetRoot) ?? rawPath) : undefined;
    const lineno = asNonNegativeInt(item.lineno);
    results.push({
      ...(callEventId !== undefined ? { callEventId } : {}),
      returnEventId,
      ...(asString(item.class) !== undefined ? { class: asString(item.class) } : {}),
      ...(asString(item.message) !== undefined ? { message: asString(item.message) } : {}),
      ...(normalizedPath !== undefined ? { path: normalizedPath } : {}),
      ...(lineno !== undefined && lineno >= 1 ? { lineno } : {}),
    });
  }
  return results;
}

/**
 * AppMap JSON을 파싱해 call/return 쌍(`parent_id`), 예외, HTTP/SQL 요약과
 * `observation` 레코드(`eventId`/`eventIds`)를 추출한다 (`UL-COL-002`).
 */
export function parseAppMap(
  input: string | Readonly<Record<string, unknown>>,
  options: ParseAppMapOptions,
): ParsedAppMapResult {
  const normalizedFile = normalizePosixRelativePath(options.file, 'appmap.file');
  let doc: unknown;
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input) as unknown;
    } catch (err) {
      throw new SchemaError('AppMap JSON could not be parsed', {
        path: 'appmap',
        cause: err,
      });
    }
  } else {
    doc = input;
  }

  if (!isPlainObject(doc) || !Array.isArray(doc.events)) {
    throw new SchemaError('AppMap JSON must be an object containing an events array', {
      path: 'appmap.events',
    });
  }

  const callEventsById = new Map<number, Record<string, unknown>>();
  const callOrder: number[] = [];
  const returnByParentId = new Map<number, Record<string, unknown>>();
  const orphanReturns: Record<string, unknown>[] = [];

  for (let i = 0; i < doc.events.length; i++) {
    const ev = doc.events[i];
    if (!isPlainObject(ev)) {
      throw new SchemaError(`AppMap events[${i}] must be an object`, {
        path: `appmap.events[${i}]`,
      });
    }
    const id = asNonNegativeInt(ev.id);
    if (id === undefined) {
      throw new SchemaError(`AppMap events[${i}].id must be a non-negative integer`, {
        path: `appmap.events[${i}].id`,
      });
    }
    const kind = ev.event;
    if (kind === 'call') {
      callEventsById.set(id, ev);
      callOrder.push(id);
    } else if (kind === 'return') {
      const parentId = asNonNegativeInt(ev.parent_id);
      if (parentId !== undefined && callEventsById.has(parentId)) {
        returnByParentId.set(parentId, ev);
      } else {
        orphanReturns.push(ev);
      }
    }
  }

  // 일부 AppMap에서 return이 call보다 먼저 기록되진 않으나, 만약 순서가 뒤바뀐 경우를 2차 매칭한다.
  const unresolvedOrphans: Record<string, unknown>[] = [];
  for (const ret of orphanReturns) {
    const parentId = asNonNegativeInt(ret.parent_id);
    if (parentId !== undefined && callEventsById.has(parentId) && !returnByParentId.has(parentId)) {
      returnByParentId.set(parentId, ret);
    } else {
      unresolvedOrphans.push(ret);
    }
  }

  const pairs: AppMapCallReturnPair[] = [];
  const exceptions: AppMapExceptionSummary[] = [];
  const httpSummaries: AppMapHttpSummary[] = [];
  const sqlSummaries: AppMapSqlSummary[] = [];
  const unclosedCallIds: number[] = [];
  const orphanReturnIds: number[] = [];
  const observations: ObservationRecord[] = [];

  for (const callId of callOrder) {
    const callEv = callEventsById.get(callId)!;
    const returnEv = returnByParentId.get(callId);
    const returnId = returnEv !== undefined ? asNonNegativeInt(returnEv.id) : undefined;

    if (returnId === undefined) {
      unclosedCallIds.push(callId);
    }

    const rawPath = asString(callEv.path);
    const normalizedPath =
      rawPath !== undefined
        ? (toRepoRelativePosixPath(rawPath, options.targetRoot) ?? rawPath)
        : undefined;
    const lineno = asNonNegativeInt(callEv.lineno);
    const threadId = asNonNegativeInt(callEv.thread_id);
    const functionName = formatFunctionName(callEv);
    const parameters = parseParameters(callEv.parameters);

    const pairExceptions =
      returnEv !== undefined && returnId !== undefined
        ? parseExceptions(returnEv.exceptions, returnId, callId, options.targetRoot)
        : [];
    exceptions.push(...pairExceptions);

    let http: AppMapHttpSummary | undefined;
    if (isPlainObject(callEv.http_server_request)) {
      const req = callEv.http_server_request;
      const res = returnEv && isPlainObject(returnEv.http_server_response)
        ? returnEv.http_server_response
        : undefined;
      const statusCode = res ? asNonNegativeInt(res.status_code) : undefined;
      http = {
        callEventId: callId,
        ...(returnId !== undefined ? { returnEventId: returnId } : {}),
        direction: 'server',
        ...(asString(req.request_method) !== undefined
          ? { method: asString(req.request_method) }
          : {}),
        ...(asString(req.normalized_path_info ?? req.path_info) !== undefined
          ? { pathOrUrl: asString(req.normalized_path_info ?? req.path_info) }
          : {}),
        ...(statusCode !== undefined ? { statusCode } : {}),
      };
      httpSummaries.push(http);
    } else if (isPlainObject(callEv.http_client_request)) {
      const req = callEv.http_client_request;
      const res = returnEv && isPlainObject(returnEv.http_client_response)
        ? returnEv.http_client_response
        : undefined;
      const statusCode = res ? asNonNegativeInt(res.status_code) : undefined;
      http = {
        callEventId: callId,
        ...(returnId !== undefined ? { returnEventId: returnId } : {}),
        direction: 'client',
        ...(asString(req.request_method) !== undefined
          ? { method: asString(req.request_method) }
          : {}),
        ...(asString(req.url) !== undefined ? { pathOrUrl: asString(req.url) } : {}),
        ...(statusCode !== undefined ? { statusCode } : {}),
      };
      httpSummaries.push(http);
    }

    let sql: AppMapSqlSummary | undefined;
    if (isPlainObject(callEv.sql_query)) {
      const sqlText = asString(callEv.sql_query.normalized_sql ?? callEv.sql_query.sql);
      if (sqlText !== undefined) {
        sql = {
          callEventId: callId,
          ...(returnId !== undefined ? { returnEventId: returnId } : {}),
          sql: sqlText,
          ...(asString(callEv.sql_query.database_type) !== undefined
            ? { databaseType: asString(callEv.sql_query.database_type) }
            : {}),
        };
        sqlSummaries.push(sql);
      }
    }

    let returnValue: { readonly class?: string; readonly value?: string } | undefined;
    if (returnEv && isPlainObject(returnEv.return_value)) {
      const rv = returnEv.return_value;
      returnValue = {
        ...(asString(rv.class) !== undefined ? { class: asString(rv.class) } : {}),
        ...(typeof rv.value === 'string' ? { value: rv.value } : {}),
      };
    }

    const elapsed =
      returnEv && typeof returnEv.elapsed === 'number' && Number.isFinite(returnEv.elapsed)
        ? returnEv.elapsed
        : undefined;

    const pair: AppMapCallReturnPair = {
      callEventId: callId,
      ...(returnId !== undefined ? { returnEventId: returnId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(functionName !== undefined ? { functionName } : {}),
      ...(normalizedPath !== undefined ? { path: normalizedPath } : {}),
      ...(lineno !== undefined && lineno >= 1 ? { lineno } : {}),
      ...(parameters !== undefined ? { parameters } : {}),
      ...(returnValue !== undefined ? { returnValue } : {}),
      ...(elapsed !== undefined ? { elapsed } : {}),
      exceptions: pairExceptions,
      ...(http !== undefined ? { http } : {}),
      ...(sql !== undefined ? { sql } : {}),
    };
    pairs.push(pair);

    const obsLimits: string[] = [APPMAP_TRACE_LIMIT, ...(options.extraLimits ?? [])];
    if (returnId === undefined) {
      obsLimits.push(`호출 사건 #${callId}에 대응하는 return 사건이 기록되지 않았다.`);
    }

    observations.push(
      createObservationRecord({
        commit: options.commit,
        from: options.runId,
        file: normalizedFile,
        ...(returnId !== undefined ? { eventIds: [callId, returnId] } : { eventId: callId }),
        limits: obsLimits,
      }),
    );
  }

  for (const orphan of unresolvedOrphans) {
    const returnId = asNonNegativeInt(orphan.id)!;
    orphanReturnIds.push(returnId);
    const orphanExceptions = parseExceptions(
      orphan.exceptions,
      returnId,
      undefined,
      options.targetRoot,
    );
    exceptions.push(...orphanExceptions);

    observations.push(
      createObservationRecord({
        commit: options.commit,
        from: options.runId,
        file: normalizedFile,
        eventId: returnId,
        limits: [
          APPMAP_TRACE_LIMIT,
          `반환 사건 #${returnId}의 parent_id(${String(orphan.parent_id)})에 대응하는 call 사건이 없다.`,
          ...(options.extraLimits ?? []),
        ],
      }),
    );
  }

  const topLimits: string[] = [APPMAP_TRACE_LIMIT, ...(options.extraLimits ?? [])];
  if (unclosedCallIds.length > 0) {
    topLimits.push(`짝이 되는 return 사건이 없는 미종료 call 사건 ${unclosedCallIds.length}건이 있다.`);
  }
  if (orphanReturnIds.length > 0) {
    topLimits.push(`짝이 되는 call 사건이 없는 고아 return 사건 ${orphanReturnIds.length}건이 있다.`);
  }

  return {
    ...(asString(doc.version) !== undefined ? { version: asString(doc.version) } : {}),
    ...(isPlainObject(doc.metadata) ? { metadata: doc.metadata } : {}),
    pairs,
    exceptions,
    httpSummaries,
    sqlSummaries,
    unclosedCallIds,
    orphanReturnIds,
    observations,
    limits: dedupeLimits(topLimits),
  };
}
