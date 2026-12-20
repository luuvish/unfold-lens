import {
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import * as path from 'node:path';
import {
  CorruptionError,
  SHA256_HEX_PATTERN,
  SchemaError,
  ToolUnavailableError,
} from '@unfold-lens/core';
import {
  assertSafeRelativePosixPath,
  getDefaultToolsCacheDir,
  getHostPlatform,
  toFsPath,
  toHostPath,
  type PathPlatformOptions,
} from '@unfold-lens/store';
import {
  getErrnoCode,
  isRegularFile,
  pathToFileUrlString,
  prependEnvPathList,
  sha256Bytes,
  sha256File,
} from './utils.js';

const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const UNPINNED_VERSION_TOKENS = new Set(['latest', 'stable', 'nightly', 'canary', 'auto', '*']);

export interface PinnedToolSpec {
  readonly name: string;
  readonly version: string;
  readonly sha256: string;
  /** OS·아키텍처 식별자(`<os>-<arch>` 또는 플랫폼 비의존 도구용 `'any'`). 생략 시 현재 호스트 플랫폼. */
  readonly platform?: string;
  /** 도구 디렉터리 내부 상대 POSIX 경로(예: `'bin/scip-typescript'`, `'jacocoagent.jar'`). 생략 시 `name`. */
  readonly binaryRelPath?: string;
}

export interface CachedToolEntry {
  readonly name: string;
  readonly version: string;
  readonly platform: string;
  readonly installDir: string;
  readonly binaryPath: string;
  readonly sha256: string;
  readonly verified: true;
}

export interface ChecksumVerificationResult {
  readonly filePath: string;
  readonly expectedSha256: string;
  readonly actualSha256: string;
  readonly verified: true;
}

export interface AnalysisToolCacheOptions extends PathPlatformOptions {
  /** 전역 캐시 루트 경로 명시 오버라이드. 생략 시 `getDefaultToolsCacheDir()` (`UNFOLD_LENS_TOOLS_DIR` 우선). */
  readonly rootDir?: string;
}

export interface InstalledToolSummary {
  readonly name: string;
  readonly version: string;
  readonly platform: string;
  readonly installDir: string;
  readonly binaryRelPath?: string;
  readonly sha256?: string;
  readonly installedAt?: string;
}

export interface RuntimeInjection {
  readonly ecosystem: 'python' | 'jvm' | 'node';
  readonly env: Readonly<Record<string, string>>;
  readonly commandPrefix?: readonly string[];
  readonly jvmArgs?: readonly string[];
  readonly nodeArgs?: readonly string[];
  readonly limits?: readonly string[];
}

export interface PythonRuntimeInjectionOptions {
  readonly mode?: 'uv-with' | 'pythonpath';
  /** `uv run --with <pkg>`에 전달할 분석 도구 패키지 목록(예: `['debugpy==1.8.12', 'coverage==7.6.10']`). */
  readonly packages?: readonly string[];
  /** `PYTHONPATH` 임시 주입에 쓸 도구 캐시 디렉터리 목록(절대 경로). */
  readonly pythonPaths?: readonly string[];
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly offline?: boolean;
  readonly frozen?: boolean;
  readonly noSync?: boolean;
  readonly noProject?: boolean;
  readonly findLinksDir?: string;
  readonly noIndex?: boolean;
  readonly uvExecutable?: string;
}

export interface JvmRuntimeInjectionOptions {
  /** 도구 캐시에 위치한 `-javaagent` JAR 절대 경로. */
  readonly agentJarPath: string;
  /** `-javaagent:<jar>=<options>`의 선택적 에이전트 옵션 문자열. */
  readonly agentOptions?: string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  /** `JAVA_TOOL_OPTIONS` 환경 변수에도 `-javaagent`를 주입할지 여부(기본값 `true`). */
  readonly injectJavaToolOptions?: boolean;
}

export interface NodeRuntimeInjectionOptions {
  /** 루프백(`127.0.0.1`) inspector 활성화 옵션. */
  readonly inspect?: {
    readonly port?: number;
    readonly waitForDebugger?: boolean;
  };
  /** 도구 캐시에 위치한 ESM `--import` 모듈 절대 경로 목록(대상 `node_modules` 미수정). */
  readonly importModules?: readonly string[];
  /** 도구 캐시에 위치한 CJS `--require` 모듈 절대 경로 목록(대상 `node_modules` 미수정). */
  readonly requireModules?: readonly string[];
  /** V8 커버리지 출력 디렉터리(`NODE_V8_COVERAGE`, `.unfold-lens/runs/...` 아래 절대 경로). */
  readonly v8CoverageDir?: string;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
}

function assertSafeSegment(value: string, fieldPath: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    !SAFE_SEGMENT_PATTERN.test(value)
  ) {
    throw new SchemaError(`${fieldPath} must be a safe single segment: ${String(value)}`, {
      path: fieldPath,
    });
  }
  return value;
}

