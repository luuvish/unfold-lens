import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { EnvironmentError, IntegrityError } from '@unfold-lens/core';
import {
  PLUGIN_API_VERSION,
  assertValidPlugin,
  type Adapter,
  type PluginApiVersion,
  type PluginRegistry,
  type Runner,
  type RunnerKind,
  type ToolchainProvider,
} from '@unfold-lens/plugin-sdk';
import {
  getDefaultToolsCacheDir,
  toFsPath,
  type LensStore,
} from '@unfold-lens/store';

const UNSCOPED_PLUGIN_NAME_PATTERN = /^unfold-lens-(?:adapter|runner|toolchain)-[a-z0-9][a-z0-9._-]*$/;
const SCOPED_PLUGIN_NAME_PATTERN =
  /^@[a-z0-9][a-z0-9._-]*\/unfold-lens-(?:adapter|runner|toolchain)-[a-z0-9][a-z0-9._-]*$/;

const VALID_RUNNER_KINDS = new Set<string>(['local', 'import', 'container', 'remote']);
const VALID_ADAPTER_KINDS = new Set<string>(['static', 'dynamic', 'proof']);

/**
 * 공식 npm 플러그인 명명 규약(`unfold-lens-{adapter,runner,toolchain}-*` 또는 스코프 변형) 일치 여부를 반환한다 (`UL-COL-005`).
 */
export function isPluginPackageName(name: string): boolean {
  return UNSCOPED_PLUGIN_NAME_PATTERN.test(name) || SCOPED_PLUGIN_NAME_PATTERN.test(name);
}

/**
 * 사용자 전역 플러그인 디렉터리 기본 경로를 계산한다.
 * `UNFOLD_LENS_PLUGINS_DIR`이 설정되면 최우선으로 사용하고, 아니면 전역 도구 캐시의 형제 `plugins` 디렉터리를 사용한다.
 */
export function getDefaultGlobalPluginDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const override = env.UNFOLD_LENS_PLUGINS_DIR?.trim();
  if (override && override.length > 0) {
    return path.resolve(override);
  }
  const toolsDir = getDefaultToolsCacheDir({ env });
  return path.join(path.dirname(toolsDir), 'plugins');
}

