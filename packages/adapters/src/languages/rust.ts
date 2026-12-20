import * as path from 'node:path';
import {
  ToolUnavailableError,
  normalizePosixRelativePath,
  type Behavior,
  type BuildRecord,
  type CodeRecord,
  type ObservationRecord,
  type RunRecord,
  type VerdictOutcome,
  type VerificationRecord,
} from '@unfold-lens/core';
import type {
  AdapterContext,
  AdapterDetection,
  DynamicAdapter,
  DynamicCollectionRequest,
  DynamicCollectionResult,
  StaticAdapter,
  StaticCollectionRequest,
  StaticCollectionResult,
} from '@unfold-lens/plugin-sdk';
import {
  ImplementationSearchTracker,
  applyDynamicFallbackProvenance,
  applyStaticFallbackProvenance,
  runDynamicFallbackLadder,
  runStaticFallbackLadder,
} from '../fallback.js';
import { parseLcov } from '../formats/lcov.js';
import {
  createCodeRecord,
  createObservationRecord,
  createRunRecord,
  createVerdictRecord,
  dedupeLimits,
} from '../records.js';
import {
  allocateUniqueBehaviorId,
  artifactRelativeToRunDir,
  assertNoToolchainWrapperFailure,
  dedupeBehaviors,
  findBraceBlockEndLine,
  listCommitFilesSafe,
  listCommitTestCodeRecords,
  matchTestDefinitionIds,
  parseSimpleToml,
  readTextFileSafe,
  resolveRunOutputPaths,
  splitLines,
  tryReadCommitText,
} from './shared.js';

export const RUST_CFG_TARGET_OS_LIMIT =
  'Rust 조건부 컴파일(#[cfg(target_os)] 등)이 감지됐다. 정적 색인·분석 범위는 현재 타겟 플랫폼 기준이며 다른 OS 분기는 포함되지 않을 수 있다.';

export const RUST_CARGO_TEST_VERDICT_LIMIT =
  'cargo test 표준 출력 기반 테스트 판정(pass/fail/not-run)이며 명세 부합(specification conformance)과는 별개다.';

export interface RustCargoManifestInfo {
  readonly packageName?: string;
  readonly packageVersion?: string;
  readonly workspaceMembers: readonly string[];
  readonly workspaceExcludes: readonly string[];
  readonly bins: readonly { readonly name: string; readonly path?: string }[];
  readonly libPath?: string;
  readonly tests: readonly { readonly name: string; readonly path?: string }[];
}

export interface RustProjectDetection {
  readonly detected: boolean;
  readonly hasCargoToml: boolean;
  readonly hasCargoLock: boolean;
  readonly hasRustToolchain: boolean;
  readonly toolchainChannel?: string;
  readonly manifest?: RustCargoManifestInfo;
  readonly entryPoints: readonly string[];
  readonly cfgTargetOsFiles: readonly string[];
  readonly notes: readonly string[];
}

export interface RustCommandSpec {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly targetDir: string;
  readonly locked: boolean;
  readonly lcovOutputPath?: string;
}

export interface BuildRustCommandSpecsOptions {
  readonly commit: string;
  readonly platform: string;
  readonly configuration?: string;
  readonly locked?: boolean;
  readonly packageName?: string;
  readonly testTarget?: string;
  readonly testFilter?: string;
  readonly lcovOutputPath?: string;
  readonly targetDirOverride?: string;
}

export interface RustCommandSpecSet {
  readonly build: RustCommandSpec;
  readonly test: RustCommandSpec;
  readonly llvmCov: RustCommandSpec;
}

export interface ParsedCargoTestCase {
  readonly name: string;
  readonly outcome: VerdictOutcome;
  readonly shouldPanic: boolean;
  readonly ignoreReason?: string;
  readonly lineNumber: number;
}

export interface ParseCargoTestOutputOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly platform?: string;
  readonly conditionPrefix?: string;
  readonly definitionIds?: Readonly<Record<string, string>>;
  readonly hasCfgTargetOs?: boolean;
  readonly extraLimits?: readonly string[];
}

export interface ParsedCargoTestOutput {
  readonly tests: readonly ParsedCargoTestCase[];
  readonly summary?: {
    readonly status: string;
    readonly passed: number;
    readonly failed: number;
    readonly ignored: number;
    readonly measured: number;
    readonly filteredOut: number;
  };
  readonly observations: readonly ObservationRecord[];
  readonly verdicts: readonly VerificationRecord[];
  readonly limits: readonly string[];
}

