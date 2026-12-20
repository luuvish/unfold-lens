import { readdir } from 'node:fs/promises';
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
import { parseV8Coverage } from '../formats/v8-coverage.js';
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
  readTextFileSafe,
  resolveRunOutputPaths,
  splitLines,
  tryReadCommitText,
} from './shared.js';

export const NODE_TEST_VERDICT_LIMIT =
  'Node 테스트(TAP/spec) 출력 기반 테스트 판정(pass/fail/not-run)이며 명세 부합(specification conformance)과 별개다.';

export const JS_TS_EXCEPTION_NOTE =
  'node_modules/ 설치 및 appmap.yml·tmp/appmap 생성은 대상 비수정 예외 목록 후보([03 문서])로 관리한다.';

export interface JsTsPackageManifestInfo {
  readonly name?: string;
  readonly version?: string;
  readonly moduleType?: string;
  readonly bins: Readonly<Record<string, string>>;
  readonly exportsEntries: Readonly<Record<string, string>>;
  readonly scripts: Readonly<Record<string, string>>;
  readonly packageManager?: string;
  readonly nodeEngine?: string;
}

export interface JsTsProjectDetection {
  readonly detected: boolean;
  readonly languages: readonly ('javascript' | 'typescript')[];
  readonly hasPackageJson: boolean;
  readonly hasTsConfig: boolean;
  readonly lockfiles: readonly string[];
  readonly manifest?: JsTsPackageManifestInfo;
  readonly testFiles: readonly string[];
  readonly entryPoints: readonly string[];
  readonly notes: readonly string[];
}

export interface JsTsCommandSpec {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly v8CoverageDir: string;
}

export interface BuildJsTsCommandSpecsOptions {
  readonly commit: string;
  readonly scenarioId: string;
  readonly runStamp?: string;
  readonly targetRoot?: string;
  readonly testFiles?: readonly string[];
  readonly testNamePattern?: string;
  readonly reporter?: 'tap' | 'spec';
  readonly v8CoverageDirOverride?: string;
}

export interface JsTsCommandSpecSet {
  readonly test: JsTsCommandSpec;
  readonly testWithCoverage: JsTsCommandSpec;
}

export interface ParsedNodeTestCase {
  readonly name: string;
  readonly outcome: VerdictOutcome;
  readonly format: 'tap' | 'spec';
  readonly directive?: 'SKIP' | 'TODO';
  readonly reason?: string;
  readonly lineNumber: number;
}

export interface ParseNodeTestOutputOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly platform?: string;
  readonly conditionPrefix?: string;
  readonly definitionIds?: Readonly<Record<string, string>>;
  readonly extraLimits?: readonly string[];
}

