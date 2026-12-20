import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  EnvironmentError,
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
  parsePyprojectToml,
  type PyprojectInfo,
} from './detector.js';
import {
  computeLockfileHashes,
  execCommand,
  isDirectory,
  isPathWritableWithoutCreating,
  isRegularFile,
  prependEnvPathList,
  probeToolVersion,
  readOptionalEnvConfig,
  type ExecCommandFn,
  type ExecCommandResult,
} from './utils.js';

export type UvExecutionMode =
  | 'frozen'
  | 'locked'
  | 'setuptools-safe'
  | 'no-project'
  | 'venv-fallback';

export interface UvProviderOptions {
  readonly exec?: ExecCommandFn;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly envConfig?: EnvConfigFile | null;
  /** `uv.lock` 불일치를 즉시 실패시키는 엄격 검증(`UV_LOCKED=1`) 사용 여부. 기본값 `false` (`UV_FROZEN=1`). */
  readonly strictLockfile?: boolean;
  /** 오프라인 모드(`--offline`, `UV_OFFLINE=1`) 활성화 여부. */
  readonly offline?: boolean;
  /** 오프라인 로컬 휠 디렉터리(`--no-index --find-links <dir>`). */
  readonly findLinksDir?: string;
  readonly noIndex?: boolean;
  /** 사용할 Python 인터프리터 경로 또는 버전(`--python <python>`). */
  readonly python?: string;
  /** 쓰기 가능한 `UV_CACHE_DIR` 명시 오버라이드. */
  readonly uvCacheDir?: string;
  /** `uv` 미설치 또는 `uv.lock` 부재 시 `python3 -m venv` 격리 폴백 강제 여부. */
  readonly fallbackToVenv?: boolean;
  /** `uv` 바이너리가 필수인 경우 `true`로 지정하면 미설치 시 `ToolUnavailableError`를 던진다. */
  readonly requireUv?: boolean;
  /** `prepare()` 시점에 `syncCommand`를 자동 실행할지 여부. 기본값 `false`. */
  readonly autoSync?: boolean;
  readonly uvExecutable?: string;
  readonly pythonExecutable?: string;
  readonly probeTimeoutMs?: number;
}

export interface UvSafeSyncCommandOptions {
  readonly uvExecutable?: string;
  readonly offline?: boolean;
  readonly strictLockfile?: boolean;
  readonly noIndex?: boolean;
  readonly findLinksDir?: string;
  readonly python?: string;
}

export interface UvPreparedPlan {
  readonly mode: UvExecutionMode;
  readonly envBaseDir: string;
  readonly venvDir: string;
  readonly uvCacheDir: string;
  readonly pytestCacheDir: string;
  readonly pytestArgs: readonly string[];
  readonly hasUvLock: boolean;
  readonly setuptoolsSafeMode: boolean;
  readonly syncCommand?: readonly string[];
  readonly pyproject: PyprojectInfo | null;
  readonly resolved: ResolvedToolchain;
}

/**
 * `pytest` 캐시 디렉터리 우회 인자(`-o cache_dir=<abs>`)를 생성한다 (`UL-TOOL-003`, `[15 문서]` 결정 6).
 */
export function buildPytestArgs(
  pytestCacheDir: string,
  extraArgs: readonly string[] = [],
): readonly string[] {
  const absCacheDir = path.resolve(pytestCacheDir);
  return ['-o', `cache_dir=${absCacheDir}`, ...extraArgs];
}

/**
 * `setuptools` 등 in-place 빌드 백엔드 프로젝트용 안전 동기화 명령을 생성한다 (`#8` PoC-2).
 * `uv sync --frozen --no-install-project` (또는 `--locked`)로 대상 트리에 `build/`·`*.egg-info/`를
 * 생성하지 않고 프로젝트 의존성만 `UV_PROJECT_ENVIRONMENT`에 설치한다.
 */