/** 버전 고정 규칙 검증 (`UL-TOOL-004`: `latest`/와일드카드 등 비고정 버전 차단). */
export function assertPinnedVersion(version: string, fieldPath = 'version'): string {
  const safe = assertSafeSegment(version, fieldPath);
  if (UNPINNED_VERSION_TOKENS.has(safe.toLowerCase()) || safe.includes('*')) {
    throw new SchemaError(
      `${fieldPath} must be an exact pinned version (unpinned '${version}' is not allowed)`,
      { path: fieldPath },
    );
  }
  return safe;
}

/** `sha256:` 접두사를 허용하며 소문자 64-hex SHA-256 체크섬으로 정규화·검증한다. */
export function normalizeSha256Hex(rawSha256: string, fieldPath = 'sha256'): string {
  if (typeof rawSha256 !== 'string') {
    throw new SchemaError(`${fieldPath} must be a 64-char hex SHA-256 string`, { path: fieldPath });
  }
  const trimmed = rawSha256.trim().toLowerCase();
  const hex = trimmed.startsWith('sha256:') ? trimmed.slice(7) : trimmed;
  if (!SHA256_HEX_PATTERN.test(hex)) {
    throw new SchemaError(`${fieldPath} must be 64 lowercase hex characters: ${rawSha256}`, {
      path: fieldPath,
    });
  }
  return hex;
}

/**
 * 지정 파일의 SHA-256 체크섬을 계산해 기대값과 대조한다 (`UL-TOOL-004`).
 * - 파일이 없으면 `ToolUnavailableError`(종료 코드 5)를 던진다.
 * - 체크섬이 일치하지 않으면 `CorruptionError`(종료 코드 3)를 던진다.
 */
export async function verifyFileSha256(
  filePath: string,
  expectedSha256: string,
): Promise<ChecksumVerificationResult> {
  const expected = normalizeSha256Hex(expectedSha256, 'expectedSha256');
  const resolvedPath = path.resolve(filePath);
  let actual: string;
  try {
    actual = await sha256File(resolvedPath);
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') {
      throw new ToolUnavailableError(`Cached tool file not found: ${resolvedPath}`, {
        details: { path: resolvedPath },
        cause: err,
      });
    }
    throw err;
  }
  if (actual !== expected) {
    throw new CorruptionError(
      `SHA-256 checksum mismatch for '${resolvedPath}': expected ${expected}, got ${actual}`,
      {
        path: resolvedPath,
        details: { expectedSha256: expected, actualSha256: actual },
      },
    );
  }
  return {
    filePath: resolvedPath,
    expectedSha256: expected,
    actualSha256: actual,
    verified: true,
  };
}

function makeTempSiblingPath(targetPath: string): string {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const nonce = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  return path.join(dir, `.${base}.tmp-${nonce}`);
}

