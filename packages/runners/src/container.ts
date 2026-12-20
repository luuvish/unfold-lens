import { lstatSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import {
  EnvironmentError,
  SchemaError,
  ToolUnavailableError,
  type ExecutionEnvironment,
} from '@unfold-lens/core';
import type {
  ExecutionRequest,
  ExecutionResult,
  Runner,
  RunnerAvailability,
} from '@unfold-lens/plugin-sdk';
import {
  assertSafeRelativePosixPath,
  getLensRoot,
  toFsPath,
  toPosixPath,
} from '@unfold-lens/store';
import {
  DEFAULT_KILL_GRACE_MS,
  DEFAULT_MAX_OUTPUT_BYTES_WARN,
  DEFAULT_TIMEOUT_MS,
  dedupeLimits,
  execSmallCapture,
  normalizeArchName,
  parsePlatformString,
  prepareExecutionInput,
  spawnStreamingProcess,
  type SmallCommandCapture,
  type SpawnStreamingOptions,
  type SpawnStreamingResult,
} from './process-utils.js';

export type ContainerEngine = 'docker' | 'podman';

export interface ContainerExceptionMount {
  /** 대상 저장소 기준 POSIX 상대 경로 (예: `'node_modules'`, `'.lake'`). */
  readonly path: string;
  /** 격리 마운트 전략. 기본값 `'tmpfs'`. `'volume'`은 컨테이너 내부 익명 볼륨 오버레이를 사용한다. */
  readonly strategy?: 'tmpfs' | 'volume';
  /** `tmpfs` 마운트 옵션 (기본값 `'rw,nosuid,nodev'`). */
  readonly tmpfsOptions?: string;
  /**
   * 호스트 대상 루트에 마운트 지점 디렉터리가 없거나 디렉터리가 아닐 때의 동작.
   * - `'skip'` (기본값): 호스트 저장소에 디렉터리를 생성하지 않고(`UL-ENV-001`) 해당 오버레이 마운트를
   *   생략한 뒤 `limits`와 `skippedExceptionMounts`에 기록한다 (`runc`의 `:ro /workspace` `mkdirat` exit 125 방지).
   * - `'error'`: 호스트를 수정하지 않고 즉시 `EnvironmentError`를 던진다.
   */
  readonly onMissingMountpoint?: 'skip' | 'error';
}

export interface BuildContainerRunArgsOptions {
  readonly engine?: ContainerEngine;
  readonly targetRoot: string;
  /** 컨테이너 내부 대상 저장소 마운트 경로. 기본값 `'/workspace'`. */
  readonly workspaceMount?: string;
  /** 대상 저장소 기준 작업 디렉터리 (POSIX 상대 경로). */
  readonly workdirRelative?: string;
  readonly image: string;
  readonly command: readonly string[];
  /** 실행 단계. `'run'`일 때 `network` 미지정 시 `--network none`을 강제한다 (`UL-RUN-006`). */
  readonly phase?: 'run' | 'build' | 'index';
  readonly network?: 'none' | 'default';
  /** 목표 Linux 플랫폼 (예: `'linux-amd64'`, `'linux/arm64'`). 미지정 시 `linux/<hostArch>`. */
  readonly platform?: string;
  readonly hostPlatform?: NodeJS.Platform;
  readonly hostArch?: string;
  /** Linux 호스트 `--user uid:gid` 매핑. `false`이면 생략한다 (`UL-SAFE-004`). */
  readonly user?: string | false;
  readonly hostUid?: number;
  readonly hostGid?: number;
  /** 컨테이너에 주입할 환경 변수 (`-e KEY=VALUE`). */
  readonly env?: Readonly<Record<string, string>>;
  /** 호스트 `.unfold-lens/` 경로. 미지정 시 `<targetRoot>/.unfold-lens`. */
  readonly lensHostDir?: string;
  /**
   * 호스트 비수정 예외 목록 디렉터리(`node_modules`, `.lake` 등)의 컨테이너 내부 격리 마운트 옵션 (`UL-RUN-003`).
   */
  readonly exceptionMounts?: readonly ContainerExceptionMount[];
  /** 타임아웃 시 강제 정리를 위한 컨테이너 이름 (`--name`). */
  readonly containerName?: string;
}

export interface BuiltContainerRunArgs {
  readonly engine: ContainerEngine;
  readonly args: readonly string[];
  readonly workspaceMount: string;
  readonly lensMount: string;
  readonly network: 'none' | 'default';
  readonly targetOs: 'linux';
  readonly targetArch: string;
  readonly targetPlatform: string;
  readonly ociPlatform: string;
  readonly emulated: boolean;
  readonly emulator?: string;
  readonly userMapping?: string;
  readonly skippedExceptionMounts: readonly string[];
  readonly limits: readonly string[];
}

export type ContainerProbeExecutor = (
  cmd: string,
  args: readonly string[],
) => Promise<SmallCommandCapture>;

export type ContainerSpawnExecutor = (
  options: SpawnStreamingOptions,
) => Promise<SpawnStreamingResult>;

export interface ContainerRunnerOptions {
  readonly name?: string;
  readonly engine?: 'auto' | ContainerEngine;
  readonly defaultImage?: string;
  readonly workspaceMount?: string;
  readonly exceptionMounts?: readonly ContainerExceptionMount[];
  readonly user?: string | false;
  /**
   * 컨테이너 내부 도구체인 버전 맵을 명시적으로 지정할 때 사용한다.
   * 미지정 시 호스트에서 조회된 `req.toolchain.toolchains`는 컨테이너 `at.environment`에 기록하지 않는다.
   */
  readonly containerToolchains?: Readonly<Record<string, string>>;
  readonly defaultTimeoutMs?: number;
  readonly killGraceMs?: number;
  readonly maxOutputBytesWarn?: number;
  readonly hostPlatform?: NodeJS.Platform;
  readonly hostArch?: string;
  readonly hostUid?: number;
  readonly hostGid?: number;
  readonly probeExecutor?: ContainerProbeExecutor;
  readonly spawnExecutor?: ContainerSpawnExecutor;
}

function inspectHostExceptionMountDir(
  resolvedTarget: string,
  safeRel: string,
): 'directory' | 'missing' | 'not-directory' {
  const hostMountPath = path.join(resolvedTarget, ...safeRel.split('/'));
  try {
    const info = lstatSync(toFsPath(hostMountPath));
    return info.isDirectory() ? 'directory' : 'not-directory';
  } catch (err) {
    const code =
      err !== null && typeof err === 'object' && 'code' in err
        ? (err as { code?: unknown }).code
        : undefined;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return 'missing';
    }
    return 'not-directory';
  }
}