export function buildUvSafeSyncCommand(
  options: UvSafeSyncCommandOptions = {},
): readonly string[] {
  const cmd: string[] = [options.uvExecutable ?? 'uv', 'sync'];
  if (options.offline) cmd.push('--offline');
  if (options.noIndex) cmd.push('--no-index');
  if (options.findLinksDir) {
    cmd.push('--find-links', path.resolve(options.findLinksDir));
  }
  if (options.python) {
    cmd.push('--python', options.python);
  }
  cmd.push(options.strictLockfile ? '--locked' : '--frozen');
  cmd.push('--no-install-project');
  return cmd;
}

function formatPytestAddopts(pytestCacheDir: string, existing?: string): string {
  const absDir = path.resolve(pytestCacheDir);
  const optionToken = `cache_dir=${absDir}`;
  const formatted = /\s/.test(optionToken)
    ? `-o "${optionToken.replaceAll('"', '\\"')}"`
    : `-o ${optionToken}`;
  const trimmedExisting = existing?.trim();
  if (!trimmedExisting) return formatted;
  if (trimmedExisting.includes('cache_dir=')) return trimmedExisting;
  return `${trimmedExisting} ${formatted}`;
}

function validateExtraPackage(pkg: string, index: number): string {
  const trimmed = pkg.trim();
  if (trimmed.length === 0 || trimmed.startsWith('-') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new SchemaError(`Invalid extra package specifier at extraPackages[${index}]: '${pkg}'`, {
      path: `extraPackages[${index}]`,
    });
  }
  return trimmed;
}

/**
 * Python `uv` 비수정 격리 `ToolchainProvider` (`UL-TOOL-001`, `UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-005`).
 *
 * PoC-2(`#8`) 실증 결과를 모두 반영한다:
 * - 절대 경로 `UV_PROJECT_ENVIRONMENT` (`.unfold-lens/env/<commit>/<platform>/venv`, `resolveCacheRoot` 존중)
 * - `PYTHONDONTWRITEBYTECODE=1` 기본 주입 (`__pycache__` 오염 차단)
 * - `pytest` 캐시 우회(`-o cache_dir=...`, `PYTEST_ADDOPTS`)
 * - 쓰기 가능한 절대 경로 `UV_CACHE_DIR` 보장 (`--with` 오버레이 필수)
 * - `uv.lock` 존재 시 `UV_FROZEN=1` (또는 엄격 검증 `UV_LOCKED=1`)
 * - `uv.lock` 부재 시 직접 `uv run` 금지 (`uv.lock` 자동 생성 방지) → `--no-project` 또는 `venv` 폴백
 * - `setuptools` `[build-system]` 감지 시 안전 모드(`uv sync --frozen --no-install-project` + `PYTHONPATH` + `uv run --no-sync --with ...`)
 */
export class UvToolchainProvider implements ToolchainProvider {
  readonly name = 'uv' as const;
  private readonly options: UvProviderOptions;
  private readonly execFn: ExecCommandFn;
  private readonly platform: NodeJS.Platform;
  private readonly probeTimeoutMs: number;

  constructor(options: UvProviderOptions = {}) {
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

    const pyprojectPath = path.join(resolvedRoot, 'pyproject.toml');
    const uvLockPath = path.join(resolvedRoot, 'uv.lock');
    const pythonVerPath = path.join(resolvedRoot, '.python-version');

    const [hasPyproject, hasUvLock, hasPythonVersion] = await Promise.all([
      isRegularFile(pyprojectPath),
      isRegularFile(uvLockPath),
      isRegularFile(pythonVerPath),
    ]);

    if (!hasPyproject && !hasUvLock && !hasPythonVersion) {
      return null;
    }

    if (hasPyproject) {
      declarationFiles.push('pyproject.toml');
      const content = await readFile(toFsPath(pyprojectPath), 'utf8').catch(() => '');
      const info = parsePyprojectToml(content);
      if (info.requiresPython) {
        versions.python = info.requiresPython;
      }
      if (info.isInPlaceBuildBackend) {
        notes.push(
          `setuptools/in-place build backend detected (${info.buildBackend ?? 'legacy'}); using --no-install-project + PYTHONPATH + --no-sync safe mode.`,
        );
      }
    }
    if (hasUvLock) {
      declarationFiles.push('uv.lock');
    } else {
      notes.push('uv.lock is absent; using --no-project or isolated venv fallback to avoid generating uv.lock.');
    }
    if (hasPythonVersion) {
      declarationFiles.push('.python-version');
      const raw = await readFile(toFsPath(pythonVerPath), 'utf8').catch(() => '');
      const first = raw
        .split(/\r?\n/)
        .map(line => line.trim())
        .find(line => line.length > 0 && !line.startsWith('#'));
      if (first) versions.python = first;
    }

    return {
      provider: this.name,
      language: 'python',
      declarationFiles,
      ...(Object.keys(versions).length > 0 ? { versions } : {}),
      ...(notes.length > 0 ? { notes } : {}),
    };
  }

