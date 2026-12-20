import * as path from 'node:path';
import {
  EnvironmentError,
  IntegrityError,
  SCHEMA_VERSIONS,
  SchemaError,
  ToolUnavailableError,
  defaultLinkId,
  normalizePosixRelativePath,
  recordId,
  reviewBehaviors,
  validateBehavior,
  validateLink,
  validateRecord,
  validateScopeSearch,
  type AnyRecord,
  type Behavior,
  type BehaviorOriginKind,
  type BehaviorReview,
  type DocRecord,
  type EnvConfigFile,
  type EnvProfile,
  type ExplanationFile,
  type ExplanationViolation,
  type ImplementationSearch,
  type ImportManifest,
  type Link,
  type LinkConfidence,
  type LinkKind,
  type ObservationRecord,
  type RecordKind,
  type ReviewIssue,
  type ReviewOutput,
  type RunRecord,
  type ScenarioFile,
  type ScopeSearch,
  type SearchState,
  type SpecificationSearch,
  type VerdictCriterion,
  type VerdictOutcome,
  type VerificationRecord,
} from '@unfold-lens/core';
import type {
  ChannelRequest,
  DynamicAdapter,
  ExecutionRequest,
  ProofAdapter,
  ResolvedToolchain,
  Runner,
  RunnerAvailability,
  RunnerKind,
  StaticAdapter,
} from '@unfold-lens/plugin-sdk';
import {
  countTextLines,
  getDefaultToolsCacheDir,
  getHostPlatform,
  openLensStore,
  readExternalJsonFile,
  type AnnotateAction,
  type AnnotateWriteMode,
  type AnnotationBatch,
  type ApplyAnnotationsResult,
  type ArtifactSlice,
  type ImportBundleResult,
  type LensStore,
  type LinkDraft,
  type SecretWarning,
  type WindowsLongPathsDiagnostic,
} from '@unfold-lens/store';
import {
  AmbientToolchainProvider,
  MiseToolchainProvider,
  UvToolchainProvider,
  computeLockfileHashes,
  createAnalysisToolCache,
  detectEnvironment,
  isDirectory,
  isPathWritableWithoutCreating,
  probeToolVersion,
  type EnvironmentDetectionResult,
  type InstalledToolSummary,
} from '@unfold-lens/toolchains';
import {
  ImportRunner,
  executeWithIntegrity,
  type LoadedPluginInfo,
} from '@unfold-lens/runners';
import {
  createObservationRecord,
  createStoreAdapterContext,
  createVerdictRecord,
  dedupeLimits,
  detectLanguages,
  type DetectedLanguage,
} from '@unfold-lens/adapters';
import {
  scaffoldExplanation,
  validateCommitExplanation,
  type ExplanationWarning,
} from '@unfold-lens/explainer';
import {
  diffCommits,
  diffPlatforms,
  type CommitDiffResult,
  type DiffResult,
  type PlatformDiffResult,
} from '@unfold-lens/incremental';
import {
  buildCombinedRecordMap,
  collectSpecDocRecords,
  createAppRuntime,
  resolveProfileSelection,
  validateBehaviorWithRefs,
  validateLinkWithRefs,
  validateSearchWithRefs,
  validateVerdictWithRefs,
} from './orchestrator.js';

// ---------------------------------------------------------------------------
// 1. `runInit`
// ---------------------------------------------------------------------------

export interface InitOptions {
  readonly targetRoot: string;
  readonly forceConfig?: boolean;
}

export interface InitResult {
  readonly targetRoot: string;
  readonly lensRoot: string;
  readonly gitignorePath: string;
  readonly directories: readonly string[];
  readonly commit: string | null;
  readonly envConfigPath: string;
  readonly envConfigWritten: boolean;
  readonly detectedLanguages: readonly DetectedLanguage[];
  readonly entryPoints: readonly string[];
  readonly declarationFiles: readonly string[];
}

/**
 * `.unfold-lens/` 및 `.gitignore`(`*`)를 초기화하고 프로젝트 진입점과 언어를 감지한다 (`UL-DATA-001`, `UL-CLI-001`).
 */
export async function runInit(opts: InitOptions): Promise<InitResult> {
  const targetRoot = path.resolve(opts.targetRoot);
  const store = openLensStore(targetRoot);
  await store.assertGitRepo();

  const lock = await store.acquireWriteLock();
  try {
    const initialized = await store.init();

    let commit: string | null = null;
    try {
      commit = await store.resolveCommit('HEAD');
    } catch (err) {
      if (!(err instanceof IntegrityError)) throw err;
    }

    const envDetection = await detectEnvironment(targetRoot);
    const detectedLanguages =
      commit !== null ? await detectLanguages(store, commit) : [];

    const existingConfig = await store.loadEnvConfig().catch(() => null);
    let envConfigWritten = false;
    let envConfigPath = path.join(initialized.lensRoot, 'config', 'env.json');

    if (existingConfig === null || opts.forceConfig === true) {
      const hostPlatform = getHostPlatform();
      const defaultConfig: EnvConfigFile = {
        schemaVersion: SCHEMA_VERSIONS.ENV_CONFIG,
        defaultProfile: hostPlatform,
        profiles: {
          [hostPlatform]: {
            runner: 'local',
            platform: hostPlatform,
            toolchainProvider: 'auto',
          },
        },
      };
      envConfigPath = await store.saveEnvConfig(defaultConfig);
      envConfigWritten = true;
    }

    const entryPointSet = new Set<string>();
    for (const lang of detectedLanguages) {
      for (const ep of lang.entryPoints) entryPointSet.add(ep);
    }
    for (const df of envDetection.versionFiles) entryPointSet.add(df);
    for (const iso of envDetection.declarativeFiles) entryPointSet.add(iso);

    return {
      targetRoot: initialized.targetRoot,
      lensRoot: initialized.lensRoot,
      gitignorePath: initialized.gitignorePath,
      directories: initialized.directories,
      commit,
      envConfigPath,
      envConfigWritten,
      detectedLanguages,
      entryPoints: Array.from(entryPointSet).sort(),
      declarationFiles: [...envDetection.versionFiles, ...envDetection.declarativeFiles],
    };
  } finally {
    await lock.release();
  }
}

// ---------------------------------------------------------------------------
// 2. `runDoctor`
// ---------------------------------------------------------------------------

export type DoctorStatus = 'ok' | 'warn' | 'unavailable';

export interface DoctorCheckItem {
  readonly id: string;
  readonly name: string;
  readonly status: DoctorStatus;
  readonly detail: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface DoctorToolchainProviderStatus {
  readonly name: string;
  readonly status: DoctorStatus;
  readonly available: boolean;
  readonly version: string | null;
  readonly detected: boolean;
  readonly declarationFiles: readonly string[];
  readonly notes: readonly string[];
}

export interface DoctorResult {
  readonly targetRoot: string;
  readonly overallStatus: DoctorStatus;
  readonly checks: readonly DoctorCheckItem[];
  readonly git: {
    readonly isGitRepo: boolean;
    readonly commit: string | null;
    readonly clean: boolean | null;
    readonly changedPaths: readonly string[];
    readonly status: DoctorStatus;
    readonly detail: string;
  };
  readonly languages: readonly DetectedLanguage[];
  readonly environment: EnvironmentDetectionResult;
  readonly runners: readonly RunnerAvailability[];
  readonly toolchains: readonly DoctorToolchainProviderStatus[];
  readonly toolsCache: {
    readonly dir: string;
    readonly exists: boolean;
    readonly writable: boolean;
    readonly cachedToolsCount: number;
    readonly cachedTools: readonly InstalledToolSummary[];
  };
  readonly windowsLongPaths: WindowsLongPathsDiagnostic;
  readonly plugins: readonly LoadedPluginInfo[];
}

export interface DoctorOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly profile?: string;
  readonly globalPluginDir?: string;
  readonly discoverGlobalPlugins?: boolean;
  readonly runnerOverrides?: Readonly<Partial<Record<RunnerKind, Runner>>>;
}

/**
 * git 상태, 감지된 언어·도구체인 선언 파일, Runner·ToolchainProvider 가용성,
 * 전역 분석 도구 캐시, Windows `LongPathsEnabled`를 진단한다 (`UL-FEAT-010`, `UL-CLI-007`).
 */