/** `Cargo.toml` 원문을 정적 파싱해 패키지·워크스페이스 멤버·바이너리·테스트 진입점을 추출한다. */
export function parseCargoToml(cargoTomlText: string): RustCargoManifestInfo {
  const doc = parseSimpleToml(cargoTomlText);
  const pkg = doc.sections['package'] ?? {};
  const ws = doc.sections['workspace'] ?? {};
  const lib = doc.sections['lib'] ?? {};

  const packageName = typeof pkg.name === 'string' ? pkg.name : undefined;
  const packageVersion = typeof pkg.version === 'string' ? pkg.version : undefined;
  const workspaceMembers = Array.isArray(ws.members) ? ws.members : [];
  const workspaceExcludes = Array.isArray(ws.exclude) ? ws.exclude : [];
  const libPath = typeof lib.path === 'string' ? lib.path : undefined;

  const bins: { readonly name: string; readonly path?: string }[] = [];
  for (const bin of doc.arrayTables['bin'] ?? []) {
    if (typeof bin.name === 'string') {
      bins.push({
        name: bin.name,
        ...(typeof bin.path === 'string' ? { path: bin.path } : {}),
      });
    }
  }

  const tests: { readonly name: string; readonly path?: string }[] = [];
  for (const t of doc.arrayTables['test'] ?? []) {
    if (typeof t.name === 'string') {
      tests.push({
        name: t.name,
        ...(typeof t.path === 'string' ? { path: t.path } : {}),
      });
    }
  }

  return {
    ...(packageName !== undefined ? { packageName } : {}),
    ...(packageVersion !== undefined ? { packageVersion } : {}),
    workspaceMembers,
    workspaceExcludes,
    bins,
    ...(libPath !== undefined ? { libPath } : {}),
    tests,
  };
}

/** 소스 파일에 `#[cfg(target_os ...)]` 등 OS/플랫폼 조건부 컴파일이 포함돼 있는지 확인한다. */
export function containsRustCfgTargetOs(sourceText: string): boolean {
  return /#\[\s*cfg(?:_attr)?\s*\([^)]*\b(?:target_os|target_family|target_arch|unix|windows)\b/m.test(
    sourceText,
  );
}

/**
 * Rust 빌드·테스트·커버리지(`cargo build`/`cargo test`/`cargo-llvm-cov`) 명령 명세를 구성한다 (`UL-TOOL-003`).
 * - 항상 `CARGO_TARGET_DIR`을 `.unfold-lens/build/<commit>/<platform>/<configuration>`으로 격리한다.
 * - 기본값으로 `--locked`를 붙여 `Cargo.lock` 변경을 차단한다.
 * - `rust-toolchain.toml`을 존중해 `RUSTUP_TOOLCHAIN`은 강제 덮어쓰지 않는다.
 */
export function buildRustCommandSpecs(options: BuildRustCommandSpecsOptions): RustCommandSpecSet {
  const configuration = options.configuration ?? 'default';
  const locked = options.locked ?? true;
  const targetDir =
    options.targetDirOverride ??
    `.unfold-lens/build/${options.commit}/${options.platform}/${configuration}`;

  const env: Record<string, string> = {
    CARGO_TARGET_DIR: targetDir,
  };

  const commonFlags: string[] = [];
  if (locked) commonFlags.push('--locked');
  if (options.packageName) commonFlags.push('-p', options.packageName);

  const buildCommand = ['cargo', 'build', ...commonFlags];

  const testCommand = ['cargo', 'test', ...commonFlags];
  if (options.testTarget) testCommand.push('--test', options.testTarget);
  if (options.testFilter) testCommand.push(options.testFilter);

  const lcovOutputPath =
    options.lcovOutputPath ??
    `.unfold-lens/runs/${options.commit}/default/latest/cargo-llvm-cov/lcov.info`;
  const covCommand = [
    'cargo',
    'llvm-cov',
    ...commonFlags,
    '--lcov',
    '--output-path',
    lcovOutputPath,
  ];
  if (options.testTarget) covCommand.push('--test', options.testTarget);
  if (options.testFilter) covCommand.push('--', options.testFilter);

  return {
    build: { command: buildCommand, env, targetDir, locked },
    test: { command: testCommand, env, targetDir, locked },
    llvmCov: { command: covCommand, env, targetDir, locked, lcovOutputPath },
  };
}

/**
 * `cargo test` 표준 출력을 파싱해 `test ... ok` / `FAILED` / `ignored` (`not-run`) 결과를
 * `observation` + `verdict(criterion: { kind: 'test' })` 레코드로 정규화한다.
 */
