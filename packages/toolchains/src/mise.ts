import { readFile, realpath } from 'node:fs/promises';
import * as path from 'node:path';
import {
  SchemaError,
  ToolUnavailableError,
  type EnvConfigFile,
} from '@unfold-lens/core';
import type {
  DetectedToolchain,
  ResolvedToolchain,
  ToolchainProvider,
  ToolchainRequest,
} from '@unfold-lens/plugin-sdk';
import {
  getEnvDir,
  resolveCacheRoot,
  toFsPath,
} from '@unfold-lens/store';
import {
  parseMiseTomlTools,
  parseToolVersions,
  type MiseParseResult,
  type ToolVersionsParseResult,
} from './detector.js';
import {
  computeLockfileHashes,
  execCommand,
  isDirectory,
  isRegularFile,
  prependEnvPathList,
  probeToolVersion,
  readOptionalEnvConfig,
  type ExecCommandFn,
} from './utils.js';

const SAFE_MISE_TOOL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const SAFE_MISE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:@/*-]*$/;
const TERA_PATTERN = /\{\{|\{%|\}\}|%\}/;

export interface MiseIsolatedDirs {
  readonly dataDir: string;
  readonly stateDir: string;
  readonly cacheDir: string;
  readonly configDir: string;
}

export interface MiseProviderOptions {
  readonly exec?: ExecCommandFn;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly envConfig?: EnvConfigFile | null;
  /** 명시적 `<tool> -> <version>` 오버라이드 (대상 `mise.toml` 정적 파싱 결과보다 우선). */
  readonly tools?: Readonly<Record<string, string>>;
  /** 4종 `MISE_*_DIR` 명시 오버라이드 (전달된 경로는 항상 절대 경로로 정규화됨). */
  readonly dataDir?: string;
  readonly stateDir?: string;
  readonly cacheDir?: string;
  readonly configDir?: string;
  /**
   * 대상 저장소의 `mise.toml`을 신뢰해 `MISE_IGNORED_CONFIG_PATHS` 차단을 해제할지 여부.
   * **보안 기본값 `false`** (`#8` PoC-3: `mise exec`의 자동 신뢰로 인한 임의 Tera `exec()` 차단).
   */
  readonly trustTargetConfig?: boolean;
  /** `MISE_AUTO_INSTALL` 제어. 기본값 `false` (`MISE_AUTO_INSTALL=0`, 결정적 실행). */
  readonly autoInstall?: boolean;
  /** `MISE_OFFLINE=1` 오프라인 강제 모드. 기본값 `false`. */
  readonly offline?: boolean;
  /** `mise` 실행 파일 경로 오버라이드(기본 `'mise'`). */
  readonly miseExecutable?: string;
  /** `mise` 바이너리 부재 시에도 오류 대신 환경/명령만 구성할지 여부. 기본값 `false`. */
  readonly allowMissingMise?: boolean;
  readonly probeTimeoutMs?: number;
}

export interface MisePreparedPlan {
  readonly dirs: MiseIsolatedDirs;
  readonly toolSpecs: readonly string[];
  readonly parsedTools: Readonly<Record<string, string>>;
  readonly ignoredConfigPaths?: string;
  readonly miseTomlResult: MiseParseResult | null;
  readonly toolVersionsResult: ToolVersionsParseResult | null;
  readonly resolved: ResolvedToolchain;
}

/** 호스트 셸에서 주입된 `__MISE_*` 및 `MISE_SHELL` 키인지 판별한다 (`#8` PoC-3). */
export function isHostMiseEnvKey(
  key: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (/^__MISE_/i.test(key)) return true;
  if (platform === 'win32') {
    return key.toUpperCase() === 'MISE_SHELL';
  }
  return key === 'MISE_SHELL';
}

/**
 * 호스트 환경 변수에서 `__MISE_*`와 `MISE_SHELL`을 완전히 제거한 새 객체를 반환한다 (`#8` PoC-3).
 * (빈 문자열로 덮어쓰면 `mise`가 `__MISE_DIFF` 역직렬화 경고를 내므로 반드시 키를 삭제한다.)
 */
