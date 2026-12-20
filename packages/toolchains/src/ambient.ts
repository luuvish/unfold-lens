import * as path from 'node:path';
import type {
  DetectedToolchain,
  ResolvedToolchain,
  ToolchainProvider,
  ToolchainRequest,
} from '@unfold-lens/plugin-sdk';
import {
  computeLockfileHashes,
  execCommand,
  isDirectory,
  isRegularFile,
  probeToolVersion,
  type ExecCommandFn,
} from './utils.js';

export interface ToolProbeSpec {
  readonly key: string;
  readonly command: string;
  readonly args: readonly string[];
}

export interface AmbientProviderOptions {
  readonly exec?: ExecCommandFn;
  readonly baseEnv?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly probeTimeoutMs?: number;
  readonly extraProbeTools?: readonly ToolProbeSpec[];
}

const BASELINE_PROBES: readonly ToolProbeSpec[] = [
  { key: 'node', command: 'node', args: ['--version'] },
  { key: 'cargo', command: 'cargo', args: ['--version'] },
  { key: 'rustc', command: 'rustc', args: ['--version'] },
  { key: 'python3', command: 'python3', args: ['--version'] },
];

/**
 * 기존 호스트/컨테이너의 `PATH`와 기존 프로젝트 환경(`.venv`, `node_modules`)을
 * 읽기·실행 전용으로 재사용하는 `ToolchainProvider` (`UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-005`).
 */
export class AmbientToolchainProvider implements ToolchainProvider {
  readonly name = 'ambient' as const;
  private readonly execFn: ExecCommandFn;
  private readonly baseEnv: Readonly<Record<string, string | undefined>> | undefined;
  private readonly platform: NodeJS.Platform;
  private readonly probeTimeoutMs: number;
  private readonly extraProbeTools: readonly ToolProbeSpec[];

  constructor(options: AmbientProviderOptions = {}) {
    this.execFn = options.exec ?? execCommand;
    this.baseEnv = options.baseEnv;
    this.platform = options.platform ?? process.platform;
    this.probeTimeoutMs = options.probeTimeoutMs ?? 3_000;
    this.extraProbeTools = options.extraProbeTools ?? [];
  }

  async detect(targetRoot: string): Promise<DetectedToolchain | null> {
    const resolvedRoot = path.resolve(targetRoot);
    const declarationFiles: string[] = [];
    const notes: string[] = [];

    const existingDirs: Array<{ readonly rel: string; readonly label: string }> = [
      { rel: '.venv', label: 'existing .venv reused read-only' },
      { rel: 'node_modules', label: 'existing node_modules reused read-only' },
    ];
    for (const item of existingDirs) {
      if (await isDirectory(path.join(resolvedRoot, item.rel))) {
        declarationFiles.push(item.rel);
        notes.push(item.label);
      }
    }

    const manifests = [
      'Cargo.toml',
      'package.json',
      'pyproject.toml',
      'requirements.txt',
      'lakefile.toml',
      'lakefile.lean',
      'go.mod',
      'global.json',
    ] as const;
    for (const file of manifests) {
      if (await isRegularFile(path.join(resolvedRoot, file))) {
        declarationFiles.push(file);
      }
    }

    let language: string | undefined;
    if (declarationFiles.includes('Cargo.toml')) language = 'rust';
    else if (declarationFiles.includes('lakefile.toml') || declarationFiles.includes('lakefile.lean')) language = 'lean';
    else if (declarationFiles.includes('package.json')) language = 'javascript';
    else if (
      declarationFiles.includes('pyproject.toml') ||
      declarationFiles.includes('requirements.txt') ||
      declarationFiles.includes('.venv')
    ) {
      language = 'python';
    }

    return {
      provider: this.name,
      ...(language !== undefined ? { language } : {}),
      declarationFiles,
      ...(notes.length > 0 ? { notes } : {}),
    };
  }