export function parseCargoTestOutput(
  stdout: string,
  options: ParseCargoTestOutputOptions,
): ParsedCargoTestOutput {
  const normalizedFile = normalizePosixRelativePath(options.file, 'cargoTest.file');
  const lines = splitLines(stdout);
  const tests: ParsedCargoTestCase[] = [];
  let summary: ParsedCargoTestOutput['summary'];

  const testLinePattern =
    /^test\s+(.+?)(?:\s+-\s+should panic)?\s+\.\.\.\s+(ok|FAILED|ignored)(?:,\s*(.+))?$/;
  const summaryPattern =
    /^test result:\s+(\w+)\.\s+(\d+)\s+passed;\s+(\d+)\s+failed;\s+(\d+)\s+ignored;\s+(\d+)\s+measured;\s+(\d+)\s+filtered out/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.length === 0) continue;

    const testMatch = testLinePattern.exec(line);
    if (testMatch) {
      const rawName = testMatch[1].trim();
      const shouldPanic = line.includes(' - should panic ...');
      const statusToken = testMatch[2];
      const ignoreReason = testMatch[3]?.trim();
      const outcome: VerdictOutcome =
        statusToken === 'ok' ? 'pass' : statusToken === 'FAILED' ? 'fail' : 'not-run';
      tests.push({
        name: rawName,
        outcome,
        shouldPanic,
        ...(ignoreReason && ignoreReason.length > 0 ? { ignoreReason } : {}),
        lineNumber: i + 1,
      });
      continue;
    }

    const summaryMatch = summaryPattern.exec(line);
    if (summaryMatch) {
      summary = {
        status: summaryMatch[1],
        passed: Number.parseInt(summaryMatch[2], 10),
        failed: Number.parseInt(summaryMatch[3], 10),
        ignored: Number.parseInt(summaryMatch[4], 10),
        measured: Number.parseInt(summaryMatch[5], 10),
        filteredOut: Number.parseInt(summaryMatch[6], 10),
      };
    }
  }

  const baseLimits: string[] = [
    RUST_CARGO_TEST_VERDICT_LIMIT,
    ...(options.hasCfgTargetOs ? [RUST_CFG_TARGET_OS_LIMIT] : []),
    ...(options.extraLimits ?? []),
  ];

  const observations: ObservationRecord[] = [];
  const verdicts: VerificationRecord[] = [];

  for (const tc of tests) {
    const obsLimits = [
      `cargo test 출력 줄 #${tc.lineNumber} (${tc.name}: ${tc.outcome}).`,
      ...(tc.outcome === 'not-run'
        ? [
            tc.ignoreReason
              ? `#[ignore]로 테스트가 실행되지 않았다: ${tc.ignoreReason}`
              : '#[ignore]로 테스트가 실행되지 않았다(not-run).',
          ]
        : []),
      ...(options.hasCfgTargetOs ? [RUST_CFG_TARGET_OS_LIMIT] : []),
      ...(options.extraLimits ?? []),
    ];

    const obs = createObservationRecord({
      commit: options.commit,
      from: options.runId,
      file: normalizedFile,
      lines: [tc.lineNumber, tc.lineNumber],
      limits: obsLimits,
    });
    observations.push(obs);

    const condition = options.conditionPrefix
      ? `${options.conditionPrefix}, cargo test ${tc.name}`
      : `cargo test ${tc.name}`;

    const verdict = createVerdictRecord({
      commit: options.commit,
      from: options.runId,
      criterion: { kind: 'test', label: tc.name },
      condition,
      evidenceIds: [obs.id],
      definitionId: options.definitionIds?.[tc.name],
      platform: options.platform,
      outcome: tc.outcome,
      limits: baseLimits,
    });
    verdicts.push(verdict);
  }

  return {
    tests,
    ...(summary !== undefined ? { summary } : {}),
    observations,
    verdicts,
    limits: dedupeLimits(baseLimits),
  };
}