export interface ParsedNodeTestOutput {
  readonly tests: readonly ParsedNodeTestCase[];
  readonly observations: readonly ObservationRecord[];
  readonly verdicts: readonly VerificationRecord[];
  readonly limits: readonly string[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractFirstStringTarget(value: unknown): string | null {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  if (isPlainObject(value)) {
    for (const key of ['default', 'import', 'node', 'require', 'types']) {
      const nested = extractFirstStringTarget(value[key]);
      if (nested !== null) return nested;
    }
    for (const nestedVal of Object.values(value)) {
      const nested = extractFirstStringTarget(nestedVal);
      if (nested !== null) return nested;
    }
  }
  return null;
}

/** `package.json` 원문을 정적 파싱해 `bin`, `exports`, `scripts`, 런타임 선언 정보를 추출한다. */
export function parsePackageJsonManifest(packageJsonText: string): JsTsPackageManifestInfo | null {
  let raw: unknown;
  try {
    raw = JSON.parse(packageJsonText) as unknown;
  } catch {
    return null;
  }
  if (!isPlainObject(raw)) return null;

  const name = typeof raw.name === 'string' ? raw.name : undefined;
  const version = typeof raw.version === 'string' ? raw.version : undefined;
  const moduleType = typeof raw.type === 'string' ? raw.type : undefined;
  const packageManager = typeof raw.packageManager === 'string' ? raw.packageManager : undefined;
  const engines = isPlainObject(raw.engines) ? raw.engines : undefined;
  const nodeEngine = engines && typeof engines.node === 'string' ? engines.node : undefined;

  const bins: Record<string, string> = {};
  if (typeof raw.bin === 'string' && raw.bin.trim().length > 0) {
    bins[name ?? 'cli'] = raw.bin.trim();
  } else if (isPlainObject(raw.bin)) {
    for (const [k, v] of Object.entries(raw.bin)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        bins[k] = v.trim();
      }
    }
  }

  const exportsEntries: Record<string, string> = {};
  if (typeof raw.exports === 'string' && raw.exports.trim().length > 0) {
    exportsEntries['.'] = raw.exports.trim();
  } else if (isPlainObject(raw.exports)) {
    const keys = Object.keys(raw.exports);
    const looksLikeSubpathMap = keys.some(k => k.startsWith('.'));
    if (looksLikeSubpathMap) {
      for (const [subpath, target] of Object.entries(raw.exports)) {
        const resolved = extractFirstStringTarget(target);
        if (resolved !== null) {
          exportsEntries[subpath] = resolved;
        }
      }
    } else {
      const resolved = extractFirstStringTarget(raw.exports);
      if (resolved !== null) {
        exportsEntries['.'] = resolved;
      }
    }
  } else if (typeof raw.main === 'string' && raw.main.trim().length > 0) {
    exportsEntries['.'] = raw.main.trim();
  }

  const scripts: Record<string, string> = {};
  if (isPlainObject(raw.scripts)) {
    for (const [k, v] of Object.entries(raw.scripts)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        scripts[k] = v.trim();
      }
    }
  }

  return {
    ...(name !== undefined ? { name } : {}),
    ...(version !== undefined ? { version } : {}),
    ...(moduleType !== undefined ? { moduleType } : {}),
    bins,
    exportsEntries,
    scripts,
    ...(packageManager !== undefined ? { packageManager } : {}),
    ...(nodeEngine !== undefined ? { nodeEngine } : {}),
  };
}

export function isJsTsTestFile(posixPath: string): boolean {
  return (
    /(?:\.test|\.spec)\.(?:[cm]?[jt]sx?)$/.test(posixPath) ||
    /(?:^|\/)(?:test|tests|__tests__)\/.*\.(?:[cm]?[jt]sx?)$/.test(posixPath)
  );
}

/**
 * Node `node --test` + `NODE_V8_COVERAGE` 격리 실행 명령 명세를 구성한다 (`UL-COL-007`).
 */
export function buildJsTsCommandSpecs(options: BuildJsTsCommandSpecsOptions): JsTsCommandSpecSet {
  const runStamp = options.runStamp ?? 'latest';
  const relCoverageDir = `.unfold-lens/runs/${options.commit}/${options.scenarioId}/${runStamp}/v8-coverage`;
  const v8CoverageDir =
    options.v8CoverageDirOverride ??
    (options.targetRoot ? path.join(path.resolve(options.targetRoot), relCoverageDir) : relCoverageDir);

  const reporter = options.reporter ?? 'tap';
  const baseCommand = ['node', '--test', `--test-reporter=${reporter}`];
  if (options.testNamePattern) {
    baseCommand.push(`--test-name-pattern=${options.testNamePattern}`);
  }
  if (options.testFiles && options.testFiles.length > 0) {
    baseCommand.push(...options.testFiles);
  }

  return {
    test: {
      command: [...baseCommand],
      env: {},
      v8CoverageDir,
    },
    testWithCoverage: {
      command: [...baseCommand],
      env: {
        NODE_V8_COVERAGE: v8CoverageDir,
      },
      v8CoverageDir,
    },
  };
}