async function writeFileAtomic(filePath: string, content: Uint8Array | string): Promise<void> {
  await mkdir(toFsPath(path.dirname(filePath)), { recursive: true });
  const tmpPath = makeTempSiblingPath(filePath);
  try {
    await writeFile(toFsPath(tmpPath), content);
    await rename(toFsPath(tmpPath), toFsPath(filePath));
  } catch (err) {
    await unlink(toFsPath(tmpPath)).catch(() => undefined);
    throw err;
  }
}

/**
 * Unfold Lens 전용 전역 분석 도구 캐시 관리자 (`UL-TOOL-001`, `UL-TOOL-004`).
 * - 기본 경로는 `@unfold-lens/store`의 `getDefaultToolsCacheDir()` (`UNFOLD_LENS_TOOLS_DIR` 우선).
 * - `<root>/<name>/<version>/<platform>/<binaryRelPath>` 구조로 OS·아키텍처·버전별 분리 관리한다.
 * - 조회와 등록 모두 고정 버전 + SHA-256 체크섬 검증을 강제한다.
 */
export class AnalysisToolCache {
  readonly rootDir: string;
  readonly hostPlatform: string;

  constructor(options: AnalysisToolCacheOptions = {}) {
    const resolvedRoot =
      options.rootDir !== undefined && options.rootDir.trim().length > 0
        ? path.resolve(options.rootDir)
        : getDefaultToolsCacheDir(options);
    this.rootDir = resolvedRoot;
    this.hostPlatform = getHostPlatform(options.platform, process.arch);
  }

  /** 고정 버전 도구 디렉터리 경로(`<root>/<name>/<version>/<platform>`)를 계산한다. */
  getToolInstallDir(name: string, version: string, platform?: string): string {
    const safeName = assertSafeSegment(name, 'name');
    const safeVersion = assertPinnedVersion(version, 'version');
    const safePlatform = assertSafeSegment(platform ?? this.hostPlatform, 'platform');
    return toHostPath(this.rootDir, `${safeName}/${safeVersion}/${safePlatform}`);
  }

  /** 고정 버전 도구 아티팩트 파일의 절대 경로를 계산한다. */
  getToolBinaryPath(spec: PinnedToolSpec): string {
    const installDir = this.getToolInstallDir(spec.name, spec.version, spec.platform);
    const rel = assertSafeRelativePosixPath(spec.binaryRelPath ?? spec.name, 'binaryRelPath');
    return toHostPath(installDir, rel, { fieldPath: 'binaryRelPath' });
  }

  /**
   * 캐시에 고정 버전 도구가 존재하면 SHA-256 체크섬을 검증해 반환한다 (`UL-TOOL-004`).
   * - 캐시에 없으면 `null`을 반환한다.
   * - 캐시에 있으나 체크섬이 변조/불일치하면 즉시 `CorruptionError`(종료 코드 3)를 던진다.
   */
  async lookupPinnedTool(spec: PinnedToolSpec): Promise<CachedToolEntry | null> {
    const expectedSha = normalizeSha256Hex(spec.sha256, 'spec.sha256');
    const platform = assertSafeSegment(spec.platform ?? this.hostPlatform, 'spec.platform');
    const installDir = this.getToolInstallDir(spec.name, spec.version, platform);
    const binaryPath = this.getToolBinaryPath({ ...spec, platform });

    if (!(await isRegularFile(binaryPath))) {
      return null;
    }

    await verifyFileSha256(binaryPath, expectedSha);
    return {
      name: spec.name,
      version: spec.version,
      platform,
      installDir,
      binaryPath,
      sha256: expectedSha,
      verified: true,
    };
  }

