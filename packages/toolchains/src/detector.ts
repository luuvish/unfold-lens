import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  EnvironmentError,
  type EnvConfigFile,
  type EnvProfile,
} from '@unfold-lens/core';
import type {
  DetectedToolchain,
  ToolchainProviderName,
} from '@unfold-lens/plugin-sdk';
import { toFsPath } from '@unfold-lens/store';
import {
  isRegularFile,
  readOptionalEnvConfig,
} from './utils.js';

export const DECLARATIVE_ISOLATION_FILES = [
  '.devcontainer/devcontainer.json',
  'Dockerfile',
  'flake.nix',
] as const;

export const REPO_VERSION_FILES = [
  'mise.toml',
  '.mise.toml',
  '.tool-versions',
  'rust-toolchain.toml',
  'rust-toolchain',
  '.python-version',
  'pyproject.toml',
  'uv.lock',
  '.nvmrc',
  '.node-version',
  'package.json',
  'lean-toolchain',
  '.sdkmanrc',
  'global.json',
] as const;

export type ResolutionStage =
  | 'env-config'
  | 'declarative-isolation'
  | 'version-files'
  | 'ambient';

export interface SkippedToolEntry {
  readonly tool: string;
  readonly version: string;
  readonly reason: 'system-deprecated' | 'tera-template' | 'unsafe-specifier';
}

export interface MiseParseResult {
  readonly tools: Readonly<Record<string, string>>;
  readonly allVersions: Readonly<Record<string, readonly string[]>>;
  readonly skippedTools: readonly SkippedToolEntry[];
  readonly hasTeraTemplates: boolean;
  readonly hasDynamicExec: boolean;
  readonly untrustedSections: readonly string[];
  readonly warnings: readonly string[];
}

export interface ToolVersionsParseResult {
  readonly tools: Readonly<Record<string, string>>;
  readonly allVersions: Readonly<Record<string, readonly string[]>>;
  readonly skippedTools: readonly SkippedToolEntry[];
  readonly warnings: readonly string[];
}

export interface PyprojectInfo {
  readonly hasBuildSystem: boolean;
  readonly buildBackend?: string;
  readonly buildRequires: readonly string[];
  readonly isInPlaceBuildBackend: boolean;
  readonly mayHaveNativeExtensions: boolean;
  readonly projectName?: string;
  readonly requiresPython?: string;
  readonly uvPackage?: boolean;
}

export interface EnvConfigStepResult {
  readonly found: boolean;
  readonly configPath?: string;
  readonly envConfig: EnvConfigFile | null;
  readonly profileName?: string;
  readonly profile?: EnvProfile;
  readonly explicitProvider?: ToolchainProviderName;
}

export interface DeclarativeIsolationStepResult {
  readonly found: boolean;
  readonly files: readonly string[];
  readonly active: boolean;
}

export interface VersionFilesStepResult {
  readonly found: boolean;
  readonly files: readonly string[];
  readonly versions: Readonly<Record<string, string>>;
  readonly languages: readonly string[];
  readonly miseTomlFile?: string;
  readonly miseTools: MiseParseResult | null;
  readonly toolVersions: ToolVersionsParseResult | null;
  readonly pyproject: PyprojectInfo | null;
  readonly hasUvLock: boolean;
}

export interface DetectEnvironmentOptions {
  readonly envConfig?: EnvConfigFile | null;
  readonly profileName?: string;
  readonly profile?: EnvProfile;
  readonly runner?: 'local' | 'container' | 'remote';
  /**
   * `runner`가 명시되지 않았을 때 선언적 격리 파일(Step 2)을 버전 선언 파일(Step 3)보다
   * 우선 선택할지 여부. 기본값 `true` (`UL-TOOL-002` 4단계 해결 순서 준수).
   */
  readonly preferDeclarativeIsolation?: boolean;
}

export interface EnvironmentDetectionResult {
  readonly targetRoot: string;
  readonly selectedStage: ResolutionStage;
  readonly selectedProvider: ToolchainProviderName;
  readonly recommendedRunner: 'local' | 'container' | 'remote';
  readonly steps: {
    readonly envConfig: EnvConfigStepResult;
    readonly declarativeIsolation: DeclarativeIsolationStepResult;
    readonly versionFiles: VersionFilesStepResult;
    readonly ambient: { readonly available: true };
  };
  readonly detectedToolchains: readonly DetectedToolchain[];
  readonly declarativeFiles: readonly string[];
  readonly versionFiles: readonly string[];
  readonly versions: Readonly<Record<string, string>>;
  readonly languages: readonly string[];
  readonly miseTools: MiseParseResult | null;
  readonly toolVersions: ToolVersionsParseResult | null;
  readonly pyproject: PyprojectInfo | null;
  readonly notes: readonly string[];
}