/**
 * TAP (v13/v14) 또는 Node `node --test` spec 리포터 출력을 파싱해
 * `observation` + `verdict(criterion: { kind: 'test' })` 레코드로 정규화한다.
 */
export function parseNodeTestOutput(
  stdout: string,
  options: ParseNodeTestOutputOptions,
): ParsedNodeTestOutput {
  const normalizedFile = normalizePosixRelativePath(options.file, 'nodeTest.file');
  const lines = splitLines(stdout);
  const tests: ParsedNodeTestCase[] = [];

  const tapLinePattern = /^(not ok|ok)\s+(\d+)(?:\s*-\s*|\s+)(.*)$/;
  const isTapOutput = lines.some(
    l => /^TAP version \d+/i.test(l.trim()) || tapLinePattern.test(l.trim()),
  );

  if (isTapOutput) {
    let inYamlBlock = false;
    let yamlIndent = 0;

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const trimmed = raw.trim();
      if (trimmed.length === 0) continue;

      const indent = raw.length - raw.trimStart().length;
      if (inYamlBlock) {
        if (trimmed === '...' && indent <= yamlIndent) {
          inYamlBlock = false;
        }
        continue;
      }
      if (trimmed === '---') {
        inYamlBlock = true;
        yamlIndent = indent;
        continue;
      }

      // 최상위 TAP 테스트 줄(들여쓰기 없음)을 우선 파싱한다.
      if (indent > 0) continue;

      const m = tapLinePattern.exec(trimmed);
      if (!m) continue;

      const status = m[1];
      const rest = m[3].trim();
      const directiveMatch = /^(.*?)\s*#\s*(SKIP|TODO)(?:\s+(.*))?$/i.exec(rest);

      let name = rest;
      let directive: 'SKIP' | 'TODO' | undefined;
      let reason: string | undefined;
      if (directiveMatch) {
        name = directiveMatch[1].trim() || `test-${m[2]}`;
        directive = directiveMatch[2].toUpperCase() as 'SKIP' | 'TODO';
        reason = directiveMatch[3]?.trim() || undefined;
      } else if (name.length === 0) {
        name = `test-${m[2]}`;
      }

      const outcome: VerdictOutcome =
        directive !== undefined ? 'not-run' : status === 'ok' ? 'pass' : 'fail';

      tests.push({
        name,
        outcome,
        format: 'tap',
        ...(directive !== undefined ? { directive } : {}),
        ...(reason !== undefined ? { reason } : {}),
        lineNumber: i + 1,
      });
    }
  } else {
    // Node `node --test` 기본 spec 리포터 출력 (`✔`, `✖`, `⊘`, `- ... # SKIP`)
    for (let i = 0; i < lines.length; i++) {
      const trimmed = lines[i].trim();
      if (trimmed.length === 0) continue;

      const passMatch = /^✔\s+(.+?)(?:\s+\([0-9.]+m?s\))?$/.exec(trimmed);
      if (passMatch) {
        tests.push({
          name: passMatch[1].trim(),
          outcome: 'pass',
          format: 'spec',
          lineNumber: i + 1,
        });
        continue;
      }

      const failMatch = /^✖\s+(.+?)(?:\s+\([0-9.]+m?s\))?$/.exec(trimmed);
      if (failMatch) {
        tests.push({
          name: failMatch[1].trim(),
          outcome: 'fail',
          format: 'spec',
          lineNumber: i + 1,
        });
        continue;
      }

      const skipMatch =
        /^(?:⊘|﹣|-)\s+(.+?)(?:\s+\([0-9.]+m?s\))?(?:\s*#\s*(SKIP|TODO)(?:\s+(.*))?)?$/i.exec(
          trimmed,
        );
      if (
        skipMatch &&
        (trimmed.startsWith('⊘') ||
          trimmed.startsWith('﹣') ||
          /#\s*(?:SKIP|TODO)/i.test(trimmed))
      ) {
        const directive = (skipMatch[2]?.toUpperCase() ?? 'SKIP') as 'SKIP' | 'TODO';
        const reason = skipMatch[3]?.trim() || undefined;
        tests.push({
          name: skipMatch[1].trim(),
          outcome: 'not-run',
          format: 'spec',
          directive,
          ...(reason !== undefined ? { reason } : {}),
          lineNumber: i + 1,
        });
      }
    }
  }

  const baseLimits = dedupeLimits([NODE_TEST_VERDICT_LIMIT, ...(options.extraLimits ?? [])]);
  const observations: ObservationRecord[] = [];
  const verdicts: VerificationRecord[] = [];

  for (const tc of tests) {
    const obsLimits: string[] = [
      `Node test(${tc.format}) 출력 줄 #${tc.lineNumber} (${tc.name}: ${tc.outcome}).`,
      ...(tc.outcome === 'not-run'
        ? [
            tc.reason
              ? `테스트가 ${tc.directive ?? 'SKIP'} 처리되어 실행되지 않았다: ${tc.reason}`
              : `테스트가 ${tc.directive ?? 'SKIP'} 처리되어 실행되지 않았다(not-run).`,
          ]
        : []),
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
      ? `${options.conditionPrefix}, node --test ${tc.name}`
      : `node --test ${tc.name}`;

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
    observations,
    verdicts,
    limits: baseLimits,
  };
}

/** JS/TS 테스트 파일에서 `test('...', ...)` / `it('...', ...)` 정의를 추출한다. */
export function extractJsTsTestBehaviorsFromSource(
  commit: string,
  posixPath: string,
  sourceText: string,
  usedBehaviorIds: Set<string>,
): {
  readonly codeRecords: readonly CodeRecord[];
  readonly suggestedBehaviors: readonly Behavior[];
} {
  const safePath = normalizePosixRelativePath(posixPath);
  const lines = splitLines(sourceText);
  const codeRecords: CodeRecord[] = [];
  const suggestedBehaviors: Behavior[] = [];

  const testCallPattern = /^\s*(?:(?:test|it)(?:\.(?:only|skip|todo))?)\s*\(\s*(['"`])([^'"`]+)\1/;

  for (let i = 0; i < lines.length; i++) {
    const m = testCallPattern.exec(lines[i]);
    if (!m) continue;
    const label = m[2].trim();
    const startLine = i + 1;
    const endLine = findBraceBlockEndLine(lines, i);

    const codeRec = createCodeRecord({
      commit,
      path: safePath,
      lines: [startLine, endLine],
      symbol: label,
      roles: ['definition', 'test'],
    });
    codeRecords.push(codeRec);

    const stem = safePath.replace(/\.[cm]?[jt]sx?$/, '');
    const id = allocateUniqueBehaviorId(`test/${stem}/${label}`, usedBehaviorIds, 'js-test');
    suggestedBehaviors.push({
      id,
      label: `JS/TS 테스트 ${label} (${safePath})`,
      origin: {
        kind: 'test',
        recordId: codeRec.id,
        note: `${safePath}#L${startLine}-L${endLine}`,
      },
    });
  }

  return { codeRecords, suggestedBehaviors };
}

/** 대상 커밋에서 JavaScript / TypeScript 프로젝트(`package.json`, `tsconfig.json`)를 감지한다. */
export async function detectJsTsProject(context: AdapterContext): Promise<JsTsProjectDetection> {
  const files = await listCommitFilesSafe(context);
  const fileSet = files ? new Set(files) : null;

  const packageJsonText =
    fileSet === null || fileSet.has('package.json')
      ? await tryReadCommitText(context, 'package.json')
      : null;
  const tsConfigText =
    fileSet === null || fileSet.has('tsconfig.json')
      ? await tryReadCommitText(context, 'tsconfig.json')
      : null;

  const hasPackageJson = packageJsonText !== null;
  const tsConfigFiles =
    files !== null
      ? files.filter(f => /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/.test(f))
      : tsConfigText !== null
        ? ['tsconfig.json']
        : [];
  const hasTsConfig = tsConfigText !== null || tsConfigFiles.length > 0;

  const tsFiles = files ? files.filter(f => /\.[cm]?tsx?$/.test(f) && !f.endsWith('.d.ts')) : [];
  const jsFiles = files ? files.filter(f => /\.[cm]?jsx?$/.test(f)) : [];
  const testFiles = files ? files.filter(isJsTsTestFile) : [];

  const lockfiles: string[] = [];
  for (const lf of ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']) {
    if (fileSet ? fileSet.has(lf) : (await tryReadCommitText(context, lf)) !== null) {
      lockfiles.push(lf);
    }
  }

  const languages: ('javascript' | 'typescript')[] = [];
  if (hasTsConfig || tsFiles.length > 0) languages.push('typescript');
  if (jsFiles.length > 0 || (hasPackageJson && languages.length === 0)) {
    languages.push('javascript');
  } else if (hasPackageJson && jsFiles.length === 0 && languages.includes('typescript')) {
    // package.json이 있는 TypeScript 프로젝트도 JS 런타임/엔트리를 포함할 수 있으나 TS 우선 표시
  }

  if (!hasPackageJson && !hasTsConfig && tsFiles.length === 0 && jsFiles.length === 0) {
    return {
      detected: false,
      languages: [],
      hasPackageJson: false,
      hasTsConfig: false,
      lockfiles: [],
      testFiles: [],
      entryPoints: [],
      notes: [],
    };
  }

  const manifest =
    packageJsonText !== null ? (parsePackageJsonManifest(packageJsonText) ?? undefined) : undefined;

  const entryPoints: string[] = [];
  if (hasPackageJson) entryPoints.push('package.json');
  if (tsConfigText !== null) {
    entryPoints.push('tsconfig.json');
  } else if (tsConfigFiles.length > 0) {
    entryPoints.push(...tsConfigFiles.slice(0, 5));
  }
  entryPoints.push(...lockfiles);
  if (manifest) {
    for (const p of Object.values(manifest.bins)) {
      try {
        entryPoints.push(normalizePosixRelativePath(p));
      } catch {
        // 무시
      }
    }
    for (const p of Object.values(manifest.exportsEntries)) {
      try {
        entryPoints.push(normalizePosixRelativePath(p));
      } catch {
        // 무시
      }
    }
  }

  const notes: string[] = [JS_TS_EXCEPTION_NOTE];
  if (manifest?.packageManager) notes.push(`packageManager: ${manifest.packageManager}`);
  if (manifest?.nodeEngine) notes.push(`engines.node: ${manifest.nodeEngine}`);

  return {
    detected: true,
    languages,
    hasPackageJson,
    hasTsConfig,
    lockfiles,
    ...(manifest !== undefined ? { manifest } : {}),
    testFiles,
    entryPoints: Array.from(new Set(entryPoints)),
    notes,
  };
}

/** JavaScript / TypeScript 1차 `StaticAdapter`를 생성한다 (`UL-COL-001`, `UL-COL-006`). */
export function createJsTsStaticAdapter(): StaticAdapter {
  return {
    kind: 'static',
    name: 'js-ts-static',
    languages: ['javascript', 'typescript'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectJsTsProject(context);
      const primaryLanguage = info.languages.includes('typescript') ? 'typescript' : 'javascript';
      return {
        detected: info.detected,
        language: primaryLanguage,
        entryPoints: info.entryPoints,
        confidence: info.hasPackageJson || info.hasTsConfig ? 'high' : info.detected ? 'medium' : 'low',
        notes: info.notes,
      };
    },

    async collect(req: StaticCollectionRequest): Promise<StaticCollectionResult> {
      const { context } = req;
      const detection = await detectJsTsProject(context);
      if (!detection.detected) {
        return {
          stage: req.preferredStage ?? 'source-read',
          records: [],
          suggestedBehaviors: [],
          implementationSearches: [],
          limits: ['대상 커밋에서 JS/TS 프로젝트(package.json 또는 tsconfig.json)를 감지하지 못했다.'],
        };
      }

      const tracker = new ImplementationSearchTracker();
      const plannedScopes = Array.from(
        new Set([
          ...(detection.hasPackageJson ? ['package.json'] : []),
          ...detection.testFiles,
        ]),
      );
      for (const behaviorId of req.behaviorIds ?? []) {
        tracker.plan(behaviorId, plannedScopes.length > 0 ? plannedScopes : detection.entryPoints);
      }

      const runScan = async () => {
        const usedIds = new Set<string>();
        const codeRecords: CodeRecord[] = [];
        const suggested: Behavior[] = [];

        if (detection.hasPackageJson && detection.manifest) {
          const pkgRec = createCodeRecord({
            commit: context.commit,
            path: 'package.json',
            symbol: detection.manifest.name ?? 'package',
            roles: ['definition'],
          });
          codeRecords.push(pkgRec);

          for (const [binName, binTarget] of Object.entries(detection.manifest.bins)) {
            let binPath = 'package.json';
            try {
              binPath = normalizePosixRelativePath(binTarget);
            } catch {
              binPath = 'package.json';
            }
            const binRec = createCodeRecord({
              commit: context.commit,
              path: binPath,
              symbol: `bin:${binName}`,
              roles: ['definition'],
            });
            codeRecords.push(binRec);
            const id = allocateUniqueBehaviorId(`bin/${binName}`, usedIds, 'js-bin');
            suggested.push({
              id,
              label: `CLI 진입점 bin '${binName}' (${binPath})`,
              origin: {
                kind: 'code',
                recordId: binRec.id,
                note: `package.json#bin.${binName}`,
              },
            });
          }

          for (const [subpath, target] of Object.entries(detection.manifest.exportsEntries)) {
            let exportPath = 'package.json';
            try {
              exportPath = normalizePosixRelativePath(target);
            } catch {
              exportPath = 'package.json';
            }
            const expRec = createCodeRecord({
              commit: context.commit,
              path: exportPath,
              symbol: `export:${subpath}`,
              roles: ['definition'],
            });
            codeRecords.push(expRec);
            const labelSub = subpath === '.' ? 'default' : subpath.replace(/^\.\//, '');
            const id = allocateUniqueBehaviorId(`export/${labelSub}`, usedIds, 'js-export');
            suggested.push({
              id,
              label: `패키지 공개 export '${subpath}' (${exportPath})`,
              origin: {
                kind: 'code',
                recordId: expRec.id,
                note: `package.json#exports[${subpath}]`,
              },
            });
          }

          for (const [scriptName, scriptCmd] of Object.entries(detection.manifest.scripts)) {
            const id = allocateUniqueBehaviorId(`script/${scriptName}`, usedIds, 'js-script');
            const isTestScript = scriptName === 'test' || scriptName.startsWith('test:');
            suggested.push({
              id,
              label: `npm script '${scriptName}': ${scriptCmd}`,
              origin: {
                kind: isTestScript ? 'test' : 'code',
                recordId: pkgRec.id,
                note: `package.json#scripts.${scriptName}`,
              },
            });
          }

          for (const behaviorId of req.behaviorIds ?? []) {
            tracker.markInspected(behaviorId, ['package.json']);
          }
        }

        for (const testPath of detection.testFiles) {
          const text = await tryReadCommitText(context, testPath);
          if (text === null) continue;
          const extracted = extractJsTsTestBehaviorsFromSource(
            context.commit,
            testPath,
            text,
            usedIds,
          );
          codeRecords.push(...extracted.codeRecords);
          suggested.push(...extracted.suggestedBehaviors);
          for (const behaviorId of req.behaviorIds ?? []) {
            tracker.markInspected(behaviorId, [testPath]);
          }
        }

        return {
          available: true as const,
          value: { records: codeRecords, suggestedBehaviors: dedupeBehaviors(suggested) },
          limits: [JS_TS_EXCEPTION_NOTE],
        };
      };

      const fallbackResult = await runStaticFallbackLadder<{
        readonly records: readonly CodeRecord[];
        readonly suggestedBehaviors: readonly Behavior[];
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          scip: () => ({
            available: false,
            reason: 'scip-typescript 색인 산출물이 현재 컨텍스트에 제공되지 않았다',
          }),
          lsp: () => ({
            available: false,
            reason: 'TypeScript LSP 채널이 현재 컨텍스트에 열려 있지 않다',
          }),
          'text-search': runScan,
          'source-read': runScan,
        },
      });

      const decoratedRecords = fallbackResult.value.records.map(rec =>
        applyStaticFallbackProvenance(rec, fallbackResult.stage, {
          from: fallbackResult.from,
          degradations: fallbackResult.degradations,
        }),
      );

      const idRemap = new Map<string, string>();
      for (let i = 0; i < fallbackResult.value.records.length; i++) {
        idRemap.set(fallbackResult.value.records[i].id, decoratedRecords[i].id);
      }
      const suggestedBehaviors = fallbackResult.value.suggestedBehaviors.map(b =>
        b.origin?.recordId && idRemap.has(b.origin.recordId)
          ? { ...b, origin: { ...b.origin, recordId: idRemap.get(b.origin.recordId)! } }
          : b,
      );

      return {
        stage: fallbackResult.stage,
        records: decoratedRecords,
        suggestedBehaviors,
        implementationSearches: tracker.toArray(),
        limits: fallbackResult.limits,
      };
    },
  };
}

/** JavaScript / TypeScript 1차 `DynamicAdapter`를 생성한다 (`node --test` + `NODE_V8_COVERAGE`). */
export function createJsTsDynamicAdapter(): DynamicAdapter {
  return {
    kind: 'dynamic',
    name: 'js-ts-dynamic',
    languages: ['javascript', 'typescript'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectJsTsProject(context);
      const primaryLanguage = info.languages.includes('typescript') ? 'typescript' : 'javascript';
      return {
        detected: info.detected,
        language: primaryLanguage,
        entryPoints: info.entryPoints,
        confidence: info.hasPackageJson || info.hasTsConfig ? 'high' : info.detected ? 'medium' : 'low',
        notes: info.notes,
      };
    },

    async collect(req: DynamicCollectionRequest): Promise<DynamicCollectionResult> {
      const { context, scenario } = req;
      if (!context.runner) {
        throw new ToolUnavailableError('JS/TS dynamic collection requires context.runner', {
          tool: 'runner',
        });
      }
      const runner = context.runner;
      const runOut = resolveRunOutputPaths(context.targetRoot, context.commit, scenario.id);
      const v8CoverageHostDir = path.join(runOut.hostDir, 'v8-coverage');
      const specs = buildJsTsCommandSpecs({
        commit: context.commit,
        scenarioId: scenario.id,
        runStamp: runOut.runStamp,
        targetRoot: context.targetRoot,
        v8CoverageDirOverride: v8CoverageHostDir,
      });

      const effectiveCommand =
        scenario.command.length > 0 ? scenario.command : specs.testWithCoverage.command;

      const executeAndCollect = async (withV8Coverage: boolean) => {
        const effectiveEnv: Record<string, string> = {
          ...(withV8Coverage ? { NODE_V8_COVERAGE: v8CoverageHostDir } : {}),
          ...(context.toolchain?.env ?? {}),
          ...(scenario.env ?? {}),
        };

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
          tool: effectiveCommand[0] ?? 'node',
          version: execResult.environment.toolchains?.node ?? process.version,
          command: effectiveCommand,
          exitCode: execResult.exitCode,
          startedAt: execResult.startedAt,
          finishedAt: execResult.finishedAt,
          timedOut: execResult.timedOut,
          directory: runOut.relativeDir,
          environment: execResult.environment,
          scenario: scenario.id,
          env: execResult.recordedEnv,
          limits: execResult.limits,
        });

        const stdoutText = (await readTextFileSafe(execResult.stdoutPath)) ?? '';
        const stdoutRel = artifactRelativeToRunDir(
          runOut.hostDir,
          execResult.stdoutPath,
          'process/stdout',
        );
        const testCodeRecords = await listCommitTestCodeRecords(context);
        const initialParsed = parseNodeTestOutput(stdoutText, {
          commit: context.commit,
          runId: runRec.id,
          file: stdoutRel,
          platform: context.platform,
          conditionPrefix: `scenario=${scenario.id}`,
        });
        const matchedDefinitionIds = matchTestDefinitionIds(
          initialParsed.tests.map(tc => tc.name),
          testCodeRecords,
        );
        const parsedTests =
          Object.keys(matchedDefinitionIds).length > 0
            ? parseNodeTestOutput(stdoutText, {
                commit: context.commit,
                runId: runRec.id,
                file: stdoutRel,
                platform: context.platform,
                conditionPrefix: `scenario=${scenario.id}`,
                definitionIds: matchedDefinitionIds,
              })
            : initialParsed;

        const records: (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[] = [
          runRec,
          ...parsedTests.observations,
          ...parsedTests.verdicts,
        ];
        const limits: string[] = [...parsedTests.limits];

        let coverageFound = false;
        if (withV8Coverage) {
          let covFiles: string[] = [];
          try {
            covFiles = (await readdir(v8CoverageHostDir)).filter(f => f.endsWith('.json')).sort();
          } catch {
            covFiles = [];
          }
          if (covFiles.length > 0) {
            const sourceCache: Record<string, string> = {};
            const commitFiles = (await listCommitFilesSafe(context)) ?? [];
            for (const f of commitFiles) {
              if (/\.[cm]?[jt]sx?$/.test(f)) {
                const txt = await tryReadCommitText(context, f);
                if (txt !== null) sourceCache[f] = txt;
              }
            }
            for (const covFile of covFiles) {
              const raw = await readTextFileSafe(path.join(v8CoverageHostDir, covFile));
              if (raw === null) continue;
              const parsedCov = parseV8Coverage(raw, {
                commit: context.commit,
                runId: runRec.id,
                file: `v8-coverage/${covFile}`,
                targetRoot: context.targetRoot,
                sourceTexts: sourceCache,
              });
              if (parsedCov.observations.length > 0) {
                coverageFound = true;
                records.push(...parsedCov.observations);
              }
              limits.push(...parsedCov.limits);
            }
          }
        }

        if (parsedTests.observations.length === 0 && !coverageFound && stdoutText.length > 0) {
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

        return { runRec, records, limits, coverageFound };
      };

      let cachedBoundaryResult: Awaited<ReturnType<typeof executeAndCollect>> | null = null;

      const fallbackResult = await runDynamicFallbackLadder<{
        readonly records: readonly (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[];
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          appmap: () => ({
            available: false,
            reason: 'appmap-node 에이전트가 구성되지 않았다',
          }),
          dap: () => ({
            available: false,
            reason: 'js-debug DAP 대화형 세션이 구성되지 않았다',
          }),
          'runtime-trace': async () => {
            const res = await executeAndCollect(true);
            if (!res.coverageFound) {
              cachedBoundaryResult = res;
              return {
                available: false,
                reason: 'NODE_V8_COVERAGE JSON 산출물이 생성되지 않아 프로세스 경계 관찰로 강등한다',
              };
            }
            return {
              available: true,
              producerId: res.runRec.id,
              value: { records: res.records },
              limits: res.limits,
            };
          },
          'process-boundary': async () => {
            const res = cachedBoundaryResult ?? (await executeAndCollect(false));
            return {
              available: true,
              producerId: res.runRec.id,
              value: { records: res.records },
              limits: res.limits,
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
