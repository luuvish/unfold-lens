import {
  CorruptionError,
  EnvironmentError,
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  isValidBehaviorId,
  validateScopeSearch,
  type BuildRecord,
  type CodeRecord,
  type ImplementationSearch,
  type LinkConfidence,
  type ObservationRecord,
  type RunRecord,
  type SearchState,
  type VerificationRecord,
} from '@unfold-lens/core';
import type { DynamicFallbackStage, StaticFallbackStage } from '@unfold-lens/plugin-sdk';
import {
  createCodeRecord,
  createObservationRecord,
  createRunRecord,
  createVerdictRecord,
  dedupeLimits,
} from './records.js';

/** 정적 구현 근거 4단계 대체 사다리 (`UL-COL-001`). */
export const STATIC_FALLBACK_ORDER: readonly StaticFallbackStage[] = [
  'scip',
  'lsp',
  'text-search',
  'source-read',
] as const;

/** 동적 실행 근거 4단계 대체 사다리 (`UL-COL-002`, `UL-COL-003`). */
export const DYNAMIC_FALLBACK_ORDER: readonly DynamicFallbackStage[] = [
  'appmap',
  'dap',
  'runtime-trace',
  'process-boundary',
] as const;

/** 외부 호출자가 `'native-trace'` 별칭을 넘길 때도 `@unfold-lens/plugin-sdk` 표준 `'runtime-trace'`로 정규화한다. */
export type DynamicFallbackStageInput = DynamicFallbackStage | 'native-trace';

export const PROCESS_BOUNDARY_ONLY_LIMIT =
  '동적 대체(process-boundary): 프로세스 경계(stdout/stderr/exitCode)만 관찰했으며 내부 호출 경로나 중간 값은 계측·검증하지 않았다. 구현 연결은 inferred로만 두어야 한다.';

export function normalizeDynamicStage(stage: DynamicFallbackStageInput): DynamicFallbackStage {
  return stage === 'native-trace' ? 'runtime-trace' : stage;
}

export interface StageDegradation {
  readonly stage: StaticFallbackStage | DynamicFallbackStage;
  readonly reason: string;
}

export type StageAttemptResult<T> =
  | {
      readonly available: true;
      readonly value: T;
      readonly producerId?: string;
      readonly limits?: readonly string[];
    }
  | {
      readonly available: false;
      readonly reason: string;
    };

export type StaticStageHandlers<T> = Partial<
  Record<StaticFallbackStage, () => Promise<StageAttemptResult<T>> | StageAttemptResult<T>>
>;

export type DynamicStageHandlers<T> = Partial<
  Record<DynamicFallbackStageInput, () => Promise<StageAttemptResult<T>> | StageAttemptResult<T>>
>;

export interface StaticFallbackResult<T> {
  readonly stage: StaticFallbackStage;
  readonly value: T;
  readonly from?: string;
  readonly degraded: boolean;
  readonly degradations: readonly StageDegradation[];
  readonly limits: readonly string[];
}

export interface DynamicFallbackResult<T> {
  readonly stage: DynamicFallbackStage;
  readonly value: T;
  readonly from?: string;
  readonly degraded: boolean;
  readonly internalCallsVerified: boolean;
  readonly recommendedImplementationConfidence: LinkConfidence;
  readonly degradations: readonly StageDegradation[];
  readonly limits: readonly string[];
}

function isFatalNonFallbackError(error: unknown): boolean {
  return (
    error instanceof IntegrityError ||
    error instanceof SchemaError ||
    error instanceof CorruptionError
  );
}

function isDegradableToolError(error: unknown): boolean {
  return error instanceof ToolUnavailableError || error instanceof EnvironmentError;
}

export function buildStaticStageLimits(
  stage: StaticFallbackStage,
  degradations: readonly StageDegradation[],
): readonly string[] {
  const limits: string[] = [];
  for (const item of degradations) {
    limits.push(`정적 단계 '${item.stage}' 미사용으로 대체: ${item.reason}`);
  }
  switch (stage) {
    case 'scip':
      limits.push('정적 근거 출처(scip): SCIP 색인 기반이며 런타임 분기·값 흐름은 포함하지 않는다.');
      break;
    case 'lsp':
      limits.push('정적 대체(lsp): SCIP 색인 대신 LSP 질의로 수집했으며 런타임 실행은 검증하지 않았다.');
      break;
    case 'text-search':
      limits.push('정적 대체(text-search): SCIP·LSP 없이 구조화 텍스트 검색으로 찾은 위치이며 구문·타입 해석은 포함하지 않는다.');
      break;
    case 'source-read':
      limits.push('정적 대체(source-read): 색인·LSP 없이 소스를 직접 읽어 찾은 위치다(from 생략).');
      break;
  }
  return dedupeLimits(limits);
}