function getEmulatorNameForArch(targetArch: string): string {
  if (targetArch === 'amd64') return 'qemu-x86_64';
  if (targetArch === 'arm64') return 'qemu-aarch64';
  return `qemu-${targetArch}`;
}

function resolveContainerPlatform(
  rawPlatform: string | undefined,
  hostArch: string,
): { readonly targetArch: string; readonly targetPlatform: string; readonly ociPlatform: string } {
  const normalizedHostArch = normalizeArchName(hostArch);
  if (rawPlatform === undefined || rawPlatform.trim().length === 0) {
    return {
      targetArch: normalizedHostArch,
      targetPlatform: `linux-${normalizedHostArch}`,
      ociPlatform: `linux/${normalizedHostArch}`,
    };
  }
  const parsed = parsePlatformString(rawPlatform);
  if (parsed.os !== 'linux') {
    throw new SchemaError(
      `ContainerRunner only supports Linux target platforms (got '${rawPlatform}')`,
      { path: 'platform' },
    );
  }
  return {
    targetArch: parsed.arch,
    targetPlatform: `linux-${parsed.arch}`,
    ociPlatform: `linux/${parsed.arch}`,
  };
}

/**
 * Docker / Podman `run` 명령 인자 배열을 생성한다 (`UL-RUN-003`, `UL-RUN-006`, `UL-SAFE-004`).
 * - `/workspace` 읽기 전용(`:ro`) 마운트 + 사전 생성 `.unfold-lens/` 쓰기 가능(`:rw`) 마운트
 * - `phase === 'run'`일 때 명시적 허용이 없으면 `--network none` 강제
 * - 호스트 아키텍처와 다른 `--platform linux/<arch>` 지정 시 `emulated: true`·`emulator`·`limits` 산출
 * - Linux 호스트에서 `--user <uid>:<gid>` 매핑
 * - 예외 디렉터리(`node_modules/`, `.lake/` 등) `tmpfs`/익명 볼륨 오버레이 마운트 지원
 */