  /**
   * 상세 실행 계획(`UvPreparedPlan`)을 계산한다. 대상 저장소 외부 파일을 수정하지 않는다.
   */
  async preparePlan(req: ToolchainRequest): Promise<UvPreparedPlan> {
    const resolvedRoot = path.resolve(req.targetRoot);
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
      // `getEnvDir`은 commit/platform 검증을 포함하므로 빈 envDir 폴백 시 활용한다.
      envBaseDir = req.commit && req.platform
        ? getEnvDir(resolvedRoot, req.commit, req.platform, undefined, effectiveEnvConfig, {
            platform: this.platform,
            env: effectiveBaseEnv,
          })
        : path.join(cacheRoot, 'env', req.commit || 'unknown', req.platform || 'unknown');
    }

    // 2. `pyproject.toml`, `uv.lock`, `src/`, lockfile hashes 읽기 전용 검사
    const pyprojectPath = path.join(resolvedRoot, 'pyproject.toml');
    const [hasUvLock, hasPyproject, hasSrcDir, lockfileHashes] = await Promise.all([
      isRegularFile(path.join(resolvedRoot, 'uv.lock')),
      isRegularFile(pyprojectPath),
      isDirectory(path.join(resolvedRoot, 'src')),
      computeLockfileHashes(resolvedRoot),
    ]);

    let pyproject: PyprojectInfo | null = null;
    if (hasPyproject) {
      const rawPyproject = await readFile(toFsPath(pyprojectPath), 'utf8').catch(() => '');
      pyproject = parsePyprojectToml(rawPyproject);
    }

    // 3. `uv` 및 `python3` 버전 조회
    const uvBin = this.options.uvExecutable ?? 'uv';
    const pyBin = this.options.pythonExecutable ?? (this.platform === 'win32' ? 'python' : 'python3');

    const [uvVersion, pythonVersion] = await Promise.all([
      probeToolVersion(uvBin, ['--version'], {
        cwd: resolvedRoot,
        env: effectiveBaseEnv,
        timeoutMs: this.probeTimeoutMs,
        platform: this.platform,
        exec: this.execFn,
        label: 'uv',
      }),
      probeToolVersion(this.options.python ?? pyBin, ['--version'], {
        cwd: resolvedRoot,
        env: effectiveBaseEnv,
        timeoutMs: this.probeTimeoutMs,
        platform: this.platform,
        exec: this.execFn,
        label: 'python',
      }),
    ]);

    const toolchains: Record<string, string> = {};
    if (uvVersion !== null) toolchains.uv = uvVersion;
    if (pythonVersion !== null) toolchains.python = pythonVersion;

    const uvAvailable = uvVersion !== null;
    if (!uvAvailable && this.options.requireUv) {
      throw new ToolUnavailableError(`Required uv executable '${uvBin}' was not found on PATH`, {
        tool: 'uv',
      });
    }
    if (!uvAvailable && pythonVersion === null) {
      throw new ToolUnavailableError(
        `Neither '${uvBin}' nor '${pyBin}' executable was found on PATH`,
        { tool: 'uv' },
      );
    }