export function buildDynamicStageLimits(
  stage: DynamicFallbackStage,
  degradations: readonly StageDegradation[],
): readonly string[] {
  const limits: string[] = [];
  for (const item of degradations) {
    limits.push(`동적 단계 '${item.stage}' 미사용으로 대체: ${item.reason}`);
  }
  switch (stage) {
    case 'appmap':
      limits.push('동적 근거 출처(appmap): AppMap 호출·반환 사건 기록 기반이다.');
      break;
    case 'dap':
      limits.push('동적 대체(dap): 지정 위치 중단점·조회 시점의 값만 기록했으며 전체 호출 트리는 계측하지 않았다.');
      break;
    case 'runtime-trace':
      limits.push('동적 대체(runtime-trace): 런타임 내장 추적·커버리지 또는 시뮬레이터 파형 기반이며 AppMap/DAP 수준의 전체 호출·값 기록은 아닐 수 있다.');
      break;
    case 'process-boundary':
      limits.push(PROCESS_BOUNDARY_ONLY_LIMIT);
      break;
  }
  return dedupeLimits(limits);
}

/**
 * `code` 레코드에 정적 단계적 대체 출처(`from`, `limits`)를 적용해 새 불변 레코드를 만든다 (`UL-COL-001`).
 * - `source-read` 단계는 명세([03-data-and-schema.md] 3절)에 따라 `from`을 생략한다.
 */
export function applyStaticFallbackProvenance(
  record: CodeRecord,
  stage: StaticFallbackStage,
  options: {
    readonly from?: string;
    readonly degradations?: readonly StageDegradation[];
  } = {},
): CodeRecord {
  const stageLimits = buildStaticStageLimits(stage, options.degradations ?? []);
  const effectiveFrom =
    stage === 'source-read' ? undefined : (options.from ?? record.from);

  return createCodeRecord({
    commit: record.commit,
    path: record.at.path,
    lines: record.at.lines,
    symbol: record.at.symbol,
    roles: record.at.roles,
    url: record.at.url,
    from: effectiveFrom,
    limits: [...record.limits, ...stageLimits],
  });
}

export type DynamicAdapterRecord =
  | BuildRecord
  | RunRecord
  | ObservationRecord
  | VerificationRecord;

/**
 * 동적 수집 결과 레코드(`run`, `observation`, `verdict`)에 동적 대체 사다리 출처·강등 `limits`를
 * 영속 반영하고(`UL-COL-002`, `UL-COL-003`), 재계산된 `recordId()`로 `from`과 `evidenceIds`를 일관 재매핑한다.
 */
export function applyDynamicFallbackProvenance(
  records: readonly DynamicAdapterRecord[],
  stage: DynamicFallbackStage,
  options: {
    readonly degradations?: readonly StageDegradation[];
  } = {},
): readonly DynamicAdapterRecord[] {
  const stageLimits = buildDynamicStageLimits(stage, options.degradations ?? []);
  const idRemap = new Map<string, string>();
  const remappedByOldId = new Map<string, DynamicAdapterRecord>();

  // 1단계: build 레코드는 ID 유지
  for (const rec of records) {
    if (rec.kind === 'build') {
      idRemap.set(rec.id, rec.id);
      remappedByOldId.set(rec.id, rec);
    }
  }

  // 2단계: run 레코드에 동적 단계/강등 limits 병합 및 recordId 재계산
  for (const rec of records) {
    if (rec.kind !== 'run') continue;
    const updated = createRunRecord({
      commit: rec.commit,
      from: rec.from !== undefined ? (idRemap.get(rec.from) ?? rec.from) : undefined,
      tool: rec.at.tool,
      version: rec.at.version,
      command: rec.at.command,
      exitCode: rec.at.exitCode,
      startedAt: rec.at.startedAt,
      finishedAt: rec.at.finishedAt,
      timedOut: rec.at.timedOut,
      directory: rec.at.directory,
      environment: rec.at.environment,
      scenario: rec.at.scenario,
      env: rec.at.env,
      limits: [...rec.limits, ...stageLimits],
    });
    idRemap.set(rec.id, updated.id);
    remappedByOldId.set(rec.id, updated);
  }

  // 3단계: observation 레코드의 from 재매핑 및 동적 단계/강등 limits 병합
  for (const rec of records) {
    if (rec.kind !== 'observation') continue;
    const updated = createObservationRecord({
      commit: rec.commit,
      from: idRemap.get(rec.from) ?? rec.from,
      file: rec.at.file,
      lines: rec.at.lines,
      pointer: rec.at.pointer,
      eventId: rec.at.eventId,
      eventIds: rec.at.eventIds,
      signal: rec.at.signal,
      timeRange: rec.at.timeRange,
      timeUnit: rec.at.timeUnit,
      coveredPath: rec.at.coveredPath,
      coveredLines: rec.at.coveredLines,
      limits: [...rec.limits, ...stageLimits],
    });
    idRemap.set(rec.id, updated.id);
    remappedByOldId.set(rec.id, updated);
  }

  // 4단계: verdict 레코드의 from/evidenceIds/definitionId를 새 ID로 재매핑
  for (const rec of records) {
    if (rec.kind !== 'verdict') continue;
    const updated = createVerdictRecord({
      commit: rec.commit,
      from: rec.from !== undefined ? (idRemap.get(rec.from) ?? rec.from) : undefined,
      criterion: rec.criterion,
      condition: rec.condition,
      evidenceIds: rec.evidenceIds.map(id => idRemap.get(id) ?? id),
      definitionId:
        rec.definitionId !== undefined
          ? (idRemap.get(rec.definitionId) ?? rec.definitionId)
          : undefined,
      platform: rec.platform,
      outcome: rec.outcome,
      limits: rec.limits,
    });
    idRemap.set(rec.id, updated.id);
    remappedByOldId.set(rec.id, updated);
  }

  // 원래 순서를 유지해 반환한다.
  return records.map(rec => remappedByOldId.get(rec.id) ?? rec);
}