export function buildContainerRunArgs(
  options: BuildContainerRunArgsOptions,
): BuiltContainerRunArgs {
  const engine: ContainerEngine = options.engine ?? 'docker';
  if (typeof options.image !== 'string' || options.image.trim().length === 0) {
    throw new SchemaError('Container image must be a non-empty string', { path: 'image' });
  }
  if (options.command.length === 0 || options.command[0].trim().length === 0) {
    throw new SchemaError('Container command must be a non-empty argument array', {
      path: 'command',
    });
  }

  const workspaceMount = options.workspaceMount ?? '/workspace';
  if (!workspaceMount.startsWith('/') || workspaceMount.endsWith('/')) {
    throw new SchemaError(
      `workspaceMount must be an absolute POSIX path without trailing slash: ${workspaceMount}`,
      { path: 'workspaceMount' },
    );
  }
  const lensMount = `${workspaceMount}/.unfold-lens`;

  const resolvedTarget = path.resolve(options.targetRoot);
  const resolvedLens = options.lensHostDir
    ? path.resolve(options.lensHostDir)
    : getLensRoot(resolvedTarget);

  const hostPlatform = options.hostPlatform ?? process.platform;
  const hostArch = normalizeArchName(options.hostArch ?? process.arch);
  const { targetArch, targetPlatform, ociPlatform } = resolveContainerPlatform(
    options.platform,
    hostArch,
  );

  const emulated = targetArch !== hostArch;
  const emulator = emulated ? getEmulatorNameForArch(targetArch) : undefined;

  const phase = options.phase ?? 'run';
  const network: 'none' | 'default' = options.network ?? (phase === 'run' ? 'none' : 'default');

  const limits: string[] = [];
  if (emulated) {
    limits.push(
      `Container platform ${ociPlatform} differs from host architecture ${hostArch}; running under ${emulator} emulation (timing, concurrency, and hardware exceptions may differ from native execution).`,
    );
  }

  let workdir = workspaceMount;
  if (options.workdirRelative !== undefined && options.workdirRelative.trim().length > 0) {
    const safeWorkdir = assertSafeRelativePosixPath(options.workdirRelative, 'workdirRelative');
    workdir = `${workspaceMount}/${safeWorkdir}`;
  }

  const args: string[] = ['run', '--rm'];

  if (options.containerName !== undefined && options.containerName.trim().length > 0) {
    args.push('--name', options.containerName.trim());
  }

  args.push('--platform', ociPlatform);

  if (network === 'none') {
    args.push('--network', 'none');
  }

  // Linux 호스트 UID/GID 소유권 보존 (`UL-SAFE-004`)
  let userMapping: string | undefined;
  if (options.user !== false) {
    if (typeof options.user === 'string' && options.user.trim().length > 0) {
      userMapping = options.user.trim();
    } else if (hostPlatform === 'linux') {
      const uid =
        options.hostUid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
      const gid =
        options.hostGid ?? (typeof process.getgid === 'function' ? process.getgid() : undefined);
      if (uid !== undefined && gid !== undefined) {
        userMapping = `${uid}:${gid}`;
      }
    }
  }
  if (userMapping !== undefined) {
    args.push('--user', userMapping);
  }

  // 대상 루트 :ro 마운트 + .unfold-lens/ :rw 마운트 (`UL-RUN-003`)
  args.push('-v', `${resolvedTarget}:${workspaceMount}:ro`);
  args.push('-v', `${resolvedLens}:${lensMount}:rw`);

  // 예외 디렉터리(node_modules/, .lake/ 등) 격리 오버레이/tmpfs 마운트.
  // `:ro /workspace` 아래에 호스트 마운트 지점 디렉터리가 없으면 runc가 `mkdirat ...: read-only file system`
  // (exit 125)으로 실패하며, Unfold Lens는 대상 저장소에 디렉터리를 생성하지 않는다 (`UL-ENV-001`).
  const skippedExceptionMounts: string[] = [];
  for (let i = 0; i < (options.exceptionMounts?.length ?? 0); i++) {
    const entry = options.exceptionMounts![i];
    const safeRel = assertSafeRelativePosixPath(entry.path, `exceptionMounts[${i}].path`);
    const targetPath = `${workspaceMount}/${safeRel}`;
    const strategy = entry.strategy ?? 'tmpfs';
    const mountState = inspectHostExceptionMountDir(resolvedTarget, safeRel);

    if (mountState !== 'directory') {
      const reason =
        mountState === 'missing'
          ? `Host exception mountpoint '${safeRel}' does not exist under '${resolvedTarget}'; runc cannot create mountpoints inside read-only ${workspaceMount} and Unfold Lens never creates directories in the target repository.`
          : `Host exception mountpoint '${safeRel}' under '${resolvedTarget}' is not a directory; cannot mount a ${strategy} directory overlay under read-only ${workspaceMount}.`;

      if (entry.onMissingMountpoint === 'error') {
        throw new EnvironmentError(reason, {
          details: {
            kind: 'container',
            exceptionMount: safeRel,
            strategy,
            mountState,
          },
        });
      }

      skippedExceptionMounts.push(safeRel);
      limits.push(
        mountState === 'missing'
          ? `Skipped container ${strategy} exception mount for '${safeRel}' because '${safeRel}' does not exist as a directory under read-only ${workspaceMount} on the host (runc cannot create mountpoints inside a :ro bind mount, and Unfold Lens never creates directories in the target repository).`
          : `Skipped container ${strategy} exception mount for '${safeRel}' because host path '${safeRel}' is not a directory (cannot mount a directory overlay over a non-directory under read-only ${workspaceMount}).`,
      );
      continue;
    }

    if (strategy === 'tmpfs') {
      const opts = entry.tmpfsOptions?.trim() || 'rw,nosuid,nodev';
      args.push('--tmpfs', `${targetPath}:${opts}`);
    } else {
      args.push('--mount', `type=volume,target=${targetPath}`);
    }
    limits.push(
      `Mounted exception directory '${safeRel}' via container ${strategy} overlay; host cleanliness is verified after execution.`,
    );
  }

  args.push('-w', workdir);

  if (options.env) {
    for (const key of Object.keys(options.env).sort()) {
      args.push('-e', `${key}=${options.env[key]}`);
    }
  }

  args.push(options.image.trim(), ...options.command);

  return {
    engine,
    args,
    workspaceMount,
    lensMount,
    network,
    targetOs: 'linux',
    targetArch,
    targetPlatform,
    ociPlatform,
    emulated,
    ...(emulator !== undefined ? { emulator } : {}),
    ...(userMapping !== undefined ? { userMapping } : {}),
    skippedExceptionMounts,
    limits,
  };
}