  /**
   * 고정 버전 도구를 필수 조회한다. 미설치 시 `ToolUnavailableError`(종료 코드 5),
   * 체크섬 불일치 시 `CorruptionError`(종료 코드 3)를 던진다.
   */
  async requirePinnedTool(spec: PinnedToolSpec): Promise<CachedToolEntry> {
    const entry = await this.lookupPinnedTool(spec);
    if (entry === null) {
      const platform = spec.platform ?? this.hostPlatform;
      throw new ToolUnavailableError(
        `Analysis tool '${spec.name}@${spec.version}' (${platform}) is not installed in cache '${this.rootDir}'`,
        {
          tool: spec.name,
          details: {
            name: spec.name,
            version: spec.version,
            platform,
            toolsCacheDir: this.rootDir,
          },
        },
      );
    }
    return entry;
  }

  /**
   * 바이트열 또는 로컬 파일의 SHA-256 체크섬을 먼저 검증한 뒤 전역 도구 캐시에 원자적으로 등록한다 (`UL-TOOL-004`).
   * 체크섬이 일치하지 않으면 캐시에 파일을 쓰지 않고 `CorruptionError`를 던진다.
   */
  async registerPinnedArtifact(
    spec: PinnedToolSpec,
    source: string | Uint8Array,
  ): Promise<CachedToolEntry> {
    const expectedSha = normalizeSha256Hex(spec.sha256, 'spec.sha256');
    const platform = assertSafeSegment(spec.platform ?? this.hostPlatform, 'spec.platform');
    const installDir = this.getToolInstallDir(spec.name, spec.version, platform);
    const binaryRelPath = assertSafeRelativePosixPath(
      spec.binaryRelPath ?? spec.name,
      'binaryRelPath',
    );
    const binaryPath = toHostPath(installDir, binaryRelPath, { fieldPath: 'binaryRelPath' });

    const bytes =
      typeof source === 'string'
        ? await readFile(toFsPath(path.resolve(source)))
        : source;
    const actualSha = await sha256Bytes(bytes);
    if (actualSha !== expectedSha) {
      throw new CorruptionError(
        `Refusing to cache tool '${spec.name}@${spec.version}': SHA-256 mismatch (expected ${expectedSha}, got ${actualSha})`,
        {
          path: binaryPath,
          details: { expectedSha256: expectedSha, actualSha256: actualSha },
        },
      );
    }

    await writeFileAtomic(binaryPath, bytes);
    const manifestPath = path.join(installDir, 'tool-manifest.json');
    const manifest = {
      name: spec.name,
      version: spec.version,
      platform,
      binaryRelPath,
      sha256: expectedSha,
      installedAt: new Date().toISOString(),
    };
    await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    return {
      name: spec.name,
      version: spec.version,
      platform,
      installDir,
      binaryPath,
      sha256: expectedSha,
      verified: true,
    };
  }

  /** 캐시에 설치된 고정 버전 도구 목록을 조회한다. */
  async listCachedTools(): Promise<readonly InstalledToolSummary[]> {
    const results: InstalledToolSummary[] = [];
    let toolNames: string[];
    try {
      toolNames = (await readdir(toFsPath(this.rootDir))).sort();
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') return [];
      throw err;
    }

    for (const name of toolNames) {
      const nameDir = path.join(this.rootDir, name);
      const nameInfo = await stat(toFsPath(nameDir)).catch(() => null);
      if (!nameInfo?.isDirectory()) continue;

      const versions = (await readdir(toFsPath(nameDir)).catch(() => [])).sort();
      for (const version of versions) {
        const verDir = path.join(nameDir, version);
        const verInfo = await stat(toFsPath(verDir)).catch(() => null);
        if (!verInfo?.isDirectory()) continue;

        const platforms = (await readdir(toFsPath(verDir)).catch(() => [])).sort();
        for (const plat of platforms) {
          const installDir = path.join(verDir, plat);
          const platInfo = await stat(toFsPath(installDir)).catch(() => null);
          if (!platInfo?.isDirectory()) continue;

          const manifestPath = path.join(installDir, 'tool-manifest.json');
          let meta: Partial<InstalledToolSummary> = {};
          try {
            const raw = await readFile(toFsPath(manifestPath), 'utf8');
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            meta = {
              ...(typeof parsed.binaryRelPath === 'string'
                ? { binaryRelPath: parsed.binaryRelPath }
                : {}),
              ...(typeof parsed.sha256 === 'string' ? { sha256: parsed.sha256 } : {}),
              ...(typeof parsed.installedAt === 'string'
                ? { installedAt: parsed.installedAt }
                : {}),
            };
          } catch {
            // 매니페스트가 없더라도 디렉터리 구조를 요약 반환한다.
          }

          results.push({
            name,
            version,
            platform: plat,
            installDir,
            ...meta,
          });
        }
      }
    }
    return results;
  }
}