export interface RunStaticFallbackOptions<T> {
  readonly preferredStage?: StaticFallbackStage;
  readonly handlers: StaticStageHandlers<T>;
}

/**
 * 정적 4단계 대체 사다리(`scip` → `lsp` → `text-search` → `source-read`)를 실행한다 (`UL-ARCH-011`, `UL-COL-001`).
 * - `IntegrityError`/`SchemaError`/`CorruptionError`는 강등하지 않고 즉시 전파한다.
 * - `ToolUnavailableError`/`EnvironmentError` 및 `{ available: false }`는 다음 단계로 강등하고 `limits`에 기록한다.
 */
export async function runStaticFallbackLadder<T>(
  options: RunStaticFallbackOptions<T>,
): Promise<StaticFallbackResult<T>> {
  const startStage = options.preferredStage ?? 'scip';
  const startIndex = STATIC_FALLBACK_ORDER.indexOf(startStage);
  if (startIndex < 0) {
    throw new SchemaError(`Unknown static fallback stage: ${String(startStage)}`, {
      path: 'preferredStage',
    });
  }

  const degradations: StageDegradation[] = [];
  for (let i = 0; i < startIndex; i++) {
    degradations.push({
      stage: STATIC_FALLBACK_ORDER[i],
      reason: `선호 시작 단계('${startStage}') 지정으로 건너뜀`,
    });
  }

  for (let i = startIndex; i < STATIC_FALLBACK_ORDER.length; i++) {
    const stage = STATIC_FALLBACK_ORDER[i];
    const handler = options.handlers[stage];
    if (!handler) {
      degradations.push({ stage, reason: '해당 정적 어댑터 핸들러가 구성되지 않았다' });
      continue;
    }

    try {
      const outcome = await handler();
      if (outcome.available) {
        const limits = dedupeLimits([
          ...buildStaticStageLimits(stage, degradations),
          ...(outcome.limits ?? []),
        ]);
        return {
          stage,
          value: outcome.value,
          ...(stage !== 'source-read' && outcome.producerId !== undefined
            ? { from: outcome.producerId }
            : {}),
          degraded: stage !== 'scip',
          degradations,
          limits,
        };
      }
      degradations.push({ stage, reason: outcome.reason });
    } catch (error) {
      if (isFatalNonFallbackError(error)) {
        throw error;
      }
      if (isDegradableToolError(error)) {
        degradations.push({
          stage,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      throw error;
    }
  }

  throw new ToolUnavailableError(
    `All static fallback stages failed (${degradations.map(d => `${d.stage}: ${d.reason}`).join('; ')})`,
    { details: { degradations } },
  );
}

export interface RunDynamicFallbackOptions<T> {
  readonly preferredStage?: DynamicFallbackStageInput;
  readonly handlers: DynamicStageHandlers<T>;
}

/**
 * 동적 4단계 대체 사다리(`appmap` → `dap` → `runtime-trace`(`native-trace`) → `process-boundary`)를 실행한다
 * (`UL-ARCH-011`, `UL-COL-002`, `UL-COL-003`).
 * - `process-boundary` 단계에서는 내부 호출 검증을 절대 주장하지 않고 `internalCallsVerified: false`,
 *   `recommendedImplementationConfidence: 'inferred'`와 명시적 한계 문장을 기록한다.
 */
export async function runDynamicFallbackLadder<T>(
  options: RunDynamicFallbackOptions<T>,
): Promise<DynamicFallbackResult<T>> {
  const startStage = normalizeDynamicStage(options.preferredStage ?? 'appmap');
  const startIndex = DYNAMIC_FALLBACK_ORDER.indexOf(startStage);
  if (startIndex < 0) {
    throw new SchemaError(`Unknown dynamic fallback stage: ${String(options.preferredStage)}`, {
      path: 'preferredStage',
    });
  }

  const degradations: StageDegradation[] = [];
  for (let i = 0; i < startIndex; i++) {
    degradations.push({
      stage: DYNAMIC_FALLBACK_ORDER[i],
      reason: `선호 시작 단계('${startStage}') 지정으로 건너뜀`,
    });
  }

  for (let i = startIndex; i < DYNAMIC_FALLBACK_ORDER.length; i++) {
    const stage = DYNAMIC_FALLBACK_ORDER[i];
    const handler =
      stage === 'runtime-trace'
        ? (options.handlers['runtime-trace'] ?? options.handlers['native-trace'])
        : options.handlers[stage];

    if (!handler) {
      degradations.push({ stage, reason: '해당 동적 어댑터 핸들러가 구성되지 않았다' });
      continue;
    }

    try {
      const outcome = await handler();
      if (outcome.available) {
        const limits = dedupeLimits([
          ...buildDynamicStageLimits(stage, degradations),
          ...(outcome.limits ?? []),
        ]);
        const internalCallsVerified = stage === 'appmap' || stage === 'dap' || stage === 'runtime-trace';
        return {
          stage,
          value: outcome.value,
          ...(outcome.producerId !== undefined ? { from: outcome.producerId } : {}),
          degraded: stage !== 'appmap',
          internalCallsVerified,
          recommendedImplementationConfidence:
            stage === 'process-boundary' ? 'inferred' : 'confirmed',
          degradations,
          limits,
        };
      }
      degradations.push({ stage, reason: outcome.reason });
    } catch (error) {
      if (isFatalNonFallbackError(error)) {
        throw error;
      }
      if (isDegradableToolError(error)) {
        degradations.push({
          stage,
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      throw error;
    }
  }

  throw new ToolUnavailableError(
    `All dynamic fallback stages failed (${degradations.map(d => `${d.stage}: ${d.reason}`).join('; ')})`,
    { details: { degradations } },
  );
}

// ---------------------------------------------------------------------------
// 구현 탐색 범위(`implementationSearches`) 빌더·추적기 (`UL-COL-006`)
// ---------------------------------------------------------------------------

interface MutableSearchEntry {
  readonly planned: string[];
  readonly plannedSet: Set<string>;
  readonly inspected: string[];
  readonly inspectedSet: Set<string>;
  failed: boolean;
  explicitPartial: boolean;
  readonly failureReasons: string[];
}

export interface CreateImplementationSearchInput {
  readonly behaviorId: string;
  readonly planned: readonly string[];
  readonly inspected: readonly string[];
  readonly state?: SearchState;
}

/**
 * 단일 동작의 `ImplementationSearch` 레코드를 검증·생성한다 (`UL-COL-006`).
 * `planned` 전체를 `inspected`하지 않은 채 `state: 'complete'`를 지정하면 `SchemaError`를 던져
 * 거짓 `not-found-in-scope` 판정을 차단한다.
 */
export function createImplementationSearch(
  input: CreateImplementationSearchInput,
): ImplementationSearch {
  if (!isValidBehaviorId(input.behaviorId)) {
    throw new SchemaError(`Invalid behaviorId slug: ${input.behaviorId}`, {
      path: 'implementationSearch.behaviorId',
    });
  }
  const planned = dedupeLimits(input.planned);
  const inspected = dedupeLimits(input.inspected);
  const inspectedSet = new Set(inspected);
  const allPlannedInspected =
    planned.length > 0 && planned.every(scope => inspectedSet.has(scope));

  let state: SearchState;
  if (input.state !== undefined) {
    if (input.state === 'complete' && !allPlannedInspected) {
      throw new SchemaError(
        `ImplementationSearch for '${input.behaviorId}' cannot be 'complete' until all planned scopes are inspected`,
        {
          path: 'implementationSearch.state',
          details: {
            behaviorId: input.behaviorId,
            uninspected: planned.filter(scope => !inspectedSet.has(scope)),
          },
        },
      );
    }
    state = input.state;
  } else {
    state = allPlannedInspected ? 'complete' : 'partial';
  }

  return validateScopeSearch(
    {
      behaviorId: input.behaviorId,
      planned,
      inspected,
      state,
    },
    'implementationSearch',
  );
}

/**
 * 코드·색인 구현 탐색 과정에서 동작별 `planned` / `inspected` / `state`를 누적 추적한다 (`UL-COL-006`).
 */
export class ImplementationSearchTracker {
  private readonly entries = new Map<string, MutableSearchEntry>();

  private ensureEntry(behaviorId: string): MutableSearchEntry {
    if (!isValidBehaviorId(behaviorId)) {
      throw new SchemaError(`Invalid behaviorId slug: ${behaviorId}`, {
        path: 'behaviorId',
      });
    }
    let entry = this.entries.get(behaviorId);
    if (!entry) {
      entry = {
        planned: [],
        plannedSet: new Set(),
        inspected: [],
        inspectedSet: new Set(),
        failed: false,
        explicitPartial: false,
        failureReasons: [],
      };
      this.entries.set(behaviorId, entry);
    }
    return entry;
  }

  /** 예정된 코드·색인 탐색 범위를 등록한다. */
  plan(behaviorId: string, scopes: readonly string[]): this {
    const entry = this.ensureEntry(behaviorId);
    for (const raw of scopes) {
      const scope = raw.trim();
      if (scope.length === 0 || entry.plannedSet.has(scope)) continue;
      entry.plannedSet.add(scope);
      entry.planned.push(scope);
    }
    return this;
  }

  /** 실제로 검사를 마친 범위를 기록한다. */
  markInspected(behaviorId: string, scopes: readonly string[]): this {
    const entry = this.ensureEntry(behaviorId);
    for (const raw of scopes) {
      const scope = raw.trim();
      if (scope.length === 0 || entry.inspectedSet.has(scope)) continue;
      entry.inspectedSet.add(scope);
      entry.inspected.push(scope);
    }
    return this;
  }

  /** 탐색이 중단되어 부분 완료 상태임을 명시한다. */
  markPartial(behaviorId: string): this {
    const entry = this.ensureEntry(behaviorId);
    entry.explicitPartial = true;
    return this;
  }

  /** 도구 오류 등으로 탐색이 실패했음을 기록한다. */
  markFailed(behaviorId: string, reason?: string): this {
    const entry = this.ensureEntry(behaviorId);
    entry.failed = true;
    if (reason !== undefined && reason.trim().length > 0) {
      entry.failureReasons.push(reason.trim());
    }
    return this;
  }

  /** 해당 동작의 탐색 실패 사유 목록을 반환한다. */
  getFailureReasons(behaviorId: string): readonly string[] {
    return [...(this.entries.get(behaviorId)?.failureReasons ?? [])];
  }

  /** 단일 동작의 현재 `ImplementationSearch` 스냅샷을 계산한다. */
  snapshot(behaviorId: string): ImplementationSearch | null {
    const entry = this.entries.get(behaviorId);
    if (!entry) return null;

    const allPlannedInspected =
      entry.planned.length > 0 &&
      entry.planned.every(scope => entry.inspectedSet.has(scope));

    const state: SearchState = entry.failed
      ? 'failed'
      : !entry.explicitPartial && allPlannedInspected
        ? 'complete'
        : 'partial';

    return validateScopeSearch(
      {
        behaviorId,
        planned: [...entry.planned],
        inspected: [...entry.inspected],
        state,
      },
      `implementationSearches[${behaviorId}]`,
    );
  }

  /** 코어 진리표 기준 `implementation: 'not-found-in-scope'` 자격 충족 여부를 확인한다. */
  isNotFoundInScopeEligible(behaviorId: string): boolean {
    const item = this.snapshot(behaviorId);
    if (!item || item.state !== 'complete' || item.planned.length === 0) {
      return false;
    }
    const inspectedSet = new Set(item.inspected);
    return item.planned.every(scope => inspectedSet.has(scope));
  }

  /** 모든 추적 대상의 `ImplementationSearch` 목록을 반환한다. */
  toArray(): readonly ImplementationSearch[] {
    const results: ImplementationSearch[] = [];
    for (const behaviorId of this.entries.keys()) {
      const snap = this.snapshot(behaviorId);
      if (snap !== null) results.push(snap);
    }
    return results;
  }
}