export async function runDoctor(opts: DoctorOptions): Promise<DoctorResult> {
  const targetRoot = path.resolve(opts.targetRoot);
  const store = openLensStore(targetRoot);
  const checks: DoctorCheckItem[] = [];

  // 1. Git 저장소 및 작업 트리 상태 점검
  let isGitRepo = false;
  let commit: string | null = null;
  let clean: boolean | null = null;
  let changedPaths: readonly string[] = [];
  let gitStatus: DoctorStatus = 'ok';
  let gitDetail = '';

  try {
    await store.assertGitRepo();
    isGitRepo = true;
    commit = await store.resolveCommit(opts.commit ?? 'HEAD');
    const cleanliness = await store.checkCleanliness();
    clean = cleanliness.clean;
    changedPaths = cleanliness.changedPaths;
    if (clean) {
      gitStatus = 'ok';
      gitDetail = `Clean git repository at ${commit.slice(0, 12)}.`;
    } else {
      gitStatus = 'warn';
      gitDetail = `Git repository at ${commit.slice(0, 12)} has ${changedPaths.length} uncommitted/untracked path(s) (read-only commands remain available; collect requires a clean working tree).`;
    }
  } catch (err) {
    gitStatus = 'unavailable';
    gitDetail = err instanceof Error ? err.message : String(err);
  }

  checks.push({
    id: 'git',
    name: 'Git Repository & Cleanliness',
    status: gitStatus,
    detail: gitDetail,
    data: { isGitRepo, commit, clean, changedPaths },
  });

  // 2. 환경·설정·플러그인 로드 및 언어 감지
  let loadedPlugins: readonly LoadedPluginInfo[] = [];
  let runnerList: readonly Runner[] = [];
  let envConfig: EnvConfigFile | null = null;

  try {
    const runtime = await createAppRuntime({
      targetRoot,
      ...(opts.globalPluginDir !== undefined ? { globalPluginDir: opts.globalPluginDir } : {}),
      discoverGlobalPlugins: opts.discoverGlobalPlugins ?? false,
      ...(opts.runnerOverrides !== undefined ? { runnerOverrides: opts.runnerOverrides } : {}),
    });
    loadedPlugins = runtime.loadedPlugins;
    runnerList = runtime.listRunners();
    envConfig = runtime.envConfig;
  } catch (err) {
    checks.push({
      id: 'plugins',
      name: 'Trusted Plugins',
      status: 'warn',
      detail: err instanceof Error ? err.message : String(err),
    });
  }

  if (opts.profile !== undefined) {
    // 존재하지 않는 프로필이면 doctor에서도 경고가 아니라 명시적 오류로 알릴지 점검 항목으로 보고할지:
    // envConfig 검증은 detectEnvironment 내부에서 EnvironmentError를 던질 수 있으므로 안전하게 검사한다.
    const availableProfiles = Object.keys(envConfig?.profiles ?? {});
    if (!envConfig || !Object.hasOwn(envConfig.profiles, opts.profile)) {
      checks.push({
        id: 'profile',
        name: `Profile (${opts.profile})`,
        status: 'unavailable',
        detail: `Requested profile '${opts.profile}' not found in .unfold-lens/config/env.json (available: ${availableProfiles.join(', ') || 'none'}).`,
      });
    }
  }

  const validProfileName =
    opts.profile !== undefined && envConfig && Object.hasOwn(envConfig.profiles, opts.profile)
      ? opts.profile
      : undefined;

  const environment = await detectEnvironment(targetRoot, {
    envConfig,
    ...(validProfileName !== undefined ? { profileName: validProfileName } : {}),
  });

  const languages =
    isGitRepo && commit !== null ? await detectLanguages(store, commit) : [];

  checks.push({
    id: 'languages',
    name: 'Detected Languages & Declarations',
    status: languages.length > 0 || environment.versionFiles.length > 0 ? 'ok' : 'warn',
    detail:
      languages.length > 0
        ? `Detected languages: ${languages.map(l => l.language).join(', ')} (stage: ${environment.selectedStage}, provider: ${environment.selectedProvider}).`
        : `No priority language detected (version files: ${environment.versionFiles.join(', ') || 'none'}).`,
    data: {
      languages: languages.map(l => l.language),
      versionFiles: environment.versionFiles,
      declarativeFiles: environment.declarativeFiles,
      selectedStage: environment.selectedStage,
      selectedProvider: environment.selectedProvider,
    },
  });

  // 3. Runner 가용성 프로브 (`local`, `container`, `import`, `remote`)
  const runners: RunnerAvailability[] = await Promise.all(
    runnerList.map(r => r.probe()),
  );
  for (const avail of runners) {
    const status: DoctorStatus = avail.available
      ? 'ok'
      : avail.kind === 'local' || avail.kind === 'import'
        ? 'unavailable'
        : 'warn';
    checks.push({
      id: `runner:${avail.kind}`,
      name: `Runner (${avail.kind})`,
      status,
      detail: avail.available
        ? `Available (${avail.platform ?? getHostPlatform()})`
        : (avail.reason ?? `${avail.kind} runner is unavailable.`),
      data: avail.details,
    });
  }

  // 4. ToolchainProvider 가용성 점검 (`ambient`, `uv`, `mise`)
  const ambientProvider = new AmbientToolchainProvider();
  const uvProvider = new UvToolchainProvider();
  const miseProvider = new MiseToolchainProvider();

  const [ambientDet, uvDet, miseDet, uvVersion, miseVersion, nodeVersion] =
    await Promise.all([
      ambientProvider.detect(targetRoot),
      uvProvider.detect(targetRoot),
      miseProvider.detect(targetRoot),
      probeToolVersion('uv', ['--version'], { cwd: targetRoot }),
      probeToolVersion('mise', ['--version'], { cwd: targetRoot }),
      probeToolVersion('node', ['--version'], { cwd: targetRoot }),
    ]);

  const toolchains: DoctorToolchainProviderStatus[] = [
    {
      name: 'ambient',
      status: 'ok',
      available: true,
      version: nodeVersion ?? process.version,
      detected: ambientDet !== null,
      declarationFiles: ambientDet?.declarationFiles ?? [],
      notes: ambientDet?.notes ?? [],
    },
    {
      name: 'uv',
      status: uvVersion !== null ? 'ok' : uvDet !== null ? 'warn' : 'unavailable',
      available: uvVersion !== null,
      version: uvVersion,
      detected: uvDet !== null,
      declarationFiles: uvDet?.declarationFiles ?? [],
      notes: uvDet?.notes ?? [],
    },
    {
      name: 'mise',
      status: miseVersion !== null ? 'ok' : miseDet !== null ? 'warn' : 'unavailable',
      available: miseVersion !== null,
      version: miseVersion,
      detected: miseDet !== null,
      declarationFiles: miseDet?.declarationFiles ?? [],
      notes: miseDet?.notes ?? [],
    },
  ];

  for (const tc of toolchains) {
    checks.push({
      id: `toolchain:${tc.name}`,
      name: `ToolchainProvider (${tc.name})`,
      status: tc.status,
      detail: tc.available
        ? `Available (${tc.version ?? 'detected'})${tc.declarationFiles.length > 0 ? `; declarations: ${tc.declarationFiles.join(', ')}` : ''}`
        : `Executable '${tc.name}' not found on PATH${tc.detected ? ' (project declarations detected; will degrade to ambient unless explicitly required)' : ''}.`,
      data: {
        available: tc.available,
        version: tc.version,
        detected: tc.detected,
        declarationFiles: tc.declarationFiles,
      },
    });
  }

  // 5. 전역 분석 도구 캐시 디렉터리
  const toolCache = createAnalysisToolCache();
  const cacheDir = toolCache.rootDir || getDefaultToolsCacheDir();
  const [cacheExists, cacheWritable, cachedTools] = await Promise.all([
    isDirectory(cacheDir),
    isPathWritableWithoutCreating(cacheDir),
    toolCache.listCachedTools().catch(() => [] as readonly InstalledToolSummary[]),
  ]);
  checks.push({
    id: 'tools-cache',
    name: 'Global Analysis Tools Cache',
    status: cacheWritable ? 'ok' : 'warn',
    detail: `${cacheDir} (exists: ${cacheExists}, writable: ${cacheWritable}, cached tools: ${cachedTools.length})`,
    data: { dir: cacheDir, exists: cacheExists, writable: cacheWritable, count: cachedTools.length },
  });

  // 6. Windows LongPathsEnabled 진단
  const windowsLongPaths = await store.checkWindowsLongPaths();
  checks.push({
    id: 'windows-long-paths',
    name: 'Windows LongPathsEnabled',
    status: windowsLongPaths.status === 'not-applicable' ? 'ok' : windowsLongPaths.status,
    detail: windowsLongPaths.detail,
    data: {
      platform: windowsLongPaths.platform,
      applicable: windowsLongPaths.applicable,
      enabled: windowsLongPaths.enabled,
    },
  });

  const overallStatus: DoctorStatus = checks.some(c => c.id === 'git' && c.status === 'unavailable')
    ? 'unavailable'
    : checks.some(c => c.status === 'warn' || c.status === 'unavailable')
      ? 'warn'
      : 'ok';

  return {
    targetRoot,
    overallStatus,
    checks,
    git: {
      isGitRepo,
      commit,
      clean,
      changedPaths,
      status: gitStatus,
      detail: gitDetail,
    },
    languages,
    environment,
    runners,
    toolchains,
    toolsCache: {
      dir: cacheDir,
      exists: cacheExists,
      writable: cacheWritable,
      cachedToolsCount: cachedTools.length,
      cachedTools,
    },
    windowsLongPaths,
    plugins: loadedPlugins,
  };
}

// ---------------------------------------------------------------------------
// 3. `runCollect`
// ---------------------------------------------------------------------------

export type CollectLevel = 'L1' | 'L3' | 'L4';

export interface CollectOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly level?: CollectLevel;
  readonly scenario?: string;
  /** 즉석 L3/L4 실행 명령 (`collect --level L4 -- cargo test ...`). */
  readonly command?: readonly string[];
  /** 즉석 명령 실행 시 `.unfold-lens/scenarios/<id>/scenario.json`으로 함께 저장할지 여부. */
  readonly saveScenario?: boolean;
  /** 정적 수집 범위를 한정할 POSIX 상대 경로 접두사 목록(`--path`). */
  readonly paths?: readonly string[];
  readonly profile?: string;
  readonly adapter?: string;
  readonly timeoutMs?: number;
  readonly behaviorIds?: readonly string[];
  readonly plugins?: readonly string[];
  readonly globalPluginDir?: string;
  readonly discoverGlobalPlugins?: boolean;
  readonly allowedExceptionPaths?: readonly string[];
  readonly runnerOverrides?: Readonly<Partial<Record<RunnerKind, Runner>>>;
}

export interface CollectResult {
  readonly commit: string;
  readonly level: CollectLevel;
  readonly platform: string;
  readonly runner: RunnerKind;
  readonly toolchain: {
    readonly provider: string;
    readonly toolchains: Readonly<Record<string, string>>;
    readonly lockfileHashes: Readonly<Record<string, string>>;
  };
  readonly adaptersUsed: readonly string[];
  readonly recordIds: readonly string[];
  readonly recordsByKind: Readonly<Record<string, number>>;
  readonly suggestedBehaviorsCount: number;
  readonly implementationSearchesCount: number;
  readonly scenariosExecuted: readonly string[];
  readonly targetRuntimeFailures: number;
  readonly limits: readonly string[];
  readonly warnings: readonly string[];
}

function assertCollectLevel(level: string): CollectLevel {
  if (level === 'L1' || level === 'L3' || level === 'L4') {
    return level;
  }
  if (level === 'L2') {
    throw new SchemaError(
      "Level 'L2' is handled by 'unfold-lens import <bundle-path>' rather than 'collect'",
      { path: 'level' },
    );
  }
  throw new SchemaError(`Unsupported collect level '${level}' (expected L1, L3, or L4)`, {
    path: 'level',
  });
}

function countRecordsByKind(records: readonly AnyRecord[]): Readonly<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const rec of records) {
    counts[rec.kind] = (counts[rec.kind] ?? 0) + 1;
  }
  return counts;
}

async function ensureScenarioObservationAndVerdict(
  store: LensStore,
  commit: string,
  scenario: ScenarioFile,
  runRecord: RunRecord,
  existingRecords: readonly AnyRecord[],
  platform: string,
): Promise<readonly AnyRecord[]> {
  const extra: AnyRecord[] = [];
  const hasObservation = existingRecords.some(
    rec => rec.kind === 'observation' && rec.from === runRecord.id,
  );
  const hasVerdict = existingRecords.some(rec => rec.kind === 'verdict');

  let primaryEvidenceId: string = runRecord.id;

  if (!hasObservation) {
    // 프로세스 경계 stdout 슬라이스(존재 시)를 관찰 레코드로 기록한다.
    let stdoutSlice: ArtifactSlice | null = null;
    try {
      stdoutSlice = await store.readArtifactSlice(commit, runRecord.id);
    } catch {
      stdoutSlice = null;
    }

    if (
      stdoutSlice &&
      stdoutSlice.encoding === 'utf8' &&
      stdoutSlice.locator === 'run-stdout' &&
      stdoutSlice.text.length > 0
    ) {
      const lineCount = countTextLines(stdoutSlice.text);
      if (lineCount >= 1) {
        const obs: ObservationRecord = createObservationRecord({
          commit,
          from: runRecord.id,
          file: 'process/stdout',
          lines: [1, lineCount],
          limits: [
            '동적 대체(process-boundary): 프로세스 경계(stdout/stderr/exitCode)만 관찰했으며 내부 호출 경로나 중간 값은 계측·검증하지 않았다.',
          ],
        });
        extra.push(obs);
        primaryEvidenceId = obs.id;
      }
    }
  } else {
    const firstObs = existingRecords.find(
      rec => rec.kind === 'observation' && rec.from === runRecord.id,
    );
    if (firstObs) {
      primaryEvidenceId = firstObs.id;
    }
  }

  if (!hasVerdict) {
    const exitCode = runRecord.at.exitCode;
    const outcome: VerdictOutcome =
      runRecord.at.timedOut === true ? 'fail' : exitCode === 0 ? 'pass' : 'fail';
    const verdict = createVerdictRecord({
      commit,
      from: runRecord.id,
      criterion: { kind: 'test', label: scenario.label },
      condition: `scenario=${scenario.id}, exitCode=${String(exitCode)}`,
      evidenceIds: [primaryEvidenceId],
      platform,
      outcome,
      limits: [
        '시나리오 프로세스 종료 코드 기반 test 판정이며 명세 부합(specification conformance)과는 별개다.',
      ],
    });
    extra.push(verdict);
  }

  return extra;
}

/**
 * 다언어 정적 어댑터들이 산출한 `ImplementationSearch`를 `behaviorId`별로 병합한다 (`UL-COL-006`).
 * - `planned`·`inspected`는 중복 제거 합집합으로 병합한다.
 * - 상태 우선순위는 `failed > partial > complete`이며, 모든 `planned`가 `inspected`에 포함될 때만 `complete`를 허용한다.
 */