export interface ResolvedImageDigest {
  readonly containerImage: string;
  readonly digestResolved: boolean;
  readonly limit?: string;
}

/**
 * 실행 이미지의 실제 불변 digest(`repo@sha256:...`)를 조회해 `at.environment.containerImage`에 기록한다 (`UL-RUN-006`).
 */
export async function resolveContainerImageDigest(
  engine: ContainerEngine,
  image: string,
  probeExecutor: ContainerProbeExecutor = execSmallCapture,
): Promise<ResolvedImageDigest> {
  const trimmed = image.trim();
  if (/@sha256:[0-9a-f]{64}$/i.test(trimmed)) {
    return {
      containerImage: trimmed,
      digestResolved: true,
    };
  }

  const repoDigestProbe = await probeExecutor(engine, [
    'image',
    'inspect',
    '--format',
    '{{index .RepoDigests 0}}',
    trimmed,
  ]);
  if (repoDigestProbe.ok) {
    const candidate = repoDigestProbe.stdout.trim();
    if (/@sha256:[0-9a-f]{64}$/i.test(candidate)) {
      return {
        containerImage: candidate,
        digestResolved: true,
      };
    }
  }

  const idProbe = await probeExecutor(engine, ['image', 'inspect', '--format', '{{.Id}}', trimmed]);
  if (idProbe.ok) {
    const rawId = idProbe.stdout.trim();
    const shaMatch = /(sha256:[0-9a-f]{64})/i.exec(rawId);
    if (shaMatch) {
      const repoWithoutTag = trimmed.replace(/:[^/@]+$/, '');
      return {
        containerImage: `${repoWithoutTag}@${shaMatch[1].toLowerCase()}`,
        digestResolved: true,
      };
    }
  }

  return {
    containerImage: trimmed,
    digestResolved: false,
    limit: `Could not resolve immutable SHA-256 digest for container image '${trimmed}'; recorded image reference as given.`,
  };
}