/** Rust 소스 파일 하나에서 공개 진입점(`pub fn` / `fn main`)과 `#[test]` 함수의 `CodeRecord` 및 동작 후보를 추출한다. */
export function extractRustBehaviorsFromSource(
  commit: string,
  posixPath: string,
  sourceText: string,
  usedBehaviorIds: Set<string>,
  extraLimits: readonly string[] = [],
): {
  readonly codeRecords: readonly CodeRecord[];
  readonly suggestedBehaviors: readonly Behavior[];
  readonly hasCfgTargetOs: boolean;
} {
  const safePath = normalizePosixRelativePath(posixPath);
  const lines = splitLines(sourceText);
  const hasCfgTargetOs = containsRustCfgTargetOs(sourceText);
  const fileLimits = hasCfgTargetOs
    ? dedupeLimits([RUST_CFG_TARGET_OS_LIMIT, ...extraLimits])
    : dedupeLimits(extraLimits);

  const codeRecords: CodeRecord[] = [];
  const suggestedBehaviors: Behavior[] = [];
  const isTestFile = safePath.startsWith('tests/') || safePath.includes('/tests/');

  let pendingTestAttr = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length === 0 || trimmed.startsWith('//')) continue;

    if (/^#\[(?:[\w:]+::)?test(?:\([^)]*\))?\]/.test(trimmed)) {
      pendingTestAttr = true;
      continue;
    }

    // 다른 속성(#[ignore], #[should_panic], #[cfg(...)])은 pendingTestAttr를 유지한다.
    if (trimmed.startsWith('#[')) {
      continue;
    }

    const fnMatch = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)\b/.exec(
      trimmed,
    );
    if (!fnMatch) {
      pendingTestAttr = false;
      continue;
    }

    const fnName = fnMatch[1];
    const isPub = /^pub(?:\([^)]*\))?\s+/.test(trimmed);
    const isMain = fnName === 'main';
    const isTest = pendingTestAttr;
    pendingTestAttr = false;

    if (!isTest && !isPub && !isMain) continue;

    const startLine = i + 1;
    const endLine = findBraceBlockEndLine(lines, i);
    const roles = isTest ? (['definition', 'test'] as const) : (['definition'] as const);

    const codeRec = createCodeRecord({
      commit,
      path: safePath,
      lines: [startLine, endLine],
      symbol: fnName,
      roles,
      limits: fileLimits,
    });
    codeRecords.push(codeRec);

    const stem = safePath.replace(/\.rs$/, '').replace(/^src\//, '');
    const rawSlug = isTest ? `test/${stem}/${fnName}` : `rust/${stem}/${fnName}`;
    const behaviorId = allocateUniqueBehaviorId(rawSlug, usedBehaviorIds, 'rust-entry');

    suggestedBehaviors.push({
      id: behaviorId,
      label: isTest
        ? `Rust 테스트 ${fnName} (${safePath})`
        : isMain
          ? `Rust 진입점 main (${safePath})`
          : `Rust 공개 함수 ${fnName} (${safePath})`,
      origin: {
        kind: isTest || isTestFile ? 'test' : 'code',
        recordId: codeRec.id,
        note: `${safePath}#L${startLine}-L${endLine}`,
      },
    });
  }

  return { codeRecords, suggestedBehaviors, hasCfgTargetOs };
}