export function mergeImplementationSearches(
  searches: readonly ImplementationSearch[],
): readonly ImplementationSearch[] {
  const grouped = new Map<string, ImplementationSearch[]>();
  for (const item of searches) {
    const bucket = grouped.get(item.behaviorId);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(item.behaviorId, [item]);
    }
  }

  const merged: ImplementationSearch[] = [];
  for (const [behaviorId, items] of grouped.entries()) {
    const planned: string[] = [];
    const plannedSet = new Set<string>();
    const inspected: string[] = [];
    const inspectedSet = new Set<string>();
    let hasFailed = false;
    let hasPartial = false;

    for (const item of items) {
      if (item.state === 'failed') hasFailed = true;
      else if (item.state === 'partial') hasPartial = true;

      for (const scope of item.planned) {
        if (!plannedSet.has(scope)) {
          plannedSet.add(scope);
          planned.push(scope);
        }
      }
      for (const scope of item.inspected) {
        if (!inspectedSet.has(scope)) {
          inspectedSet.add(scope);
          inspected.push(scope);
        }
      }
    }

    const allPlannedInspected =
      planned.length > 0 && planned.every(scope => inspectedSet.has(scope));
    const state: SearchState = hasFailed
      ? 'failed'
      : hasPartial
        ? 'partial'
        : allPlannedInspected
          ? 'complete'
          : 'partial';

    merged.push({
      behaviorId,
      planned,
      inspected,
      state,
    });
  }

  return merged;
}

/**
 * `DynamicAdapter`/`ProofAdapter`가 호출하는 `Runner`에 `EnvProfile` 및 `EnvConfigFile` 기본값
 * (`profile`, `containerImage`, `allowedEnvKeys`, `timeoutMs`, `env`, `platform`)을 투명하게 주입한다.
 */
function wrapRunnerWithProfile(
  runner: Runner,
  activeProfile: EnvProfile | undefined,
  configAllowedEnvKeys: readonly string[] | undefined,
  overrideTimeoutMs: number | undefined,
): Runner {
  const isLocalRunner = runner.kind === 'local';
  const wrapped: Runner = {
    kind: runner.kind,
    ...(runner.name !== undefined ? { name: runner.name } : {}),
    probe: () => runner.probe(),
    execute: (req: ExecutionRequest) => {
      const mergedAllowedEnvKeys = Array.from(
        new Set<string>([
          ...(configAllowedEnvKeys ?? []),
          ...(req.allowedEnvKeys ?? []),
        ]),
      );
      const mergedEnv: Record<string, string> = {
        ...(activeProfile?.env ?? {}),
        ...(isLocalRunner ? (req.toolchain?.env ?? {}) : {}),
        ...(req.env ?? {}),
      };
      const effectiveTimeoutMs =
        overrideTimeoutMs ?? req.timeoutMs ?? activeProfile?.timeoutMs;
      const effectiveContainerImage = req.containerImage ?? activeProfile?.image;
      const effectiveProfile = req.profile ?? activeProfile;
      const effectivePlatform = req.platform ?? activeProfile?.platform;
      const sanitizedToolchain: ResolvedToolchain | undefined =
        req.toolchain === undefined
          ? undefined
          : isLocalRunner
            ? req.toolchain
            : {
                provider: req.toolchain.provider,
                env: {},
                toolchains: {},
                lockfileHashes: req.toolchain.lockfileHashes,
                ...(req.toolchain.limits !== undefined ? { limits: req.toolchain.limits } : {}),
              };

      const enriched: ExecutionRequest = {
        ...req,
        ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
        ...(mergedAllowedEnvKeys.length > 0 ? { allowedEnvKeys: mergedAllowedEnvKeys } : {}),
        ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
        ...(effectiveContainerImage !== undefined
          ? { containerImage: effectiveContainerImage }
          : {}),
        ...(effectiveProfile !== undefined ? { profile: effectiveProfile } : {}),
        ...(effectivePlatform !== undefined ? { platform: effectivePlatform } : {}),
        ...(sanitizedToolchain !== undefined ? { toolchain: sanitizedToolchain } : {}),
      };
      return runner.execute(enriched);
    },
    ...(runner.openChannel !== undefined
      ? {
          openChannel: (req: ChannelRequest) => {
            const mergedEnv: Record<string, string> = {
              ...(activeProfile?.env ?? {}),
              ...(req.env ?? {}),
            };
            const effectiveTimeoutMs =
              overrideTimeoutMs ?? req.timeoutMs ?? activeProfile?.timeoutMs;
            return runner.openChannel!({
              ...req,
              ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
              ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
            });
          },
        }
      : {}),
  };
  return wrapped;
}

/**
 * 대상 커밋에서 정적(L1) 및 동적·증명(L3/L4) 근거 레코드를 수집한다
 * (`UL-FEAT-001`, `UL-CLI-003`, `UL-CLI-004`, `UL-COL-001`..`007`).
 */
