import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import {
  CorruptionError,
  validateEnvConfigFile,
  type EnvConfigFile,
} from '@unfold-lens/core';
import {
  getEnvConfigPath,
  toFsPath,
  toPosixPath,
} from '@unfold-lens/store';

/** 표준 생태계별 lockfile 목록 (`UL-TOOL-005`). 결정적 정렬 순서를 유지한다. */
export const STANDARD_LOCKFILES = [
  'Cargo.lock',
  'Gemfile.lock',
  'bun.lock',
  'bun.lockb',
  'flake.lock',
  'go.sum',
  'gradle.lockfile',
  'lake-manifest.json',
  'package-lock.json',
  'packages.lock.json',
  'pnpm-lock.yaml',
  'poetry.lock',
  'uv.lock',
  'yarn.lock',
] as const;

export interface ExecCommandOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly platform?: NodeJS.Platform;
}

export interface ExecCommandResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly notFound: boolean;
  readonly timedOut: boolean;
  readonly errorCode?: string;
}

export type ExecCommandFn = (
  command: string,
  args: readonly string[],
  options?: ExecCommandOptions,
) => Promise<ExecCommandResult>;

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_BUFFER = 2 * 1024 * 1024;

export function getErrnoCode(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(toFsPath(filePath), fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(toFsPath(filePath));
    return info.isFile();
  } catch {
    return false;
  }
}

export async function isDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(toFsPath(dirPath));
    return info.isDirectory();
  } catch {
    return false;
  }
}

/**
 * 가장 가까운 기존 조상 디렉터리에 쓰기 권한이 있는지 확인한다(파일시스템에 새 디렉터리를 만들지 않음).
 */
export async function isPathWritableWithoutCreating(targetPath: string): Promise<boolean> {
  let current = path.resolve(targetPath);
  for (let depth = 0; depth < 64; depth++) {
    try {
      await access(toFsPath(current), fsConstants.F_OK);
      try {
        await access(toFsPath(current), fsConstants.W_OK);
        return true;
      } catch {
        return false;
      }
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }
  return false;
}

/**
 * Web Crypto API(`globalThis.crypto.subtle`)를 사용해 바이트 배열의 소문자 64-hex SHA-256 해시를 계산한다.
 * (`scripts/check-deps.mjs` 규칙 준수: `node:crypto` 직접 import 금지)
 */
export async function sha256Bytes(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy);
  return Buffer.from(digest).toString('hex');
}

/** 지정 파일의 소문자 64-hex SHA-256 해시를 계산한다. */
export async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(toFsPath(filePath));
  return sha256Bytes(bytes);
}

/** `sha256:<64-hex>` 표준 접두사 형식으로 포맷한다. */
export function formatSha256Digest(hex: string): string {
  return `sha256:${hex.toLowerCase()}`;
}

/**
 * 대상 저장소 루트의 lockfile들에 대해 결정적 SHA-256 해시 맵을 계산한다 (`UL-TOOL-005`).
 * 저장소를 절대 수정하지 않는다.
 */
export async function computeLockfileHashes(
  targetRoot: string,
  extraLockfiles: readonly string[] = [],
): Promise<Readonly<Record<string, string>>> {
  const resolvedRoot = path.resolve(targetRoot);
  const candidates = new Set<string>(STANDARD_LOCKFILES);
  for (const extra of extraLockfiles) {
    const trimmed = extra.trim();
    if (trimmed.length > 0 && !trimmed.includes('..') && !path.isAbsolute(trimmed)) {
      candidates.add(toPosixPath(trimmed));
    }
  }

  const hashes: Record<string, string> = {};
  for (const relPosix of Array.from(candidates).sort()) {
    const hostPath = path.join(resolvedRoot, ...relPosix.split('/'));
    if (!(await isRegularFile(hostPath))) continue;
    const hex = await sha256File(hostPath);
    hashes[relPosix] = formatSha256Digest(hex);
  }
  return hashes;
}

/**
 * `.unfold-lens/config/env.json`이 존재하면 읽어 스키마 검증 후 반환한다. 없으면 `null`.
 */
