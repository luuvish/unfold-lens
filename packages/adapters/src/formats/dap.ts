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

export const DAP_TRANSCRIPT_LIMIT =
  'DAP 메시지는 지정 중단점·조회 시점의 런타임 상태만 기록하며 전체 호출 트리는 계측하지 않았다.';

const DEFAULT_OBSERVED_COMMANDS = new Set([
  'stackTrace',
  'scopes',
  'variables',
  'evaluate',
  'setBreakpoints',
  'threads',
]);

const DEFAULT_OBSERVED_EVENTS = new Set([
  'stopped',
  'output',
  'terminated',
  'exited',
]);

export interface ParseDapOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly targetRoot?: string;
  readonly includeAllMessages?: boolean;
  readonly observedCommands?: readonly string[];
  readonly observedEvents?: readonly string[];
  readonly extraLimits?: readonly string[];
}

export interface DapTranscriptEntry {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly direction?: 'in' | 'out';
  readonly timestamp?: string;
  readonly seq: number;
  readonly type: 'request' | 'response' | 'event';
  readonly command?: string;
  readonly event?: string;
  readonly requestSeq?: number;
  readonly success?: boolean;
  readonly body?: Readonly<Record<string, unknown>>;
  readonly arguments?: Readonly<Record<string, unknown>>;
}

export interface DapStopSummary {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly seq: number;
  readonly reason: string;
  readonly threadId?: number;
  readonly hitBreakpointIds?: readonly number[];
}

export interface DapStackFrameSummary {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly id?: number;
  readonly name: string;
  readonly path?: string;
  readonly line?: number;
  readonly column?: number;
}

export interface DapVariableSummary {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly name: string;
  readonly value: string;
  readonly type?: string;
}

export interface DapEvaluationSummary {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly expression?: string;
  readonly result: string;
  readonly type?: string;
}

export interface DapOutputSummary {
  readonly messageIndex: number;
  readonly lineNumber: number;
  readonly category: string;
  readonly output: string;
}

export interface ParsedDapTranscriptResult {
  readonly messages: readonly DapTranscriptEntry[];
  readonly stops: readonly DapStopSummary[];
  readonly stackFrames: readonly DapStackFrameSummary[];
  readonly variables: readonly DapVariableSummary[];
  readonly evaluations: readonly DapEvaluationSummary[];
  readonly outputs: readonly DapOutputSummary[];
  readonly observations: readonly ObservationRecord[];
  readonly limits: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * DAP JSONL 트랜스크립트(`.unfold-lens/runs/.../dap/*.jsonl`)를 파싱해
 * 메시지 줄 번호(`lines`)와 인덱스 기반 `observation` 레코드로 정규화한다 (`UL-COL-003`).
 */
export function parseDapTranscript(
  jsonlText: string,
  options: ParseDapOptions,
): ParsedDapTranscriptResult {
  const normalizedFile = normalizePosixRelativePath(options.file, 'dap.file');
  const observedCommands =
    options.observedCommands !== undefined
      ? new Set(options.observedCommands)
      : DEFAULT_OBSERVED_COMMANDS;
  const observedEvents =
    options.observedEvents !== undefined
      ? new Set(options.observedEvents)
      : DEFAULT_OBSERVED_EVENTS;
  const includeAll = options.includeAllMessages ?? false;

  const rawLines = jsonlText.split(/\r?\n/);
  const messages: DapTranscriptEntry[] = [];
  const stops: DapStopSummary[] = [];
  const stackFrames: DapStackFrameSummary[] = [];
  const variables: DapVariableSummary[] = [];
  const evaluations: DapEvaluationSummary[] = [];
  const outputs: DapOutputSummary[] = [];
  const observations: ObservationRecord[] = [];
  const requestExpressionBySeq = new Map<number, string>();

  let messageIndex = 0;

  for (let idx = 0; idx < rawLines.length; idx++) {
    const trimmed = rawLines[idx].trim();
    if (trimmed.length === 0) continue;
    const lineNumber = idx + 1;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed) as unknown;
    } catch (err) {
      throw new SchemaError(`Invalid JSON on DAP transcript line ${lineNumber}`, {
        path: `${normalizedFile}:${lineNumber}`,
        cause: err,
      });
    }
    if (!isPlainObject(parsed)) {
      throw new SchemaError(`DAP transcript line ${lineNumber} must be a JSON object`, {
        path: `${normalizedFile}:${lineNumber}`,
      });
    }

    // 래퍼 형식 `{ direction, timestamp, message }`와 원시 DAP 메시지 모두 지원한다.
    // `@unfold-lens/runners`의 `TranscriptEntry` (`'inbound' | 'outbound'`)와 축약형 (`'in' | 'out'`)을 모두 수용한다.
    let direction: 'in' | 'out' | undefined;
    let timestamp: string | undefined;
    let msgObj: Record<string, unknown> = parsed;
    if (isPlainObject(parsed.message) && typeof parsed.message.type === 'string') {
      msgObj = parsed.message;
      if (parsed.direction === 'in' || parsed.direction === 'inbound') {
        direction = 'in';
      } else if (parsed.direction === 'out' || parsed.direction === 'outbound') {
        direction = 'out';
      }
      if (typeof parsed.timestamp === 'string') {
        timestamp = parsed.timestamp;
      }
    }