export async function runCollect(opts: CollectOptions): Promise<CollectResult> {
  const targetRoot = path.resolve(opts.targetRoot);
  const level = assertCollectLevel(opts.level ?? 'L1');
  const allowedExceptions = opts.allowedExceptionPaths ?? [];

  if (opts.timeoutMs !== undefined && (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0)) {
    throw new SchemaError(`timeoutMs must be a positive finite number, got ${String(opts.timeoutMs)}`, {
      path: 'timeoutMs',
    });
  }

  const store = openLensStore(targetRoot);
  await store.assertGitRepo();
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');

  // UL-CLI-003: 작업 트리가 지정 HEAD 커밋과 일치하고 미커밋·미추적 변경이 없어야 한다.
  // 락 획득 및 .unfold-lens/ 초기화 전에 먼저 검증해 비정상 상태에서 저장소를 건드리지 않는다.
  await store.assertCleanBeforeRun(commit, allowedExceptions);

  // 런타임 구성(신뢰 플러그인 로드 포함 — 대상 node_modules/ 차단)
  const runtime = await createAppRuntime({
    targetRoot,
    ...(opts.plugins !== undefined ? { plugins: opts.plugins } : {}),
    ...(opts.globalPluginDir !== undefined ? { globalPluginDir: opts.globalPluginDir } : {}),
    discoverGlobalPlugins: opts.discoverGlobalPlugins ?? false,
    ...(opts.runnerOverrides !== undefined ? { runnerOverrides: opts.runnerOverrides } : {}),
  });

  const profileSelection = resolveProfileSelection(runtime.envConfig, opts.profile);
  const activeProfile = profileSelection.profile;
  const runnerKind: 'local' | 'container' | 'remote' = activeProfile?.runner ?? 'local';
  const targetPlatform = activeProfile?.platform ?? getHostPlatform();

  // 명시적 --adapter 검증 (미등록 어댑터면 ToolUnavailableError 종료 코드 5)
  const explicitAdapter = opts.adapter ? runtime.adapterRegistry.get(opts.adapter) : undefined;
  if (opts.adapter !== undefined && explicitAdapter === undefined) {
    throw new ToolUnavailableError(
      `Requested adapter '${opts.adapter}' is not registered (available: ${runtime.adapterRegistry
        .list()
        .map(a => a.name)
        .join(', ')})`,
      { tool: opts.adapter },
    );
  }
  if (level === 'L1' && explicitAdapter !== undefined && explicitAdapter.kind !== 'static') {
    throw new SchemaError(
      `Adapter '${explicitAdapter.name}' has kind '${explicitAdapter.kind}' and requires --level L3 or L4 (cannot run under --level L1)`,
      {
        path: 'adapter',
        details: {
          adapter: explicitAdapter.name,
          adapterKind: explicitAdapter.kind,
          level,
        },
      },
    );
  }

  // 도구체인 해결 (4단계 우선순위)
  // container/remote Runner 사용 시에는 호스트 바이너리 버전·호스트 절대 경로 환경 변수·commandPrefix가
  // 컨테이너/원격 실행 및 `run` 레코드에 누수되지 않도록 호스트 측 도구체인 프로빙을 건너뛰고
  // 저장소 고유 lockfile SHA-256 해시만 계산한다 (`UL-TOOL-005`).
  let resolvedToolchain: ResolvedToolchain;
  let toolsCacheDir: string;

  if (runnerKind === 'local') {
    const toolchainResolution = await runtime.toolchainManager.resolve({
      targetRoot,
      commit,
      platform: targetPlatform,
      envConfig: runtime.envConfig,
      ...(profileSelection.name !== undefined ? { profileName: profileSelection.name } : {}),
      ...(activeProfile !== undefined ? { profile: activeProfile } : {}),
      runner: runnerKind,
    });
    resolvedToolchain = toolchainResolution.resolved;
    toolsCacheDir = toolchainResolution.toolsCacheDir;
  } else {
    const lockfileHashes = await computeLockfileHashes(targetRoot);
    const providerName =
      activeProfile?.toolchainProvider && activeProfile.toolchainProvider !== 'auto'
        ? activeProfile.toolchainProvider
        : runnerKind;
    resolvedToolchain = {
      provider: providerName,
      env: {},
      toolchains: {},
      lockfileHashes,
      limits: [
        `Skipped host-side toolchain probing for ${runnerKind} runner (target '${targetPlatform}'); host tool versions, env paths, and command prefixes are not attached to ${runnerKind} execution.`,
      ],
    };
    toolsCacheDir = getDefaultToolsCacheDir();
  }

  const savedRecordsMap = new Map<string, AnyRecord>();
  const adaptersUsed = new Set<string>();
  const collectedLimits: string[] = [...(resolvedToolchain.limits ?? [])];
  const warnings: string[] = [];
  const scenariosExecuted: string[] = [];
  let targetRuntimeFailures = 0;
  let suggestedBehaviorsCount = 0;
  let implementationSearchesCount = 0;

  // -------------------------------------------------------------------------
  // 단계 1: 정적 수집 (L1/L3/L4 공통, 쓰기 락 + 사전/사후 무결성 검증)
  // -------------------------------------------------------------------------
  {
    const lock = await store.acquireWriteLock();
    try {
      const before = await store.assertCleanBeforeRun(commit, allowedExceptions);
      await store.init();

      const staticContext = createStoreAdapterContext(store, commit, {
        platform: targetPlatform,
        toolchain: resolvedToolchain,
        toolsCacheDir,
        ...(opts.paths && opts.paths.length > 0 ? { pathPrefixes: opts.paths } : {}),
      });

      const staticAdaptersToRun: StaticAdapter[] = [];
      if (explicitAdapter) {
        if (explicitAdapter.kind === 'static') {
          staticAdaptersToRun.push(explicitAdapter);
        }
      } else {
        for (const adapter of runtime.adapterRegistry.getStaticAdapters()) {
          const det = await adapter.detect(staticContext);
          if (det.detected) {
            staticAdaptersToRun.push(adapter);
          }
        }
      }

      const reviews = await store.loadReviews(commit);
      const effectiveBehaviorIds =
        opts.behaviorIds && opts.behaviorIds.length > 0
          ? opts.behaviorIds
          : reviews.behaviors.map(b => b.id);

      const allSuggested: Behavior[] = [];
      const allImplSearches: ImplementationSearch[] = [];

      for (const adapter of staticAdaptersToRun) {
        const res = await adapter.collect({
          context: staticContext,
          ...(effectiveBehaviorIds.length > 0 ? { behaviorIds: effectiveBehaviorIds } : {}),
        });
        adaptersUsed.add(adapter.name);
        collectedLimits.push(...res.limits);
        for (const rec of res.records) {
          await store.putRecord(rec);
          savedRecordsMap.set(rec.id, rec);
        }
        allSuggested.push(...res.suggestedBehaviors);
        allImplSearches.push(...res.implementationSearches);
      }

      // 마크다운 명세(`doc/spec/*.md`, `README.md`, 루트 문서 등) 정적 스캔 (`doc` 레코드)
      if (!explicitAdapter || explicitAdapter.kind === 'static') {
        const docRecords = await collectSpecDocRecords(store, commit, opts.paths);
        for (const docRec of docRecords) {
          await store.putRecord(docRec);
          savedRecordsMap.set(docRec.id, docRec);
        }
      }

      // 중복 제거 후 suggested-behaviors 및 implementationSearches 저장
      if (allSuggested.length > 0 || allImplSearches.length > 0) {
        const dedupSuggested: Behavior[] = [];
        const seenSug = new Set<string>();
        for (const b of allSuggested) {
          if (seenSug.has(b.id)) continue;
          seenSug.add(b.id);
          dedupSuggested.push(b);
        }

        const mergedImpl = mergeImplementationSearches(allImplSearches);

        await store.applyAnnotations(
          commit,
          {
            ...(dedupSuggested.length > 0 ? { suggestedBehaviors: dedupSuggested } : {}),
            ...(mergedImpl.length > 0 ? { implementationSearches: mergedImpl } : {}),
          },
          { mode: 'upsert', idempotent: true },
        );
        suggestedBehaviorsCount = dedupSuggested.length;
        implementationSearchesCount = mergedImpl.length;
      }

      await store.verifyAfterRunAndCleanup(before, allowedExceptions);
    } finally {
      await lock.release();
    }
  }

  // -------------------------------------------------------------------------
  // 단계 2: L3 / L4 동적·증명 수집 (`executeWithIntegrity` + 어댑터)
  // -------------------------------------------------------------------------
  if (level === 'L3' || level === 'L4') {
    const rawRunner = runtime.getRunner(runnerKind);

    // Runner 가용성 확인 (container/remote 미가용 시 ToolUnavailableError 종료 코드 5)
    const availability = await rawRunner.probe();
    if (!availability.available) {
      throw new ToolUnavailableError(
        availability.reason ?? `Requested runner '${runnerKind}' is not available`,
        { tool: runnerKind, details: availability.details },
      );
    }

    const profiledRunner = wrapRunnerWithProfile(
      rawRunner,
      activeProfile,
      runtime.envConfig?.allowedEnvKeys,
      opts.timeoutMs,
    );

    // 시나리오 목록 결정 (`-- <command...>` 즉석 시나리오 또는 `.unfold-lens/scenarios/`)
    let scenarios: readonly ScenarioFile[];
    if (opts.command !== undefined && opts.command.length > 0) {
      const adhocId = opts.scenario ?? 'adhoc';
      const adhocScenario: ScenarioFile = {
        schemaVersion: SCHEMA_VERSIONS.SCENARIO,
        id: adhocId,
        label: `CLI scenario ${adhocId} (${opts.command.join(' ')})`,
        command: [...opts.command],
        ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
      };
      if (opts.saveScenario === true) {
        const saveLock = await store.acquireWriteLock();
        try {
          await store.init();
          await store.saveScenario(adhocScenario);
        } finally {
          await saveLock.release();
        }
      }
      scenarios = [adhocScenario];
    } else if (opts.scenario !== undefined) {
      const loaded = await store.loadScenario(opts.scenario);
      if (loaded === null) {
        throw new SchemaError(
          `Scenario '${opts.scenario}' was not found under .unfold-lens/scenarios/${opts.scenario}/scenario.json (pass '-- <command...>' to run an ad-hoc command)`,
          { path: 'scenario' },
        );
      }
      scenarios = [loaded];
    } else {
      scenarios = await store.listScenarios();
    }

    const baseContext = createStoreAdapterContext(store, commit, {
      platform: targetPlatform,
      runner: profiledRunner,
      toolchain: resolvedToolchain,
      toolsCacheDir,
      ...(opts.paths && opts.paths.length > 0 ? { pathPrefixes: opts.paths } : {}),
    });

    // 사용 가능한 DynamicAdapter 탐색
    let matchedDynamicAdapter: DynamicAdapter | undefined;
    if (explicitAdapter) {
      if (explicitAdapter.kind === 'dynamic') {
        matchedDynamicAdapter = explicitAdapter;
      }
    } else {
      for (const adapter of runtime.adapterRegistry.getDynamicAdapters()) {
        const det = await adapter.detect(baseContext);
        if (det.detected) {
          matchedDynamicAdapter = adapter;
          break;
        }
      }
    }

    if (scenarios.length === 0) {
      collectedLimits.push(
        `수준 ${level} 수집에서 실행할 시나리오(.unfold-lens/scenarios/)가 없어 동적 실행을 건너뛰었다. '.unfold-lens/scenarios/<id>/scenario.json'을 작성하거나 'unfold-lens collect --level ${level} -- <command...>'로 즉석 실행할 수 있다.`,
      );
    }

    for (const scenario of scenarios) {
      const effectiveScenario: ScenarioFile =
        opts.timeoutMs !== undefined
          ? { ...scenario, timeoutMs: opts.timeoutMs }
          : scenario;

      if (matchedDynamicAdapter !== undefined) {
        // DynamicAdapter 실행 전후에 쓰기 락 + 사전/사후 무결성 검증을 강제하고,
        // 무결성 검증을 통과한 뒤에만 레코드를 불변 저장한다 (`UL-CLI-003`, `UL-CLI-004`).
        const lock = await store.acquireWriteLock();
        try {
          const before = await store.assertCleanBeforeRun(commit, allowedExceptions);
          const dynResult = await matchedDynamicAdapter.collect({
            context: baseContext,
            scenario: effectiveScenario,
            buildConfiguration: effectiveScenario.buildConfiguration,
          });
          // 사후 무결성 대조 — 예외 밖 변경 시 파일 미복원 IntegrityError(종료 코드 2), 레코드 미저장!
          await store.verifyAfterRunAndCleanup(before, allowedExceptions);

          adaptersUsed.add(matchedDynamicAdapter.name);
          scenariosExecuted.push(effectiveScenario.id);
          collectedLimits.push(...dynResult.limits);

          for (const rec of dynResult.records) {
            await store.putRecord(rec);
            savedRecordsMap.set(rec.id, rec);
          }

          const runRecord = dynResult.records.find(
            (rec): rec is RunRecord => rec.kind === 'run',
          );
          if (runRecord) {
            if (
              !runRecord.at.timedOut &&
              runRecord.at.exitCode !== null &&
              runRecord.at.exitCode !== 0
            ) {
              targetRuntimeFailures += 1;
            }
            const extraRecords = await ensureScenarioObservationAndVerdict(
              store,
              commit,
              effectiveScenario,
              runRecord,
              dynResult.records,
              `${runRecord.at.environment.os}-${runRecord.at.environment.arch}`,
            );
            for (const rec of extraRecords) {
              await store.putRecord(rec);
              savedRecordsMap.set(rec.id, rec);
            }
          }
        } finally {
          await lock.release();
        }
      } else {
        // 범용 시나리오 실행: `executeWithIntegrity` 6단계 생명주기 래퍼를 직접 사용한다.
        const effectiveTimeoutMs =
          opts.timeoutMs ?? effectiveScenario.timeoutMs ?? activeProfile?.timeoutMs;
        const execResult = await executeWithIntegrity({
          kind: 'run',
          store,
          runner: rawRunner,
          commit,
          scenario: effectiveScenario.id,
          command: effectiveScenario.command,
          ...(effectiveScenario.env !== undefined ? { env: effectiveScenario.env } : {}),
          ...(runtime.envConfig?.allowedEnvKeys !== undefined
            ? { allowedEnvKeys: runtime.envConfig.allowedEnvKeys }
            : {}),
          ...(effectiveTimeoutMs !== undefined ? { timeoutMs: effectiveTimeoutMs } : {}),
          platform: targetPlatform,
          ...(activeProfile?.image !== undefined ? { containerImage: activeProfile.image } : {}),
          ...(activeProfile !== undefined ? { profile: activeProfile } : {}),
          toolchain: resolvedToolchain,
          allowedExceptionPaths: allowedExceptions,
        });

        scenariosExecuted.push(effectiveScenario.id);
        savedRecordsMap.set(execResult.record.id, execResult.record);
        collectedLimits.push(...execResult.record.limits);
        warnings.push(...execResult.envWarnings);
        if (execResult.targetRuntimeFailure) {
          targetRuntimeFailures += 1;
        }

        const extraRecords = await ensureScenarioObservationAndVerdict(
          store,
          commit,
          effectiveScenario,
          execResult.record,
          [execResult.record],
          `${execResult.record.at.environment.os}-${execResult.record.at.environment.arch}`,
        );
        const lock = await store.acquireWriteLock();
        try {
          for (const rec of extraRecords) {
            await store.putRecord(rec);
            savedRecordsMap.set(rec.id, rec);
          }
        } finally {
          await lock.release();
        }
      }
    }

    // ProofAdapter 실행 (L4 또는 명시적 proof 어댑터 지정 시)
    const proofAdaptersToRun: ProofAdapter[] = [];
    if (explicitAdapter?.kind === 'proof') {
      proofAdaptersToRun.push(explicitAdapter);
    } else if (level === 'L4' && !explicitAdapter) {
      for (const adapter of runtime.adapterRegistry.getProofAdapters()) {
        const det = await adapter.detect(baseContext);
        if (det.detected) {
          proofAdaptersToRun.push(adapter);
        }
      }
    }

    for (const proofAdapter of proofAdaptersToRun) {
      const lock = await store.acquireWriteLock();
      try {
        const before = await store.assertCleanBeforeRun(commit, allowedExceptions);
        const proofResult = await proofAdapter.collect({ context: baseContext });
        await store.verifyAfterRunAndCleanup(before, allowedExceptions);

        adaptersUsed.add(proofAdapter.name);
        collectedLimits.push(...proofResult.limits);
        for (const rec of proofResult.records) {
          await store.putRecord(rec);
          savedRecordsMap.set(rec.id, rec);
        }
      } catch (err) {
        if (err instanceof ToolUnavailableError && explicitAdapter === undefined) {
          collectedLimits.push(
            `증명 어댑터 '${proofAdapter.name}' 실행 도구를 찾지 못해 건너뛰었다: ${err.message}`,
          );
        } else {
          throw err;
        }
      } finally {
        await lock.release();
      }
    }
  }

  const savedRecords = Array.from(savedRecordsMap.values());
  return {
    commit,
    level,
    platform: targetPlatform,
    runner: runnerKind,
    toolchain: {
      provider: resolvedToolchain.provider,
      toolchains: resolvedToolchain.toolchains,
      lockfileHashes: resolvedToolchain.lockfileHashes,
    },
    adaptersUsed: Array.from(adaptersUsed).sort(),
    recordIds: savedRecords.map(r => r.id).sort(),
    recordsByKind: countRecordsByKind(savedRecords),
    suggestedBehaviorsCount,
    implementationSearchesCount,
    scenariosExecuted,
    targetRuntimeFailures,
    limits: dedupeLimits(collectedLimits),
    warnings: dedupeLimits(warnings),
  };
}

// ---------------------------------------------------------------------------
// 4. `runExport`
// ---------------------------------------------------------------------------

export interface ExportOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly outDir: string;
  readonly platform?: string;
  readonly scenario?: string;
}

export interface ExportResult {
  readonly commit: string;
  readonly outDir: string;
  readonly manifestPath: string;
  readonly recordsCount: number;
  readonly artifactsCount: number;
  readonly platforms: readonly string[];
  readonly manifest: ImportManifest;
  readonly warnings: readonly SecretWarning[];
}

/**
 * 지정 커밋의 레코드와 참조 산출물을 `ImportManifest`(SHA-256 포함) 번들로 반출한다
 * (`UL-DATA-017`, `UL-CLI-007`, `UL-SAFE-002`).
 */