const SAFE_TOOL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const SAFE_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:@/*-]*$/;
const TERA_SYNTAX_PATTERN = /\{\{|\{%|\}\}|%\}/;
const TERA_EXEC_PATTERN = /\{\{[\s\S]*?\bexec\s*\(/;

const IN_PLACE_BUILD_BACKEND_PREFIXES = [
  'setuptools',
  'distutils',
] as const;

const NATIVE_BUILD_INDICATORS = [
  'maturin',
  'scikit_build_core',
  'scikit-build-core',
  'scikit-build',
  'mesonpy',
  'meson-python',
  'cython',
  'cffi',
  'pybind11',
  'nanobind',
  'setuptools-rust',
  'setuptools_rust',
  'cmake',
  'ninja',
  'mypyc',
] as const;

// ---------------------------------------------------------------------------
// 저수준 안전 정적 TOML 유틸리티 (Tera/코드 실행 절대 금지)
// ---------------------------------------------------------------------------

/** 문자열 리터럴 바깥의 `#` 주석만 제거한다. */
function stripTomlComment(line: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (quote === '"' && ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

/** TOML 키-값 구분 `=` 위치를 문자열 바깥에서 찾는다. */
function findTopLevelEquals(line: string): number {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote !== null) {
      if (quote === '"' && ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '=') return i;
  }
  return -1;
}

function unquoteTomlString(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    const inner = trimmed.slice(1, -1);
    let out = '';
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (ch === '\\' && i + 1 < inner.length) {
        const next = inner[i + 1];
        if (next === '"' || next === '\\') {
          out += next;
          i += 1;
          continue;
        }
        if (next === 'n') {
          out += '\n';
          i += 1;
          continue;
        }
        if (next === 't') {
          out += '\t';
          i += 1;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1);
  }
  return null;
}

function unquoteTomlKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  const unquoted = unquoteTomlString(trimmed);
  return unquoted !== null ? unquoted : trimmed;
}