export function createAnalysisToolCache(options?: AnalysisToolCacheOptions): AnalysisToolCache {
  return new AnalysisToolCache(options);
}

// ---------------------------------------------------------------------------
// 비침습적 런타임 주입 빌더 (`UL-TOOL-001`)
// 대상 `.venv`/`node_modules`/`pyproject.toml`/`package.json`을 절대 수정하지 않는다.
// ---------------------------------------------------------------------------

function assertNoControlChars(value: string, fieldPath: string): string {
  if (/[\u0000-\u001f\u007f]/.test(value)) {
    throw new SchemaError(`${fieldPath} must not contain control characters`, { path: fieldPath });
  }
  return value;
}

function quoteOptionValueIfNeeded(flag: string): string {
  return /\s/.test(flag) ? `"${flag.replaceAll('"', '\\"')}"` : flag;
}

/**
 * Python 비침습 런타임 주입 빌더 (`UL-TOOL-001`):
 * - `uv-with` 모드: `uv run ... --with <pkg> --` 인자 접두사와 `PYTHONDONTWRITEBYTECODE=1`을 생성한다.
 * - `pythonpath` 모드: 도구 캐시 경로를 `PYTHONPATH` 선두에 일시 주입하고 `PYTHONDONTWRITEBYTECODE=1`을 설정한다.
 */
export function buildPythonRuntimeInjection(
  options: PythonRuntimeInjectionOptions,
): RuntimeInjection {
  const mode = options.mode ?? (options.packages && options.packages.length > 0 ? 'uv-with' : 'pythonpath');
  const platform = options.platform ?? process.platform;
  const env: Record<string, string> = {
    PYTHONDONTWRITEBYTECODE: '1',
  };

  if (options.pythonPaths && options.pythonPaths.length > 0) {
    const resolvedPaths = options.pythonPaths.map((p, idx) => {
      assertNoControlChars(p, `pythonPaths[${idx}]`);
      return path.resolve(p);
    });
    env.PYTHONPATH = prependEnvPathList(resolvedPaths, options.baseEnv?.PYTHONPATH, platform);
  }

  if (mode === 'uv-with') {
    const uvBin = options.uvExecutable ?? 'uv';
    const prefix: string[] = [uvBin, 'run'];
    if (options.offline) prefix.push('--offline');
    if (options.noIndex) prefix.push('--no-index');
    if (options.findLinksDir) {
      assertNoControlChars(options.findLinksDir, 'findLinksDir');
      prefix.push('--find-links', path.resolve(options.findLinksDir));
    }
    if (options.noProject) {
      prefix.push('--no-project');
    } else if (options.noSync) {
      prefix.push('--no-sync');
    } else if (options.frozen) {
      prefix.push('--frozen');
    }

    for (let i = 0; i < (options.packages?.length ?? 0); i++) {
      const pkg = options.packages![i].trim();
      if (pkg.length === 0 || pkg.startsWith('-')) {
        throw new SchemaError(`Invalid Python package specifier at packages[${i}]: '${pkg}'`, {
          path: `packages[${i}]`,
        });
      }
      assertNoControlChars(pkg, `packages[${i}]`);
      prefix.push('--with', pkg);
    }
    prefix.push('--');

    return {
      ecosystem: 'python',
      env,
      commandPrefix: prefix,
    };
  }

  return {
    ecosystem: 'python',
    env,
  };
}