export async function runExport(opts: ExportOptions): Promise<ExportResult> {
  if (typeof opts.outDir !== 'string' || opts.outDir.trim().length === 0) {
    throw new SchemaError('Export requires a non-empty --out directory path', { path: 'outDir' });
  }
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const exported = await store.exportBundle(commit, opts.outDir, {
    ...(opts.platform !== undefined ? { platform: opts.platform } : {}),
    ...(opts.scenario !== undefined ? { scenario: opts.scenario } : {}),
  });
  return {
    commit,
    outDir: exported.outDir,
    manifestPath: exported.manifestPath,
    recordsCount: exported.manifest.records.length,
    artifactsCount: exported.manifest.artifacts.length,
    platforms: exported.manifest.platforms,
    manifest: exported.manifest,
    warnings: exported.warnings,
  };
}

// ---------------------------------------------------------------------------
// 5. `runImport`
// ---------------------------------------------------------------------------

export interface ImportOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly bundleDir: string;
  readonly dryRun?: boolean;
}

export interface ImportResult extends ImportBundleResult {
  readonly recordsCount: number;
  readonly artifactsCount: number;
}

/**
 * 외부 번들의 `ImportManifest`, `recordId()`, SHA-256, 경로 경계를 검증한 뒤 반입한다
 * (`UL-FEAT-006`, `UL-RUN-005`).
 */
export async function runImport(opts: ImportOptions): Promise<ImportResult> {
  if (typeof opts.bundleDir !== 'string' || opts.bundleDir.trim().length === 0) {
    throw new SchemaError('Import requires a non-empty bundle path', { path: 'bundleDir' });
  }
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const importRunner = new ImportRunner();
  const result = await importRunner.importBundle({
    store,
    bundleDir: opts.bundleDir,
    commit,
    dryRun: opts.dryRun ?? false,
  });
  return {
    ...result,
    recordsCount: result.importedRecordIds.length,
    artifactsCount: result.importedArtifactPaths.length,
  };
}

// ---------------------------------------------------------------------------
// 6. `runAnnotate`
// ---------------------------------------------------------------------------

export interface AnnotateFromFileOptions {
  readonly kind: 'from-file';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly filePath: string;
  readonly writeMode?: AnnotateWriteMode;
  readonly idempotent?: boolean;
}

export interface AnnotateBehaviorOptions {
  readonly kind: 'behavior';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly writeMode?: AnnotateWriteMode;
  readonly removeId?: string;
  readonly id?: string;
  readonly label?: string;
  readonly condition?: string;
  readonly originKind?: BehaviorOriginKind;
  readonly originRecordId?: string;
  readonly originNote?: string;
}

export interface AnnotateLinkOptions {
  readonly kind: 'link';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly writeMode?: AnnotateWriteMode;
  readonly removeId?: string;
  readonly id?: string;
  readonly behaviorId?: string;
  readonly linkKind?: LinkKind;
  readonly targetId?: string;
  readonly confidence?: LinkConfidence;
  readonly evidenceIds?: readonly string[];
  readonly reason?: string;
}

export interface AnnotateSearchOptions {
  readonly kind: 'search';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly writeMode?: AnnotateWriteMode;
  readonly removeId?: string;
  readonly axis: 'specification' | 'implementation';
  readonly behaviorId?: string;
  readonly planned?: readonly string[];
  readonly inspected?: readonly string[];
  readonly state?: SearchState;
}

export interface AnnotateVerdictOptions {
  readonly kind: 'verdict';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly removeId?: string;
  readonly criterion: VerdictCriterion;
  readonly condition: string;
  readonly evidenceIds: readonly string[];
  readonly definitionId?: string;
  readonly platform?: string;
  readonly outcome: VerdictOutcome;
  readonly from?: string;
  readonly limits?: readonly string[];
}

export interface AnnotateDocOptions {
  readonly kind: 'doc';
  readonly targetRoot: string;
  readonly commit?: string;
  readonly removeId?: string;
  readonly path?: string;
  readonly lines?: readonly [number, number];
  readonly section?: string;
  readonly specId?: string;
  readonly specRevision?: number;
  readonly url?: string;
  readonly limits?: readonly string[];
}

export type AnnotateOptions =
  | AnnotateFromFileOptions
  | AnnotateBehaviorOptions
  | AnnotateLinkOptions
  | AnnotateSearchOptions
  | AnnotateVerdictOptions
  | AnnotateDocOptions;