export function stripHostMiseEnv(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (isHostMiseEnvKey(key, platform)) continue;
    cleaned[key] = value;
  }
  return cleaned;
}

/**
 * `mise exec` 자식 프로세스 실행용 격리 환경 변수를 조합한다.
 * 호스트 `baseEnv`와 `resolvedEnv` 양쪽에서 `__MISE_*` 및 `MISE_SHELL`을 제거한다.
 */
export function buildMiseSpawnEnv(
  resolvedEnv: Readonly<Record<string, string>>,
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const cleanedBase = stripHostMiseEnv(baseEnv, platform);
  const cleanedOverlay = stripHostMiseEnv(resolvedEnv, platform);
  return {
    ...cleanedBase,
    ...cleanedOverlay,
  };
}

/**
 * 정적 파싱된 도구 맵에서 안전한 `mise exec` CLI 인자(`<tool>@<ver>`) 목록을 결정적으로 생성한다.
 * - deprecated `@system`, Tera 템플릿(`{{`), 선행 `-` 등 비안전 지정자는 차단한다.
 */
export function formatMiseToolSpecs(
  tools: Readonly<Record<string, string>>,
): { readonly specs: readonly string[]; readonly skipped: readonly string[] } {
  const specs: string[] = [];
  const skipped: string[] = [];

  for (const tool of Object.keys(tools).sort()) {
    const rawVer = tools[tool];
    const cleanTool = tool.trim();
    const cleanVer = rawVer.trim();

    if (cleanVer.toLowerCase() === 'system') {
      skipped.push(`${cleanTool}@system (deprecated; use ambient fallback)`);
      continue;
    }
    if (TERA_PATTERN.test(cleanTool) || TERA_PATTERN.test(cleanVer)) {
      skipped.push(`${cleanTool} (rejected Tera template)`);
      continue;
    }
    if (
      !SAFE_MISE_TOOL_PATTERN.test(cleanTool) ||
      !SAFE_MISE_VERSION_PATTERN.test(cleanVer) ||
      cleanTool.startsWith('-') ||
      cleanVer.startsWith('-')
    ) {
      throw new SchemaError(`Unsafe mise tool specifier: '${cleanTool}@${cleanVer}'`, {
        path: `tools.${cleanTool}`,
      });
    }
    specs.push(`${cleanTool}@${cleanVer}`);
  }

  return { specs, skipped };
}

function resolveAbsoluteMiseDir(
  rawDir: string | undefined,
  fallbackAbsDir: string,
  envKey: string,
): string {
  const trimmed = rawDir?.trim();
  if (!trimmed || trimmed.length === 0) {
    return path.resolve(fallbackAbsDir);
  }
  if (!path.isAbsolute(trimmed)) {
    throw new SchemaError(
      `${envKey} must be an absolute path to prevent target repository pollution: '${trimmed}'`,
      { path: envKey },
    );
  }
  return path.normalize(trimmed);
}

/**
 * `mise exec` 비수정·보안 격리 `ToolchainProvider` (`UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-005`, `UL-SAFE-005`).
 *
 * PoC-3(`#8`) 실증 결과를 모두 반영한다:
 * - `MISE_DATA_DIR`·`MISE_STATE_DIR`·`MISE_CACHE_DIR`·`MISE_CONFIG_DIR` 4종 모두 절대 경로 격리
 * - 호스트 `__MISE_*`·`MISE_SHELL` 제거 (`stripHostMiseEnv` / `buildMiseSpawnEnv`)
 * - 기본값 `MISE_IGNORED_CONFIG_PATHS=<targetRepo>` 설정으로 대상 `mise.toml`의 임의 Tera `exec()` 자동 실행 차단
 * - 정적 파싱한 `[tools]` / `.tool-versions`만 `mise exec <tool>@<ver> --` CLI 인자로 전달
 * - 결정적/오프라인 실행 제어(`MISE_AUTO_INSTALL=0`, 선택적 `MISE_OFFLINE=1`)
 * - deprecated `@system` 미사용 (`ambient` 폴백 권장)
 * - 대상 저장소에 `mise.toml`을 생성하지 않음
 */
