import * as path from 'node:path';
import {
  EnvironmentError,
  ToolUnavailableError,
  type EnvConfigFile,
  type EnvProfile,
} from '@unfold-lens/core';
import type {
  DetectedToolchain,
  ResolvedToolchain,
  ToolchainProvider,
  ToolchainProviderName,
  ToolchainRequest,
} from '@unfold-lens/plugin-sdk';
import {
  getDefaultToolsCacheDir,
  getEnvDir,
  getHostPlatform,
  resolveCacheRoot,
  type PathPlatformOptions,
} from '@unfold-lens/store';
import {
  AmbientToolchainProvider,
  type AmbientProviderOptions,
} from './ambient.js';
import {
  detectEnvironment,
  type DetectEnvironmentOptions,
  type EnvironmentDetectionResult,
  type ResolutionStage,
} from './detector.js';
import {
  MiseToolchainProvider,
  type MiseProviderOptions,
} from './mise.js';
import {
  UvToolchainProvider,
  type UvProviderOptions,
} from './uv.js';
import {
  computeLockfileHashes,
  readOptionalEnvConfig,
} from './utils.js';

export interface ToolchainManagerOptions {
  readonly ambientOptions?: AmbientProviderOptions;
  readonly uvOptions?: UvProviderOptions;
  readonly miseOptions?: MiseProviderOptions;
  /** 추가(또는 교체) 등록할 `ToolchainProvider` 목록. */
  readonly providers?: readonly ToolchainProvider[];
  readonly pathOptions?: PathPlatformOptions;
}

export interface ResolveToolchainOptions {
  readonly targetRoot: string;
  readonly commit: string;
  readonly platform?: string;
  readonly envDir?: string;
  readonly toolsCacheDir?: string;
  readonly envConfig?: EnvConfigFile | null;
  readonly profileName?: string;
  readonly profile?: EnvProfile;
  readonly provider?: ToolchainProviderName | 'auto';
  readonly runner?: 'local' | 'container' | 'remote';
  readonly preferDeclarativeIsolation?: boolean;
  readonly extraPackages?: readonly string[];
  /**
   * 자동 선택된 프로바이더가 `ToolUnavailableError`를 던질 때 `ambient`로 안전 강등할지 여부.
   * 기본값 `true` (`UL-ARCH-011`). 명시적 프로바이더 지정 시에는 강등하지 않고 오류를 전파한다.
   */
  readonly fallbackToAmbientOnUnavailable?: boolean;
}

export interface ToolchainResolution {
  readonly stage: ResolutionStage;
  readonly detection: EnvironmentDetectionResult;
  readonly provider: ToolchainProvider;
  readonly resolved: ResolvedToolchain;
  readonly envDir: string;
  readonly toolsCacheDir: string;
  readonly profile?: EnvProfile;
  readonly pluginDetections: readonly DetectedToolchain[];
}

const BUILTIN_PROVIDER_NAMES = new Set<string>(['ambient', 'uv', 'mise']);

function assertValidToolchainProvider(provider: ToolchainProvider): void {
  if (
    provider === null ||
    typeof provider !== 'object' ||
    typeof provider.name !== 'string' ||
    provider.name.trim().length === 0 ||
    typeof provider.detect !== 'function' ||
    typeof provider.prepare !== 'function'
  ) {
    throw new EnvironmentError(
      'ToolchainProvider must provide a non-empty name, detect(targetRoot), and prepare(req)',
    );
  }
}

/**
 * 4단계 우선순위 해결과 내장(`ambient`, `uv`, `mise`) + 플러그인 등록 `ToolchainProvider`를
 * 조합하는 오케스트레이터 (`UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-005`).
 */
export class ToolchainManager {
  private readonly providers = new Map<ToolchainProviderName, ToolchainProvider>();
  private readonly customProviderOrder: ToolchainProviderName[] = [];
  private readonly pathOptions: PathPlatformOptions;

  constructor(options: ToolchainManagerOptions = {}) {
    this.pathOptions = options.pathOptions ?? {};

    // 1차 기본 내장 프로바이더 3종 등록
    this.registerProvider(new AmbientToolchainProvider(options.ambientOptions));
    this.registerProvider(new UvToolchainProvider(options.uvOptions));
    this.registerProvider(new MiseToolchainProvider(options.miseOptions));

    for (const provider of options.providers ?? []) {
      this.registerProvider(provider);
    }
  }