/** 대상 커밋에서 Rust 프로젝트 구성(`Cargo.toml`/`Cargo.lock`/`rust-toolchain.toml`)을 감지한다. */
export async function detectRustProject(context: AdapterContext): Promise<RustProjectDetection> {
  const files = await listCommitFilesSafe(context);
  const fileSet = files ? new Set(files) : null;

  const cargoTomlText =
    fileSet === null || fileSet.has('Cargo.toml')
      ? await tryReadCommitText(context, 'Cargo.toml')
      : null;

  const hasCargoToml = cargoTomlText !== null;
  const hasCargoLock =
    fileSet !== null
      ? fileSet.has('Cargo.lock')
      : (await tryReadCommitText(context, 'Cargo.lock')) !== null;

  const toolchainTomlText =
    fileSet === null || fileSet.has('rust-toolchain.toml')
      ? await tryReadCommitText(context, 'rust-toolchain.toml')
      : null;
  const plainToolchainText =
    toolchainTomlText === null && (fileSet === null || fileSet.has('rust-toolchain'))
      ? await tryReadCommitText(context, 'rust-toolchain')
      : null;

  const hasRustToolchain = toolchainTomlText !== null || plainToolchainText !== null;
  let toolchainChannel: string | undefined;
  if (toolchainTomlText !== null) {
    const parsed = parseSimpleToml(toolchainTomlText);
    const channel = parsed.sections['toolchain']?.channel;
    if (typeof channel === 'string') toolchainChannel = channel;
  } else if (plainToolchainText !== null) {
    const first = plainToolchainText.trim().split(/\r?\n/)[0]?.trim();
    if (first) toolchainChannel = first;
  }

  const rsFiles = files ? files.filter(f => f.endsWith('.rs')) : [];
  if (!hasCargoToml && rsFiles.length === 0) {
    return {
      detected: false,
      hasCargoToml: false,
      hasCargoLock: false,
      hasRustToolchain: false,
      entryPoints: [],
      cfgTargetOsFiles: [],
      notes: [],
    };
  }

  const manifest = cargoTomlText !== null ? parseCargoToml(cargoTomlText) : undefined;
  const entryPoints: string[] = [];
  if (hasCargoToml) entryPoints.push('Cargo.toml');
  if (hasCargoLock) entryPoints.push('Cargo.lock');
  if (toolchainTomlText !== null) entryPoints.push('rust-toolchain.toml');
  else if (plainToolchainText !== null) entryPoints.push('rust-toolchain');

  if (manifest?.libPath) entryPoints.push(normalizePosixRelativePath(manifest.libPath));
  for (const bin of manifest?.bins ?? []) {
    if (bin.path) entryPoints.push(normalizePosixRelativePath(bin.path));
  }
  for (const candidate of ['src/main.rs', 'src/lib.rs']) {
    if (fileSet ? fileSet.has(candidate) : (await tryReadCommitText(context, candidate)) !== null) {
      entryPoints.push(candidate);
    }
  }

  const cfgTargetOsFiles: string[] = [];
  const sampleRsFiles = rsFiles.length > 0 ? rsFiles.slice(0, 60) : ['src/lib.rs', 'src/main.rs'];
  for (const rsPath of sampleRsFiles) {
    const text = await tryReadCommitText(context, rsPath);
    if (text !== null && containsRustCfgTargetOs(text)) {
      cfgTargetOsFiles.push(rsPath);
    }
  }

  const notes: string[] = [];
  if (manifest?.workspaceMembers.length) {
    notes.push(`Cargo workspace members: ${manifest.workspaceMembers.join(', ')}`);
  }
  if (toolchainChannel) {
    notes.push(`rust-toolchain channel: ${toolchainChannel} (RUSTUP_TOOLCHAIN 강제 미지정)`);
  }
  if (cfgTargetOsFiles.length > 0) {
    notes.push(`${RUST_CFG_TARGET_OS_LIMIT} (감지 파일: ${cfgTargetOsFiles.join(', ')})`);
  }

  return {
    detected: true,
    hasCargoToml,
    hasCargoLock,
    hasRustToolchain,
    ...(toolchainChannel !== undefined ? { toolchainChannel } : {}),
    ...(manifest !== undefined ? { manifest } : {}),
    entryPoints: Array.from(new Set(entryPoints)),
    cfgTargetOsFiles,
    notes,
  };
}