let containerCounter = 0;

/**
 * 1차 컨테이너 실행 백엔드 (`UL-RUN-001`, `UL-RUN-002`, `UL-RUN-003`, `UL-RUN-006`, `UL-RUN-007`).
 * Docker / Podman 컨테이너에서 `/workspace` `:ro` + `.unfold-lens/` `:rw` 마운트 격리로 실행한다.
 */
export class ContainerRunner implements Runner {
  readonly kind = 'container' as const;
  readonly name: string;
  private readonly preferredEngine: 'auto' | ContainerEngine;
  private readonly defaultImage?: string;
  private readonly workspaceMount: string;
  private readonly exceptionMounts: readonly ContainerExceptionMount[];
  private readonly user?: string | false;
  private readonly containerToolchains?: Readonly<Record<string, string>>;
  private readonly defaultTimeoutMs: number;
  private readonly killGraceMs: number;
  private readonly maxOutputBytesWarn: number;
  private readonly hostPlatform: NodeJS.Platform;
  private readonly hostArch: string;
  private readonly hostUid?: number;
  private readonly hostGid?: number;
  private readonly probeExecutor: ContainerProbeExecutor;
  private readonly spawnExecutor: ContainerSpawnExecutor;

  constructor(options: ContainerRunnerOptions = {}) {
    this.name = options.name ?? 'container';
    this.preferredEngine = options.engine ?? 'auto';
    this.defaultImage = options.defaultImage;
    this.workspaceMount = options.workspaceMount ?? '/workspace';
    this.exceptionMounts = options.exceptionMounts ?? [];
    this.user = options.user;
    this.containerToolchains = options.containerToolchains;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    this.maxOutputBytesWarn = options.maxOutputBytesWarn ?? DEFAULT_MAX_OUTPUT_BYTES_WARN;
    this.hostPlatform = options.hostPlatform ?? process.platform;
    this.hostArch = options.hostArch ?? process.arch;
    this.hostUid = options.hostUid;
    this.hostGid = options.hostGid;
    this.probeExecutor = options.probeExecutor ?? execSmallCapture;
    this.spawnExecutor = options.spawnExecutor ?? spawnStreamingProcess;
  }