    // 4. 쓰기 가능한 절대 경로 `UV_CACHE_DIR` 결정 (`#8` PoC-2 #3)
    const preferredUvCache =
      req.profile?.env?.UV_CACHE_DIR?.trim() ||
      this.options.uvCacheDir?.trim() ||
      (req.toolsCacheDir && req.toolsCacheDir.trim().length > 0
        ? path.join(path.resolve(req.toolsCacheDir), 'uv-cache')
        : '');

    const fallbackUvCache = path.resolve(envBaseDir, 'uv-cache');
    let uvCacheDir: string;
    if (preferredUvCache.length > 0) {
      const candidate = path.isAbsolute(preferredUvCache)
        ? path.normalize(preferredUvCache)
        : path.resolve(envBaseDir, preferredUvCache);
      if (await isPathWritableWithoutCreating(candidate)) {
        uvCacheDir = candidate;
      } else {
        uvCacheDir = fallbackUvCache;
        limits.push(
          `전역 UV_CACHE_DIR('${candidate}')에 쓰기 권한이 없어 격리 캐시('${fallbackUvCache}')로 우회했습니다.`,
        );
      }
    } else {
      uvCacheDir = fallbackUvCache;
    }

    // 5. 격리 `pytest` 캐시 및 기본 환경 변수 구성
    const pytestCacheDir = path.resolve(envBaseDir, 'pytest-cache');
    const pytestArgs = buildPytestArgs(pytestCacheDir);

    const env: Record<string, string> = {};
    if (req.profile?.env) {
      for (const [k, v] of Object.entries(req.profile.env)) {
        env[k] = v;
      }
    }

    const strictLockfile =
      this.options.strictLockfile === true || env.UV_LOCKED === '1';
    const offline =
      this.options.offline === true || env.UV_OFFLINE === '1';
    const noIndex = this.options.noIndex === true;
    const findLinksDir = this.options.findLinksDir
      ? path.resolve(this.options.findLinksDir)
      : undefined;

    // 항상 주입: `__pycache__` 차단, pytest 캐시 우회, 쓰기 가능한 절대 경로 UV_CACHE_DIR
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.UV_CACHE_DIR = uvCacheDir;
    env.PYTEST_ADDOPTS = formatPytestAddopts(pytestCacheDir, env.PYTEST_ADDOPTS);
    if (offline) {
      env.UV_OFFLINE = '1';
    }

    const extraPackages = (req.extraPackages ?? []).map((pkg, idx) =>
      validateExtraPackage(pkg, idx),
    );
    const withArgs: string[] = [];
    for (const pkg of extraPackages) {
      withArgs.push('--with', pkg);
    }

    const useVenvFallback =
      !uvAvailable || (!hasUvLock && this.options.fallbackToVenv === true);

    const venvDir = path.basename(envBaseDir) === 'venv'
      ? envBaseDir
      : path.resolve(envBaseDir, useVenvFallback ? 'py-venv' : 'venv');

    const setuptoolsSafeMode = Boolean(pyproject?.isInPlaceBuildBackend);

    // 6. 실행 모드 결정 (PoC-2 엣지케이스 전수 반영)
    let mode: UvExecutionMode;
    let commandPrefix: string[];
    let syncCommand: readonly string[] | undefined;

