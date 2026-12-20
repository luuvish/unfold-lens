import { lstat, readdir, readFile, readlink, realpath } from 'node:fs/promises';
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
  /**
   * 격리 `MISE_DATA_DIR`에 고정 도구가 없고 `autoInstall=false`일 때,
   * 호스트의 기존 `mise` 설치 디렉터리(`$MISE_DATA_DIR` 또는 `~/.local/share/mise`)를 읽기 전용으로 재사용할지 여부.
   * 기본값 `true` (`MISE_STATE_DIR`/`CACHE`/`CONFIG` 및 `MISE_IGNORED_CONFIG_PATHS` 격리는 항상 유지).
   */
  readonly reuseHostInstalls?: boolean;
  readonly probeTimeoutMs?: number;
}

export interface MisePreparedPlan {
  readonly dirs: MiseIsolatedDirs;
  readonly toolSpecs: readonly string[];
  /** 선택된 `MISE_DATA_DIR`에서 실제로 설치가 확인된 도구 지정자 목록(정확 버전 해석 포함). */
  readonly installedToolSpecs: readonly string[];
  /** `MISE_DATA_DIR`에서 설치를 찾지 못한 도구 지정자 목록. */
  readonly missingToolSpecs: readonly string[];
  /** 호스트의 기존 `MISE_DATA_DIR`을 읽기 전용으로 재사용했는지 여부. */
  readonly reusedHostDataDir: boolean;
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

/** 호스트 사용자의 기존 `mise` 데이터 디렉터리(`installs/` 포함) 후보를 계산한다. */
export function resolveHostMiseDataDir(
  baseEnv: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const envDataDir = baseEnv.MISE_DATA_DIR?.trim();
  if (envDataDir && path.isAbsolute(envDataDir)) {
    return path.normalize(envDataDir);
  }
  const xdgDataHome = baseEnv.XDG_DATA_HOME?.trim();
  if (xdgDataHome && path.isAbsolute(xdgDataHome)) {
    return path.join(path.normalize(xdgDataHome), 'mise');
  }
  if (platform === 'win32') {
    const localAppData = baseEnv.LOCALAPPDATA?.trim();
    if (localAppData && path.isAbsolute(localAppData)) {
      return path.join(path.normalize(localAppData), 'mise');
    }
    const userProfile = baseEnv.USERPROFILE?.trim();
    if (userProfile && path.isAbsolute(userProfile)) {
      return path.join(path.normalize(userProfile), '.local', 'share', 'mise');
    }
    return null;
  }
  const home = baseEnv.HOME?.trim();
  if (home && path.isAbsolute(home)) {
    return path.join(path.normalize(home), '.local', 'share', 'mise');
  }
  return null;
}

function compareSemverDesc(a: string, b: string): number {
  const partsA = a.split(/[.-]/).map(seg => (/^\d+$/.test(seg) ? Number.parseInt(seg, 10) : seg));
  const partsB = b.split(/[.-]/).map(seg => (/^\d+$/.test(seg) ? Number.parseInt(seg, 10) : seg));
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const x = partsA[i];
    const y = partsB[i];
    if (x === undefined && y === undefined) return 0;
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    if (typeof x === 'number' && typeof y === 'number' && x !== y) {
      return y - x;
    }
    const sx = String(x);
    const sy = String(y);
    if (sx !== sy) return sy.localeCompare(sx);
  }
  return 0;
}

/**
 * `dataDir/installs/<tool>`에서 요청된 버전(정확 버전 또는 `24` 같은 메이저/마이너 접두 심볼릭 링크)이
 * 실제로 설치돼 있는지 확인하고, 가능하면 정확한 설치 버전 문자열을 반환한다.
 */
async function resolveInstalledMiseVersion(
  dataDir: string,
  toolName: string,
  requestedVer: string,
): Promise<string | null> {
  const toolInstallsDir = path.join(dataDir, 'installs', toolName);
  const directPath = path.join(toolInstallsDir, requestedVer);

  if (await isDirectory(directPath)) {
    try {
      const linkInfo = await lstat(toFsPath(directPath));
      if (linkInfo.isSymbolicLink()) {
        const target = await readlink(toFsPath(directPath));
        if (!path.isAbsolute(target)) {
          const resolved = path.resolve(toolInstallsDir, target);
          if (path.dirname(resolved) === path.resolve(toolInstallsDir)) {
            const base = path.basename(resolved);
            if (SAFE_MISE_VERSION_PATTERN.test(base)) {
              return base;
            }
          }
        }
      }
    } catch {
      // 읽기 실패 시 요청 버전을 그대로 유지한다.
    }
    return requestedVer;
  }

  let entries: string[];
  try {
    entries = await readdir(toFsPath(toolInstallsDir));
  } catch {
    return null;
  }

  const prefix = `${requestedVer}.`;
  const candidates: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith('.') || !entry.startsWith(prefix)) continue;
    if (await isDirectory(path.join(toolInstallsDir, entry))) {
      candidates.push(entry);
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort(compareSemverDesc);
  return candidates[0];
}

interface MiseInstallScan {
  readonly installedSpecs: readonly string[];
  readonly missingSpecs: readonly string[];
  readonly resolvedByTool: Readonly<Record<string, string>>;
}