  async probe(): Promise<RunnerAvailability> {
    const candidates: readonly ContainerEngine[] =
      this.preferredEngine === 'auto' ? ['docker', 'podman'] : [this.preferredEngine];
    const diagnostics: Record<string, unknown> = {};

    for (const engine of candidates) {
      const versionRes = await this.probeExecutor(engine, ['--version']);
      if (versionRes.notFound) {
        diagnostics[engine] = { cliInstalled: false };
        continue;
      }
      if (!versionRes.ok) {
        diagnostics[engine] = {
          cliInstalled: true,
          versionError: versionRes.stderr.trim() || versionRes.error?.message || 'unknown error',
        };
        continue;
      }

      const cliVersion = versionRes.stdout.trim();
      const infoRes = await this.probeExecutor(engine, ['info', '--format', '{{.ServerVersion}}']);
      if (!infoRes.ok) {
        const stderr = infoRes.stderr.trim() || infoRes.error?.message || 'daemon unreachable';
        diagnostics[engine] = {
          cliInstalled: true,
          cliVersion,
          daemonReachable: false,
          stderr,
        };
        continue;
      }

      const normalizedArch = normalizeArchName(this.hostArch);
      return {
        kind: 'container',
        available: true,
        platform: `linux-${normalizedArch}`,
        details: {
          engine,
          cliVersion,
          serverVersion: infoRes.stdout.trim() || undefined,
        },
      };
    }

    const installedWithBlockedDaemon = candidates.find(engine => {
      const info = diagnostics[engine] as { cliInstalled?: boolean } | undefined;
      return info?.cliInstalled === true;
    });

    const reason = installedWithBlockedDaemon
      ? `Container CLI '${installedWithBlockedDaemon}' is installed, but its daemon/socket is not reachable.`
      : `No supported container engine (${candidates.join(', ')}) was found on PATH.`;

    return {
      kind: 'container',
      available: false,
      reason,
      details: {
        tried: candidates,
        diagnostics,
      },
    };
  }

  async execute(req: ExecutionRequest): Promise<ExecutionResult> {
    const image = req.containerImage ?? req.profile?.image ?? this.defaultImage;
    if (!image || image.trim().length === 0) {
      throw new EnvironmentError(
        'ContainerRunner requires a container image via req.containerImage, req.profile.image, or defaultImage',
        { details: { kind: 'container' } },
      );
    }

    const availability = await this.probe();
    if (!availability.available) {
      throw new ToolUnavailableError(
        availability.reason ?? 'No container engine (docker/podman) is available',
        {
          tool: this.preferredEngine === 'auto' ? 'docker' : this.preferredEngine,
          details: availability.details,
        },
      );
    }

    const engine = (availability.details?.engine as ContainerEngine | undefined) ?? 'docker';
    const resolvedTarget = path.resolve(req.targetRoot);
    const lensHostDir = getLensRoot(resolvedTarget);

    // UL-RUN-003: `.unfold-lens/`를 컨테이너 실행 전에 사전 생성해 호스트 소유권과 :rw 마운트를 보장한다.
    await mkdir(toFsPath(lensHostDir), { recursive: true });

    let workdirRelative: string | undefined;
    if (req.cwd !== undefined) {
      const resolvedCwd = path.resolve(req.cwd);
      const rel = path.relative(resolvedTarget, resolvedCwd);
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new SchemaError(
          `Container execution cwd '${req.cwd}' must reside inside targetRoot '${resolvedTarget}'`,
          { path: 'cwd' },
        );
      }
      if (rel.length > 0 && rel !== '.') {
        workdirRelative = toPosixPath(rel);
      }
    }

    // 호스트에서 해결된 `req.toolchain`의 commandPrefix/env/toolchains는 컨테이너 내부 바이너리·경로가
    // 아니므로 컨테이너 실행 및 `at.environment`에 누수시키지 않고 저장소 고유 lockfileHashes와 limits만 보존한다.
    const droppedHostToolchainParts: string[] = [];
    if (req.toolchain?.commandPrefix && req.toolchain.commandPrefix.length > 0) {
      droppedHostToolchainParts.push('commandPrefix');
    }
    if (req.toolchain?.env && Object.keys(req.toolchain.env).length > 0) {
      droppedHostToolchainParts.push('env');
    }
    if (req.toolchain?.toolchains && Object.keys(req.toolchain.toolchains).length > 0) {
      droppedHostToolchainParts.push('toolchains');
    }