/** Rust 1차 `StaticAdapter`를 생성한다 (`UL-COL-001`, `UL-COL-006`). */
export function createRustStaticAdapter(): StaticAdapter {
  return {
    kind: 'static',
    name: 'rust-static',
    languages: ['rust'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectRustProject(context);
      return {
        detected: info.detected,
        language: 'rust',
        entryPoints: info.entryPoints,
        confidence: info.hasCargoToml ? 'high' : info.detected ? 'medium' : 'low',
        notes: info.notes,
      };
    },

    async collect(req: StaticCollectionRequest): Promise<StaticCollectionResult> {
      const { context } = req;
      const detection = await detectRustProject(context);
      if (!detection.detected) {
        return {
          stage: req.preferredStage ?? 'source-read',
          records: [],
          suggestedBehaviors: [],
          implementationSearches: [],
          limits: ['대상 커밋에서 Rust 프로젝트(Cargo.toml 또는 .rs 소스)를 감지하지 못했다.'],
        };
      }

      const files = await listCommitFilesSafe(context);
      const rsFiles =
        files !== null
          ? files.filter(f => f.endsWith('.rs'))
          : detection.entryPoints.filter(f => f.endsWith('.rs'));

      const tracker = new ImplementationSearchTracker();
      const plannedScopes = rsFiles.length > 0 ? rsFiles : ['Cargo.toml'];
      for (const behaviorId of req.behaviorIds ?? []) {
        tracker.plan(behaviorId, plannedScopes);
      }

      const fallbackResult = await runStaticFallbackLadder<{
        readonly records: readonly CodeRecord[];
        readonly suggestedBehaviors: readonly Behavior[];
        readonly hasCfgTargetOs: boolean;
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          scip: () => ({
            available: false,
            reason: 'rust-analyzer SCIP 색인 산출물이 현재 컨텍스트에 제공되지 않았다',
          }),
          lsp: () => ({
            available: false,
            reason: 'rust-analyzer LSP 채널이 현재 컨텍스트에 열려 있지 않다',
          }),
          'text-search': async () => {
            const usedIds = new Set<string>();
            const codeRecords: CodeRecord[] = [];
            const suggested: Behavior[] = [];
            let anyCfgTargetOs = detection.cfgTargetOsFiles.length > 0;

            if (detection.hasCargoToml && detection.manifest) {
              const cargoRec = createCodeRecord({
                commit: context.commit,
                path: 'Cargo.toml',
                symbol: detection.manifest.packageName ?? 'workspace',
                roles: ['definition'],
              });
              codeRecords.push(cargoRec);

              for (const member of detection.manifest.workspaceMembers) {
                const memberId = allocateUniqueBehaviorId(
                  `rust/workspace/${member}`,
                  usedIds,
                  'rust-workspace',
                );
                suggested.push({
                  id: memberId,
                  label: `Rust 워크스페이스 멤버 ${member}`,
                  origin: {
                    kind: 'code',
                    recordId: cargoRec.id,
                    note: `Cargo.toml [workspace].members (${member})`,
                  },
                });
              }

              for (const bin of detection.manifest.bins) {
                const candidateBinPath = bin.path
                  ? normalizePosixRelativePath(bin.path)
                  : 'src/main.rs';
                const binExists =
                  files === null
                    ? (await tryReadCommitText(context, candidateBinPath)) !== null
                    : files.includes(candidateBinPath);
                const binPath = binExists ? candidateBinPath : 'Cargo.toml';
                const binRec = createCodeRecord({
                  commit: context.commit,
                  path: binPath,
                  symbol: bin.name,
                  roles: ['definition'],
                });
                codeRecords.push(binRec);
                const binId = allocateUniqueBehaviorId(`rust/bin/${bin.name}`, usedIds, 'rust-bin');
                suggested.push({
                  id: binId,
                  label: `Rust 바이너리 진입점 ${bin.name}`,
                  origin: {
                    kind: 'code',
                    recordId: binRec.id,
                    note: `Cargo.toml [[bin]] ${bin.name}`,
                  },
                });
              }
            }

            for (const rsPath of rsFiles) {
              const text = await tryReadCommitText(context, rsPath);
              if (text === null) continue;
              const extracted = extractRustBehaviorsFromSource(
                context.commit,
                rsPath,
                text,
                usedIds,
              );
              if (extracted.hasCfgTargetOs) anyCfgTargetOs = true;
              codeRecords.push(...extracted.codeRecords);
              suggested.push(...extracted.suggestedBehaviors);
              for (const behaviorId of req.behaviorIds ?? []) {
                tracker.markInspected(behaviorId, [rsPath]);
              }
            }

            if (rsFiles.length === 0 && detection.hasCargoToml) {
              for (const behaviorId of req.behaviorIds ?? []) {
                tracker.markInspected(behaviorId, ['Cargo.toml']);
              }
            }

            return {
              available: true,
              value: {
                records: codeRecords,
                suggestedBehaviors: dedupeBehaviors(suggested),
                hasCfgTargetOs: anyCfgTargetOs,
              },
              limits: anyCfgTargetOs ? [RUST_CFG_TARGET_OS_LIMIT] : [],
            };
          },
          'source-read': async () => {
            const usedIds = new Set<string>();
            const codeRecords: CodeRecord[] = [];
            const suggested: Behavior[] = [];
            let anyCfgTargetOs = detection.cfgTargetOsFiles.length > 0;

            for (const rsPath of rsFiles) {
              const text = await tryReadCommitText(context, rsPath);
              if (text === null) continue;
              const extracted = extractRustBehaviorsFromSource(
                context.commit,
                rsPath,
                text,
                usedIds,
              );
              if (extracted.hasCfgTargetOs) anyCfgTargetOs = true;
              codeRecords.push(...extracted.codeRecords);
              suggested.push(...extracted.suggestedBehaviors);
              for (const behaviorId of req.behaviorIds ?? []) {
                tracker.markInspected(behaviorId, [rsPath]);
              }
            }

            return {
              available: true,
              value: {
                records: codeRecords,
                suggestedBehaviors: dedupeBehaviors(suggested),
                hasCfgTargetOs: anyCfgTargetOs,
              },
              limits: anyCfgTargetOs ? [RUST_CFG_TARGET_OS_LIMIT] : [],
            };
          },
        },
      });

      const decoratedRecords = fallbackResult.value.records.map(rec =>
        applyStaticFallbackProvenance(rec, fallbackResult.stage, {
          from: fallbackResult.from,
          degradations: fallbackResult.degradations,
        }),
      );

      // behavior.origin.recordId가 장식된 최종 codeRecord.id와 일치하도록 재매핑한다.
      const idRemap = new Map<string, string>();
      for (let i = 0; i < fallbackResult.value.records.length; i++) {
        idRemap.set(fallbackResult.value.records[i].id, decoratedRecords[i].id);
      }
      const suggestedBehaviors = fallbackResult.value.suggestedBehaviors.map(b =>
        b.origin?.recordId && idRemap.has(b.origin.recordId)
          ? {
              ...b,
              origin: { ...b.origin, recordId: idRemap.get(b.origin.recordId)! },
            }
          : b,
      );

      return {
        stage: fallbackResult.stage,
        records: decoratedRecords,
        suggestedBehaviors,
        implementationSearches: tracker.toArray(),
        limits: dedupeLimits([
          ...fallbackResult.limits,
          ...(fallbackResult.value.hasCfgTargetOs ? [RUST_CFG_TARGET_OS_LIMIT] : []),
        ]),
      };
    },
  };
}