export type AnnotateResult =
  | {
      readonly kind: 'from-file';
      readonly commit: string;
      readonly filePath: string;
      readonly summary: ApplyAnnotationsResult;
      readonly verdictsAdded: readonly string[];
      readonly docsAdded?: readonly string[];
    }
  | {
      readonly kind: 'behavior';
      readonly commit: string;
      readonly action: AnnotateAction | 'removed' | 'not-found';
      readonly id: string;
      readonly behavior?: Behavior;
    }
  | {
      readonly kind: 'link';
      readonly commit: string;
      readonly action: AnnotateAction | 'removed' | 'not-found';
      readonly id: string;
      readonly link?: Link;
    }
  | {
      readonly kind: 'search';
      readonly commit: string;
      readonly axis: 'specification' | 'implementation';
      readonly action: AnnotateAction | 'removed' | 'not-found';
      readonly behaviorId: string;
      readonly search?: ScopeSearch;
    }
  | {
      readonly kind: 'verdict';
      readonly commit: string;
      readonly action: 'added';
      readonly id: string;
      readonly verdict: VerificationRecord;
    }
  | {
      readonly kind: 'doc';
      readonly commit: string;
      readonly action: 'added';
      readonly id: string;
      readonly doc: DocRecord;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function buildAndVerifyDocRecordFromDraft(
  store: LensStore,
  commit: string,
  raw: unknown,
  pathPrefix: string,
): Promise<DocRecord> {
  if (!isPlainObject(raw)) {
    throw new SchemaError(`${pathPrefix} must be an object`, { path: pathPrefix });
  }
  const rawAt = isPlainObject(raw.at) ? raw.at : raw;
  const rawPath = typeof rawAt.path === 'string' ? rawAt.path.trim() : undefined;
  const rawUrl = typeof rawAt.url === 'string' ? rawAt.url.trim() : undefined;
  const rawSection = typeof rawAt.section === 'string' ? rawAt.section.trim() : undefined;
  const rawSpecId = typeof rawAt.specId === 'string' ? rawAt.specId.trim() : undefined;
  const rawSpecRev = rawAt.specRevision;
  const rawLines = rawAt.lines;

  if (!rawPath && !rawUrl) {
    throw new SchemaError(`${pathPrefix} requires at least 'path' or 'url'`, { path: pathPrefix });
  }

  let normalizedPath: string | undefined;
  let validatedLines: readonly [number, number] | undefined;

  if (rawPath) {
    normalizedPath = normalizePosixRelativePath(rawPath, `${pathPrefix}.path`);
    if (rawLines !== undefined) {
      if (
        !Array.isArray(rawLines) ||
        rawLines.length !== 2 ||
        !Number.isSafeInteger(rawLines[0]) ||
        !Number.isSafeInteger(rawLines[1])
      ) {
        throw new SchemaError(`${pathPrefix}.lines must be a [start, end] integer tuple`, {
          path: `${pathPrefix}.lines`,
        });
      }
      const slice = await store.readCommitLines(commit, normalizedPath, [
        rawLines[0] as number,
        rawLines[1] as number,
      ]);
      if (slice.encoding === 'binary') {
        throw new SchemaError(
          `Cannot register line-ranged doc record for binary commit file '${normalizedPath}'`,
          { path: `${pathPrefix}.path` },
        );
      }
      validatedLines = [rawLines[0] as number, rawLines[1] as number];
    } else {
      const content = await store.readCommitFile(commit, normalizedPath);
      if (content.encoding === 'utf8' && content.lineCount >= 1) {
        validatedLines = [1, content.lineCount];
      }
    }
  } else if (rawLines !== undefined) {
    throw new SchemaError(`${pathPrefix}.lines requires ${pathPrefix}.path`, {
      path: `${pathPrefix}.lines`,
    });
  }

  let specRevision: number | undefined;
  if (rawSpecRev !== undefined) {
    if (typeof rawSpecRev !== 'number' || !Number.isSafeInteger(rawSpecRev) || rawSpecRev < 1) {
      throw new SchemaError(`${pathPrefix}.specRevision must be a positive integer`, {
        path: `${pathPrefix}.specRevision`,
      });
    }
    specRevision = rawSpecRev;
  }

  const at: Record<string, unknown> = {
    ...(normalizedPath !== undefined ? { path: normalizedPath } : {}),
    ...(validatedLines !== undefined ? { lines: validatedLines } : {}),
    ...(rawSection && rawSection.length > 0 ? { section: rawSection } : {}),
    ...(rawSpecId && rawSpecId.length > 0 ? { specId: rawSpecId } : {}),
    ...(specRevision !== undefined ? { specRevision } : {}),
    ...(rawUrl && rawUrl.length > 0 ? { url: rawUrl } : {}),
  };

  const fields: Record<string, unknown> = {
    kind: 'doc',
    commit: typeof raw.commit === 'string' ? raw.commit : commit,
    at,
    limits: Array.isArray(raw.limits) ? raw.limits : [],
    ...(raw.schemaVersion !== undefined ? { schemaVersion: raw.schemaVersion } : {}),
  };
  const id = typeof raw.id === 'string' ? raw.id : recordId(fields);
  const candidate = { id, ...fields };
  const validated = validateRecord(candidate, { verifyId: true, strictIds: true });
  if (validated.kind !== 'doc') {
    throw new SchemaError(`${pathPrefix} must have kind 'doc'`, { path: pathPrefix });
  }
  return validated;
}

function buildVerdictRecordFromDraft(
  commit: string,
  raw: unknown,
  pathPrefix: string,
): VerificationRecord {
  if (!isPlainObject(raw)) {
    throw new SchemaError(`${pathPrefix} must be an object`, { path: pathPrefix });
  }
  const fields: Record<string, unknown> = {
    kind: 'verdict',
    commit: typeof raw.commit === 'string' ? raw.commit : commit,
    criterion: raw.criterion,
    condition: raw.condition,
    evidenceIds: raw.evidenceIds,
    outcome: raw.outcome,
    limits: Array.isArray(raw.limits) ? raw.limits : [],
    ...(raw.from !== undefined ? { from: raw.from } : {}),
    ...(raw.definitionId !== undefined ? { definitionId: raw.definitionId } : {}),
    ...(raw.platform !== undefined ? { platform: raw.platform } : {}),
    ...(raw.schemaVersion !== undefined ? { schemaVersion: raw.schemaVersion } : {}),
  };
  const id = typeof raw.id === 'string' ? raw.id : recordId(fields);
  const candidate = { id, ...fields };
  const validated = validateRecord(candidate, { verifyId: true, strictIds: true });
  if (validated.kind !== 'verdict') {
    throw new SchemaError(`${pathPrefix} must have kind 'verdict'`, { path: pathPrefix });
  }
  return validated;
}

/**
 * 동작(`behavior`), 연결(`link`), 탐색 범위(`search`), 수동 판정(`verdict`),
 * 및 `--from-file` 일괄 등록을 스키마·참조 검증과 함께 안전하게 누적 적용한다 (`UL-CLI-009`).
 * 기존 불변 `records/`는 절대 수정·삭제하지 않는다.
 */
export async function runAnnotate(opts: AnnotateOptions): Promise<AnnotateResult> {
  const store = openLensStore(opts.targetRoot);
  await store.assertGitRepo();
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');

  const lock = await store.acquireWriteLock();
  try {
    await store.init();

    if (opts.kind === 'from-file') {
      const parsed = await readExternalJsonFile(opts.filePath);
      if (!isPlainObject(parsed)) {
        throw new SchemaError(
          `Annotation file '${opts.filePath}' must contain a JSON object`,
          { path: opts.filePath },
        );
      }

      if (parsed.commit !== undefined && parsed.commit !== commit) {
        throw new SchemaError(
          `Annotation file commit '${String(parsed.commit)}' does not match target commit '${commit}'`,
          { path: 'commit' },
        );
      }

      const [recordSet, existingReviews] = await Promise.all([
        store.loadCommitRecords(commit),
        store.loadReviews(commit),
      ]);

      // 0) 선택적 docs 배열 먼저 검증 (커밋 파일·줄 범위 실존 확인; 기존 records/는 변조하지 않음)
      const incomingDocs: DocRecord[] = [];
      const rawDocs = parsed.docs;
      if (rawDocs !== undefined) {
        if (!Array.isArray(rawDocs)) {
          throw new SchemaError('docs must be an array', { path: 'docs' });
        }
        for (let i = 0; i < rawDocs.length; i++) {
          const docRec = await buildAndVerifyDocRecordFromDraft(
            store,
            commit,
            rawDocs[i],
            `docs[${i}]`,
          );
          incomingDocs.push(docRec);
        }
      }

      // 1) 선택적 verdicts 배열 검증 (기존 records/ + incomingDocs 기준)
      const incomingVerdicts: VerificationRecord[] = [];
      const rawVerdicts = parsed.verdicts;
      if (rawVerdicts !== undefined) {
        if (!Array.isArray(rawVerdicts)) {
          throw new SchemaError('verdicts must be an array', { path: 'verdicts' });
        }
        const workingRecords = buildCombinedRecordMap(recordSet, incomingDocs);
        for (let i = 0; i < rawVerdicts.length; i++) {
          const verdict = buildVerdictRecordFromDraft(commit, rawVerdicts[i], `verdicts[${i}]`);
          validateVerdictWithRefs(verdict, commit, workingRecords, `verdicts[${i}]`);
          workingRecords.set(verdict.id, verdict);
          incomingVerdicts.push(verdict);
        }
      }

      const combinedRecords = buildCombinedRecordMap(recordSet, [...incomingDocs, ...incomingVerdicts]);

      // 2) behaviors 및 suggestedBehaviors 검증
      const rawBehaviors = parsed.behaviors;
      const incomingBehaviors: Behavior[] = [];
      if (rawBehaviors !== undefined) {
        if (!Array.isArray(rawBehaviors)) {
          throw new SchemaError('behaviors must be an array', { path: 'behaviors' });
        }
        for (let i = 0; i < rawBehaviors.length; i++) {
          incomingBehaviors.push(
            validateBehaviorWithRefs(
              rawBehaviors[i] as Behavior,
              combinedRecords,
              `behaviors[${i}]`,
            ),
          );
        }
      }

      const rawSuggested = parsed.suggestedBehaviors;
      const incomingSuggested: Behavior[] = [];
      if (rawSuggested !== undefined) {
        if (!Array.isArray(rawSuggested)) {
          throw new SchemaError('suggestedBehaviors must be an array', {
            path: 'suggestedBehaviors',
          });
        }
        for (let i = 0; i < rawSuggested.length; i++) {
          incomingSuggested.push(
            validateBehaviorWithRefs(
              rawSuggested[i] as Behavior,
              combinedRecords,
              `suggestedBehaviors[${i}]`,
            ),
          );
        }
      }

      const knownBehaviorIds = new Set<string>([
        ...existingReviews.behaviors.map(b => b.id),
        ...incomingBehaviors.map(b => b.id),
      ]);

      // 3) links 검증
      const rawLinks = parsed.links;
      const incomingLinks: Link[] = [];
      if (rawLinks !== undefined) {
        if (!Array.isArray(rawLinks)) {
          throw new SchemaError('links must be an array', { path: 'links' });
        }
        for (let i = 0; i < rawLinks.length; i++) {
          const draft = rawLinks[i] as LinkDraft;
          if (!isPlainObject(draft)) {
            throw new SchemaError(`links[${i}] must be an object`, { path: `links[${i}]` });
          }
          const resolvedId =
            typeof draft.id === 'string'
              ? draft.id
              : defaultLinkId(
                  draft.behaviorId,
                  draft.kind,
                  draft.targetId,
                );
          const validatedLink = validateLinkWithRefs(
            { ...draft, id: resolvedId },
            commit,
            knownBehaviorIds,
            combinedRecords,
            `links[${i}]`,
          );
          incomingLinks.push(validatedLink);
        }
      }

      // 4) specificationSearches & implementationSearches 검증
      const rawSpecSearches = parsed.specificationSearches;
      const incomingSpecSearches: SpecificationSearch[] = [];
      if (rawSpecSearches !== undefined) {
        if (!Array.isArray(rawSpecSearches)) {
          throw new SchemaError('specificationSearches must be an array', {
            path: 'specificationSearches',
          });
        }
        for (let i = 0; i < rawSpecSearches.length; i++) {
          incomingSpecSearches.push(
            validateSearchWithRefs(
              rawSpecSearches[i] as ScopeSearch,
              commit,
              knownBehaviorIds,
              `specificationSearches[${i}]`,
            ),
          );
        }
      }

      const rawImplSearches = parsed.implementationSearches;
      const incomingImplSearches: ImplementationSearch[] = [];
      if (rawImplSearches !== undefined) {
        if (!Array.isArray(rawImplSearches)) {
          throw new SchemaError('implementationSearches must be an array', {
            path: 'implementationSearches',
          });
        }
        for (let i = 0; i < rawImplSearches.length; i++) {
          incomingImplSearches.push(
            validateSearchWithRefs(
              rawImplSearches[i] as ScopeSearch,
              commit,
              knownBehaviorIds,
              `implementationSearches[${i}]`,
            ),
          );
        }
      }

      // 모든 검증을 통과한 뒤에만 불변 docs/verdicts와 누적 reviews/를 저장한다.
      const docsAdded: string[] = [];
      for (const docRec of incomingDocs) {
        const id = await store.putRecord(docRec);
        docsAdded.push(id);
      }

      const verdictsAdded: string[] = [];
      for (const verdict of incomingVerdicts) {
        const id = await store.putRecord(verdict);
        verdictsAdded.push(id);
      }

      const batch: AnnotationBatch = {
        ...(incomingBehaviors.length > 0 ? { behaviors: incomingBehaviors } : {}),
        ...(incomingSuggested.length > 0 ? { suggestedBehaviors: incomingSuggested } : {}),
        ...(incomingLinks.length > 0 ? { links: incomingLinks } : {}),
        ...(incomingSpecSearches.length > 0
          ? { specificationSearches: incomingSpecSearches }
          : {}),
        ...(incomingImplSearches.length > 0
          ? { implementationSearches: incomingImplSearches }
          : {}),
      };

      const summary = await store.applyAnnotations(commit, batch, {
        mode: opts.writeMode ?? 'add',
        idempotent: opts.idempotent ?? true,
      });

      return {
        kind: 'from-file',
        commit,
        filePath: path.resolve(opts.filePath),
        summary,
        verdictsAdded,
        ...(docsAdded.length > 0 ? { docsAdded } : {}),
      };
    }

    if (opts.kind === 'behavior') {
      if (opts.removeId !== undefined) {
        const removed = await store.removeBehavior(commit, opts.removeId);
        return {
          kind: 'behavior',
          commit,
          action: removed ? 'removed' : 'not-found',
          id: opts.removeId,
        };
      }
      if (!opts.id || !opts.label) {
        throw new SchemaError('annotate behavior requires --id and --label (or --remove <id>)', {
          path: 'behavior',
        });
      }
      const recordSet = await store.loadCommitRecords(commit);
      const origin =
        opts.originKind !== undefined
          ? {
              kind: opts.originKind,
              ...(opts.originRecordId !== undefined ? { recordId: opts.originRecordId } : {}),
              ...(opts.originNote !== undefined ? { note: opts.originNote } : {}),
            }
          : undefined;
      const draft: Behavior = {
        id: opts.id,
        label: opts.label,
        ...(opts.condition !== undefined ? { condition: opts.condition } : {}),
        ...(origin !== undefined ? { origin } : {}),
      };
      const validated = validateBehaviorWithRefs(
        validateBehavior(draft, 'behavior'),
        recordSet.byId,
      );
      const res = await store.upsertBehavior(commit, validated, opts.writeMode ?? 'add');
      return {
        kind: 'behavior',
        commit,
        action: res.action,
        id: res.behavior.id,
        behavior: res.behavior,
      };
    }

    if (opts.kind === 'link') {
      if (opts.removeId !== undefined) {
        const removed = await store.removeLink(commit, opts.removeId);
        return {
          kind: 'link',
          commit,
          action: removed ? 'removed' : 'not-found',
          id: opts.removeId,
        };
      }
      if (
        !opts.behaviorId ||
        !opts.linkKind ||
        !opts.targetId ||
        !opts.confidence ||
        !opts.evidenceIds ||
        opts.evidenceIds.length === 0 ||
        !opts.reason
      ) {
        throw new SchemaError(
          'annotate link requires --behavior, --kind, --target-id, --confidence, --evidence, and --reason (or --remove <id>)',
          { path: 'link' },
        );
      }
      const [recordSet, reviews] = await Promise.all([
        store.loadCommitRecords(commit),
        store.loadReviews(commit),
      ]);
      const resolvedId =
        opts.id ?? defaultLinkId(opts.behaviorId, opts.linkKind, opts.targetId);
      const draft: Link = {
        id: resolvedId,
        behaviorId: opts.behaviorId,
        kind: opts.linkKind,
        targetId: opts.targetId,
        confidence: opts.confidence,
        evidenceIds: opts.evidenceIds,
        reason: opts.reason,
      };
      const knownBehaviors = new Set(reviews.behaviors.map(b => b.id));
      const validated = validateLinkWithRefs(
        validateLink(draft, 'link'),
        commit,
        knownBehaviors,
        recordSet.byId,
      );
      const res = await store.upsertLink(commit, validated, opts.writeMode ?? 'add');
      return {
        kind: 'link',
        commit,
        action: res.action,
        id: res.link.id,
        link: res.link,
      };
    }

    if (opts.kind === 'search') {
      if (opts.removeId !== undefined) {
        const removed = await store.removeSearch(commit, opts.axis, opts.removeId);
        return {
          kind: 'search',
          commit,
          axis: opts.axis,
          action: removed ? 'removed' : 'not-found',
          behaviorId: opts.removeId,
        };
      }
      if (!opts.behaviorId || !opts.planned || !opts.inspected || !opts.state) {
        throw new SchemaError(
          'annotate search requires --kind spec|impl, --behavior, --planned, --inspected, and --state (or --remove <behaviorId>)',
          { path: 'search' },
        );
      }
      const reviews = await store.loadReviews(commit);
      const knownBehaviors = new Set(reviews.behaviors.map(b => b.id));
      const draft: ScopeSearch = {
        behaviorId: opts.behaviorId,
        planned: opts.planned,
        inspected: opts.inspected,
        state: opts.state,
      };
      const validated = validateSearchWithRefs(
        validateScopeSearch(draft, 'search'),
        commit,
        knownBehaviors,
      );
      const res = await store.upsertSearch(commit, opts.axis, validated, opts.writeMode ?? 'add');
      return {
        kind: 'search',
        commit,
        axis: opts.axis,
        action: res.action,
        behaviorId: res.search.behaviorId,
        search: res.search,
      };
    }

    if (opts.kind === 'doc') {
      if (opts.removeId !== undefined) {
        throw new SchemaError(
          'Immutable doc records under records/ cannot be removed or mutated (UL-CLI-009)',
          { path: 'doc' },
        );
      }
      const docRec = await buildAndVerifyDocRecordFromDraft(
        store,
        commit,
        {
          ...(opts.path !== undefined ? { path: opts.path } : {}),
          ...(opts.lines !== undefined ? { lines: opts.lines } : {}),
          ...(opts.section !== undefined ? { section: opts.section } : {}),
          ...(opts.specId !== undefined ? { specId: opts.specId } : {}),
          ...(opts.specRevision !== undefined ? { specRevision: opts.specRevision } : {}),
          ...(opts.url !== undefined ? { url: opts.url } : {}),
          ...(opts.limits !== undefined ? { limits: opts.limits } : {}),
        },
        'doc',
      );
      const storedId = await store.putRecord(docRec);
      return {
        kind: 'doc',
        commit,
        action: 'added',
        id: storedId,
        doc: docRec,
      };
    }

    // opts.kind === 'verdict'
    if (opts.removeId !== undefined) {
      throw new SchemaError(
        'Immutable verdict records under records/ cannot be removed or mutated (UL-CLI-009)',
        { path: 'verdict' },
      );
    }
    const recordSet = await store.loadCommitRecords(commit);
    const verdict = createVerdictRecord({
      commit,
      criterion: opts.criterion,
      condition: opts.condition,
      evidenceIds: opts.evidenceIds,
      ...(opts.definitionId !== undefined ? { definitionId: opts.definitionId } : {}),
      ...(opts.platform !== undefined ? { platform: opts.platform } : {}),
      outcome: opts.outcome,
      ...(opts.from !== undefined ? { from: opts.from } : {}),
      ...(opts.limits !== undefined ? { limits: opts.limits } : {}),
    });
    const validated = validateVerdictWithRefs(verdict, commit, recordSet.byId);
    const storedId = await store.putRecord(validated);
    return {
      kind: 'verdict',
      commit,
      action: 'added',
      id: storedId,
      verdict: validated,
    };
  } finally {
    await lock.release();
  }
}

// ---------------------------------------------------------------------------
// 7. `runReview`
// ---------------------------------------------------------------------------

export interface ReviewOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly behaviorId?: string;
  readonly specId?: string;
  readonly status?: string;
  readonly strict?: boolean;
  /** `true`이면 `review.evidence`에서 어떤 동작·명세에서도 참조하지 않는 미연결 레코드를 생략한다. */
  readonly compact?: boolean;
}

