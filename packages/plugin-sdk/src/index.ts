import {
  EnvironmentError,
  type Behavior,
  type BuildRecord,
  type CodeRecord,
  type DocRecord,
  type EnvProfile,
  type ExecutionEnvironment,
  type ImplementationSearch,
  type IndexRecord,
  type ObservationRecord,
  type ProofRecord,
  type RunRecord,
  type ScenarioFile,
  type VerificationRecord,
} from '@unfold-lens/core';

/** 외부·내부 플러그인 계약 API 버전 (`UL-ARCH-016`, `UL-COL-005`). */
export const PLUGIN_API_VERSION = 1 as const;
export type PluginApiVersion = typeof PLUGIN_API_VERSION;

// ---------------------------------------------------------------------------
// ToolchainProvider 계약 ([01-system-architecture.md] 3절, [04-collectors-and-runners.md] 4절)
// ---------------------------------------------------------------------------

export type BuiltinToolchainProviderName = 'ambient' | 'uv' | 'mise';
export type ToolchainProviderName = BuiltinToolchainProviderName | (string & {});

export interface DetectedToolchain {
  readonly provider: ToolchainProviderName;
  readonly language?: string;
  readonly declarationFiles: readonly string[];
  readonly versions?: Readonly<Record<string, string>>;
  readonly notes?: readonly string[];
}

export interface ToolchainRequest {
  readonly targetRoot: string;
  readonly commit: string;
  readonly platform: string;
  readonly envDir: string;
  readonly toolsCacheDir: string;
  readonly profile?: EnvProfile;
  readonly extraPackages?: readonly string[];
}

export interface ResolvedToolchain {
  readonly provider: ToolchainProviderName;
  readonly env: Readonly<Record<string, string>>;
  readonly commandPrefix?: readonly string[];
  readonly toolchains: Readonly<Record<string, string>>;
  readonly lockfileHashes: Readonly<Record<string, string>>;
  readonly limits?: readonly string[];
}

export interface ToolchainProvider {
  readonly name: ToolchainProviderName;
  detect(targetRoot: string): Promise<DetectedToolchain | null>;
  prepare(req: ToolchainRequest): Promise<ResolvedToolchain>;
}

// ---------------------------------------------------------------------------
// Runner 계약 ([01-system-architecture.md] 3절, [04-collectors-and-runners.md] 2절)
// ---------------------------------------------------------------------------

export type RunnerKind = 'local' | 'import' | 'container' | 'remote';

