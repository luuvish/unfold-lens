import { createHash } from 'node:crypto';
import * as path from 'node:path';
import {
  SchemaError,
  isValidCommitHash,
  isValidRecordId,
  isValidScenarioId,
  normalizePosixRelativePath,
  type EnvConfigFile,
} from '@unfold-lens/core';

export const LENS_DIR_NAME = '.unfold-lens' as const;

export const STANDARD_LENS_SUBDIRS = [
  'config',
  'scenarios',
  'env',
  'index',
  'build',
  'runs',
  'records',
  'reviews',
  'explanations',
] as const;

export type LensSubdir = (typeof STANDARD_LENS_SUBDIRS)[number];
export type ReviewFileKind = 'behaviors' | 'suggested-behaviors' | 'links' | 'searches';

const WINDOWS_EXTENDED_PATH_THRESHOLD = 240;
const EXPLANATION_NAME_PATTERN = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]*[a-zA-Z0-9])?$/;

export interface PathPlatformOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}

export interface ToHostPathOptions {
  readonly fieldPath?: string;
  readonly extendedWindows?: boolean;
  readonly platform?: NodeJS.Platform;
}

function assertSafeSingleSegment(segment: string, fieldPath: string): string {
  if (
    typeof segment !== 'string' ||
    segment.length === 0 ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\') ||
    /[\u0000-\u001f]/.test(segment)
  ) {
    throw new SchemaError(`${fieldPath} must be a single safe path segment: ${String(segment)}`, {
      path: fieldPath,
    });
  }
  return segment;
}

function assertCommitSegment(commit: string, fieldPath = 'commit'): string {
  if (typeof commit !== 'string' || !isValidCommitHash(commit)) {
    throw new SchemaError(
      `${fieldPath} must be a full lowercase hex commit hash (40 or 64 chars): ${String(commit)}`,
      { path: fieldPath },
    );
  }
  return commit;
}

export function assertExplanationName(name: string, fieldPath = 'name'): string {
  if (typeof name !== 'string' || !EXPLANATION_NAME_PATTERN.test(name)) {
    throw new SchemaError(
      `${fieldPath} must be a safe filename slug without path separators: ${String(name)}`,
      { path: fieldPath },
    );
  }
  return name;
}

/**
 * 호스트 OS 경로 문자열의 구분자를 POSIX(`/`)로 정규화한다 (`UL-ARCH-015`).
 * 선행 `./`와 중복 `//`, 후행 `/`를 정리한다(`/` 및 `C:/` 루트 제외).
 */