/** TOML 섹션 헤더 `[a.b."c:d"]`를 세그먼트 배열로 분리한다. */
function parseTomlHeader(trimmedLine: string): readonly string[] | null {
  if (!trimmedLine.startsWith('[') || trimmedLine.startsWith('[[')) return null;
  if (!trimmedLine.endsWith(']')) return null;
  const body = trimmedLine.slice(1, -1).trim();
  if (body.length === 0) return null;

  const segments: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== null) {
      current += ch;
      if (quote === '"' && ch === '\\' && i + 1 < body.length) {
        current += body[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '.') {
      const seg = unquoteTomlKey(current);
      if (seg.length === 0) return null;
      segments.push(seg);
      current = '';
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  const last = unquoteTomlKey(current);
  if (last.length === 0) return null;
  segments.push(last);
  return segments;
}

function countBracketDelta(text: string): { readonly square: number; readonly curly: number } {
  let square = 0;
  let curly = 0;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote !== null) {
      if (quote === '"' && ch === '\\' && i + 1 < text.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '[') square += 1;
    else if (ch === ']') square -= 1;
    else if (ch === '{') curly += 1;
    else if (ch === '}') curly -= 1;
  }
  return { square, curly };
}

/** 쉼표로 구분된 TOML 배열/인라인 테이블 원소를 문자열·중첩 괄호를 존중하며 분리한다. */
function splitTomlTopLevelCommas(body: string): readonly string[] {
  const parts: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let depth = 0;

  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote !== null) {
      current += ch;
      if (quote === '"' && ch === '\\' && i + 1 < body.length) {
        current += body[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '[' || ch === '{') {
      depth += 1;
      current += ch;
      continue;
    }
    if (ch === ']' || ch === '}') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }
    if (ch === ',' && depth === 0) {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function parseTomlStringArray(rawValue: string): readonly string[] | null {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return [];
  const items = splitTomlTopLevelCommas(inner);
  const result: string[] = [];
  for (const item of items) {
    const str = unquoteTomlString(item);
    if (str !== null) {
      result.push(str);
    }
  }
  return result;
}

function parseTomlInlineTableVersion(rawValue: string): readonly string[] | null {
  const trimmed = rawValue.trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (inner.length === 0) return [];
  for (const entry of splitTomlTopLevelCommas(inner)) {
    const eqIdx = findTopLevelEquals(entry);
    if (eqIdx < 0) continue;
    const key = unquoteTomlKey(entry.slice(0, eqIdx));
    if (key !== 'version') continue;
    const val = entry.slice(eqIdx + 1).trim();
    const single = unquoteTomlString(val);
    if (single !== null) return [single];
    const arr = parseTomlStringArray(val);
    if (arr !== null) return arr;
    if (/^[0-9]+(?:\.[0-9]+)*$/.test(val)) return [val];
  }
  return null;
}

interface TomlAssignment {
  readonly section: readonly string[];
  readonly key: string;
  readonly rawValue: string;
}

function scanTomlStatic(content: string): {
  readonly assignments: readonly TomlAssignment[];
  readonly sections: ReadonlySet<string>;
} {
  const lines = content.split(/\r?\n/);
  const assignments: TomlAssignment[] = [];
  const sections = new Set<string>();
  let currentSection: readonly string[] = [];
  let inMultilineQuote: '"""' | "'''" | null = null;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];

    // 여러 줄 문자열(`"""..."""` 또는 `'''...'''`) 내부는 섹션 헤더나 키-값으로 오해석하지 않는다.
    if (inMultilineQuote !== null) {
      const closeIdx = rawLine.indexOf(inMultilineQuote);
      if (closeIdx >= 0) {
        inMultilineQuote = null;
      }
      continue;
    }

    const stripped = stripTomlComment(rawLine).trim();
    if (stripped.length === 0) continue;

    if (stripped.startsWith('[[')) {
      const endIdx = stripped.indexOf(']]');
      if (endIdx > 2) {
        const header = parseTomlHeader(`[${stripped.slice(2, endIdx)}]`);
        if (header) {
          currentSection = header;
          sections.add(header[0]);
        }
      }
      continue;
    }

    if (stripped.startsWith('[')) {
      const header = parseTomlHeader(stripped);
      if (header) {
        currentSection = header;
        sections.add(header[0]);
      }
      continue;
    }

    const eqIdx = findTopLevelEquals(stripped);
    if (eqIdx < 0) continue;
    const key = unquoteTomlKey(stripped.slice(0, eqIdx));
    let rawValue = stripped.slice(eqIdx + 1).trim();

    if (rawValue.startsWith('"""') || rawValue.startsWith("'''")) {
      const delim = rawValue.startsWith('"""') ? '"""' : "'''";
      const restAfterOpen = rawValue.slice(3);
      if (!restAfterOpen.includes(delim)) {
        inMultilineQuote = delim;
      }
      continue;
    }

    // 여러 줄에 걸친 배열(`[ ... ]`) 또는 인라인 테이블(`{ ... }`)을 안전하게 이어 붙인다.
    let delta = countBracketDelta(rawValue);
    while ((delta.square > 0 || delta.curly > 0) && i + 1 < lines.length) {
      i += 1;
      const nextStripped = stripTomlComment(lines[i]).trim();
      if (nextStripped.length === 0) continue;
      rawValue = `${rawValue} ${nextStripped}`;
      const nextDelta = countBracketDelta(nextStripped);
      delta = {
        square: delta.square + nextDelta.square,
        curly: delta.curly + nextDelta.curly,
      };
    }

    assignments.push({
      section: currentSection,
      key,
      rawValue,
    });
  }

  return { assignments, sections };
}

function classifyToolSpecifier(
  tool: string,
  version: string,
): { readonly valid: true; readonly tool: string; readonly version: string } | { readonly valid: false; readonly reason: SkippedToolEntry['reason'] } {
  const cleanTool = tool.trim();
  const cleanVersion = version.trim();
  if (TERA_SYNTAX_PATTERN.test(cleanTool) || TERA_SYNTAX_PATTERN.test(cleanVersion)) {
    return { valid: false, reason: 'tera-template' };
  }
  if (cleanVersion.toLowerCase() === 'system') {
    return { valid: false, reason: 'system-deprecated' };
  }
  if (
    !SAFE_TOOL_NAME_PATTERN.test(cleanTool) ||
    !SAFE_VERSION_PATTERN.test(cleanVersion) ||
    cleanTool.startsWith('-') ||
    cleanVersion.startsWith('-')
  ) {
    return { valid: false, reason: 'unsafe-specifier' };
  }
  return { valid: true, tool: cleanTool, version: cleanVersion };
}

// ---------------------------------------------------------------------------
// 1. `mise.toml` & `.tool-versions` 안전 정적 파서 (`#8` PoC-3, `UL-SAFE-005`)
// ---------------------------------------------------------------------------

/**
 * `mise.toml`의 `[tools]` 섹션만 정적으로 안전 파싱한다.
 * - Tera 템플릿(`{{ ... }}`, `{% ... %}`)이나 `[env]`/`[hooks]`/`[tasks]`를 절대 실행하지 않는다.
 * - deprecated `@system` 버전과 Tera 템플릿/비안전 지정자는 건너뛰고 `skippedTools`와 `warnings`에 기록한다.
 */
export function parseMiseTomlTools(content: string): MiseParseResult {
  const hasTeraTemplates = TERA_SYNTAX_PATTERN.test(content);
  const hasDynamicExec = TERA_EXEC_PATTERN.test(content);
  const { assignments, sections } = scanTomlStatic(content);

  const untrustedSections: string[] = [];
  for (const name of ['env', 'hooks', 'tasks', 'shell_alias']) {
    if (sections.has(name)) {
      untrustedSections.push(name);
    }
  }

  const tools: Record<string, string> = {};
  const allVersions: Record<string, string[]> = {};
  const skippedTools: SkippedToolEntry[] = [];
  const warnings: string[] = [];

  if (hasDynamicExec) {
    warnings.push(
      'mise.toml contains Tera exec() template(s); target config execution will be blocked via MISE_IGNORED_CONFIG_PATHS.',
    );
  } else if (hasTeraTemplates) {
    warnings.push(
      'mise.toml contains Tera template syntax; templates are never evaluated by static parsing.',
    );
  }

  const recordToolVersions = (toolName: string, rawVersions: readonly string[]) => {
    for (const rawVersion of rawVersions) {
      const check = classifyToolSpecifier(toolName, rawVersion);
      if (!check.valid) {
        skippedTools.push({
          tool: toolName,
          version: rawVersion,
          reason: check.reason,
        });
        if (check.reason === 'system-deprecated') {
          warnings.push(
            `Skipped deprecated '@system' version for tool '${toolName}' in mise.toml (use ambient fallback instead).`,
          );
        } else if (check.reason === 'tera-template') {
          warnings.push(
            `Skipped dynamic Tera template in mise.toml [tools] for '${toolName}'.`,
          );
        } else {
          warnings.push(
            `Skipped unsafe tool specifier '${toolName}@${rawVersion}' in mise.toml.`,
          );
        }
        continue;
      }
      if (!allVersions[check.tool]) {
        allVersions[check.tool] = [];
      }
      if (!allVersions[check.tool].includes(check.version)) {
        allVersions[check.tool].push(check.version);
      }
      if (tools[check.tool] === undefined) {
        tools[check.tool] = check.version;
      }
    }
  };

  for (const entry of assignments) {
    if (entry.section.length === 1 && entry.section[0] === 'tools') {
      const singleStr = unquoteTomlString(entry.rawValue);
      if (singleStr !== null) {
        recordToolVersions(entry.key, [singleStr]);
        continue;
      }
      const arr = parseTomlStringArray(entry.rawValue);
      if (arr !== null) {
        recordToolVersions(entry.key, arr);
        continue;
      }
      const inline = parseTomlInlineTableVersion(entry.rawValue);
      if (inline !== null) {
        recordToolVersions(entry.key, inline);
        continue;
      }
      if (/^[0-9]+(?:\.[0-9]+)*$/.test(entry.rawValue)) {
        recordToolVersions(entry.key, [entry.rawValue]);
      }
      continue;
    }

    // `[tools.node]` / `[tools."aqua:foo/bar"]` 하위 테이블의 `version = "..."` 지원
    if (entry.section.length === 2 && entry.section[0] === 'tools' && entry.key === 'version') {
      const toolName = entry.section[1];
      const singleStr = unquoteTomlString(entry.rawValue);
      if (singleStr !== null) {
        recordToolVersions(toolName, [singleStr]);
        continue;
      }
      const arr = parseTomlStringArray(entry.rawValue);
      if (arr !== null) {
        recordToolVersions(toolName, arr);
        continue;
      }
      if (/^[0-9]+(?:\.[0-9]+)*$/.test(entry.rawValue)) {
        recordToolVersions(toolName, [entry.rawValue]);
      }
    }
  }

  return {
    tools,
    allVersions,
    skippedTools,
    hasTeraTemplates,
    hasDynamicExec,
    untrustedSections,
    warnings,
  };
}

/**
 * `.tool-versions` 파일을 정적으로 안전 파싱한다.
 */
export function parseToolVersions(content: string): ToolVersionsParseResult {
  const tools: Record<string, string> = {};
  const allVersions: Record<string, string[]> = {};
  const skippedTools: SkippedToolEntry[] = [];
  const warnings: string[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const hashIdx = rawLine.indexOf('#');
    const clean = (hashIdx >= 0 ? rawLine.slice(0, hashIdx) : rawLine).trim();
    if (clean.length === 0) continue;

    const tokens = clean.split(/\s+/);
    if (tokens.length < 2) continue;
    const [toolName, ...versions] = tokens;
    for (const ver of versions) {
      const check = classifyToolSpecifier(toolName, ver);
      if (!check.valid) {
        skippedTools.push({
          tool: toolName,
          version: ver,
          reason: check.reason,
        });
        if (check.reason === 'system-deprecated') {
          warnings.push(
            `Skipped deprecated 'system' version for tool '${toolName}' in .tool-versions.`,
          );
        } else {
          warnings.push(
            `Skipped unsafe tool specifier '${toolName} ${ver}' in .tool-versions.`,
          );
        }
        continue;
      }
      if (!allVersions[check.tool]) {
        allVersions[check.tool] = [];
      }
      if (!allVersions[check.tool].includes(check.version)) {
        allVersions[check.tool].push(check.version);
      }
      if (tools[check.tool] === undefined) {
        tools[check.tool] = check.version;
      }
    }
  }

  return {
    tools,
    allVersions,
    skippedTools,
    warnings,
  };
}

// ---------------------------------------------------------------------------
// 2. `pyproject.toml` `[build-system]` 및 기타 버전 선언 파일 정적 파서
// ---------------------------------------------------------------------------

function normalizeRequirementName(spec: string): string {
  const match = /^([A-Za-z0-9._-]+)/.exec(spec.trim());
  return match ? match[1].toLowerCase().replaceAll('_', '-') : spec.trim().toLowerCase();
}

/**
 * `pyproject.toml`의 `[build-system]`/`[project]`/`[tool.uv]`를 정적 파싱해
 * `setuptools` 등 in-place 빌드 백엔드(`#8` PoC-2 함정) 여부를 판별한다.
 */
export function parsePyprojectToml(content: string): PyprojectInfo {
  const { assignments, sections } = scanTomlStatic(content);
  const hasBuildSystem = sections.has('build-system');

  let buildBackend: string | undefined;
  let buildRequires: readonly string[] = [];
  let projectName: string | undefined;
  let requiresPython: string | undefined;
  let uvPackage: boolean | undefined;

  for (const entry of assignments) {
    if (entry.section.length === 1 && entry.section[0] === 'build-system') {
      if (entry.key === 'build-backend') {
        const val = unquoteTomlString(entry.rawValue);
        if (val !== null) buildBackend = val.trim();
      } else if (entry.key === 'requires') {
        const arr = parseTomlStringArray(entry.rawValue);
        if (arr !== null) buildRequires = arr;
      }
      continue;
    }

    if (entry.section.length === 1 && entry.section[0] === 'project') {
      if (entry.key === 'name') {
        const val = unquoteTomlString(entry.rawValue);
        if (val !== null) projectName = val.trim();
      } else if (entry.key === 'requires-python') {
        const val = unquoteTomlString(entry.rawValue);
        if (val !== null) requiresPython = val.trim();
      }
      continue;
    }

    if (
      entry.section.length === 2 &&
      entry.section[0] === 'tool' &&
      entry.section[1] === 'uv' &&
      entry.key === 'package'
    ) {
      if (entry.rawValue === 'true') uvPackage = true;
      else if (entry.rawValue === 'false') uvPackage = false;
    }
  }

  const normalizedBackend = buildBackend?.toLowerCase() ?? '';
  const normalizedRequires = buildRequires.map(normalizeRequirementName);

  const backendIsInPlace = IN_PLACE_BUILD_BACKEND_PREFIXES.some(
    prefix => normalizedBackend === prefix || normalizedBackend.startsWith(`${prefix}.`),
  );
  // PEP 517: `[build-system]`이 있고 `build-backend`가 생략된 경우 기본 백엔드는 `setuptools.build_meta:__legacy__`다.
  const implicitLegacySetuptools =
    hasBuildSystem &&
    buildBackend === undefined &&
    (normalizedRequires.includes('setuptools') || normalizedRequires.length > 0);
  const isInPlaceBuildBackend = backendIsInPlace || implicitLegacySetuptools;

  const mayHaveNativeExtensions =
    NATIVE_BUILD_INDICATORS.some(indicator => normalizedBackend.includes(indicator)) ||
    normalizedRequires.some(req =>
      NATIVE_BUILD_INDICATORS.some(indicator => req === indicator || req.startsWith(`${indicator}-`)),
    );

  return {
    hasBuildSystem,
    ...(buildBackend !== undefined ? { buildBackend } : {}),
    buildRequires,
    isInPlaceBuildBackend,
    mayHaveNativeExtensions,
    ...(projectName !== undefined ? { projectName } : {}),
    ...(requiresPython !== undefined ? { requiresPython } : {}),
    ...(uvPackage !== undefined ? { uvPackage } : {}),
  };
}

/** `rust-toolchain.toml` 또는 레거시 `rust-toolchain`에서 Rust 채널 버전을 파싱한다. */
export function parseRustToolchainToml(content: string): string | null {
  const { assignments } = scanTomlStatic(content);
  for (const entry of assignments) {
    if (
      entry.section.length === 1 &&
      entry.section[0] === 'toolchain' &&
      entry.key === 'channel'
    ) {
      const val = unquoteTomlString(entry.rawValue);
      if (val && val.trim().length > 0) return val.trim();
    }
  }
  return null;
}

function parseSingleLineVersionFile(content: string): string | null {
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    return trimmed;
  }
  return null;
}