export interface RunReviewResult {
  readonly commit: string;
  readonly review: ReviewOutput;
  readonly totalBehaviors: number;
  readonly filteredBehaviors: number;
  readonly totalEvidenceCount?: number;
  readonly omittedEvidenceCount?: number;
  readonly strict: boolean;
  readonly strictFailed: boolean;
}

function behaviorMatchesStatusFilter(behavior: BehaviorReview, rawFilter: string): boolean {
  const filter = rawFilter.trim().toLowerCase();
  if (filter.length === 0) return true;

  const conformanceSummary =
    behavior.conformanceConflicts.length > 0
      ? 'conflict'
      : behavior.conformance.length === 0
        ? 'none'
        : behavior.conformance.some(c => c.outcome === 'fail')
          ? 'fail'
          : 'pass';

  const colonIdx = filter.indexOf(':');
  if (colonIdx > 0) {
    const axis = filter.slice(0, colonIdx);
    const value = filter.slice(colonIdx + 1);
    if (axis === 'spec' || axis === 'specification') {
      return behavior.specification === value;
    }
    if (axis === 'impl' || axis === 'implementation') {
      return behavior.implementation === value;
    }
    if (axis === 'conf' || axis === 'conformance') {
      if (value === 'conflict') return behavior.conformanceConflicts.length > 0;
      if (value === 'none') return behavior.conformance.length === 0;
      return behavior.conformance.some(c => c.outcome === value);
    }
    if (axis === 'check' || axis === 'checks') {
      return behavior.checks.some(c => c.state === value);
    }
    throw new SchemaError(
      `Unknown status filter axis '${axis}' (expected spec|impl|conformance|check)`,
      { path: 'status' },
    );
  }

  return (
    behavior.specification === filter ||
    behavior.implementation === filter ||
    conformanceSummary === filter ||
    behavior.conformance.some(c => c.outcome === filter) ||
    behavior.checks.some(c => c.state === filter)
  );
}

/**
 * 저장된 커밋 레코드와 검토 입력으로 양방향 완결성 검토(`reviewBehaviors`)를 계산한다
 * (`UL-FEAT-002`, `UL-CLI-007`, `UL-CLI-008`).
 */
export async function runReview(opts: ReviewOptions): Promise<RunReviewResult> {
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const [recordSet, reviews] = await Promise.all([
    store.loadCommitRecords(commit),
    store.loadReviews(commit),
  ]);

  const fullReview = reviewBehaviors({
    commit,
    behaviors: reviews.behaviors,
    evidence: recordSet.evidence,
    verifications: recordSet.verifications,
    links: reviews.links,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
  });

  let filteredBehaviors = fullReview.behaviors;
  let filteredBySpec = fullReview.bySpecification;
  let filteredIssues: readonly ReviewIssue[] = fullReview.issues;

  if (opts.behaviorId !== undefined) {
    const targetBehaviorId = opts.behaviorId;
    filteredBehaviors = filteredBehaviors.filter(b => b.id === targetBehaviorId);
    const linkIdsForBehavior = new Set(
      reviews.links.filter(l => l.behaviorId === targetBehaviorId).map(l => l.id),
    );
    filteredIssues = filteredIssues.filter(issue => linkIdsForBehavior.has(issue.linkId));
    filteredBySpec = filteredBySpec
      .map(entry => ({
        ...entry,
        links: entry.links.filter(l => l.behaviorId === targetBehaviorId),
      }))
      .filter(entry => entry.links.length > 0);
  }

  if (opts.specId !== undefined) {
    const targetSpecId = opts.specId;
    filteredBySpec = filteredBySpec.filter(entry => entry.specificationId === targetSpecId);
    filteredBehaviors = filteredBehaviors.filter(
      b =>
        b.links.some(l => l.kind === 'specification' && l.targetId === targetSpecId) ||
        b.conformance.some(c => c.specificationId === targetSpecId),
    );
  }

  if (opts.status !== undefined) {
    const statusFilter = opts.status;
    filteredBehaviors = filteredBehaviors.filter(b =>
      behaviorMatchesStatusFilter(b, statusFilter),
    );
  }

  if (opts.specId !== undefined || opts.status !== undefined) {
    const keptBehaviorIds = new Set(filteredBehaviors.map(b => b.id));
    const linkIdsForKept = new Set(
      reviews.links.filter(l => keptBehaviorIds.has(l.behaviorId)).map(l => l.id),
    );
    filteredIssues = filteredIssues.filter(issue => linkIdsForKept.has(issue.linkId));
  }

  let outputEvidence = fullReview.evidence;
  let omittedEvidenceCount = 0;
  if (opts.compact === true) {
    const referencedIds = new Set<string>();
    for (const b of filteredBehaviors) {
      if (b.origin?.recordId) referencedIds.add(b.origin.recordId);
      for (const l of b.links) {
        referencedIds.add(l.targetId);
        for (const evId of l.evidenceIds) referencedIds.add(evId);
      }
      for (const c of b.checks) {
        referencedIds.add(c.definitionId);
        for (const vId of c.verificationIds) referencedIds.add(vId);
      }
      for (const v of b.verifications) {
        referencedIds.add(v.id);
        if (v.from) referencedIds.add(v.from);
        if (v.definitionId) referencedIds.add(v.definitionId);
        for (const evId of v.evidenceIds) referencedIds.add(evId);
        if (v.criterion.kind === 'specification') {
          referencedIds.add(v.criterion.specificationId);
        }
      }
      for (const p of b.proofs) {
        referencedIds.add(p.id);
        if (p.from) referencedIds.add(p.from);
      }
    }
    for (const spec of filteredBySpec) {
      referencedIds.add(spec.specificationId);
      for (const l of spec.links) {
        referencedIds.add(l.targetId);
        for (const evId of l.evidenceIds) referencedIds.add(evId);
      }
    }
    // `from` 체인(예: observation -> run) 1단계 추가 포함
    for (const rec of fullReview.evidence) {
      if (referencedIds.has(rec.id) && rec.from) {
        referencedIds.add(rec.from);
      }
    }
    outputEvidence = fullReview.evidence.filter(rec => referencedIds.has(rec.id));
    omittedEvidenceCount = fullReview.evidence.length - outputEvidence.length;
  }

  const outputReview: ReviewOutput = {
    ...fullReview,
    behaviors: filteredBehaviors,
    bySpecification: filteredBySpec,
    evidence: outputEvidence,
    issues: filteredIssues,
  };

  const strictFailed =
    outputReview.issues.length > 0 ||
    outputReview.behaviors.some(
      b =>
        b.conformance.some(c => c.outcome === 'fail') ||
        b.conformanceConflicts.length > 0,
    );

  return {
    commit,
    review: outputReview,
    totalBehaviors: fullReview.behaviors.length,
    filteredBehaviors: outputReview.behaviors.length,
    ...(opts.compact === true
      ? {
          totalEvidenceCount: fullReview.evidence.length,
          omittedEvidenceCount,
        }
      : {}),
    strict: Boolean(opts.strict),
    strictFailed,
  };
}

// ---------------------------------------------------------------------------
// 8. `runExplain`
// ---------------------------------------------------------------------------

export interface ExplainOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  readonly mode: 'validate' | 'scaffold';
  readonly name?: string;
  readonly title?: string;
  readonly behaviorIds?: readonly string[];
  readonly includeComparison?: boolean;
  readonly includeDiagram?: boolean;
}

export interface ValidatedExplanationEntry {
  readonly name: string;
  readonly path: string;
  readonly title: string;
  readonly ok: boolean;
  readonly violations: readonly ExplanationViolation[];
  readonly warnings: readonly ExplanationWarning[];
  readonly citedRecordIds: readonly string[];
}

export type ExplainResult =
  | {
      readonly mode: 'validate';
      readonly commit: string;
      readonly ok: boolean;
      readonly files: readonly ValidatedExplanationEntry[];
      readonly violations: readonly ExplanationViolation[];
      readonly warnings: readonly ExplanationWarning[];
    }
  | {
      readonly mode: 'scaffold';
      readonly commit: string;
      readonly ok: boolean;
      readonly name: string;
      readonly path: string;
      readonly explanation: ExplanationFile;
      readonly violations: readonly ExplanationViolation[];
      readonly warnings: readonly ExplanationWarning[];
    };

function deriveDefaultExplanationName(behaviorIds?: readonly string[]): string {
  if (behaviorIds && behaviorIds.length === 1) {
    const safe = behaviorIds[0]
      .replaceAll('/', '-')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, '');
    if (safe.length > 0) return safe;
  }
  return 'overview';
}

/**
 * 설명 JSON을 기계 검증(`--validate`)하거나 `ReviewOutput` 기반 초안을 생성(`--scaffold`)한다
 * (`UL-EXP-005`, `UL-EXP-007`, `UL-CLI-007`).
 */