export class MiseToolchainProvider implements ToolchainProvider {
  readonly name = 'mise' as const;
  private readonly options: MiseProviderOptions;
  private readonly execFn: ExecCommandFn;
  private readonly platform: NodeJS.Platform;
  private readonly probeTimeoutMs: number;

  constructor(options: MiseProviderOptions = {}) {
    this.options = options;
    this.execFn = options.exec ?? execCommand;
    this.platform = options.platform ?? process.platform;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 5_000;
  }

  async detect(targetRoot: string): Promise<DetectedToolchain | null> {
    const resolvedRoot = path.resolve(targetRoot);
    const declarationFiles: string[] = [];
    const notes: string[] = [];
    const versions: Record<string, string> = {};

    let miseTomlResult: MiseParseResult | null = null;
    for (const candidate of ['mise.toml', '.mise.toml'] as const) {
      const candidatePath = path.join(resolvedRoot, candidate);
      if (await isRegularFile(candidatePath)) {
        declarationFiles.push(candidate);
        if (miseTomlResult === null) {
          const content = await readFile(toFsPath(candidatePath), 'utf8').catch(() => '');
          miseTomlResult = parseMiseTomlTools(content);
          notes.push(...miseTomlResult.warnings);
          for (const [tool, ver] of Object.entries(miseTomlResult.tools)) {
            versions[tool] = ver;
          }
        }
      }
    }

    const toolVersionsPath = path.join(resolvedRoot, '.tool-versions');
    if (await isRegularFile(toolVersionsPath)) {
      declarationFiles.push('.tool-versions');
      const content = await readFile(toFsPath(toolVersionsPath), 'utf8').catch(() => '');
      const parsed = parseToolVersions(content);
      notes.push(...parsed.warnings);
      for (const [tool, ver] of Object.entries(parsed.tools)) {
        if (versions[tool] === undefined) {
          versions[tool] = ver;
        }
      }
    }

    if (declarationFiles.length === 0) {
      return null;
    }

    return {
      provider: this.name,
      declarationFiles,
      versions,
      ...(notes.length > 0 ? { notes } : {}),
    };
  }