/** `package.json`의 `engines`와 `packageManager` 필드만 안전하게 추출한다. */
export function parsePackageJsonVersions(content: string): Readonly<Record<string, string>> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {};
  }
  const pkg = parsed as Record<string, unknown>;
  const versions: Record<string, string> = {};

  if (pkg.engines !== null && typeof pkg.engines === 'object' && !Array.isArray(pkg.engines)) {
    for (const [key, value] of Object.entries(pkg.engines as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim().length > 0) {
        versions[key] = value.trim();
      }
    }
  }

  if (typeof pkg.packageManager === 'string' && pkg.packageManager.trim().length > 0) {
    const rawPm = pkg.packageManager.trim();
    const atIdx = rawPm.indexOf('@');
    if (atIdx > 0) {
      const pmName = rawPm.slice(0, atIdx).trim();
      const rawVer = rawPm.slice(atIdx + 1).trim();
      const plusIdx = rawVer.indexOf('+');
      const cleanVer = plusIdx >= 0 ? rawVer.slice(0, plusIdx) : rawVer;
      if (pmName.length > 0 && cleanVer.length > 0) {
        versions[pmName] = cleanVer;
      }
    }
    versions.packageManager = rawPm;
  }

  return versions;
}

/** `.sdkmanrc`의 `key=value` 버전 선언을 파싱한다. */
export function parseSdkmanrc(content: string): Readonly<Record<string, string>> {
  const versions: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const value = trimmed.slice(eqIdx + 1).trim();
    if (key.length > 0 && value.length > 0) {
      versions[key] = value;
    }
  }
  return versions;
}