/**
 * JVM 비침습 런타임 주입 빌더 (`UL-TOOL-001`):
 * 도구 캐시 내 `-javaagent:<absJarPath>[=<options>]` 인자와 선택적 `JAVA_TOOL_OPTIONS`를 생성한다.
 */
export function buildJvmRuntimeInjection(options: JvmRuntimeInjectionOptions): RuntimeInjection {
  if (typeof options.agentJarPath !== 'string' || options.agentJarPath.trim().length === 0) {
    throw new SchemaError('agentJarPath must be a non-empty path', { path: 'agentJarPath' });
  }
  assertNoControlChars(options.agentJarPath, 'agentJarPath');
  const absJar = path.resolve(options.agentJarPath);

  let agentFlag = `-javaagent:${absJar}`;
  if (options.agentOptions !== undefined && options.agentOptions.length > 0) {
    assertNoControlChars(options.agentOptions, 'agentOptions');
    agentFlag = `${agentFlag}=${options.agentOptions}`;
  }

  const env: Record<string, string> = {};
  if (options.injectJavaToolOptions !== false) {
    const existing = options.baseEnv?.JAVA_TOOL_OPTIONS?.trim();
    const formatted = quoteOptionValueIfNeeded(agentFlag);
    env.JAVA_TOOL_OPTIONS = existing && existing.length > 0 ? `${existing} ${formatted}` : formatted;
  }

  return {
    ecosystem: 'jvm',
    env,
    jvmArgs: [agentFlag],
  };
}

/**
 * Node.js 비침습 런타임 주입 빌더 (`UL-TOOL-001`):
 * 대상 `node_modules`를 수정하지 않고 루프백 inspector, 도구 캐시 `--import`/`--require`,
 * `NODE_OPTIONS`, `NODE_V8_COVERAGE`를 일시 주입한다.
 */
export function buildNodeRuntimeInjection(options: NodeRuntimeInjectionOptions): RuntimeInjection {
  const platform = options.platform ?? process.platform;
  const nodeArgs: string[] = [];
  const env: Record<string, string> = {};

  if (options.inspect !== undefined) {
    const port = options.inspect.port ?? 0;
    if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
      throw new SchemaError(`Invalid inspector port: ${String(port)}`, { path: 'inspect.port' });
    }
    const flag = options.inspect.waitForDebugger ? '--inspect-brk' : '--inspect';
    nodeArgs.push(`${flag}=127.0.0.1:${port}`);
  }

  for (let i = 0; i < (options.importModules?.length ?? 0); i++) {
    const raw = options.importModules![i];
    assertNoControlChars(raw, `importModules[${i}]`);
    const absPath = path.resolve(raw);
    const fileUrl = pathToFileUrlString(absPath, platform);
    nodeArgs.push(`--import=${fileUrl}`);
  }

  for (let i = 0; i < (options.requireModules?.length ?? 0); i++) {
    const raw = options.requireModules![i];
    assertNoControlChars(raw, `requireModules[${i}]`);
    const absPath = path.resolve(raw);
    nodeArgs.push(`--require=${absPath}`);
  }

  if (options.v8CoverageDir !== undefined && options.v8CoverageDir.trim().length > 0) {
    assertNoControlChars(options.v8CoverageDir, 'v8CoverageDir');
    env.NODE_V8_COVERAGE = path.resolve(options.v8CoverageDir);
  }

  if (nodeArgs.length > 0) {
    const existing = options.baseEnv?.NODE_OPTIONS?.trim();
    const formattedArgs = nodeArgs.map(quoteOptionValueIfNeeded).join(' ');
    env.NODE_OPTIONS =
      existing && existing.length > 0 ? `${existing} ${formattedArgs}` : formattedArgs;
  }

  return {
    ecosystem: 'node',
    env,
    nodeArgs,
  };
}