  async preparePlan(req: ToolchainRequest): Promise<MisePreparedPlan> {
    const resolvedRoot = path.resolve(req.targetRoot);
    const realTargetRoot = await realpath(toFsPath(resolvedRoot)).catch(() => resolvedRoot);
    const effectiveBaseEnv = this.options.baseEnv ?? process.env;
    const limits: string[] = [];

    // 1. 절대 경로 `envBaseDir` 계산 (`resolveCacheRoot` 존중)
    let envBaseDir: string;
    if (req.envDir && req.envDir.trim().length > 0) {
      envBaseDir = path.isAbsolute(req.envDir)
        ? path.normalize(req.envDir)
        : path.resolve(resolvedRoot, req.envDir);
    } else {
      const effectiveEnvConfig =
        this.options.envConfig !== undefined
          ? this.options.envConfig
          : await readOptionalEnvConfig(resolvedRoot);
      const cacheRoot = resolveCacheRoot(resolvedRoot, effectiveEnvConfig, {
        platform: this.platform,
        env: effectiveBaseEnv,
      });
      envBaseDir = req.commit && req.platform
        ? getEnvDir(resolvedRoot, req.commit, req.platform, undefined, effectiveEnvConfig, {
            platform: this.platform,
            env: effectiveBaseEnv,
          })
        : path.join(cacheRoot, 'env', req.commit || 'unknown', req.platform || 'unknown');
    }

    // 2. 프로필 환경 변수에서 `__MISE_*` / `MISE_SHELL` 제거
    const profileEnv = req.profile?.env
      ? stripHostMiseEnv(req.profile.env, this.platform)
      : {};

    // 3. 4종 `MISE_*_DIR` 모두 절대 경로로 격리 (`#8` PoC-3 #1)
    const miseBaseDir = path.resolve(envBaseDir, 'mise');
    const dirs: MiseIsolatedDirs = {
      dataDir: resolveAbsoluteMiseDir(
        this.options.dataDir ?? profileEnv.MISE_DATA_DIR,
        path.join(miseBaseDir, 'data'),
        'MISE_DATA_DIR',
      ),
      stateDir: resolveAbsoluteMiseDir(
        this.options.stateDir ?? profileEnv.MISE_STATE_DIR,
        path.join(miseBaseDir, 'state'),
        'MISE_STATE_DIR',
      ),
      cacheDir: resolveAbsoluteMiseDir(
        this.options.cacheDir ?? profileEnv.MISE_CACHE_DIR,
        path.join(miseBaseDir, 'cache'),
        'MISE_CACHE_DIR',
      ),
      configDir: resolveAbsoluteMiseDir(
        this.options.configDir ?? profileEnv.MISE_CONFIG_DIR,
        path.join(miseBaseDir, 'config'),
        'MISE_CONFIG_DIR',
      ),
    };

    // 4. 대상 `mise.toml` / `.tool-versions` 정적 안전 파싱 (절대 실행하지 않음)
    let miseTomlResult: MiseParseResult | null = null;
    for (const candidate of ['mise.toml', '.mise.toml'] as const) {
      const filePath = path.join(resolvedRoot, candidate);
      if (await isRegularFile(filePath)) {
        const content = await readFile(toFsPath(filePath), 'utf8').catch(() => '');
        miseTomlResult = parseMiseTomlTools(content);
        break;
      }
    }

    let toolVersionsResult: ToolVersionsParseResult | null = null;
    const toolVersionsPath = path.join(resolvedRoot, '.tool-versions');
    if (await isRegularFile(toolVersionsPath)) {
      const content = await readFile(toFsPath(toolVersionsPath), 'utf8').catch(() => '');
      toolVersionsResult = parseToolVersions(content);
    }

    // 우선순위: 명시 `options.tools` > `mise.toml [tools]` > `.tool-versions`
    const parsedTools: Record<string, string> = {};
    if (toolVersionsResult) {
      for (const [k, v] of Object.entries(toolVersionsResult.tools)) {
        parsedTools[k] = v;
      }
      limits.push(...toolVersionsResult.warnings);
    }
    if (miseTomlResult) {
      for (const [k, v] of Object.entries(miseTomlResult.tools)) {
        parsedTools[k] = v;
      }
      limits.push(...miseTomlResult.warnings);
    }
    if (this.options.tools) {
      for (const [k, v] of Object.entries(this.options.tools)) {
        parsedTools[k] = v;
      }
    }

    const { specs, skipped } = formatMiseToolSpecs(parsedTools);
    for (const note of skipped) {
      limits.push(`Skipped mise tool specifier: ${note}`);
    }

    // 5. 격리 환경 변수 조립
    const env: Record<string, string> = {
      ...profileEnv,
      MISE_DATA_DIR: dirs.dataDir,
      MISE_STATE_DIR: dirs.stateDir,
      MISE_CACHE_DIR: dirs.cacheDir,
      MISE_CONFIG_DIR: dirs.configDir,
    };

    // 보안 기본값: `MISE_IGNORED_CONFIG_PATHS=<targetRepo>`로 대상 `mise.toml` Tera `exec()` 차단 (`#8` PoC-3 #3)
    let ignoredConfigPaths: string | undefined;
    if (this.options.trustTargetConfig !== true) {
      const ignoreEntries =
        realTargetRoot !== resolvedRoot
          ? [resolvedRoot, realTargetRoot]
          : [resolvedRoot];
      ignoredConfigPaths = prependEnvPathList(
        ignoreEntries,
        profileEnv.MISE_IGNORED_CONFIG_PATHS,
        this.platform,
      );
      env.MISE_IGNORED_CONFIG_PATHS = ignoredConfigPaths;
    } else {
      limits.push(
        '주의: trustTargetConfig=true로 대상 저장소 mise.toml 차단이 비활성화되었습니다.',
      );
    }

    // 결정적/오프라인 제어 (`MISE_AUTO_INSTALL=0` 기본, `MISE_OFFLINE=1` 선택)
    const offline =
      this.options.offline === true || profileEnv.MISE_OFFLINE === '1';
    if (offline) {
      env.MISE_OFFLINE = '1';
      env.MISE_AUTO_INSTALL = this.options.autoInstall === true ? '1' : '0';
    } else if (this.options.autoInstall === true) {
      env.MISE_AUTO_INSTALL = '1';
    } else if (this.options.autoInstall === false || profileEnv.MISE_AUTO_INSTALL === undefined) {
      env.MISE_AUTO_INSTALL = '0';
    }

    // 6. `mise --version` 조회 (격리 4종 디렉터리 + `__MISE_*` 제거 상태에서 실행) 및 lockfileHashes 계산
    const miseBin = this.options.miseExecutable ?? 'mise';
    const spawnEnv = buildMiseSpawnEnv(env, effectiveBaseEnv, this.platform);

    const [miseVersion, lockfileHashes] = await Promise.all([
      probeToolVersion(miseBin, ['--version'], {
        cwd: resolvedRoot,
        env: spawnEnv,
        timeoutMs: this.probeTimeoutMs,
        platform: this.platform,
        exec: this.execFn,
        label: 'mise',
      }),
      computeLockfileHashes(resolvedRoot),
    ]);

    if (miseVersion === null && !this.options.allowMissingMise) {
      throw new ToolUnavailableError(`mise executable '${miseBin}' was not found on PATH`, {
        tool: 'mise',
      });
    }

    const toolchains: Record<string, string> = {};
    if (miseVersion !== null) {
      toolchains.mise = miseVersion;
    }

    // `MISE_DATA_DIR/installs/<tool>/<ver>`에 이미 설치된 도구가 있으면 실제 버전을 안전 조회한다.
    if (miseVersion !== null && specs.length > 0) {
      for (const spec of specs) {
        const atIdx = spec.lastIndexOf('@');
        const toolName = spec.slice(0, atIdx);
        const toolVer = spec.slice(atIdx + 1);
        const installPath = path.join(dirs.dataDir, 'installs', toolName, toolVer);
        if (await isDirectory(installPath)) {
          const probeCmd = toolName === 'nodejs' ? 'node' : toolName;
          const probed = await probeToolVersion(
            miseBin,
            ['exec', spec, '--', probeCmd, '--version'],
            {
              cwd: resolvedRoot,
              env: spawnEnv,
              timeoutMs: this.probeTimeoutMs,
              platform: this.platform,
              exec: this.execFn,
              label: probeCmd,
            },
          );
          toolchains[toolName] = probed ?? toolVer;
        }
      }
    }

    // 7. `mise exec <tool>@<ver> --` 명령 접두사 구성 (`@system` 배제)
    const commandPrefix =
      specs.length > 0
        ? [miseBin, 'exec', ...specs, '--']
        : [miseBin, 'exec', '--'];

    if (specs.length === 0) {
      limits.push(
        'mise.toml/.tool-versions에서 정적 추출된 고정 도구 버전이 없습니다(deprecated @system 제외).',
      );
    }

    const resolved: ResolvedToolchain = {
      provider: this.name,
      env,
      commandPrefix,
      toolchains,
      lockfileHashes,
      ...(limits.length > 0 ? { limits } : {}),
    };

    return {
      dirs,
      toolSpecs: specs,
      parsedTools,
      ...(ignoredConfigPaths !== undefined ? { ignoredConfigPaths } : {}),
      miseTomlResult,
      toolVersionsResult,
      resolved,
    };
  }

  async prepare(req: ToolchainRequest): Promise<ResolvedToolchain> {
    const plan = await this.preparePlan(req);
    return plan.resolved;
  }
}

export function createMiseToolchainProvider(
  options?: MiseProviderOptions,
): MiseToolchainProvider {
  return new MiseToolchainProvider(options);
}