/** `.NET` `global.json`에서 `sdk.version`을 파싱한다. */
export function parseGlobalJson(content: string): string | null {
  try {
    const parsed = JSON.parse(content) as unknown;
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const sdk = (parsed as Record<string, unknown>).sdk;
      if (sdk !== null && typeof sdk === 'object' && !Array.isArray(sdk)) {
        const version = (sdk as Record<string, unknown>).version;
        if (typeof version === 'string' && version.trim().length > 0) {
          return version.trim();
        }
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function readOptionalTextFile(targetRoot: string, relPosix: string): Promise<string | null> {
  const hostPath = path.join(targetRoot, ...relPosix.split('/'));
  if (!(await isRegularFile(hostPath))) return null;
  try {
    return await readFile(toFsPath(hostPath), 'utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// 3. 4단계 대상 환경 해결 감지기 (`UL-TOOL-002`)
// ---------------------------------------------------------------------------

/**
 * 대상 저장소의 빌드·실행 환경을 4단계 우선순위로 감지한다 (`UL-TOOL-002`):
 * 1. `.unfold-lens/config/env.json` 지정 프로필
 * 2. 선언적 격리 환경 (`.devcontainer/devcontainer.json`, `Dockerfile`, `flake.nix`)
 * 3. 저장소 버전 선언 파일 (`mise.toml`, `.tool-versions`, `rust-toolchain.toml`, `.python-version`,
 *    `pyproject.toml`, `uv.lock`, `.nvmrc`, `.node-version`, `package.json#engines|packageManager`,
 *    `lean-toolchain`, `.sdkmanrc`, `global.json`)
 * 4. 기존 로컬 환경 (`ambient`)
 */
export async function detectEnvironment(
  targetRoot: string,
  options: DetectEnvironmentOptions = {},
): Promise<EnvironmentDetectionResult> {
  const resolvedRoot = path.resolve(targetRoot);
  const notes: string[] = [];

  // -------------------------------------------------------------------------
  // Step 1: `.unfold-lens/config/env.json` 프로필
  // -------------------------------------------------------------------------
  const envConfig =
    options.envConfig !== undefined
      ? options.envConfig
      : await readOptionalEnvConfig(resolvedRoot);

  let profileName = options.profileName;
  let profile = options.profile;

  if (profile === undefined && envConfig !== null) {
    const requestedName = profileName ?? envConfig.defaultProfile;
    if (requestedName !== undefined) {
      const matched = envConfig.profiles[requestedName];
      if (!matched) {
        if (profileName !== undefined) {
          throw new EnvironmentError(
            `Profile '${profileName}' was not found in .unfold-lens/config/env.json`,
            { details: { profileName, availableProfiles: Object.keys(envConfig.profiles) } },
          );
        }
        notes.push(
          `Default profile '${requestedName}' in .unfold-lens/config/env.json was not found in profiles.`,
        );
      } else {
        profileName = requestedName;
        profile = matched;
      }
    }
  }

  const explicitProvider =
    profile?.toolchainProvider !== undefined && profile.toolchainProvider !== 'auto'
      ? profile.toolchainProvider
      : undefined;

  const envConfigStep: EnvConfigStepResult = {
    found: profile !== undefined || envConfig !== null,
    ...(envConfig !== null ? { configPath: '.unfold-lens/config/env.json' } : {}),
    envConfig,
    ...(profileName !== undefined ? { profileName } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(explicitProvider !== undefined ? { explicitProvider } : {}),
  };

  // -------------------------------------------------------------------------
  // Step 2: 선언적 격리 환경 (`.devcontainer/devcontainer.json`, `Dockerfile`, `flake.nix`)
  // -------------------------------------------------------------------------
  const declarativeFiles: string[] = [];
  for (const relPath of DECLARATIVE_ISOLATION_FILES) {
    const hostPath = path.join(resolvedRoot, ...relPath.split('/'));
    if (await isRegularFile(hostPath)) {
      declarativeFiles.push(relPath);
    }
  }

  const requestedRunner = options.runner ?? profile?.runner;
  const preferDeclarative = options.preferDeclarativeIsolation ?? true;
  const declarativeActive =
    declarativeFiles.length > 0 &&
    (requestedRunner === 'container' || (requestedRunner === undefined && preferDeclarative));

  const declarativeStep: DeclarativeIsolationStepResult = {
    found: declarativeFiles.length > 0,
    files: declarativeFiles,
    active: declarativeActive,
  };

  // -------------------------------------------------------------------------
  // Step 3: 저장소 버전 선언 파일 자동 감지 (정적 읽기 전용)
  // -------------------------------------------------------------------------
  const versionFiles: string[] = [];
  const versions: Record<string, string> = {};
  const languagesSet = new Set<string>();
  const detectedToolchains: DetectedToolchain[] = [];

  let miseTomlFile: string | undefined;
  let miseTools: MiseParseResult | null = null;
  for (const candidate of ['mise.toml', '.mise.toml'] as const) {
    const text = await readOptionalTextFile(resolvedRoot, candidate);
    if (text !== null) {
      versionFiles.push(candidate);
      if (miseTools === null) {
        miseTomlFile = candidate;
        miseTools = parseMiseTomlTools(text);
        notes.push(...miseTools.warnings);
        for (const [tool, ver] of Object.entries(miseTools.tools)) {
          versions[tool] = ver;
        }
      }
    }
  }

  let toolVersions: ToolVersionsParseResult | null = null;
  const toolVersionsText = await readOptionalTextFile(resolvedRoot, '.tool-versions');
  if (toolVersionsText !== null) {
    versionFiles.push('.tool-versions');
    toolVersions = parseToolVersions(toolVersionsText);
    notes.push(...toolVersions.warnings);
    for (const [tool, ver] of Object.entries(toolVersions.tools)) {
      if (versions[tool] === undefined) {
        versions[tool] = ver;
      }
    }
  }

  if (miseTools !== null || toolVersions !== null) {
    const mergedMiseVersions: Record<string, string> = {
      ...(toolVersions?.tools ?? {}),
      ...(miseTools?.tools ?? {}),
    };
    const miseDeclFiles = [
      ...(miseTomlFile ? [miseTomlFile] : []),
      ...(toolVersions !== null ? ['.tool-versions'] : []),
    ];
    detectedToolchains.push({
      provider: 'mise',
      declarationFiles: miseDeclFiles,
      versions: mergedMiseVersions,
      ...(miseTools && miseTools.warnings.length > 0 ? { notes: miseTools.warnings } : {}),
    });
  }

  // Rust (`rust-toolchain.toml` / `rust-toolchain`)
  const rustTomlText = await readOptionalTextFile(resolvedRoot, 'rust-toolchain.toml');
  if (rustTomlText !== null) {
    versionFiles.push('rust-toolchain.toml');
    languagesSet.add('rust');
    const channel = parseRustToolchainToml(rustTomlText);
    if (channel !== null) {
      versions.rust = channel;
    }
    detectedToolchains.push({
      provider: 'ambient',
      language: 'rust',
      declarationFiles: ['rust-toolchain.toml'],
      ...(channel !== null ? { versions: { rust: channel } } : {}),
    });
  } else {
    const rustLegacyText = await readOptionalTextFile(resolvedRoot, 'rust-toolchain');
    if (rustLegacyText !== null) {
      versionFiles.push('rust-toolchain');
      languagesSet.add('rust');
      const channel = parseSingleLineVersionFile(rustLegacyText);
      if (channel !== null) {
        versions.rust = channel;
      }
      detectedToolchains.push({
        provider: 'ambient',
        language: 'rust',
        declarationFiles: ['rust-toolchain'],
        ...(channel !== null ? { versions: { rust: channel } } : {}),
      });
    }
  }

  // Python (`pyproject.toml`, `uv.lock`, `.python-version`)
  const pythonVersionText = await readOptionalTextFile(resolvedRoot, '.python-version');
  let pythonVersionDeclared: string | null = null;
  if (pythonVersionText !== null) {
    versionFiles.push('.python-version');
    languagesSet.add('python');
    pythonVersionDeclared = parseSingleLineVersionFile(pythonVersionText);
    if (pythonVersionDeclared !== null && versions.python === undefined) {
      versions.python = pythonVersionDeclared;
    }
  }

  const pyprojectText = await readOptionalTextFile(resolvedRoot, 'pyproject.toml');
  let pyproject: PyprojectInfo | null = null;
  if (pyprojectText !== null) {
    versionFiles.push('pyproject.toml');
    languagesSet.add('python');
    pyproject = parsePyprojectToml(pyprojectText);
    if (pyproject.requiresPython && versions.python === undefined) {
      versions.python = pyproject.requiresPython;
    }
  }

  const hasUvLock = await isRegularFile(path.join(resolvedRoot, 'uv.lock'));
  if (hasUvLock) {
    versionFiles.push('uv.lock');
    languagesSet.add('python');
  }

  if (hasUvLock || pyproject !== null || pythonVersionText !== null) {
    const pyDeclFiles: string[] = [];
    if (pyproject !== null) pyDeclFiles.push('pyproject.toml');
    if (hasUvLock) pyDeclFiles.push('uv.lock');
    if (pythonVersionText !== null) pyDeclFiles.push('.python-version');
    const pyNotes: string[] = [];
    if (pyproject?.isInPlaceBuildBackend) {
      pyNotes.push(
        `Detected in-place build backend (${pyproject.buildBackend ?? 'setuptools legacy'}) in pyproject.toml; uv setuptools safe mode required.`,
      );
    }
    if (!hasUvLock && pyproject !== null) {
      pyNotes.push(
        'uv.lock is missing; direct uv run must be avoided to prevent creating uv.lock in target repo.',
      );
    }
    detectedToolchains.push({
      provider: 'uv',
      language: 'python',
      declarationFiles: pyDeclFiles,
      ...(pythonVersionDeclared !== null
        ? { versions: { python: pythonVersionDeclared } }
        : pyproject?.requiresPython
          ? { versions: { python: pyproject.requiresPython } }
          : {}),
      ...(pyNotes.length > 0 ? { notes: pyNotes } : {}),
    });
  }

  // Node.js (`.nvmrc`, `.node-version`, `package.json#engines|packageManager`)
  const nodeDeclFiles: string[] = [];
  const nodeVersions: Record<string, string> = {};

  for (const nodeVerFile of ['.nvmrc', '.node-version'] as const) {
    const text = await readOptionalTextFile(resolvedRoot, nodeVerFile);
    if (text !== null) {
      versionFiles.push(nodeVerFile);
      nodeDeclFiles.push(nodeVerFile);
      languagesSet.add('javascript');
      const raw = parseSingleLineVersionFile(text);
      if (raw !== null) {
        const cleaned = /^v\d/.test(raw) ? raw.slice(1) : raw;
        if (nodeVersions.node === undefined) nodeVersions.node = cleaned;
        if (versions.node === undefined) versions.node = cleaned;
      }
    }
  }

  const packageJsonText = await readOptionalTextFile(resolvedRoot, 'package.json');
  if (packageJsonText !== null) {
    const pkgVersions = parsePackageJsonVersions(packageJsonText);
    if (Object.keys(pkgVersions).length > 0) {
      versionFiles.push('package.json');
      nodeDeclFiles.push('package.json');
      languagesSet.add('javascript');
      for (const [k, v] of Object.entries(pkgVersions)) {
        if (nodeVersions[k] === undefined) nodeVersions[k] = v;
        if (versions[k] === undefined) versions[k] = v;
      }
    }
  }

  if (nodeDeclFiles.length > 0) {
    detectedToolchains.push({
      provider: 'ambient',
      language: 'javascript',
      declarationFiles: nodeDeclFiles,
      ...(Object.keys(nodeVersions).length > 0 ? { versions: nodeVersions } : {}),
    });
  }

  // Lean (`lean-toolchain`)
  const leanText = await readOptionalTextFile(resolvedRoot, 'lean-toolchain');
  if (leanText !== null) {
    versionFiles.push('lean-toolchain');
    languagesSet.add('lean');
    const leanVer = parseSingleLineVersionFile(leanText);
    if (leanVer !== null) {
      versions.lean = leanVer;
    }
    detectedToolchains.push({
      provider: 'ambient',
      language: 'lean',
      declarationFiles: ['lean-toolchain'],
      ...(leanVer !== null ? { versions: { lean: leanVer } } : {}),
    });
  }

  // JVM / SDKMAN (`.sdkmanrc`)
  const sdkmanText = await readOptionalTextFile(resolvedRoot, '.sdkmanrc');
  if (sdkmanText !== null) {
    versionFiles.push('.sdkmanrc');
    languagesSet.add('jvm');
    const sdkVersions = parseSdkmanrc(sdkmanText);
    for (const [k, v] of Object.entries(sdkVersions)) {
      if (versions[k] === undefined) versions[k] = v;
    }
    detectedToolchains.push({
      provider: 'ambient',
      language: 'jvm',
      declarationFiles: ['.sdkmanrc'],
      ...(Object.keys(sdkVersions).length > 0 ? { versions: sdkVersions } : {}),
    });
  }

  // .NET (`global.json`)
  const globalJsonText = await readOptionalTextFile(resolvedRoot, 'global.json');
  if (globalJsonText !== null) {
    const dotnetVer = parseGlobalJson(globalJsonText);
    if (dotnetVer !== null) {
      versionFiles.push('global.json');
      languagesSet.add('dotnet');
      if (versions.dotnet === undefined) versions.dotnet = dotnetVer;
      detectedToolchains.push({
        provider: 'ambient',
        language: 'dotnet',
        declarationFiles: ['global.json'],
        versions: { dotnet: dotnetVer },
      });
    }
  }

  const languages = Array.from(languagesSet).sort();
  const versionFilesStep: VersionFilesStepResult = {
    found: versionFiles.length > 0,
    files: versionFiles,
    versions,
    languages,
    ...(miseTomlFile !== undefined ? { miseTomlFile } : {}),
    miseTools,
    toolVersions,
    pyproject,
    hasUvLock,
  };

  // -------------------------------------------------------------------------
  // 최종 4단계 우선순위 결정: (1) env.json → (2) 선언적 격리 → (3) 버전 파일 → (4) ambient
  // -------------------------------------------------------------------------
  let selectedStage: ResolutionStage;
  let selectedProvider: ToolchainProviderName;
  let recommendedRunner: 'local' | 'container' | 'remote' = requestedRunner ?? 'local';

  const hasValidMiseTools =
    (miseTools !== null && Object.keys(miseTools.tools).length > 0) ||
    (toolVersions !== null && Object.keys(toolVersions.tools).length > 0);
  const hasMiseFiles = miseTools !== null || toolVersions !== null;
  const hasUvSignal = hasUvLock || pyproject !== null;

  if (explicitProvider !== undefined) {
    selectedStage = 'env-config';
    selectedProvider = explicitProvider;
    recommendedRunner = profile?.runner ?? recommendedRunner;
  } else if (declarativeActive) {
    selectedStage = 'declarative-isolation';
    selectedProvider = 'ambient';
    recommendedRunner = requestedRunner ?? 'container';
    notes.push(
      `Declarative isolation detected (${declarativeFiles.join(', ')}); container/isolated runner environment takes precedence over host version files.`,
    );
  } else if (versionFiles.length > 0) {
    selectedStage = 'version-files';
    if (hasValidMiseTools) {
      selectedProvider = 'mise';
    } else if (hasUvSignal) {
      selectedProvider = 'uv';
    } else if (hasMiseFiles) {
      // mise.toml/.tool-versions는 있으나 유효한 비-@system 도구가 없는 경우 ambient 폴백
      selectedProvider = 'ambient';
      notes.push(
        'mise configuration declared no usable non-@system tools; falling back to ambient provider.',
      );
    } else if (pythonVersionText !== null) {
      selectedProvider = 'uv';
    } else {
      selectedProvider = 'ambient';
    }
  } else {
    selectedStage = 'ambient';
    selectedProvider = 'ambient';
  }

  return {
    targetRoot: resolvedRoot,
    selectedStage,
    selectedProvider,
    recommendedRunner,
    steps: {
      envConfig: envConfigStep,
      declarativeIsolation: declarativeStep,
      versionFiles: versionFilesStep,
      ambient: { available: true },
    },
    detectedToolchains,
    declarativeFiles,
    versionFiles,
    versions,
    languages,
    miseTools,
    toolVersions,
    pyproject,
    notes,
  };
}