    const prepared = prepareExecutionInput(
      {
        command: req.command,
        ...(req.env !== undefined ? { env: req.env } : {}),
        ...(req.allowedEnvKeys !== undefined ? { allowedEnvKeys: req.allowedEnvKeys } : {}),
        ...(req.profile !== undefined ? { profile: req.profile } : {}),
      },
      {},
    );
    const digestInfo = await resolveContainerImageDigest(engine, image, this.probeExecutor);

    containerCounter += 1;
    const containerName = `unfold-lens-${process.pid}-${Date.now()}-${containerCounter}`;

    const built = buildContainerRunArgs({
      engine,
      targetRoot: resolvedTarget,
      workspaceMount: this.workspaceMount,
      ...(workdirRelative !== undefined ? { workdirRelative } : {}),
      image: digestInfo.containerImage,
      command: prepared.effectiveCommand,
      phase: 'run',
      network: req.network ?? 'none',
      platform: req.platform ?? req.profile?.platform,
      hostPlatform: this.hostPlatform,
      hostArch: this.hostArch,
      user: this.user,
      hostUid: this.hostUid,
      hostGid: this.hostGid,
      env: prepared.injectedEnv,
      lensHostDir,
      exceptionMounts: this.exceptionMounts,
      containerName,
    });

    const stdoutPath = path.resolve(
      req.stdoutPath ?? path.join(req.outputDir, 'process', 'stdout'),
    );
    const stderrPath = path.resolve(
      req.stderrPath ?? path.join(req.outputDir, 'process', 'stderr'),
    );
    const timeoutMs = req.timeoutMs ?? req.profile?.timeoutMs ?? this.defaultTimeoutMs;

    const procResult = await this.spawnExecutor({
      command: [engine, ...built.args],
      cwd: resolvedTarget,
      env: process.env,
      stdoutPath,
      stderrPath,
      timeoutMs,
      killGraceMs: this.killGraceMs,
      maxOutputBytesWarn: this.maxOutputBytesWarn,
      onTimeout: async () => {
        await this.probeExecutor(engine, ['rm', '-f', containerName]).catch(() => undefined);
      },
    });

    const explicitContainerToolchains =
      this.containerToolchains !== undefined &&
      Object.keys(this.containerToolchains).length > 0
        ? { ...this.containerToolchains }
        : undefined;
    const hasLockfiles =
      req.toolchain?.lockfileHashes !== undefined &&
      Object.keys(req.toolchain.lockfileHashes).length > 0;

    const environment: ExecutionEnvironment = {
      os: built.targetOs,
      arch: built.targetArch,
      runner: 'container',
      emulated: built.emulated,
      ...(built.emulator !== undefined ? { emulator: built.emulator } : {}),
      containerImage: digestInfo.containerImage,
      ...(explicitContainerToolchains !== undefined
        ? { toolchains: explicitContainerToolchains }
        : {}),
      ...(hasLockfiles ? { lockfileHashes: { ...req.toolchain!.lockfileHashes } } : {}),
    };

    const hostToolchainOmissionLimit =
      droppedHostToolchainParts.length > 0
        ? [
            `Omitted host-side toolchain ${droppedHostToolchainParts.join(', ')} from container execution to prevent leaking host binary versions or paths into '${digestInfo.containerImage}'.`,
          ]
        : undefined;

    const limits = dedupeLimits([
      req.toolchain?.limits,
      hostToolchainOmissionLimit,
      prepared.envWarnings,
      built.limits,
      digestInfo.limit !== undefined ? [digestInfo.limit] : undefined,
      procResult.limits,
    ]);

    return {
      exitCode: procResult.exitCode,
      signal: procResult.signal,
      timedOut: procResult.timedOut,
      startedAt: procResult.startedAt,
      finishedAt: procResult.finishedAt,
      stdoutPath,
      stderrPath,
      environment,
      recordedEnv: prepared.recordedEnv,
      limits,
    };
  }
}