  async prepare(req: ToolchainRequest): Promise<ResolvedToolchain> {
    const resolvedRoot = path.resolve(req.targetRoot);
    const effectiveBaseEnv = this.baseEnv ?? process.env;
    const limits: string[] = [];
    const env: Record<string, string> = {};

    // 프로필 환경 변수 병합 (단, RUSTUP_TOOLCHAIN은 명시 오버라이드 시에만 설정됨).
    if (req.profile?.env) {
      for (const [k, v] of Object.entries(req.profile.env)) {
        env[k] = v;
      }
    }

    const [
      hasVenvDir,
      hasNodeModules,
      hasPyproject,
      hasRequirements,
      hasPackageJson,
      hasPnpmLock,
      hasYarnLock,
      hasUvLock,
      hasLeanToolchain,
      hasSdkmanrc,
      hasGlobalJson,
      lockfileHashes,
    ] = await Promise.all([
      isDirectory(path.join(resolvedRoot, '.venv')),
      isDirectory(path.join(resolvedRoot, 'node_modules')),
      isRegularFile(path.join(resolvedRoot, 'pyproject.toml')),
      isRegularFile(path.join(resolvedRoot, 'requirements.txt')),
      isRegularFile(path.join(resolvedRoot, 'package.json')),
      isRegularFile(path.join(resolvedRoot, 'pnpm-lock.yaml')),
      isRegularFile(path.join(resolvedRoot, 'yarn.lock')),
      isRegularFile(path.join(resolvedRoot, 'uv.lock')),
      isRegularFile(path.join(resolvedRoot, 'lean-toolchain')),
      isRegularFile(path.join(resolvedRoot, '.sdkmanrc')),
      isRegularFile(path.join(resolvedRoot, 'global.json')),
      computeLockfileHashes(resolvedRoot),
    ]);

    const isPythonProject = hasPyproject || hasRequirements || hasVenvDir || hasUvLock;
    if (isPythonProject && env.PYTHONDONTWRITEBYTECODE === undefined) {
      // [15 문서] 결정 6: ambient Python 실행 시에도 __pycache__ 오염 방지
      env.PYTHONDONTWRITEBYTECODE = '1';
    }

    if (hasVenvDir) {
      limits.push('기존 대상 .venv 디렉터리를 읽기 전용으로 재사용하며 수정하지 않습니다.');
    }
    if (hasNodeModules) {
      limits.push('기존 대상 node_modules 디렉터리를 읽기 전용으로 재사용하며 수정하지 않습니다.');
    }

    const probes: ToolProbeSpec[] = [...BASELINE_PROBES];
    if (hasPackageJson) {
      probes.push({ key: 'npm', command: 'npm', args: ['--version'] });
    }
    if (hasPnpmLock) {
      probes.push({ key: 'pnpm', command: 'pnpm', args: ['--version'] });
    }
    if (hasYarnLock) {
      probes.push({ key: 'yarn', command: 'yarn', args: ['--version'] });
    }
    if (hasUvLock || hasPyproject) {
      probes.push({ key: 'uv', command: 'uv', args: ['--version'] });
    }
    if (hasLeanToolchain) {
      probes.push({ key: 'lean', command: 'lean', args: ['--version'] });
      probes.push({ key: 'lake', command: 'lake', args: ['--version'] });
    }
    if (hasSdkmanrc) {
      probes.push({ key: 'java', command: 'java', args: ['-version'] });
    }
    if (hasGlobalJson) {
      probes.push({ key: 'dotnet', command: 'dotnet', args: ['--version'] });
    }
    for (const extra of this.extraProbeTools) {
      probes.push(extra);
    }

    const probeEnv: Record<string, string | undefined> = {
      ...effectiveBaseEnv,
      ...env,
    };

    const probedPairs = await Promise.all(
      probes.map(async spec => {
        const version = await probeToolVersion(spec.command, spec.args, {
          cwd: resolvedRoot,
          env: probeEnv,
          timeoutMs: this.probeTimeoutMs,
          platform: this.platform,
          exec: this.execFn,
          label: spec.key,
        });
        return [spec.key, version] as const;
      }),
    );

    const toolchains: Record<string, string> = {};
    for (const [key, version] of probedPairs) {
      if (version !== null) {
        toolchains[key] = version;
      }
    }

    // `python3`를 못 찾은 경우 Windows 등의 `python`도 보조 조회한다.
    if (toolchains.python3 === undefined) {
      const pyVer = await probeToolVersion('python', ['--version'], {
        cwd: resolvedRoot,
        env: probeEnv,
        timeoutMs: this.probeTimeoutMs,
        platform: this.platform,
        exec: this.execFn,
        label: 'python',
      });
      if (pyVer !== null) {
        toolchains.python = pyVer;
      }
    }

    // 기존 `.venv` 내부 Python이 있으면 읽기 전용으로 버전만 추가 조회한다.
    if (hasVenvDir) {
      const venvPython =
        this.platform === 'win32'
          ? path.join(resolvedRoot, '.venv', 'Scripts', 'python.exe')
          : path.join(resolvedRoot, '.venv', 'bin', 'python');
      if (await isRegularFile(venvPython)) {
        const venvPyVer = await probeToolVersion(venvPython, ['--version'], {
          cwd: resolvedRoot,
          env: probeEnv,
          timeoutMs: this.probeTimeoutMs,
          platform: this.platform,
          exec: this.execFn,
          label: 'python',
        });
        if (venvPyVer !== null) {
          toolchains['venv-python'] = venvPyVer;
        }
      }
    }

    return {
      provider: this.name,
      env,
      toolchains,
      lockfileHashes,
      ...(limits.length > 0 ? { limits } : {}),
    };
  }
}

export function createAmbientToolchainProvider(
  options?: AmbientProviderOptions,
): AmbientToolchainProvider {
  return new AmbientToolchainProvider(options);
}