export function toPosixPath(inputPath: string): string {
  if (inputPath.length === 0) return '';
  const replaced = inputPath.replaceAll('\\', '/');
  const normalized = path.posix.normalize(replaced);
  if (
    normalized.length > 1 &&
    normalized.endsWith('/') &&
    !/^[a-zA-Z]:\/$/.test(normalized)
  ) {
    return normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * 저장소 또는 `.unfold-lens/` 내부의 안전한 상대 POSIX 경로로 정규화·검증한다 (`UL-DATA-003`).
 * - `\`를 `/`로 정규화하고 선행 `./`, 중복 `//`, 후행 `/`를 제거한다.
 * - 절대 경로, 드라이브 문자, 제어 문자, `..` 루트 탈출을 `SchemaError`로 차단한다.
 */
export function assertSafeRelativePosixPath(rawPath: string, fieldPath = 'path'): string {
  return normalizePosixRelativePath(rawPath, fieldPath);
}

/**
 * Windows 260자 경로 제한(`MAX_PATH`) 우회를 위해 `\\?\` 확장 경로 접두사를 적용한다 (`UL-SAFE-004`).
 * 비-Windows 플랫폼에서는 입력 경로를 그대로 반환한다.
 */
export function toExtendedWindowsPath(
  hostPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return hostPath;
  if (hostPath.startsWith('\\\\?\\') || hostPath.startsWith('\\\\.\\')) {
    return hostPath;
  }
  const backslashed = hostPath.replaceAll('/', '\\');
  if (backslashed.startsWith('\\\\')) {
    const normalizedUnc = path.win32.normalize(backslashed);
    return `\\\\?\\UNC\\${normalizedUnc.slice(2)}`;
  }
  const absoluteWin = /^[a-zA-Z]:\\/.test(backslashed)
    ? path.win32.normalize(backslashed)
    : path.win32.resolve(backslashed);
  if (absoluteWin.startsWith('\\\\')) {
    return `\\\\?\\UNC\\${absoluteWin.slice(2)}`;
  }
  return `\\\\?\\${absoluteWin}`;
}

/**
 * 현재 호스트가 Windows이고 경로가 길어질 수 있는 경우 `\\?\` 접두사를 자동 적용한다.
 */
export function toFsPath(hostPath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32' && hostPath.length >= WINDOWS_EXTENDED_PATH_THRESHOLD) {
    return toExtendedWindowsPath(hostPath, 'win32');
  }
  return hostPath;
}

/**
 * 검증된 상대 POSIX 경로를 `rootDir` 기준 호스트 OS 경로로 변환한다 (`UL-ARCH-015`).
 * `rootDir` 경계를 벗어나는 결과는 `SchemaError`로 차단한다.
 */
export function toHostPath(
  rootDir: string,
  posixRelativePath: string,
  options: ToHostPathOptions = {},
): string {
  const safePosix = assertSafeRelativePosixPath(posixRelativePath, options.fieldPath ?? 'path');
  const platform = options.platform ?? process.platform;
  const segments = safePosix.split('/');

  if (platform === 'win32') {
    const resolvedRoot = path.win32.resolve(rootDir);
    const resolvedTarget = path.win32.resolve(resolvedRoot, ...segments);
    const rel = path.win32.relative(resolvedRoot, resolvedTarget);
    if (rel === '' || rel === '..' || rel.startsWith('..\\') || path.win32.isAbsolute(rel)) {
      throw new SchemaError(`Resolved path escapes root boundary: ${posixRelativePath}`, {
        path: options.fieldPath ?? 'path',
      });
    }
    const useExtended =
      options.extendedWindows ?? resolvedTarget.length >= WINDOWS_EXTENDED_PATH_THRESHOLD;
    return useExtended ? toExtendedWindowsPath(resolvedTarget, 'win32') : resolvedTarget;
  }

  const resolvedRoot = path.posix.resolve(rootDir);
  const resolvedTarget = path.posix.resolve(resolvedRoot, ...segments);
  const rel = path.posix.relative(resolvedRoot, resolvedTarget);
  if (rel === '' || rel === '..' || rel.startsWith('../') || path.posix.isAbsolute(rel)) {
    throw new SchemaError(`Resolved path escapes root boundary: ${posixRelativePath}`, {
      path: options.fieldPath ?? 'path',
    });
  }
  return resolvedTarget;
}

/**
 * 현재(또는 지정된) 호스트의 `<os>-<arch>` 표준 플랫폼 문자열을 반환한다.
 * 예: `darwin-arm64`, `linux-amd64`, `windows-amd64`.
 */
export function getHostPlatform(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  const normalizedOs = platform === 'win32' ? 'windows' : platform;
  const normalizedArch = arch === 'x64' ? 'amd64' : arch;
  return `${normalizedOs}-${normalizedArch}`;
}

/** `runs/` 디렉터리 표준 UTC 기본 형식(`YYYYMMDDTHHMMSSZ`)을 생성한다. */
export function formatRunTimestamp(date: Date = new Date()): string {
  return date.toISOString().replace(/[-:]|\.\d{3}/g, '');
}

/** `targetRoot`의 짧은 결정적 해시(16 hex)를 계산한다 (Windows `cacheRoot` 경로 제안용). */
export function computeRepoHash(targetRoot: string): string {
  const resolved = path.resolve(targetRoot);
  return createHash('sha256').update(resolved, 'utf8').digest('hex').slice(0, 16);
}

/**
 * OS 표준 전역 분석 도구 캐시 경로를 계산한다 ([01-system-architecture.md] 7절).
 * - `UNFOLD_LENS_TOOLS_DIR` 환경 변수가 설정되면 최우선으로 사용한다.
 * - Linux: `$XDG_CACHE_HOME/unfold-lens/tools` 또는 `~/.cache/unfold-lens/tools`
 * - macOS: `~/Library/Caches/unfold-lens/tools`
 * - Windows: `%LOCALAPPDATA%\unfold-lens\tools`
 */
export function getDefaultToolsCacheDir(options: PathPlatformOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;

  const override = env.UNFOLD_LENS_TOOLS_DIR?.trim();
  if (override && override.length > 0) {
    return pathMod.resolve(override);
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA?.trim();
    if (localAppData && localAppData.length > 0) {
      return path.win32.join(localAppData, 'unfold-lens', 'tools');
    }
    const home = options.homeDir ?? env.USERPROFILE?.trim() ?? env.HOME?.trim() ?? '.';
    return path.win32.join(home, 'AppData', 'Local', 'unfold-lens', 'tools');
  }

  const home = options.homeDir ?? env.HOME?.trim() ?? env.USERPROFILE?.trim() ?? '.';
  if (platform === 'darwin') {
    return path.posix.join(home, 'Library', 'Caches', 'unfold-lens', 'tools');
  }

  const xdgCache = env.XDG_CACHE_HOME?.trim();
  if (xdgCache && xdgCache.length > 0) {
    return path.posix.join(xdgCache, 'unfold-lens', 'tools');
  }
  return path.posix.join(home, '.cache', 'unfold-lens', 'tools');
}

function expandConfigPath(
  rawPath: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  homeDir?: string,
): string {
  let expanded = rawPath;
  if (platform === 'win32') {
    expanded = expanded.replace(/%([^%]+)%/g, (match, key: string) => {
      const value = env[key];
      return value !== undefined && value.length > 0 ? value : match;
    });
  }
  if (expanded === '~' || expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    const home = homeDir ?? (platform === 'win32' ? env.USERPROFILE : env.HOME) ?? env.HOME;
    if (home && home.length > 0) {
      expanded = expanded === '~' ? home : `${home}${expanded.slice(1)}`;
    }
  }
  return expanded;
}

/** `.unfold-lens/` 루트 경로를 반환한다. */
export function getLensRoot(targetRoot: string, platform: NodeJS.Platform = process.platform): string {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  return pathMod.join(pathMod.resolve(targetRoot), LENS_DIR_NAME);
}

/**
 * 재생성 캐시(`env/`, `build/`)의 루트 경로를 해석한다 (`UL-SAFE-004`).
 * `config/env.json#cacheRoot`가 설정되면 해당 외부 경로를, 없으면 `<targetRoot>/.unfold-lens`를 사용한다.
 */
export function resolveCacheRoot(
  targetRoot: string,
  envConfig?: Pick<EnvConfigFile, 'cacheRoot'> | null,
  options: PathPlatformOptions = {},
): string {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const pathMod = platform === 'win32' ? path.win32 : path.posix;

  const rawCacheRoot = envConfig?.cacheRoot?.trim();
  if (rawCacheRoot && rawCacheRoot.length > 0) {
    const expanded = expandConfigPath(rawCacheRoot, platform, env, options.homeDir);
    return pathMod.isAbsolute(expanded)
      ? pathMod.normalize(expanded)
      : pathMod.resolve(pathMod.resolve(targetRoot), expanded);
  }
  return getLensRoot(targetRoot, platform);
}

/** `.unfold-lens/` 내부의 상대 POSIX 경로를 호스트 경로로 안전하게 조합한다. */
export function getLensSubpath(
  targetRoot: string,
  posixRelativePath: string,
  options: ToHostPathOptions = {},
): string {
  const lensRoot = getLensRoot(targetRoot, options.platform ?? process.platform);
  return toHostPath(lensRoot, posixRelativePath, options);
}

export function getGitignorePath(targetRoot: string, platform?: NodeJS.Platform): string {
  return getLensSubpath(targetRoot, '.gitignore', { platform });
}

export function getLockFilePath(targetRoot: string, platform?: NodeJS.Platform): string {
  return getLensSubpath(targetRoot, '.lock', { platform });
}

export function getConfigDir(targetRoot: string, platform?: NodeJS.Platform): string {
  return getLensSubpath(targetRoot, 'config', { platform });
}

export function getEnvConfigPath(targetRoot: string, platform?: NodeJS.Platform): string {
  return getLensSubpath(targetRoot, 'config/env.json', { platform });
}

export function getToolConfigDir(
  targetRoot: string,
  tool: string,
  platform?: NodeJS.Platform,
): string {
  const safeTool = assertSafeSingleSegment(tool, 'tool');
  return getLensSubpath(targetRoot, `config/${safeTool}`, { platform });
}

export function getScenariosDir(targetRoot: string, platform?: NodeJS.Platform): string {
  return getLensSubpath(targetRoot, 'scenarios', { platform });
}

export function getScenarioDir(
  targetRoot: string,
  scenarioId: string,
  platform?: NodeJS.Platform,
): string {
  if (!isValidScenarioId(scenarioId)) {
    throw new SchemaError(`Invalid scenario id slug: ${scenarioId}`, { path: 'scenarioId' });
  }
  return getLensSubpath(targetRoot, `scenarios/${scenarioId}`, { platform });
}

export function getScenarioFilePath(
  targetRoot: string,
  scenarioId: string,
  platform?: NodeJS.Platform,
): string {
  if (!isValidScenarioId(scenarioId)) {
    throw new SchemaError(`Invalid scenario id slug: ${scenarioId}`, { path: 'scenarioId' });
  }
  return getLensSubpath(targetRoot, `scenarios/${scenarioId}/scenario.json`, { platform });
}

/** `env/<commit>/<platform>[/<tool>]` (`envConfig.cacheRoot` 적용). */
export function getEnvDir(
  targetRoot: string,
  commit: string,
  targetPlatform: string,
  tool?: string,
  envConfig?: Pick<EnvConfigFile, 'cacheRoot'> | null,
  options: PathPlatformOptions = {},
): string {
  const safeCommit = assertCommitSegment(commit);
  const safePlatform = assertSafeSingleSegment(targetPlatform, 'platform');
  const rel = tool !== undefined
    ? `env/${safeCommit}/${safePlatform}/${assertSafeSingleSegment(tool, 'tool')}`
    : `env/${safeCommit}/${safePlatform}`;
  const cacheRoot = resolveCacheRoot(targetRoot, envConfig, options);
  return toHostPath(cacheRoot, rel, { platform: options.platform });
}

/** `index/<commit>/<platform>[/<tool>]` (`platform`은 `<os>-<arch>` 또는 `'any'`). */
export function getIndexDir(
  targetRoot: string,
  commit: string,
  targetPlatform: string,
  tool?: string,
  platform?: NodeJS.Platform,
): string {
  const safeCommit = assertCommitSegment(commit);
  const safePlatform = assertSafeSingleSegment(targetPlatform, 'platform');
  const rel = tool !== undefined
    ? `index/${safeCommit}/${safePlatform}/${assertSafeSingleSegment(tool, 'tool')}`
    : `index/${safeCommit}/${safePlatform}`;
  return getLensSubpath(targetRoot, rel, { platform });
}

/** `build/<commit>/<platform>[/<configuration>]` (`envConfig.cacheRoot` 적용). */
export function getBuildDir(
  targetRoot: string,
  commit: string,
  targetPlatform: string,
  configuration?: string,
  envConfig?: Pick<EnvConfigFile, 'cacheRoot'> | null,
  options: PathPlatformOptions = {},
): string {
  const safeCommit = assertCommitSegment(commit);
  const safePlatform = assertSafeSingleSegment(targetPlatform, 'platform');
  const rel = configuration !== undefined
    ? `build/${safeCommit}/${safePlatform}/${assertSafeSingleSegment(configuration, 'configuration')}`
    : `build/${safeCommit}/${safePlatform}`;
  const cacheRoot = resolveCacheRoot(targetRoot, envConfig, options);
  return toHostPath(cacheRoot, rel, { platform: options.platform });
}

/** `runs/<commit>[/<scenario>[/<runStamp>[/<tool>]]]`. */
export function getRunsDir(
  targetRoot: string,
  commit: string,
  scenario?: string,
  runStamp?: string,
  tool?: string,
  platform?: NodeJS.Platform,
): string {
  const parts = ['runs', assertCommitSegment(commit)];
  if (scenario !== undefined) {
    if (!isValidScenarioId(scenario)) {
      throw new SchemaError(`Invalid scenario id slug: ${scenario}`, { path: 'scenario' });
    }
    parts.push(scenario);
    if (runStamp !== undefined) {
      parts.push(assertSafeSingleSegment(runStamp, 'runStamp'));
      if (tool !== undefined) {
        parts.push(assertSafeSingleSegment(tool, 'tool'));
      }
    }
  }
  return getLensSubpath(targetRoot, parts.join('/'), { platform });
}

export function getRecordsDir(
  targetRoot: string,
  commit: string,
  platform?: NodeJS.Platform,
): string {
  return getLensSubpath(targetRoot, `records/${assertCommitSegment(commit)}`, { platform });
}

export function getRecordFilePath(
  targetRoot: string,
  commit: string,
  id: string,
  platform?: NodeJS.Platform,
): string {
  const safeCommit = assertCommitSegment(commit);
  if (typeof id !== 'string' || !isValidRecordId(id)) {
    throw new SchemaError(`Invalid record id: ${String(id)}`, { path: 'id' });
  }
  return getLensSubpath(targetRoot, `records/${safeCommit}/${id}.json`, { platform });
}

export function getReviewsDir(
  targetRoot: string,
  commit: string,
  platform?: NodeJS.Platform,
): string {
  return getLensSubpath(targetRoot, `reviews/${assertCommitSegment(commit)}`, { platform });
}

export function getReviewFilePath(
  targetRoot: string,
  commit: string,
  kind: ReviewFileKind,
  platform?: NodeJS.Platform,
): string {
  const safeCommit = assertCommitSegment(commit);
  return getLensSubpath(targetRoot, `reviews/${safeCommit}/${kind}.json`, { platform });
}

export function getExplanationsDir(
  targetRoot: string,
  commit: string,
  platform?: NodeJS.Platform,
): string {
  return getLensSubpath(targetRoot, `explanations/${assertCommitSegment(commit)}`, { platform });
}

export function getExplanationFilePath(
  targetRoot: string,
  commit: string,
  name: string,
  platform?: NodeJS.Platform,
): string {
  const safeCommit = assertCommitSegment(commit);
  const safeName = assertExplanationName(name);
  return getLensSubpath(targetRoot, `explanations/${safeCommit}/${safeName}.json`, { platform });
}