    const msgType = msgObj.type;
    if (msgType !== 'request' && msgType !== 'response' && msgType !== 'event') {
      throw new SchemaError(
        `DAP message on line ${lineNumber} has invalid type '${String(msgType)}'`,
        { path: `${normalizedFile}:${lineNumber}` },
      );
    }
    const seq = typeof msgObj.seq === 'number' && Number.isSafeInteger(msgObj.seq) ? msgObj.seq : messageIndex;
    const command = typeof msgObj.command === 'string' ? msgObj.command : undefined;
    const event = typeof msgObj.event === 'string' ? msgObj.event : undefined;
    const requestSeq =
      typeof msgObj.request_seq === 'number' && Number.isSafeInteger(msgObj.request_seq)
        ? msgObj.request_seq
        : undefined;
    const success = typeof msgObj.success === 'boolean' ? msgObj.success : undefined;
    const body = isPlainObject(msgObj.body) ? msgObj.body : undefined;
    const args = isPlainObject(msgObj.arguments) ? msgObj.arguments : undefined;

    const entry: DapTranscriptEntry = {
      messageIndex,
      lineNumber,
      ...(direction !== undefined ? { direction } : {}),
      ...(timestamp !== undefined ? { timestamp } : {}),
      seq,
      type: msgType,
      ...(command !== undefined ? { command } : {}),
      ...(event !== undefined ? { event } : {}),
      ...(requestSeq !== undefined ? { requestSeq } : {}),
      ...(success !== undefined ? { success } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(args !== undefined ? { arguments: args } : {}),
    };
    messages.push(entry);

    if (msgType === 'request' && command === 'evaluate' && args && typeof args.expression === 'string') {
      requestExpressionBySeq.set(seq, args.expression);
    }

    let shouldEmitObservation = includeAll;
    let descriptor = `${msgType}`;

    if (msgType === 'event' && event !== undefined) {
      descriptor = `event:${event}`;
      if (observedEvents.has(event)) {
        shouldEmitObservation = true;
      }
      if (event === 'stopped' && body) {
        const hitIds = Array.isArray(body.hitBreakpointIds)
          ? body.hitBreakpointIds.filter(
              (item): item is number => typeof item === 'number' && Number.isSafeInteger(item),
            )
          : undefined;
        stops.push({
          messageIndex,
          lineNumber,
          seq,
          reason: typeof body.reason === 'string' ? body.reason : 'unknown',
          ...(typeof body.threadId === 'number' ? { threadId: body.threadId } : {}),
          ...(hitIds !== undefined && hitIds.length > 0 ? { hitBreakpointIds: hitIds } : {}),
        });
      } else if (event === 'output' && body && typeof body.output === 'string') {
        outputs.push({
          messageIndex,
          lineNumber,
          category: typeof body.category === 'string' ? body.category : 'console',
          output: body.output,
        });
      }
    } else if (msgType === 'response' && command !== undefined) {
      descriptor = `response:${command}`;
      if (observedCommands.has(command)) {
        shouldEmitObservation = true;
      }
      if (command === 'stackTrace' && body && Array.isArray(body.stackFrames)) {
        for (const frame of body.stackFrames) {
          if (!isPlainObject(frame) || typeof frame.name !== 'string') continue;
          const src = isPlainObject(frame.source) ? frame.source : undefined;
          const rawPath = src && typeof src.path === 'string' ? src.path : undefined;
          const normalizedPath =
            rawPath !== undefined
              ? (toRepoRelativePosixPath(rawPath, options.targetRoot) ?? rawPath)
              : undefined;
          stackFrames.push({
            messageIndex,
            lineNumber,
            ...(typeof frame.id === 'number' ? { id: frame.id } : {}),
            name: frame.name,
            ...(normalizedPath !== undefined ? { path: normalizedPath } : {}),
            ...(typeof frame.line === 'number' ? { line: frame.line } : {}),
            ...(typeof frame.column === 'number' ? { column: frame.column } : {}),
          });
        }
      } else if (command === 'variables' && body && Array.isArray(body.variables)) {
        for (const v of body.variables) {
          if (!isPlainObject(v) || typeof v.name !== 'string' || typeof v.value !== 'string') {
            continue;
          }
          variables.push({
            messageIndex,
            lineNumber,
            name: v.name,
            value: v.value,
            ...(typeof v.type === 'string' ? { type: v.type } : {}),
          });
        }
      } else if (command === 'evaluate' && body && typeof body.result === 'string') {
        const expr = requestSeq !== undefined ? requestExpressionBySeq.get(requestSeq) : undefined;
        evaluations.push({
          messageIndex,
          lineNumber,
          ...(expr !== undefined ? { expression: expr } : {}),
          result: body.result,
          ...(typeof body.type === 'string' ? { type: body.type } : {}),
        });
      }
    } else if (msgType === 'request' && command !== undefined) {
      descriptor = `request:${command}`;
    }

    if (shouldEmitObservation) {
      observations.push(
        createObservationRecord({
          commit: options.commit,
          from: options.runId,
          file: normalizedFile,
          lines: [lineNumber, lineNumber],
          limits: [
            DAP_TRANSCRIPT_LIMIT,
            `DAP 메시지 인덱스 #${messageIndex} (seq=${seq}, ${descriptor}, line=${lineNumber}).`,
            ...(options.extraLimits ?? []),
          ],
        }),
      );
    }

    messageIndex += 1;
  }

  return {
    messages,
    stops,
    stackFrames,
    variables,
    evaluations,
    outputs,
    observations,
    limits: dedupeLimits([DAP_TRANSCRIPT_LIMIT, ...(options.extraLimits ?? [])]),
  };
}