  /**
   * 내장 또는 외부 플러그인 `ToolchainProvider`를 등록한다 (`PluginRegistry.registerToolchainProvider` 연동).
   */
  registerProvider(provider: ToolchainProvider): void {
    assertValidToolchainProvider(provider);
    const name = provider.name;
    this.providers.set(name, provider);
    if (!BUILTIN_PROVIDER_NAMES.has(name) && !this.customProviderOrder.includes(name)) {
      this.customProviderOrder.push(name);
    }
  }

  hasProvider(name: ToolchainProviderName): boolean {
    return this.providers.has(name);
  }

  getProvider(name: ToolchainProviderName): ToolchainProvider | undefined {
    return this.providers.get(name);
  }

  listProviders(): readonly ToolchainProvider[] {
    return Array.from(this.providers.values());
  }

  /**
   * 대상 저장소의 4단계 환경 감지를 수행한다.
   */
  async detect(
    targetRoot: string,
    options: DetectEnvironmentOptions = {},
  ): Promise<EnvironmentDetectionResult> {
    return detectEnvironment(targetRoot, options);
  }

  /**
   * 4단계 우선순위로 프로바이더를 선택·준비하고 `toolchains` 버전과 `lockfileHashes`를 포함한
   * `ResolvedToolchain`을 반환한다 (`UL-TOOL-002`, `UL-TOOL-005`).
   */
  async resolve(options: ResolveToolchainOptions): Promise<ToolchainResolution> {
    const resolvedRoot = path.resolve(options.targetRoot);
    const envConfig =
      options.envConfig !== undefined
        ? options.envConfig
        : await readOptionalEnvConfig(resolvedRoot);

    const detection = await detectEnvironment(resolvedRoot, {
      envConfig,
      ...(options.profileName !== undefined ? { profileName: options.profileName } : {}),
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
      ...(options.runner !== undefined ? { runner: options.runner } : {}),
      ...(options.preferDeclarativeIsolation !== undefined
        ? { preferDeclarativeIsolation: options.preferDeclarativeIsolation }
        : {}),
    });

    const activeProfile = options.profile ?? detection.steps.envConfig.profile;
    const hostPlatform = getHostPlatform(this.pathOptions.platform, process.arch);
    const targetPlatform = options.platform ?? activeProfile?.platform ?? hostPlatform;

    let envDir: string;
    if (options.envDir !== undefined && options.envDir.trim().length > 0) {
      envDir = path.isAbsolute(options.envDir)
        ? path.normalize(options.envDir)
        : path.resolve(resolvedRoot, options.envDir);
    } else {
      const cacheRoot = resolveCacheRoot(resolvedRoot, envConfig, this.pathOptions);
      envDir = options.commit && targetPlatform
        ? getEnvDir(resolvedRoot, options.commit, targetPlatform, undefined, envConfig, this.pathOptions)
        : path.join(cacheRoot, 'env', options.commit, targetPlatform);
    }

    const toolsCacheDir =
      options.toolsCacheDir !== undefined && options.toolsCacheDir.trim().length > 0
        ? path.resolve(options.toolsCacheDir)
        : getDefaultToolsCacheDir(this.pathOptions);

    // 커스텀 플러그인 프로바이더 감지 수집
    const pluginDetections: DetectedToolchain[] = [];
    for (const customName of this.customProviderOrder) {
      const customProvider = this.providers.get(customName);
      if (!customProvider) continue;
      const detected = await customProvider.detect(resolvedRoot);
      if (detected !== null) {
        pluginDetections.push(detected);
      }
    }

    const explicitProviderName =
      options.provider !== undefined && options.provider !== 'auto'
        ? options.provider
        : detection.steps.envConfig.explicitProvider;
    const isExplicitSelection = explicitProviderName !== undefined;

    let stage: ResolutionStage = detection.selectedStage;
    let chosenName: ToolchainProviderName;

    if (explicitProviderName !== undefined) {
      chosenName = explicitProviderName;
      stage = 'env-config';
    } else if (detection.selectedStage === 'declarative-isolation') {
      // 선언적 격리 환경(예: flake.nix)을 다루는 커스텀 플러그인이 있으면 우선 선택
      chosenName = pluginDetections[0]?.provider ?? 'ambient';
    } else if (detection.selectedStage === 'version-files') {
      if (detection.selectedProvider === 'ambient' && pluginDetections.length > 0) {
        chosenName = pluginDetections[0].provider;
      } else {
        chosenName = detection.selectedProvider;
      }
    } else if (pluginDetections.length > 0) {
      stage = 'version-files';
      chosenName = pluginDetections[0].provider;
    } else {
      chosenName = 'ambient';
    }

    let provider = this.providers.get(chosenName);
    if (!provider) {
      throw new EnvironmentError(
        `ToolchainProvider '${chosenName}' is not registered`,
        {
          details: {
            requestedProvider: chosenName,
            availableProviders: Array.from(this.providers.keys()),
          },
        },
      );
    }

    const request: ToolchainRequest = {
      targetRoot: resolvedRoot,
      commit: options.commit,
      platform: targetPlatform,
      envDir,
      toolsCacheDir,
      ...(activeProfile !== undefined ? { profile: activeProfile } : {}),
      ...(options.extraPackages !== undefined ? { extraPackages: options.extraPackages } : {}),
    };

    const extraLimits: string[] = [];
    if (stage === 'declarative-isolation' && detection.declarativeFiles.length > 0) {
      extraLimits.push(
        `선언적 격리 환경(${detection.declarativeFiles.join(', ')})이 감지되었습니다.`,
      );
    }

    let resolved: ResolvedToolchain;
    const allowDegrade =
      !isExplicitSelection && (options.fallbackToAmbientOnUnavailable ?? true);

    try {
      if (provider instanceof MiseToolchainProvider && allowDegrade) {
        const plan = await provider.preparePlan(request);
        if (
          plan.toolSpecs.length > 0 &&
          plan.installedToolSpecs.length === 0 &&
          plan.resolved.env.MISE_AUTO_INSTALL !== '1'
        ) {
          throw new ToolUnavailableError(
            `None of the pinned mise tools (${plan.missingToolSpecs.join(', ')}) are installed in MISE_DATA_DIR (${plan.dirs.dataDir}) and MISE_AUTO_INSTALL=0`,
            { tool: 'mise', details: { missingToolSpecs: plan.missingToolSpecs, dataDir: plan.dirs.dataDir } },
          );
        }
        resolved = plan.resolved;
      } else {
        resolved = await provider.prepare(request);
      }
    } catch (err) {
      if (allowDegrade && err instanceof ToolUnavailableError && provider.name !== 'ambient') {
        const ambient = this.providers.get('ambient');
        if (!ambient) throw err;
        extraLimits.push(
          `자동 선택된 '${provider.name}' 프로바이더 실행 도구를 찾지 못해 ambient로 강등했습니다: ${err.message}`,
        );
        provider = ambient;
        resolved = await ambient.prepare(request);
      } else {
        throw err;
      }
    }

    // `UL-TOOL-005`: 플러그인 프로바이더가 일부 lockfileHashes를 생략했더라도 표준 lockfile 해시를 보장한다.
    const baselineLockfiles = await computeLockfileHashes(resolvedRoot);
    const mergedLockfileHashes: Record<string, string> = {
      ...baselineLockfiles,
      ...resolved.lockfileHashes,
    };

    const mergedLimits = [
      ...(resolved.limits ?? []),
      ...extraLimits,
    ];

    const finalResolved: ResolvedToolchain = {
      ...resolved,
      lockfileHashes: mergedLockfileHashes,
      ...(mergedLimits.length > 0 ? { limits: mergedLimits } : {}),
    };

    return {
      stage,
      detection,
      provider,
      resolved: finalResolved,
      envDir,
      toolsCacheDir,
      ...(activeProfile !== undefined ? { profile: activeProfile } : {}),
      pluginDetections,
    };
  }

  /** `ToolchainRequest`로 바로 `ResolvedToolchain`을 해결한다. */
  async prepare(
    req: ToolchainRequest,
    options: Omit<
      ResolveToolchainOptions,
      'targetRoot' | 'commit' | 'platform' | 'envDir' | 'toolsCacheDir' | 'profile' | 'extraPackages'
    > = {},
  ): Promise<ResolvedToolchain> {
    const result = await this.resolve({
      ...options,
      targetRoot: req.targetRoot,
      commit: req.commit,
      platform: req.platform,
      envDir: req.envDir,
      toolsCacheDir: req.toolsCacheDir,
      ...(req.profile !== undefined ? { profile: req.profile } : {}),
      ...(req.extraPackages !== undefined ? { extraPackages: req.extraPackages } : {}),
    });
    return result.resolved;
  }
}

export function createToolchainManager(options?: ToolchainManagerOptions): ToolchainManager {
  return new ToolchainManager(options);
}