export async function readOptionalEnvConfig(targetRoot: string): Promise<EnvConfigFile | null> {
  const configPath = getEnvConfigPath(targetRoot);
  let raw: string;
  try {
    raw = await readFile(toFsPath(configPath), 'utf8');
  } catch (err) {
    if (getErrnoCode(err) === 'ENOENT') return null;
    throw new CorruptionError(`Failed to read env config: ${configPath}`, {
      path: configPath,
      cause: err,
    });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch (err) {
    throw new CorruptionError(`Invalid JSON in env config: ${configPath}`, {
      path: configPath,
      cause: err,
    });
  }
  return validateEnvConfigFile(parsed);
}

/**
 * 플랫폼에 맞는 경로 구분자(`:` 또는 `;`)로 환경 변수 경로 목록을 병합한다.
 */
export function prependEnvPathList(
  entries: readonly string[],
  existing: string | undefined,
  platform: NodeJS.Platform = process.platform,
): string {
  const sep = platform === 'win32' ? ';' : ':';
  const result: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const key = platform === 'win32' ? trimmed.toLowerCase() : trimmed;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(trimmed);
  };
  for (const entry of entries) add(entry);
  if (existing && existing.length > 0) {
    for (const part of existing.split(sep)) add(part);
  }
  return result.join(sep);
}

/**
 * `PATH`에서 실행 가능한 명령 경로를 찾는다.
 * 선행 `PATH` 항목(예: 제한된 `mise/shims`)이 `EPERM`/`EACCES`를 반환하더라도
 * 후속 실행 가능한 바이너리(`/opt/homebrew/bin/uv` 등)를 건너뛰지 않고 정상 탐색한다.
 */
export async function resolveExecutableOnPath(
  command: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
  platform: NodeJS.Platform = process.platform,
): Promise<string | null> {
  if (command.includes('/') || command.includes('\\')) {
    try {
      const info = await stat(toFsPath(command));
      if (!info.isFile()) return null;
      if (platform !== 'win32') {
        await access(toFsPath(command), fsConstants.X_OK);
      }
      return command;
    } catch {
      return null;
    }
  }

  const pathVar =
    platform === 'win32'
      ? env.PATH ?? env.Path ?? env.path ?? ''
      : env.PATH ?? '';
  if (pathVar.length === 0) return null;

  const sep = platform === 'win32' ? ';' : ':';
  const dirs = pathVar.split(sep).filter(dir => dir.length > 0);
  const pathExts =
    platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map(ext => ext.trim())
          .filter(Boolean)
      : [''];

  const hasExt = platform === 'win32' && path.win32.extname(command).length > 0;
  const candidateNames = hasExt
    ? [command]
    : pathExts.map(ext => `${command}${ext}`);

  for (const dir of dirs) {
    for (const name of candidateNames) {
      const candidate = platform === 'win32'
        ? path.win32.join(dir, name)
        : path.posix.join(dir, name);
      try {
        const info = await stat(toFsPath(candidate));
        if (!info.isFile()) continue;
        if (platform !== 'win32') {
          await access(toFsPath(candidate), fsConstants.X_OK);
        }
        return candidate;
      } catch {
        // ENOENT / EACCES / EPERM 모두 건너뛰고 다음 PATH 디렉터리를 탐색한다.
        continue;
      }
    }
  }
  return null;
}

/**
 * `shell: false` 인자 배열 기반으로 외부 명령을 안전하게 실행한다 (`UL-ARCH-014`).
 */