/** Rust 1차 `DynamicAdapter`를 생성한다 (`UL-COL-002`, `UL-COL-007`). */
export function createRustDynamicAdapter(): DynamicAdapter {
  return {
    kind: 'dynamic',
    name: 'rust-dynamic',
    languages: ['rust'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectRustProject(context);
      return {
        detected: info.detected,
        language: 'rust',
        entryPoints: info.entryPoints,
        confidence: info.hasCargoToml ? 'high' : info.detected ? 'medium' : 'low',
        notes: info.notes,
      };
    },

    async collect(req: DynamicCollectionRequest): Promise<DynamicCollectionResult> {
      const { context, scenario } = req;
      if (!context.runner) {
        throw new ToolUnavailableError('Rust dynamic collection requires context.runner', {
          tool: 'runner',
        });
      }
      const runner = context.runner;
      const detection = await detectRustProject(context);
      const runOut = resolveRunOutputPaths(context.targetRoot, context.commit, scenario.id);
      const specs = buildRustCommandSpecs({
        commit: context.commit,
        platform: context.platform,
        configuration: req.buildConfiguration ?? scenario.buildConfiguration ?? 'default',
        locked: detection.hasCargoLock,
        lcovOutputPath: path.join(runOut.hostDir, 'cargo-llvm-cov', 'lcov.info'),
      });

      const effectiveCommand = scenario.command.length > 0 ? scenario.command : specs.test.command;
      const effectiveEnv: Record<string, string> = {
        ...specs.test.env,
        ...(context.toolchain?.env ?? {}),
        ...(scenario.env ?? {}),
      };

      const extractLcovOutputPath = (cmd: readonly string[], fallbackPath: string): string => {
        for (let i = 0; i < cmd.length; i++) {
          if (cmd[i] === '--output-path' && cmd[i + 1]) {
            return path.isAbsolute(cmd[i + 1])
              ? cmd[i + 1]
              : path.resolve(context.targetRoot, cmd[i + 1]);
          }
          if (cmd[i].startsWith('--output-path=')) {
            const raw = cmd[i].slice('--output-path='.length);
            if (raw.length > 0) {
              return path.isAbsolute(raw) ? raw : path.resolve(context.targetRoot, raw);
            }
          }
        }
        return fallbackPath;
      };

      const resolvedLcovPath = extractLcovOutputPath(effectiveCommand, specs.llvmCov.lcovOutputPath!);
      let cachedBoundaryResult: {
        readonly runRec: RunRecord;
        readonly records: readonly (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[];
        readonly limits: readonly string[];
      } | null = null;

      const executeRustRun = async () => {
        const execResult = await runner.execute({
          targetRoot: context.targetRoot,
          commit: context.commit,
          command: effectiveCommand,
          env: effectiveEnv,
          outputDir: runOut.hostDir,
          timeoutMs: scenario.timeoutMs,
          network: 'none',
          platform: context.platform,
          toolchain: context.toolchain,
        });

        await assertNoToolchainWrapperFailure(context.toolchain, execResult);

        const runRec = createRunRecord({
          commit: context.commit,
          tool: effectiveCommand[0] ?? 'cargo',
          version: execResult.environment.toolchains?.cargo ?? execResult.environment.toolchains?.rust ?? 'unknown',
          command: effectiveCommand,
          exitCode: execResult.exitCode,
          startedAt: execResult.startedAt,
          finishedAt: execResult.finishedAt,
          timedOut: execResult.timedOut,
          directory: runOut.relativeDir,
          environment: execResult.environment,
          scenario: scenario.id,
          env: execResult.recordedEnv,
          limits: [
            ...execResult.limits,
            ...(detection.cfgTargetOsFiles.length > 0 ? [RUST_CFG_TARGET_OS_LIMIT] : []),
          ],
        });

        const stdoutText = (await readTextFileSafe(execResult.stdoutPath)) ?? '';
        const stdoutRel = artifactRelativeToRunDir(
          runOut.hostDir,
          execResult.stdoutPath,
          'process/stdout',
        );
        const testCodeRecords = await listCommitTestCodeRecords(context);
        const initialParsed = parseCargoTestOutput(stdoutText, {
          commit: context.commit,
          runId: runRec.id,
          file: stdoutRel,
          platform: context.platform,
          conditionPrefix: `scenario=${scenario.id}`,
          hasCfgTargetOs: detection.cfgTargetOsFiles.length > 0,
        });
        const matchedDefinitionIds = matchTestDefinitionIds(
          initialParsed.tests.map(tc => tc.name),
          testCodeRecords,
        );
        const parsedCargo =
          Object.keys(matchedDefinitionIds).length > 0
            ? parseCargoTestOutput(stdoutText, {
                commit: context.commit,
                runId: runRec.id,
                file: stdoutRel,
                platform: context.platform,
                conditionPrefix: `scenario=${scenario.id}`,
                definitionIds: matchedDefinitionIds,
                hasCfgTargetOs: detection.cfgTargetOsFiles.length > 0,
              })
            : initialParsed;

        const records: (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[] = [
          runRec,
          ...parsedCargo.observations,
          ...parsedCargo.verdicts,
        ];

        if (parsedCargo.observations.length === 0 && stdoutText.length > 0) {
          const lineCount = Math.max(1, splitLines(stdoutText).length);
          records.push(
            createObservationRecord({
              commit: context.commit,
              from: runRec.id,
              file: stdoutRel,
              lines: [1, lineCount],
              limits: ['프로세스 경계 stdout 출력 전체를 관찰 레코드로 기록했다.'],
            }),
          );
        }

        return { runRec, records, limits: parsedCargo.limits };
      };

      const fallbackResult = await runDynamicFallbackLadder<{
        readonly records: readonly (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[];
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          appmap: () => ({
            available: false,
            reason: 'Rust는 기본 AppMap 에이전트를 지원하지 않는다',
          }),
          dap: () => ({
            available: false,
            reason: 'lldb-dap 대화형 중단점 세션이 구성되지 않았다',
          }),
          'runtime-trace': async () => {
            // 시나리오 명령이 명시적으로 llvm-cov를 요청한 경우에만 LCOV 계측 실행을 시도한다.
            if (!effectiveCommand.includes('llvm-cov')) {
              return {
                available: false,
                reason: '시나리오 명령에 cargo-llvm-cov 또는 uftrace 계측이 지정되지 않았다',
              };
            }
            const base = await executeRustRun();
            const lcovText = await readTextFileSafe(resolvedLcovPath);
            if (lcovText === null) {
              cachedBoundaryResult = base;
              return {
                available: false,
                reason: 'cargo-llvm-cov LCOV 산출물이 생성되지 않아 프로세스 경계 관찰로 강등한다',
              };
            }
            const lcovRel = artifactRelativeToRunDir(
              runOut.hostDir,
              resolvedLcovPath,
              'cargo-llvm-cov/lcov.info',
            );
            const parsedLcov = parseLcov(lcovText, {
              commit: context.commit,
              runId: base.runRec.id,
              file: lcovRel,
              targetRoot: context.targetRoot,
              scenario: scenario.id,
            });
            if (parsedLcov.observations.length === 0) {
              cachedBoundaryResult = base;
              return {
                available: false,
                reason: 'cargo-llvm-cov LCOV에 실행된 대상 소스 줄 기록이 없어 프로세스 경계 관찰로 강등한다',
              };
            }

            return {
              available: true,
              producerId: base.runRec.id,
              value: { records: [...base.records, ...parsedLcov.observations] },
              limits: dedupeLimits([...base.limits, ...parsedLcov.limits]),
            };
          },
          'process-boundary': async () => {
            const base = cachedBoundaryResult ?? (await executeRustRun());
            return {
              available: true,
              producerId: base.runRec.id,
              value: { records: base.records },
              limits: base.limits,
            };
          },
        },
      });

      const decoratedRecords = applyDynamicFallbackProvenance(
        fallbackResult.value.records,
        fallbackResult.stage,
        { degradations: fallbackResult.degradations },
      );

      return {
        stage: fallbackResult.stage,
        records: decoratedRecords,
        limits: fallbackResult.limits,
      };
    },
  };
}