function normalizeForComparison(hostPath: string): string {
  const resolved = path.resolve(hostPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * `candidatePath`가 `rootDir` 내부(또는 동일 경로)에 위치하는지 경로 접두사 충돌 없이 판정한다.
 */
export function isPathInsideDir(candidatePath: string, rootDir: string): boolean {
  const normCandidate = normalizeForComparison(candidatePath);
  const normRoot = normalizeForComparison(rootDir);
  const rel = path.relative(normRoot, normCandidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function filePathToImportUrl(absPath: string): string {
  const resolved = path.resolve(absPath);
  if (process.platform === 'win32') {
    const normalized = resolved.replaceAll('\\', '/');
    if (normalized.startsWith('//')) {
      const encoded = normalized
        .slice(2)
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/');
      return `file://${encoded}`;
    }
    const encoded = normalized
      .split('/')
      .map((segment, index) =>
        index === 0 && /^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment),
      )
      .join('/');
    return `file:///${encoded}`;
  }
  const encoded = resolved
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
  return `file://${encoded}`;
}

function fileUrlToHostPath(specifier: string): string {
  let parsed: URL;
  try {
    parsed = new URL(specifier);
  } catch (err) {
    throw new EnvironmentError(`Invalid plugin URL specifier '${specifier}'`, { cause: err });
  }
  if (parsed.protocol !== 'file:') {
    throw new EnvironmentError(
      `Unsupported plugin URL protocol '${parsed.protocol}' in '${specifier}'; only local packages or file: URLs are allowed`,
    );
  }
  const decoded = decodeURIComponent(parsed.pathname);
  if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(decoded)) {
    return decoded.slice(1).replaceAll('/', '\\');
  }
  return decoded;
}

function getOwnInstallSearchDirs(): readonly string[] {
  const selfPath = fileUrlToHostPath(import.meta.url);
  const dirs: string[] = [];
  let current = path.dirname(selfPath);
  while (true) {
    dirs.push(path.join(current, 'node_modules'));
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function getErrnoCode(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

async function resolveTargetRootBounds(targetRoot: string): Promise<{
  readonly logicalTargetRoot: string;
  readonly realTargetRoot: string;
}> {
  const logicalTargetRoot = path.resolve(targetRoot);
  const realTargetRoot = await realpath(toFsPath(logicalTargetRoot)).catch(() => logicalTargetRoot);
  return { logicalTargetRoot, realTargetRoot };
}

/**
 * 플러그인 경로의 논리 경로와 `fs.realpath` 실경로가 모두 `<targetRoot>` 및 `<targetRoot>/node_modules/`
 * 바깥에 있는지 강제 검증한다 (`UL-COL-005`, `UL-SAFE-005`).
 * 심볼릭 링크 우회나 직접 경로로 대상 저장소 내부를 가리키면 `IntegrityError`(종료 코드 2)를 던진다.
 */
export async function assertOutsideTargetRoot(
  candidatePath: string,
  targetRoot: string,
  specifierLabel: string = candidatePath,
): Promise<{ readonly logicalPath: string; readonly realPath: string }> {
  const { logicalTargetRoot, realTargetRoot } = await resolveTargetRootBounds(targetRoot);
  const logicalPath = path.resolve(candidatePath);

  if (
    isPathInsideDir(logicalPath, logicalTargetRoot) ||
    isPathInsideDir(logicalPath, realTargetRoot)
  ) {
    throw new IntegrityError(
      `Refusing to load untrusted plugin '${specifierLabel}' located inside target repository: ${logicalPath}`,
      {
        details: {
          specifier: specifierLabel,
          logicalPath,
          targetRoot: logicalTargetRoot,
        },
      },
    );
  }

  let realPath: string;
  try {
    realPath = await realpath(toFsPath(logicalPath));
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') {
      throw new EnvironmentError(
        `Plugin path does not exist for '${specifierLabel}': ${logicalPath}`,
        { cause: err, details: { specifier: specifierLabel, logicalPath } },
      );
    }
    throw new EnvironmentError(
      `Failed to resolve plugin realpath for '${specifierLabel}': ${logicalPath}`,
      { cause: err, details: { specifier: specifierLabel, logicalPath } },
    );
  }

  if (
    isPathInsideDir(realPath, logicalTargetRoot) ||
    isPathInsideDir(realPath, realTargetRoot)
  ) {
    throw new IntegrityError(
      `Refusing to load untrusted plugin '${specifierLabel}' whose realpath resolves inside target repository: ${realPath}`,
      {
        details: {
          specifier: specifierLabel,
          logicalPath,
          realPath,
          targetRoot: realTargetRoot,
        },
      },
    );
  }

  return { logicalPath, realPath };
}

function pickExportEntry(exp: unknown): string | null {
  if (typeof exp === 'string') return exp;
  if (exp === null || typeof exp !== 'object' || Array.isArray(exp)) return null;
  const record = exp as Record<string, unknown>;
  if ('.' in record) {
    return pickExportEntry(record['.']);
  }
  for (const key of ['import', 'node', 'default']) {
    if (key in record) {
      const picked = pickExportEntry(record[key]);
      if (picked !== null) return picked;
    }
  }
  return null;
}

async function resolvePackageEntryFile(pkgOrFilePath: string, specifierLabel: string): Promise<string> {
  const info = await stat(toFsPath(pkgOrFilePath)).catch(err => {
    throw new EnvironmentError(
      `Plugin entry '${specifierLabel}' is inaccessible at ${pkgOrFilePath}`,
      { cause: err },
    );
  });

  if (info.isFile()) {
    return pkgOrFilePath;
  }
  if (!info.isDirectory()) {
    throw new EnvironmentError(
      `Plugin path '${pkgOrFilePath}' for '${specifierLabel}' is neither a file nor a directory`,
    );
  }

  const pkgJsonPath = path.join(pkgOrFilePath, 'package.json');
  try {
    const raw = await readFile(toFsPath(pkgJsonPath), 'utf8');
    const pkgJson = JSON.parse(raw) as Record<string, unknown>;
    const entryCandidate =
      pickExportEntry(pkgJson.exports) ??
      (typeof pkgJson.main === 'string' ? pkgJson.main : null);
    if (entryCandidate !== null && entryCandidate.trim().length > 0) {
      return path.resolve(pkgOrFilePath, entryCandidate);
    }
  } catch (err) {
    if (getErrnoCode(err) !== 'ENOENT') {
      throw new EnvironmentError(
        `Failed to parse package.json for plugin '${specifierLabel}' at ${pkgJsonPath}`,
        { cause: err },
      );
    }
  }

  for (const fallback of ['index.mjs', 'index.js']) {
    const candidate = path.join(pkgOrFilePath, fallback);
    const candidateStat = await stat(toFsPath(candidate)).catch(() => null);
    if (candidateStat?.isFile()) {
      return candidate;
    }
  }

  throw new EnvironmentError(
    `Could not locate an ESM entry point for plugin '${specifierLabel}' in ${pkgOrFilePath}`,
  );
}

function isDirectPathSpecifier(specifier: string): boolean {
  return (
    path.isAbsolute(specifier) ||
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    specifier.startsWith('.\\') ||
    specifier.startsWith('..\\') ||
    /^[a-zA-Z]:[\\/]/.test(specifier)
  );
}

function hasUnsupportedUrlScheme(specifier: string): boolean {
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(specifier) && !/^[a-zA-Z]:[\\/]/.test(specifier);
}

function validateBarePackageName(specifier: string): readonly string[] {
  if (/[\u0000-\u001f]/.test(specifier) || specifier.includes('\\')) {
    throw new EnvironmentError(`Invalid plugin package specifier: ${specifier}`);
  }
  const segments = specifier.split('/');
  if (segments.some(seg => seg.length === 0 || seg === '.' || seg === '..')) {
    throw new EnvironmentError(`Invalid plugin package specifier: ${specifier}`);
  }
  if (specifier.startsWith('@')) {
    if (segments.length !== 2) {
      throw new EnvironmentError(`Invalid scoped plugin package specifier: ${specifier}`);
    }
    return segments;
  }
  if (segments.length !== 1) {
    throw new EnvironmentError(`Invalid unscoped plugin package specifier: ${specifier}`);
  }
  return segments;
}

async function discoverPluginsInDir(
  searchDir: string,
  source: 'global-dir' | 'install-env',
): Promise<readonly { readonly specifier: string; readonly candidatePath: string; readonly source: 'global-dir' | 'install-env' }[]> {
  let entries: string[];
  try {
    entries = (await readdir(toFsPath(searchDir))).sort();
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') return [];
    throw err;
  }

  const found: {
    readonly specifier: string;
    readonly candidatePath: string;
    readonly source: 'global-dir' | 'install-env';
  }[] = [];

  for (const entry of entries) {
    const full = path.join(searchDir, entry);
    if (entry.startsWith('@')) {
      const scopeInfo = await stat(toFsPath(full)).catch(() => null);
      if (!scopeInfo?.isDirectory()) continue;
      const scopedEntries = (await readdir(toFsPath(full)).catch(() => [])).sort();
      for (const pkg of scopedEntries) {
        const pkgName = `${entry}/${pkg}`;
        if (!isPluginPackageName(pkgName)) continue;
        found.push({
          specifier: pkgName,
          candidatePath: path.join(full, pkg),
          source,
        });
      }
      continue;
    }

    if (isPluginPackageName(entry)) {
      found.push({
        specifier: entry,
        candidatePath: full,
        source,
      });
    }
  }

  return found;
}

function createValidatingRegistry(target: PluginRegistry, pluginName: string): PluginRegistry {
  return {
    registerRunner(runner: Runner): void {
      if (
        runner === null ||
        typeof runner !== 'object' ||
        !VALID_RUNNER_KINDS.has(runner.kind) ||
        typeof runner.probe !== 'function' ||
        typeof runner.execute !== 'function'
      ) {
        throw new EnvironmentError(
          `Plugin '${pluginName}' registered an invalid Runner (missing valid kind, probe(), or execute())`,
        );
      }
      target.registerRunner(runner);
    },
    registerToolchainProvider(provider: ToolchainProvider): void {
      if (
        provider === null ||
        typeof provider !== 'object' ||
        typeof provider.name !== 'string' ||
        provider.name.trim().length === 0 ||
        typeof provider.detect !== 'function' ||
        typeof provider.prepare !== 'function'
      ) {
        throw new EnvironmentError(
          `Plugin '${pluginName}' registered an invalid ToolchainProvider (missing name, detect(), or prepare())`,
        );
      }
      target.registerToolchainProvider(provider);
    },
    registerAdapter(adapter: Adapter): void {
      if (
        adapter === null ||
        typeof adapter !== 'object' ||
        !VALID_ADAPTER_KINDS.has(adapter.kind) ||
        typeof adapter.name !== 'string' ||
        adapter.name.trim().length === 0 ||
        typeof adapter.detect !== 'function' ||
        typeof adapter.collect !== 'function'
      ) {
        throw new EnvironmentError(
          `Plugin '${pluginName}' registered an invalid Adapter (missing valid kind, name, detect(), or collect())`,
        );
      }
      target.registerAdapter(adapter);
    },
  };
}

/**
 * `PluginRegistry` 기본 구현. 내장·외부 `Runner`, `ToolchainProvider`, `Adapter`를 보관한다.
 */
export class DefaultPluginRegistry implements PluginRegistry {
  private readonly runnerList: Runner[] = [];
  private readonly toolchainList: ToolchainProvider[] = [];
  private readonly adapterList: Adapter[] = [];

  registerRunner(runner: Runner): void {
    this.runnerList.push(runner);
  }

  registerToolchainProvider(provider: ToolchainProvider): void {
    this.toolchainList.push(provider);
  }

  registerAdapter(adapter: Adapter): void {
    this.adapterList.push(adapter);
  }

  get runners(): readonly Runner[] {
    return this.runnerList;
  }

  get toolchainProviders(): readonly ToolchainProvider[] {
    return this.toolchainList;
  }

  get adapters(): readonly Adapter[] {
    return this.adapterList;
  }

  getRunner(kind: RunnerKind, name?: string): Runner | undefined {
    if (name !== undefined) {
      return this.runnerList.find(item => item.kind === kind && item.name === name);
    }
    return this.runnerList.find(item => item.kind === kind);
  }

  getToolchainProvider(name: string): ToolchainProvider | undefined {
    return this.toolchainList.find(item => item.name === name);
  }
}

export interface LoadedPluginInfo {
  readonly specifier: string;
  readonly resolvedPath: string;
  readonly realPath: string;
  readonly source: 'allowlist' | 'global-dir' | 'install-env';
  readonly name: string;
  readonly version: string;
  readonly pluginApiVersion: PluginApiVersion;
}

export interface LoadPluginsOptions {
  readonly targetRoot: string;
  readonly registry: PluginRegistry;
  /** 명시적 허용 플러그인 목록 (예: `config/env.json#plugins`). */
  readonly plugins?: readonly string[];
  /** `store`가 주어지고 `readEnvConfig !== false`이면 `config/env.json#plugins`를 함께 읽는다. */
  readonly store?: LensStore;
  readonly readEnvConfig?: boolean;
  /** 사용자 전역 플러그인 디렉터리. 미지정 시 `UNFOLD_LENS_PLUGINS_DIR` 또는 표준 경로를 사용한다. */
  readonly globalPluginDir?: string;
  /** Unfold Lens 자체 설치 환경의 추가 `node_modules` 탐색 루트. */
  readonly installSearchDirs?: readonly string[];
  /** `globalPluginDir` 자동 탐색 여부. 기본값 `true` (단 `targetRoot` 내부 경로·심볼릭 링크는 항상 차단). */
  readonly discoverGlobalPlugins?: boolean;
  /** `installSearchDirs` 자동 탐색 여부. 기본값 `false`. */
  readonly discoverInstallPlugins?: boolean;
}

export interface LoadPluginsResult {
  readonly loaded: readonly LoadedPluginInfo[];
}

interface PendingPluginCandidate {
  readonly specifier: string;
  readonly entryLogicalPath: string;
  readonly entryRealPath: string;
  readonly source: 'allowlist' | 'global-dir' | 'install-env';
}

async function resolveVerifiedCandidateFromPath(
  candidatePath: string,
  targetRoot: string,
  specifier: string,
  source: 'allowlist' | 'global-dir' | 'install-env',
): Promise<PendingPluginCandidate> {
  // 1) 패키지 루트 또는 파일 경로 자체의 논리·실경로가 targetRoot 외부인지 검증한다.
  await assertOutsideTargetRoot(candidatePath, targetRoot, specifier);

  // 2) 패키지 디렉터리이면 package.json#exports / main을 따라 실제 진입 파일 경로를 해석한다.
  const entryPath = await resolvePackageEntryFile(candidatePath, specifier);

  // 3) 최종 진입 파일의 논리·실경로 역시 targetRoot 외부인지 재검증한다 (내부 심볼릭 링크·`..` 우회 차단).
  const verifiedEntry = await assertOutsideTargetRoot(entryPath, targetRoot, specifier);

  return {
    specifier,
    entryLogicalPath: verifiedEntry.logicalPath,
    entryRealPath: verifiedEntry.realPath,
    source,
  };
}

/**
 * npm 동적 `import()` 플러그인을 보안 경계 안에서 검증·로드·등록한다 (`UL-COL-005`, `UL-SAFE-005`).
 *
 * - 대상 저장소(`<targetRoot>`, `<targetRoot>/node_modules/`)에서 자동 탐색하거나 로드하지 않는다.
 * - `fs.realpath`를 따라 해석한 최종 경로가 `<targetRoot>` 내부로 들어오면 `IntegrityError`(종료 코드 2)로 거부한다.
 * - `assertValidPlugin`으로 `PLUGIN_API_VERSION === 1`과 필수 인터페이스를 검증하고 `registry`에 등록한다.
 */
export async function loadPlugins(options: LoadPluginsOptions): Promise<LoadPluginsResult> {
  const { logicalTargetRoot, realTargetRoot } = await resolveTargetRootBounds(options.targetRoot);

  const globalPluginDir = options.globalPluginDir
    ? path.resolve(options.globalPluginDir)
    : getDefaultGlobalPluginDir();

  // 사용자가 명시적으로 globalPluginDir을 targetRoot 내부로 지정한 경우 즉시 차단한다.
  if (options.globalPluginDir !== undefined) {
    if (
      isPathInsideDir(globalPluginDir, logicalTargetRoot) ||
      isPathInsideDir(globalPluginDir, realTargetRoot)
    ) {
      throw new IntegrityError(
        `Refusing to use globalPluginDir inside target repository: ${globalPluginDir}`,
        { details: { globalPluginDir, targetRoot: logicalTargetRoot } },
      );
    }
    const realGlobalDir = await realpath(toFsPath(globalPluginDir)).catch(() => null);
    if (
      realGlobalDir !== null &&
      (isPathInsideDir(realGlobalDir, logicalTargetRoot) ||
        isPathInsideDir(realGlobalDir, realTargetRoot))
    ) {
      throw new IntegrityError(
        `Refusing to use globalPluginDir whose realpath resolves inside target repository: ${realGlobalDir}`,
        { details: { globalPluginDir, realGlobalDir, targetRoot: realTargetRoot } },
      );
    }
  }

  // 신뢰 탐색 루트 구성: targetRoot 내부로 해석되는 디렉터리는 무조건 제외한다.
  const rawInstallDirs = [...(options.installSearchDirs ?? []), ...getOwnInstallSearchDirs()];
  const trustedInstallDirs: string[] = [];
  for (const dir of rawInstallDirs) {
    const resolvedDir = path.resolve(dir);
    if (
      isPathInsideDir(resolvedDir, logicalTargetRoot) ||
      isPathInsideDir(resolvedDir, realTargetRoot)
    ) {
      continue;
    }
    const realDir = await realpath(toFsPath(resolvedDir)).catch(() => null);
    if (
      realDir !== null &&
      (isPathInsideDir(realDir, logicalTargetRoot) || isPathInsideDir(realDir, realTargetRoot))
    ) {
      continue;
    }
    if (!trustedInstallDirs.includes(resolvedDir)) {
      trustedInstallDirs.push(resolvedDir);
    }
  }

  const trustedGlobalSearchDirs: string[] = [];
  if (
    !isPathInsideDir(globalPluginDir, logicalTargetRoot) &&
    !isPathInsideDir(globalPluginDir, realTargetRoot)
  ) {
    trustedGlobalSearchDirs.push(globalPluginDir, path.join(globalPluginDir, 'node_modules'));
  }

  const trustedBareSearchDirs = [...trustedGlobalSearchDirs, ...trustedInstallDirs];

  const pending: PendingPluginCandidate[] = [];

  // 1) 전역 플러그인 디렉터리 자동 탐색 (기본 활성, targetRoot 내부/심볼릭 링크 우회 차단)
  if (options.discoverGlobalPlugins !== false) {
    for (const dir of trustedGlobalSearchDirs) {
      const discovered = await discoverPluginsInDir(dir, 'global-dir');
      for (const item of discovered) {
        pending.push(
          await resolveVerifiedCandidateFromPath(
            item.candidatePath,
            options.targetRoot,
            item.specifier,
            item.source,
          ),
        );
      }
    }
  }

  // 2) 선택적 Unfold Lens 자체 설치 환경 자동 탐색
  if (options.discoverInstallPlugins === true) {
    for (const dir of trustedInstallDirs) {
      const discovered = await discoverPluginsInDir(dir, 'install-env');
      for (const item of discovered) {
        pending.push(
          await resolveVerifiedCandidateFromPath(
            item.candidatePath,
            options.targetRoot,
            item.specifier,
            item.source,
          ),
        );
      }
    }
  }

  // 3) 명시 허용 목록 (`config/env.json#plugins` + `options.plugins`)
  const allowlist: string[] = [];
  if (options.store !== undefined && options.readEnvConfig !== false) {
    const envConfig = await options.store.loadEnvConfig();
    if (envConfig?.plugins) {
      allowlist.push(...envConfig.plugins);
    }
  }
  if (options.plugins) {
    allowlist.push(...options.plugins);
  }

  for (const rawSpec of allowlist) {
    const specifier = rawSpec.trim();
    if (specifier.length === 0) {
      throw new EnvironmentError('Plugin specifier must be a non-empty string');
    }

    if (specifier.startsWith('file://')) {
      const hostPath = fileUrlToHostPath(specifier);
      pending.push(
        await resolveVerifiedCandidateFromPath(hostPath, options.targetRoot, specifier, 'allowlist'),
      );
      continue;
    }

    if (isDirectPathSpecifier(specifier)) {
      const resolvedPath = path.isAbsolute(specifier)
        ? specifier
        : path.resolve(logicalTargetRoot, specifier);
      pending.push(
        await resolveVerifiedCandidateFromPath(
          resolvedPath,
          options.targetRoot,
          specifier,
          'allowlist',
        ),
      );
      continue;
    }

    if (hasUnsupportedUrlScheme(specifier)) {
      throw new EnvironmentError(
        `Unsupported plugin specifier '${specifier}'; only npm package names, file: URLs, or local paths outside targetRoot are allowed`,
      );
    }

    // Bare npm 패키지 이름: 신뢰 디렉터리에서만 찾고 targetRoot/node_modules는 절대 탐색하지 않는다.
    const segments = validateBarePackageName(specifier);
    let matchedPath: string | null = null;
    for (const searchDir of trustedBareSearchDirs) {
      const candidate = path.join(searchDir, ...segments);
      const exists = await lstat(toFsPath(candidate)).catch(() => null);
      if (exists !== null) {
        matchedPath = candidate;
        break;
      }
    }

    if (matchedPath === null) {
      // 대상 저장소의 node_modules에 존재하는 패키지를 요청한 경우 보안 경계 위반(IntegrityError)으로 명확히 차단한다.
      const untrustedTargetPkg = path.join(logicalTargetRoot, 'node_modules', ...segments);
      const existsInTarget = await lstat(toFsPath(untrustedTargetPkg)).catch(() => null);
      if (existsInTarget !== null) {
        throw new IntegrityError(
          `Refusing to load plugin '${specifier}' from untrusted target repository node_modules/: ${untrustedTargetPkg}`,
          {
            details: {
              specifier,
              untrustedPath: untrustedTargetPkg,
              targetRoot: logicalTargetRoot,
            },
          },
        );
      }

      throw new EnvironmentError(
        `Plugin package '${specifier}' was not found in trusted plugin directories (target node_modules/ is never searched)`,
        { details: { specifier, searchedDirs: trustedBareSearchDirs } },
      );
    }

    pending.push(
      await resolveVerifiedCandidateFromPath(
        matchedPath,
        options.targetRoot,
        specifier,
        'allowlist',
      ),
    );
  }

  // 동일 실경로 중복 적재 방지 후 동적 import(), pluginApiVersion 검증, register() 수행
  const loaded: LoadedPluginInfo[] = [];
  const seenRealPaths = new Set<string>();

  for (const candidate of pending) {
    const dedupeKey = normalizeForComparison(candidate.entryRealPath);
    if (seenRealPaths.has(dedupeKey)) {
      continue;
    }
    seenRealPaths.add(dedupeKey);

    const importUrl = filePathToImportUrl(candidate.entryRealPath);
    let mod: Record<string, unknown>;
    try {
      mod = (await import(importUrl)) as Record<string, unknown>;
    } catch (err) {
      throw new EnvironmentError(
        `Failed to dynamically import plugin '${candidate.specifier}' (${candidate.entryRealPath}): ${(err as Error).message}`,
        { cause: err, details: { specifier: candidate.specifier, realPath: candidate.entryRealPath } },
      );
    }

    const pluginExport =
      mod.default !== undefined && typeof mod.default === 'object' && mod.default !== null
        ? mod.default
        : mod.plugin !== undefined && typeof mod.plugin === 'object' && mod.plugin !== null
          ? mod.plugin
          : mod;

    assertValidPlugin(pluginExport);

    const validatingRegistry = createValidatingRegistry(options.registry, pluginExport.name);
    await pluginExport.register(validatingRegistry);

    loaded.push({
      specifier: candidate.specifier,
      resolvedPath: candidate.entryLogicalPath,
      realPath: candidate.entryRealPath,
      source: candidate.source,
      name: pluginExport.name,
      version: pluginExport.version,
      pluginApiVersion: PLUGIN_API_VERSION,
    });
  }

  return { loaded };
}