async function scanInstalledMiseSpecs(
  dataDir: string,
  specs: readonly string[],
): Promise<MiseInstallScan> {
  const installedSpecs: string[] = [];
  const missingSpecs: string[] = [];
  const resolvedByTool: Record<string, string> = {};

  for (const spec of specs) {
    const atIdx = spec.lastIndexOf('@');
    const toolName = spec.slice(0, atIdx);
    const toolVer = spec.slice(atIdx + 1);
    const installedVer = await resolveInstalledMiseVersion(dataDir, toolName, toolVer);
    if (installedVer !== null) {
      installedSpecs.push(`${toolName}@${installedVer}`);
      resolvedByTool[toolName] = installedVer;
    } else {
      missingSpecs.push(spec);
    }
  }

  return { installedSpecs, missingSpecs, resolvedByTool };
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
    const explicitDataDir =
      this.options.dataDir !== undefined || profileEnv.MISE_DATA_DIR !== undefined;
    const initialDataDir = resolveAbsoluteMiseDir(
      this.options.dataDir ?? profileEnv.MISE_DATA_DIR,
      path.join(miseBaseDir, 'data'),
      'MISE_DATA_DIR',
    );
    const isolatedStateDir = resolveAbsoluteMiseDir(
      this.options.stateDir ?? profileEnv.MISE_STATE_DIR,
      path.join(miseBaseDir, 'state'),
      'MISE_STATE_DIR',
    );
    const isolatedCacheDir = resolveAbsoluteMiseDir(
      this.options.cacheDir ?? profileEnv.MISE_CACHE_DIR,
      path.join(miseBaseDir, 'cache'),
      'MISE_CACHE_DIR',
    );
    const isolatedConfigDir = resolveAbsoluteMiseDir(
      this.options.configDir ?? profileEnv.MISE_CONFIG_DIR,
      path.join(miseBaseDir, 'config'),
      'MISE_CONFIG_DIR',
    );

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

    // 4b. 격리 `MISE_DATA_DIR` 및(필요 시) 호스트 `mise` 설치 디렉터리 읽기 전용 탐색
    const autoInstallEnabled = this.options.autoInstall === true;
    let effectiveDataDir = initialDataDir;
    let reusedHostDataDir = false;
    let installScan = await scanInstalledMiseSpecs(effectiveDataDir, specs);

    if (
      !explicitDataDir &&
      !autoInstallEnabled &&
      this.options.reuseHostInstalls !== false &&
      specs.length > 0 &&
      installScan.installedSpecs.length === 0
    ) {
      const hostDataDir = resolveHostMiseDataDir(effectiveBaseEnv, this.platform);
      if (
        hostDataDir !== null &&
        path.resolve(hostDataDir) !== path.resolve(initialDataDir) &&
        (await isDirectory(path.join(hostDataDir, 'installs')))
      ) {
        const hostScan = await scanInstalledMiseSpecs(hostDataDir, specs);
        if (hostScan.installedSpecs.length > 0) {
          effectiveDataDir = hostDataDir;
          reusedHostDataDir = true;
          installScan = hostScan;
        }
      }
    }

    const dirs: MiseIsolatedDirs = {
      dataDir: effectiveDataDir,
      stateDir: isolatedStateDir,
      cacheDir: isolatedCacheDir,
      configDir: isolatedConfigDir,
    };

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

    // 결정적/오프라인 제어 (`MISE_AUTO_INSTALL=0` 기본; 호스트 MISE_DATA_DIR 재사용 시 읽기 전용·무네트워크 `MISE_OFFLINE=1` 강제)
    const offline =
      this.options.offline === true ||
      profileEnv.MISE_OFFLINE === '1' ||
      reusedHostDataDir;
    if (offline) {
      env.MISE_OFFLINE = '1';
      env.MISE_AUTO_INSTALL = autoInstallEnabled ? '1' : '0';
    } else if (autoInstallEnabled) {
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
    if (miseVersion !== null && installScan.installedSpecs.length > 0) {
      for (const spec of installScan.installedSpecs) {
        const atIdx = spec.lastIndexOf('@');
        const toolName = spec.slice(0, atIdx);
        const toolVer = spec.slice(atIdx + 1);
        const probeCmd =
          toolName === 'nodejs' ? 'node' : toolName === 'rust' ? 'rustc' : toolName;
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

    // 7. `mise exec <tool>@<ver> --` 명령 접두사 구성 (`@system` 배제; 미설치 도구는 한계 기록)
    let activeSpecs: readonly string[];
    if (installScan.installedSpecs.length > 0 && !autoInstallEnabled) {
      activeSpecs = installScan.installedSpecs;
      if (installScan.missingSpecs.length > 0) {
        limits.push(
          `mise.toml의 미설치 도구(${installScan.missingSpecs.join(', ')})는 MISE_DATA_DIR(${dirs.dataDir})에 없어 mise exec에서 제외했다.`,
        );
      }
    } else {
      activeSpecs = specs;
    }

    const commandPrefix =
      activeSpecs.length > 0
        ? [miseBin, 'exec', ...activeSpecs, '--']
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
      toolSpecs: activeSpecs,
      installedToolSpecs: installScan.installedSpecs,
      missingToolSpecs: installScan.missingSpecs,
      reusedHostDataDir,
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