export async function execCommand(
  command: string,
  args: readonly string[],
  options: ExecCommandOptions = {},
): Promise<ExecCommandResult> {
  const platform = options.platform ?? process.platform;
  const effectiveEnv = options.env ?? process.env;
  const isBareCommand = !command.includes('/') && !command.includes('\\');
  const resolvedCommand = await resolveExecutableOnPath(command, effectiveEnv, platform);

  if (resolvedCommand === null && isBareCommand) {
    return {
      exitCode: null,
      stdout: '',
      stderr: '',
      notFound: true,
      timedOut: false,
      errorCode: 'ENOENT',
    };
  }

  const targetCommand = resolvedCommand ?? command;

  return new Promise(resolvePromise => {
    try {
      execFile(
        targetCommand,
        [...args],
        {
          cwd: options.cwd,
          env: effectiveEnv as NodeJS.ProcessEnv,
          shell: false,
          windowsHide: true,
          encoding: 'utf8',
          timeout: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
          maxBuffer: options.maxBuffer ?? DEFAULT_MAX_BUFFER,
        },
        (error, stdout, stderr) => {
          const outStr = typeof stdout === 'string' ? stdout : '';
          const errStr = typeof stderr === 'string' ? stderr : '';
          if (!error) {
            resolvePromise({
              exitCode: 0,
              stdout: outStr,
              stderr: errStr,
              notFound: false,
              timedOut: false,
            });
            return;
          }
          const errCode = typeof error.code === 'string' ? error.code : undefined;
          const numericCode = typeof error.code === 'number' ? error.code : null;
          const timedOut = Boolean((error as { killed?: boolean }).killed && error.signal);
          resolvePromise({
            exitCode: numericCode,
            stdout: outStr,
            stderr: errStr,
            notFound: errCode === 'ENOENT',
            timedOut,
            ...(errCode !== undefined ? { errorCode: errCode } : {}),
          });
        },
      );
    } catch (syncErr) {
      const errCode = getErrnoCode(syncErr);
      resolvePromise({
        exitCode: null,
        stdout: '',
        stderr: syncErr instanceof Error ? syncErr.message : String(syncErr),
        notFound: errCode === 'ENOENT',
        timedOut: false,
        ...(errCode !== undefined ? { errorCode: errCode } : {}),
      });
    }
  });
}

/**
 * 도구 버전 출력에서 정규화된 버전 문자열을 추출한다.
 * `mise --version`의 다중 줄 배너나 `java -version`의 stderr 출력도 안전하게 처리한다.
 */
export function parseToolVersionOutput(tool: string, stdout: string, stderr = ''): string | null {
  const combined = `${stdout}\n${stderr}`;
  const lines = combined
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('[WARN]') && !line.startsWith('mise WARN'));

  if (lines.length === 0) return null;

  const lowerTool = tool.toLowerCase();
  if (lowerTool === 'mise') {
    for (const line of lines) {
      const match = /^(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/.exec(line);
      if (match) return match[1];
    }
  }

  if (lowerTool === 'java') {
    for (const line of lines) {
      const quoted = /version\s+"([^"]+)"/i.exec(line);
      if (quoted) return quoted[1];
    }
  }

  if (lowerTool === 'lean') {
    for (const line of lines) {
      const leanMatch = /version\s+([0-9]+\.[0-9]+\.[0-9]+[^\s,)]*)/i.exec(line);
      if (leanMatch) return leanMatch[1];
    }
  }

  for (const line of lines) {
    const semver = /\bv?(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)\b/.exec(line);
    if (semver) return semver[1];
  }

  for (const line of lines) {
    const twoPart = /\bv?(\d+\.\d+)\b/.exec(line);
    if (twoPart) return twoPart[1];
  }

  return lines[0] ?? null;
}

/**
 * 지정 도구의 버전을 `shell: false`로 조회한다. 도구가 없거나 실패하면 `null`을 반환한다.
 */
export async function probeToolVersion(
  tool: string,
  args: readonly string[] = ['--version'],
  options: ExecCommandOptions & { readonly exec?: ExecCommandFn; readonly label?: string } = {},
): Promise<string | null> {
  const runner = options.exec ?? execCommand;
  const result = await runner(tool, args, options);
  if (result.notFound || result.exitCode !== 0) {
    return null;
  }
  return parseToolVersionOutput(options.label ?? tool, result.stdout, result.stderr);
}

/**
 * 절대 경로를 RFC 8089 `file://` URL로 변환한다 (`node:url` 없이 순수 변환).
 */
export function pathToFileUrlString(
  absPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const encodeSegment = (segment: string): string =>
    encodeURIComponent(segment).replaceAll('%3A', ':');
  if (platform === 'win32') {
    const posix = absPath.replaceAll('\\', '/');
    const withoutLeading = posix.startsWith('/') ? posix.slice(1) : posix;
    const encoded = withoutLeading.split('/').map(encodeSegment).join('/');
    return `file:///${encoded}`;
  }
  const normalized = absPath.startsWith('/') ? absPath : `/${absPath}`;
  const encoded = normalized.split('/').map(encodeSegment).join('/');
  return `file://${encoded}`;
}