export interface RunnerAvailability {
  readonly kind: RunnerKind;
  readonly available: boolean;
  readonly reason?: string;
  readonly platform?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface ExecutionRequest {
  readonly targetRoot: string;
  readonly commit: string;
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly allowedEnvKeys?: readonly string[];
  readonly timeoutMs?: number;
  readonly outputDir: string;
  readonly stdoutPath?: string;
  readonly stderrPath?: string;
  readonly network?: 'none' | 'default';
  readonly platform?: string;
  readonly containerImage?: string;
  readonly profile?: EnvProfile;
  readonly toolchain?: ResolvedToolchain;
}

export interface ExecutionResult {
  readonly exitCode: number | null;
  readonly signal?: string | null;
  readonly timedOut: boolean;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly stdoutPath: string;
  readonly stderrPath: string;
  readonly environment: ExecutionEnvironment;
  readonly recordedEnv: Readonly<Record<string, string>>;
  readonly limits: readonly string[];
}

export interface ChannelRequest {
  readonly protocol: 'dap' | 'lsp';
  readonly targetRoot: string;
  readonly commit: string;
  readonly command: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly port?: number;
  readonly logDir?: string;
  readonly timeoutMs?: number;
}

export interface InteractiveChannel {
  readonly protocol: 'dap' | 'lsp';
  readonly transport: 'stdio' | 'tcp';
  readonly port?: number;
  send(message: Readonly<Record<string, unknown>>): Promise<void>;
  onMessage(handler: (message: Readonly<Record<string, unknown>>) => void): () => void;
  close(): Promise<void>;
}

export interface Runner {
  readonly kind: RunnerKind;
  readonly name?: string;
  probe(): Promise<RunnerAvailability>;
  execute(req: ExecutionRequest): Promise<ExecutionResult>;
  openChannel?(req: ChannelRequest): Promise<InteractiveChannel>;
}

// ---------------------------------------------------------------------------
// Adapter 계약 ([04-collectors-and-runners.md] 5절)
// ---------------------------------------------------------------------------

export interface AdapterContext {
  readonly targetRoot: string;
  readonly commit: string;
  readonly platform: string;
  readonly runner?: Runner;
  readonly toolchain?: ResolvedToolchain;
  readonly toolsCacheDir?: string;
  readonly readCommitFile: (posixPath: string) => Promise<string>;
}

export interface AdapterDetection {
  readonly detected: boolean;
  readonly language: string;
  readonly entryPoints?: readonly string[];
  readonly confidence?: 'high' | 'medium' | 'low';
  readonly notes?: readonly string[];
}

export type StaticFallbackStage = 'scip' | 'lsp' | 'text-search' | 'source-read';

export interface StaticCollectionRequest {
  readonly context: AdapterContext;
  readonly behaviorIds?: readonly string[];
  readonly preferredStage?: StaticFallbackStage;
}

export interface StaticCollectionResult {
  readonly stage: StaticFallbackStage;
  readonly records: readonly (IndexRecord | CodeRecord | DocRecord)[];
  readonly suggestedBehaviors: readonly Behavior[];
  readonly implementationSearches: readonly ImplementationSearch[];
  readonly limits: readonly string[];
}

export interface StaticAdapter {
  readonly kind: 'static';
  readonly name: string;
  readonly languages: readonly string[];
  detect(context: AdapterContext): Promise<AdapterDetection>;
  collect(req: StaticCollectionRequest): Promise<StaticCollectionResult>;
}

export type DynamicFallbackStage = 'appmap' | 'dap' | 'runtime-trace' | 'process-boundary';

export interface DynamicCollectionRequest {
  readonly context: AdapterContext;
  readonly scenario: ScenarioFile;
  readonly buildConfiguration?: string;
  readonly preferredStage?: DynamicFallbackStage;
}

export interface DynamicCollectionResult {
  readonly stage: DynamicFallbackStage;
  readonly records: readonly (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[];
  readonly limits: readonly string[];
}

export interface DynamicAdapter {
  readonly kind: 'dynamic';
  readonly name: string;
  readonly languages: readonly string[];
  detect(context: AdapterContext): Promise<AdapterDetection>;
  collect(req: DynamicCollectionRequest): Promise<DynamicCollectionResult>;
}

export interface ProofCollectionRequest {
  readonly context: AdapterContext;
  readonly modules?: readonly string[];
  readonly theorems?: readonly string[];
}

export interface ProofCollectionResult {
  readonly records: readonly (RunRecord | ProofRecord | ObservationRecord)[];
  readonly limits: readonly string[];
}

export interface ProofAdapter {
  readonly kind: 'proof';
  readonly name: string;
  readonly languages: readonly string[];
  detect(context: AdapterContext): Promise<AdapterDetection>;
  collect(req: ProofCollectionRequest): Promise<ProofCollectionResult>;
}

export type Adapter = StaticAdapter | DynamicAdapter | ProofAdapter;

// ---------------------------------------------------------------------------
// 플러그인 등록 계약 ([04-collectors-and-runners.md] 3절)
// ---------------------------------------------------------------------------

export interface PluginRegistry {
  registerRunner(runner: Runner): void;
  registerToolchainProvider(provider: ToolchainProvider): void;
  registerAdapter(adapter: Adapter): void;
}

export interface UnfoldLensPlugin {
  readonly name: string;
  readonly version: string;
  readonly pluginApiVersion: PluginApiVersion;
  register(registry: PluginRegistry): void | Promise<void>;
}

export function isCompatiblePluginApiVersion(version: unknown): version is PluginApiVersion {
  return version === PLUGIN_API_VERSION;
}

/**
 * 동적 `import()`로 로드한 플러그인 모듈의 API 버전과 필수 계약을 검증한다 (`UL-COL-005`).
 * 위반 시 `EnvironmentError`(종료 코드 5)를 던진다.
 */
export function assertValidPlugin(plugin: unknown): asserts plugin is UnfoldLensPlugin {
  if (plugin === null || typeof plugin !== 'object' || Array.isArray(plugin)) {
    throw new EnvironmentError('Unfold Lens plugin module must export a plugin object');
  }
  const candidate = plugin as Record<string, unknown>;
  if (!isCompatiblePluginApiVersion(candidate.pluginApiVersion)) {
    throw new EnvironmentError(
      `Incompatible pluginApiVersion: expected ${PLUGIN_API_VERSION}, got ${String(candidate.pluginApiVersion)}`,
      { details: { expected: PLUGIN_API_VERSION, actual: candidate.pluginApiVersion } },
    );
  }
  if (typeof candidate.name !== 'string' || candidate.name.trim().length === 0) {
    throw new EnvironmentError('Unfold Lens plugin must provide a non-empty name');
  }
  if (typeof candidate.version !== 'string' || candidate.version.trim().length === 0) {
    throw new EnvironmentError('Unfold Lens plugin must provide a non-empty version');
  }
  if (typeof candidate.register !== 'function') {
    throw new EnvironmentError(`Unfold Lens plugin '${candidate.name}' must export a register(registry) function`);
  }
}