export async function runExplain(opts: ExplainOptions): Promise<ExplainResult> {
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');

  if (opts.mode === 'scaffold') {
    const lock = await store.acquireWriteLock();
    try {
      await store.init();
      const [recordSet, reviews] = await Promise.all([
        store.loadCommitRecords(commit),
        store.loadReviews(commit),
      ]);
      const review = reviewBehaviors({
        commit,
        behaviors: reviews.behaviors,
        evidence: recordSet.evidence,
        verifications: recordSet.verifications,
        links: reviews.links,
        specificationSearches: reviews.specificationSearches,
        implementationSearches: reviews.implementationSearches,
      });

      const explanation = scaffoldExplanation(review, {
        ...(opts.title !== undefined ? { title: opts.title } : {}),
        ...(opts.behaviorIds !== undefined && opts.behaviorIds.length > 0
          ? { behaviorIds: opts.behaviorIds }
          : {}),
        ...(opts.includeComparison !== undefined
          ? { includeComparison: opts.includeComparison }
          : {}),
        ...(opts.includeDiagram !== undefined ? { includeDiagram: opts.includeDiagram } : {}),
      });

      const name = opts.name ?? deriveDefaultExplanationName(opts.behaviorIds);
      const savedPath = await store.saveExplanation(commit, name, explanation);
      const validation = await validateCommitExplanation(store, commit, explanation);

      return {
        mode: 'scaffold',
        commit,
        ok: validation.ok,
        name,
        path: savedPath,
        explanation,
        violations: validation.violations,
        warnings: validation.warnings,
      };
    } finally {
      await lock.release();
    }
  }

  // mode === 'validate' (읽기 전용, 작업 트리 미커밋 변경 허용 `UL-CLI-007`)
  const entries: { readonly name: string; readonly path: string; readonly explanation: ExplanationFile }[] = [];
  if (opts.name !== undefined) {
    const loaded = await store.loadExplanation(commit, opts.name);
    if (loaded === null) {
      throw new SchemaError(
        `Explanation '${opts.name}' was not found for commit ${commit}`,
        { path: `explanations/${commit}/${opts.name}.json` },
      );
    }
    entries.push({
      name: opts.name,
      path: path.join(store.lensRoot, 'explanations', commit, `${opts.name}.json`),
      explanation: loaded,
    });
  } else {
    const listed = await store.listExplanations(commit);
    for (const item of listed) {
      entries.push(item);
    }
  }

  const files: ValidatedExplanationEntry[] = [];
  const allViolations: ExplanationViolation[] = [];
  const allWarnings: ExplanationWarning[] = [];

  for (const item of entries) {
    const res = await validateCommitExplanation(store, commit, item.explanation);
    files.push({
      name: item.name,
      path: item.path,
      title: item.explanation.title,
      ok: res.ok,
      violations: res.violations,
      warnings: res.warnings,
      citedRecordIds: res.citedRecordIds,
    });
    allViolations.push(...res.violations);
    allWarnings.push(...res.warnings);
  }

  return {
    mode: 'validate',
    commit,
    ok: allViolations.length === 0,
    files,
    violations: allViolations,
    warnings: allWarnings,
  };
}

// ---------------------------------------------------------------------------
// 9. `runDiff`
// ---------------------------------------------------------------------------

export type DiffOptions =
  | {
      readonly mode: 'commit';
      readonly targetRoot: string;
      readonly base: string;
      readonly head: string;
    }
  | {
      readonly mode: 'platform';
      readonly targetRoot: string;
      readonly commit?: string;
      readonly platforms?: readonly string[];
    };

/**
 * 커밋 간(`diffCommits`) 또는 플랫폼 간(`diffPlatforms`) 통합 `DiffResult`를 계산한다
 * (`UL-FEAT-007`, `UL-INC-004`, `UL-CLI-007`).
 */
export async function runDiff(opts: DiffOptions): Promise<DiffResult> {
  const store = openLensStore(opts.targetRoot);
  if (opts.mode === 'commit') {
    const result: CommitDiffResult = await diffCommits(store, opts.base, opts.head);
    return result;
  }
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const result: PlatformDiffResult = await diffPlatforms(store, commit, opts.platforms);
  return result;
}

// ---------------------------------------------------------------------------
// 10. `prepareExplorerInput` (정적 리포트 & `serve` 공용 읽기 전용 준비 계층)
// ---------------------------------------------------------------------------

export interface PreparedExplorerSnippet {
  readonly recordId?: string;
  readonly encoding: 'utf8' | 'binary';
  readonly text?: string;
  readonly byteLength?: number;
  readonly sha256?: string;
  readonly locator?: string;
  readonly lines?: readonly [number, number];
  readonly truncated?: boolean;
}

export type PreparedDiffRequest =
  | {
      readonly mode: 'commit';
      readonly baseCommit: string;
      readonly headCommit: string;
    }
  | {
      readonly mode: 'platform';
      readonly commit: string;
      readonly platforms: readonly string[];
    };

export interface PrepareExplorerInputOptions {
  readonly targetRoot: string;
  readonly commit?: string;
  /** 정적 리포트용 인용 근거 슬라이스를 미리 로드할지 여부 (기본 `true`). */
  readonly loadSnippets?: boolean;
  /** 슬라이스당 최대 미리보기 바이트 (대용량 원본 인라인 방지, 기본 4096). */
  readonly maxSnippetBytes?: number;
}

export interface PreparedExplorerInput {
  readonly commit: string;
  readonly store: LensStore;
  readonly review: ReviewOutput;
  readonly records: readonly AnyRecord[];
  readonly explanations: readonly ExplanationFile[];
  readonly snippets: Readonly<Record<string, PreparedExplorerSnippet>>;
  readonly viewModelInput: {
    readonly review: ReviewOutput;
    readonly explanations: readonly ExplanationFile[];
    readonly extraRecords: readonly AnyRecord[];
  };
  readonly diffProvider: (request: PreparedDiffRequest) => Promise<DiffResult>;
}

function collectCitedRecordIdsForReport(
  review: ReviewOutput,
  explanations: readonly ExplanationFile[],
): readonly string[] {
  const ids = new Set<string>();
  for (const b of review.behaviors) {
    if (b.origin?.recordId) ids.add(b.origin.recordId);
    for (const l of b.links) {
      ids.add(l.targetId);
      for (const evId of l.evidenceIds) ids.add(evId);
    }
    for (const check of b.checks) {
      ids.add(check.definitionId);
      for (const vid of check.verificationIds) ids.add(vid);
    }
    for (const proof of b.proofs) ids.add(proof.id);
    for (const verdict of b.verifications) {
      ids.add(verdict.id);
      if (verdict.definitionId) ids.add(verdict.definitionId);
      for (const evId of verdict.evidenceIds) ids.add(evId);
    }
  }
  for (const exp of explanations) {
    for (const s of exp.sentences) {
      for (const ref of s.evidence) ids.add(ref.id);
      for (const ref of s.against ?? []) ids.add(ref.id);
    }
    for (const tbl of exp.comparisons ?? []) {
      for (const col of tbl.columns) {
        if (col.runId) ids.add(col.runId);
      }
      for (const row of tbl.rows) {
        for (const cell of Object.values(row.cells)) {
          for (const ref of cell.evidence) ids.add(ref.id);
        }
      }
    }
    for (const diag of exp.diagrams ?? []) {
      for (const node of diag.nodes) {
        for (const ref of node.evidence ?? []) ids.add(ref.id);
      }
      for (const edge of diag.edges) {
        for (const ref of edge.evidence ?? []) ids.add(ref.id);
      }
    }
  }
  return Array.from(ids).sort();
}

function sliceToPreparedSnippet(slice: ArtifactSlice): PreparedExplorerSnippet {
  if (slice.encoding === 'binary') {
    return {
      recordId: slice.recordId,
      encoding: 'binary',
      byteLength: slice.byteLength,
      sha256: slice.sha256,
      locator: slice.locator,
    };
  }
  return {
    recordId: slice.recordId,
    encoding: 'utf8',
    text: slice.text,
    locator: slice.locator,
    ...(slice.lines !== undefined ? { lines: slice.lines } : {}),
    ...(slice.truncated !== undefined ? { truncated: slice.truncated } : {}),
  };
}

/**
 * 정적 리포트(`report`)와 로컬 탐색 서버(`serve`)가 공유하는 읽기 전용 입력과
 * `diffCommits`/`diffPlatforms` 기반 `diffProvider`를 준비한다 (`UL-UI-001`, `UL-UI-006`, `UL-CLI-007`).
 */
export async function prepareExplorerInput(
  opts: PrepareExplorerInputOptions,
): Promise<PreparedExplorerInput> {
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const [recordSet, reviews, storedExplanations] = await Promise.all([
    store.loadCommitRecords(commit),
    store.loadReviews(commit),
    store.listExplanations(commit),
  ]);

  const explanations = storedExplanations.map(item => item.explanation);
  const review = reviewBehaviors({
    commit,
    behaviors: reviews.behaviors,
    evidence: recordSet.evidence,
    verifications: recordSet.verifications,
    links: reviews.links,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
  });

  const snippets: Record<string, PreparedExplorerSnippet> = {};
  if (opts.loadSnippets !== false) {
    const maxPreviewBytes = opts.maxSnippetBytes ?? 4096;
    const citedIds = collectCitedRecordIdsForReport(review, explanations);
    for (const recId of citedIds) {
      if (!recordSet.byId.has(recId)) continue;
      try {
        const slice = await store.readArtifactSlice(commit, recId, { maxPreviewBytes });
        snippets[recId] = sliceToPreparedSnippet(slice);
      } catch {
        // 외부 문서나 미존재 산출물은 리포트 전체를 중단하지 않고 주소만 노출한다.
      }
    }
  }

  const diffProvider = async (request: PreparedDiffRequest): Promise<DiffResult> => {
    if (request.mode === 'commit') {
      return diffCommits(store, request.baseCommit, request.headCommit);
    }
    return diffPlatforms(store, request.commit, request.platforms);
  };

  return {
    commit,
    store,
    review,
    records: recordSet.records,
    explanations,
    snippets,
    viewModelInput: {
      review,
      explanations,
      extraRecords: recordSet.records,
    },
    diffProvider,
  };
}

// ---------------------------------------------------------------------------
// 11. `runDogfoodCheck` (자기 적용 검증 헬퍼, `UL-ACC-003`)
// ---------------------------------------------------------------------------

export interface DogfoodCheckOptions {
  readonly targetRoot: string;
  readonly commit?: string;
}

export interface DogfoodCheckResult {
  readonly commit: string;
  readonly detectedLanguages: readonly string[];
  readonly specDocsCount: number;
  readonly specRequirementIds: readonly string[];
  readonly staticCodeRecordsCount: number;
  readonly suggestedBehaviorsCount: number;
  readonly ok: boolean;
}

/**
 * Unfold Lens 자체 저장소(또는 임의 대상)에 대해 작업 트리를 수정하지 않고
 * `doc/spec/` `UL-*` 명세 추출 + 정적 언어/코드/동작 후보 수집이 정상 동작하는지 점검한다 (`UL-ACC-003`).
 */
export async function runDogfoodCheck(opts: DogfoodCheckOptions): Promise<DogfoodCheckResult> {
  const store = openLensStore(opts.targetRoot);
  const commit = await store.resolveCommit(opts.commit ?? 'HEAD');
  const detectedLanguages = await detectLanguages(store, commit);
  const docRecords = await collectSpecDocRecords(store, commit);

  const specRequirementIds = Array.from(
    new Set(
      docRecords
        .map(d => d.at.specId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  ).sort();

  const runtime = await createAppRuntime({
    targetRoot: opts.targetRoot,
    discoverGlobalPlugins: false,
    readEnvConfigPlugins: false,
  });
  const context = createStoreAdapterContext(store, commit);

  let staticCodeRecordsCount = 0;
  let suggestedBehaviorsCount = 0;
  for (const adapter of runtime.adapterRegistry.getStaticAdapters()) {
    const det = await adapter.detect(context);
    if (!det.detected) continue;
    const res = await adapter.collect({ context });
    staticCodeRecordsCount += res.records.length;
    suggestedBehaviorsCount += res.suggestedBehaviors.length;
  }

  return {
    commit,
    detectedLanguages: detectedLanguages.map(l => l.language),
    specDocsCount: docRecords.length,
    specRequirementIds,
    staticCodeRecordsCount,
    suggestedBehaviorsCount,
    ok: detectedLanguages.length > 0 && staticCodeRecordsCount > 0 && docRecords.length > 0,
  };
}