    if (useVenvFallback) {
      mode = 'venv-fallback';
      delete env.UV_FROZEN;
      delete env.UV_LOCKED;
      env.VIRTUAL_ENV = venvDir;

      const venvBinDir = this.platform === 'win32' ? path.join(venvDir, 'Scripts') : path.join(venvDir, 'bin');
      const venvPython = this.platform === 'win32'
        ? path.join(venvBinDir, 'python.exe')
        : path.join(venvBinDir, 'python');
      env.PATH = prependEnvPathList([venvBinDir], effectiveBaseEnv.PATH, this.platform);

      if (hasSrcDir) {
        env.PYTHONPATH = prependEnvPathList(
          [path.join(resolvedRoot, 'src'), resolvedRoot],
          env.PYTHONPATH ?? effectiveBaseEnv.PYTHONPATH,
          this.platform,
        );
      }

      commandPrefix = [venvPython];
      if (!uvAvailable) {
        limits.push(
          `uv 실행 파일을 찾지 못해 격리된 venv('${venvDir}') 폴백으로 전환했습니다.`,
        );
      } else {
        limits.push(
          `uv.lock이 존재하지 않아 uv.lock 자동 생성을 막기 위해 격리된 venv('${venvDir}') 폴백을 사용합니다.`,
        );
      }
      if (extraPackages.length > 0) {
        limits.push(
          `venv 폴백에서는 --with(${extraPackages.join(', ')}) 자동 오버레이가 비활성화되므로 도구 캐시 PYTHONPATH 주입을 사용하세요.`,
        );
      }
    } else if (!hasUvLock) {
      // CRITICAL PoC-2 #5: uv.lock 부재 시 직접 `uv run` 호출 절대 금지 (`?? uv.lock` 자동 생성 방지!)
      mode = 'no-project';
      delete env.UV_FROZEN;
      delete env.UV_LOCKED;
      env.UV_PROJECT_ENVIRONMENT = venvDir;

      const srcEntries = hasSrcDir ? [path.join(resolvedRoot, 'src'), resolvedRoot] : [resolvedRoot];
      env.PYTHONPATH = prependEnvPathList(
        srcEntries,
        env.PYTHONPATH ?? effectiveBaseEnv.PYTHONPATH,
        this.platform,
      );

      commandPrefix = [uvBin, 'run', '--no-project'];
      if (offline) commandPrefix.push('--offline');
      if (noIndex) commandPrefix.push('--no-index');
      if (findLinksDir) commandPrefix.push('--find-links', findLinksDir);
      if (this.options.python) commandPrefix.push('--python', this.options.python);
      commandPrefix.push(...withArgs, '--');

      limits.push(
        'uv.lock이 없어 대상 저장소에 uv.lock이 자동 생성되는 것을 막기 위해 --no-project 격리 모드로 실행합니다.',
      );
      if (setuptoolsSafeMode) {
        limits.push(
          `setuptools/in-place 빌드 백엔드(${pyproject?.buildBackend ?? 'legacy'})가 감지되어 --no-project + PYTHONPATH 모드로 빌드 오염을 차단합니다.`,
        );
      }
    } else if (setuptoolsSafeMode) {
      // CRITICAL PoC-2 #4: setuptools `[build-system]` 안전 모드
      // `uv sync --frozen --no-install-project` + `PYTHONPATH=<src>` + `uv run --no-sync --with ...`
      mode = 'setuptools-safe';
      env.UV_PROJECT_ENVIRONMENT = venvDir;
      if (strictLockfile) {
        env.UV_LOCKED = '1';
        delete env.UV_FROZEN;
      } else {
        env.UV_FROZEN = '1';
        delete env.UV_LOCKED;
      }

      const srcEntries = hasSrcDir ? [path.join(resolvedRoot, 'src'), resolvedRoot] : [resolvedRoot];
      env.PYTHONPATH = prependEnvPathList(
        srcEntries,
        env.PYTHONPATH ?? effectiveBaseEnv.PYTHONPATH,
        this.platform,
      );

      syncCommand = buildUvSafeSyncCommand({
        uvExecutable: uvBin,
        offline,
        strictLockfile,
        noIndex,
        findLinksDir,
        python: this.options.python,
      });

      commandPrefix = [uvBin, 'run'];
      if (offline) commandPrefix.push('--offline');
      if (noIndex) commandPrefix.push('--no-index');
      if (findLinksDir) commandPrefix.push('--find-links', findLinksDir);
      if (this.options.python) commandPrefix.push('--python', this.options.python);
      commandPrefix.push('--no-sync', ...withArgs, '--');

      limits.push(
        `setuptools in-place 빌드 백엔드(${pyproject?.buildBackend ?? 'legacy'}) 감지: 대상 build/·*.egg-info/ 오염 방지를 위해 'uv sync ${strictLockfile ? '--locked' : '--frozen'} --no-install-project' + PYTHONPATH + 'uv run --no-sync' 안전 모드를 적용합니다.`,
      );
      if (pyproject?.mayHaveNativeExtensions) {
        limits.push(
          '네이티브 확장 빌드 의존성이 감지되었습니다. 순수 Python 우회가 불가능하면 container Runner 격리 또는 예외 목록(build/, *.egg-info/) 처리를 사용하세요.',
        );
      }
    } else {
      // 표준 `uv.lock` + non-setuptools 프로젝트: UV_PROJECT_ENVIRONMENT + UV_FROZEN/UV_LOCKED + --with
      mode = strictLockfile ? 'locked' : 'frozen';
      env.UV_PROJECT_ENVIRONMENT = venvDir;
      if (strictLockfile) {
        env.UV_LOCKED = '1';
        delete env.UV_FROZEN;
      } else {
        env.UV_FROZEN = '1';
        delete env.UV_LOCKED;
      }

      commandPrefix = [uvBin, 'run'];
      if (offline) commandPrefix.push('--offline');
      if (noIndex) commandPrefix.push('--no-index');
      if (findLinksDir) commandPrefix.push('--find-links', findLinksDir);
      if (this.options.python) commandPrefix.push('--python', this.options.python);
      commandPrefix.push(strictLockfile ? '--locked' : '--frozen');
      commandPrefix.push(...withArgs, '--');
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
      mode,
      envBaseDir,
      venvDir,
      uvCacheDir,
      pytestCacheDir,
      pytestArgs,
      hasUvLock,
      setuptoolsSafeMode,
      ...(syncCommand !== undefined ? { syncCommand } : {}),
      pyproject,
      resolved,
    };
  }

  /**
   * `setuptools-safe` 계획의 `uv sync --frozen --no-install-project` 단계를 실제로 실행한다.
   */
  async executeSafeSync(
    plan: UvPreparedPlan,
    targetRoot: string,
    timeoutMs = 120_000,
  ): Promise<ExecCommandResult> {
    if (!plan.syncCommand || plan.syncCommand.length === 0) {
      throw new EnvironmentError('UvPreparedPlan does not include a syncCommand');
    }
    const [cmd, ...args] = plan.syncCommand;
    const baseEnv = this.options.baseEnv ?? process.env;
    return this.execFn(cmd, args, {
      cwd: path.resolve(targetRoot),
      env: { ...baseEnv, ...plan.resolved.env },
      timeoutMs,
      platform: this.platform,
    });
  }

  /**
   * 격리된 `python3 -m venv <venvDir>` 환경을 `.unfold-lens/env/...` 아래에 생성한다.
   * 대상 루트 `.venv`를 절대 생성하지 않는다.
   */
  async ensureIsolatedVenv(
    venvDir: string,
    targetRoot: string,
    timeoutMs = 60_000,
  ): Promise<ExecCommandResult> {
    const absVenvDir = path.resolve(venvDir);
    const pyBin = this.options.python ?? this.options.pythonExecutable ?? (this.platform === 'win32' ? 'python' : 'python3');
    const baseEnv = this.options.baseEnv ?? process.env;
    return this.execFn(pyBin, ['-m', 'venv', absVenvDir], {
      cwd: path.resolve(targetRoot),
      env: { ...baseEnv, PYTHONDONTWRITEBYTECODE: '1' },
      timeoutMs,
      platform: this.platform,
    });
  }

  async prepare(req: ToolchainRequest): Promise<ResolvedToolchain> {
    const plan = await this.preparePlan(req);
    if (this.options.autoSync && plan.syncCommand) {
      const syncResult = await this.executeSafeSync(plan, req.targetRoot);
      if (syncResult.exitCode !== 0) {
        throw new EnvironmentError(
          `uv safe sync failed with exit code ${String(syncResult.exitCode)}: ${syncResult.stderr.trim()}`,
          {
            details: {
              syncCommand: plan.syncCommand,
              exitCode: syncResult.exitCode,
              stderr: syncResult.stderr,
            },
          },
        );
      }
    }
    return plan.resolved;
  }
}

export function createUvToolchainProvider(options?: UvProviderOptions): UvToolchainProvider {
  return new UvToolchainProvider(options);
}
