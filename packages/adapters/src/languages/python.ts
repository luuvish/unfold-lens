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
  findIndentedBlockEndLine,
  listCommitFilesSafe,
  listCommitTestCodeRecords,
  matchTestDefinitionIds,
  parseSimpleToml,
  readTextFileSafe,
  resolveRunOutputPaths,
  splitLines,
  tryReadCommitText,
} from './shared.js';

export const PYTHON_TEST_VERDICT_LIMIT =
  'Python 테스트(pytest/unittest) 출력 기반 테스트 판정(pass/fail/not-run)이며 명세 부합(specification conformance)과 별개다.';

export const PYTHON_SETUPTOOLS_WARNING =
  'pyproject.toml에 setuptools [build-system]이 감지됐다. 대상 트리 내 build/·*.egg-info 생성을 막기 위해 uv sync --frozen --no-install-project + PYTHONPATH 격리를 권장한다.';

export interface PythonManifestInfo {
  readonly projectName?: string;
  readonly scripts: Readonly<Record<string, string>>;
  readonly buildBackend?: string;
  readonly usesSetuptoolsBackend: boolean;
}

export interface PythonProjectDetection {
  readonly detected: boolean;
  readonly hasPyprojectToml: boolean;
  readonly hasUvLock: boolean;
  readonly requirementsFiles: readonly string[];
  readonly pythonVersion?: string;
  readonly manifest?: PythonManifestInfo;
  readonly testFiles: readonly string[];
  readonly entryPoints: readonly string[];
  readonly notes: readonly string[];
}

export interface PythonCommandSpec {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cacheDir?: string;
  readonly lcovOutputPath?: string;
  readonly coverageFile?: string;
}

export interface BuildPythonCommandSpecsOptions {
  readonly commit: string;
  readonly platform: string;
  readonly scenarioId: string;
  readonly runStamp?: string;
  readonly targetRoot?: string;
  readonly testTargets?: readonly string[];
  readonly pytestCacheDirOverride?: string;
  readonly lcovOutputPathOverride?: string;
  readonly coverageFileOverride?: string;
  readonly junitXmlPath?: string;
  readonly pythonExecutable?: string;
}

export interface PythonCommandSpecSet {
  readonly pytest: PythonCommandSpec;
  readonly unittest: PythonCommandSpec;
  readonly coverageRunPytest: PythonCommandSpec;
  readonly coverageLcovExport: PythonCommandSpec;
}

export interface ParsedPythonTestCase {
  readonly name: string;
  readonly outcome: VerdictOutcome;
  readonly runner: 'pytest' | 'unittest';
  readonly reason?: string;
  readonly lineNumber: number;
}

export interface ParsePythonTestOutputOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly platform?: string;
  readonly conditionPrefix?: string;
  readonly definitionIds?: Readonly<Record<string, string>>;
  readonly extraLimits?: readonly string[];
}

export interface ParsedPythonTestOutput {
  readonly tests: readonly ParsedPythonTestCase[];
  readonly observations: readonly ObservationRecord[];
  readonly verdicts: readonly VerificationRecord[];
  readonly limits: readonly string[];
}

/** `pyproject.toml` 원문을 정적 파싱해 `[project]`/`[project.scripts]`/`[build-system]`을 추출한다. */
export function parsePyprojectToml(text: string): PythonManifestInfo {
  const doc = parseSimpleToml(text);
  const project = doc.sections['project'] ?? {};
  const projectName = typeof project.name === 'string' ? project.name : undefined;

  const scripts: Record<string, string> = {};
  for (const sectionName of ['project.scripts', 'tool.poetry.scripts']) {
    const sec = doc.sections[sectionName];
    if (!sec) continue;
    for (const [k, v] of Object.entries(sec)) {
      if (typeof v === 'string' && v.trim().length > 0) {
        scripts[k] = v.trim();
      }
    }
  }

  const buildSystem = doc.sections['build-system'] ?? {};
  const buildBackend =
    typeof buildSystem['build-backend'] === 'string' ? buildSystem['build-backend'] : undefined;
  const requires = Array.isArray(buildSystem.requires) ? buildSystem.requires : [];
  const usesSetuptoolsBackend =
    (buildBackend !== undefined && buildBackend.includes('setuptools')) ||
    requires.some(r => /\bsetuptools\b/i.test(r));

  return {
    ...(projectName !== undefined ? { projectName } : {}),
    scripts,
    ...(buildBackend !== undefined ? { buildBackend } : {}),
    usesSetuptoolsBackend,
  };
}

export function isPythonTestFile(posixPath: string): boolean {
  const base = path.posix.basename(posixPath);
  return (
    posixPath.endsWith('.py') &&
    (base.startsWith('test_') || base.endsWith('_test.py'))
  );
}

/**
 * Python `pytest`/`unittest`/`coverage.py` 격리 명령 명세를 구성한다 (`UL-TOOL-003`, `UL-COL-007`).
 * - 항상 `PYTHONDONTWRITEBYTECODE=1`을 주입해 `__pycache__/*.pyc` 오염을 차단한다.
 * - `pytest`는 `-o cache_dir=<.unfold-lens/...>`로 `.pytest_cache`를 격리한다.
 * - `coverage.py`는 `COVERAGE_FILE`과 LCOV 출력 경로를 실행 디렉터리 아래로 격리한다.
 */
export function buildPythonCommandSpecs(
  options: BuildPythonCommandSpecsOptions,
): PythonCommandSpecSet {
  const runStamp = options.runStamp ?? 'latest';
  const pythonExec = options.pythonExecutable ?? 'python3';
  const relRunDir = `.unfold-lens/runs/${options.commit}/${options.scenarioId}/${runStamp}`;
  const relCacheDir = `.unfold-lens/env/${options.commit}/${options.platform}/pytest-cache`;

  const pytestCacheDir =
    options.pytestCacheDirOverride ??
    (options.targetRoot ? path.join(path.resolve(options.targetRoot), relCacheDir) : relCacheDir);
  const coverageFile =
    options.coverageFileOverride ??
    (options.targetRoot
      ? path.join(path.resolve(options.targetRoot), relRunDir, 'coverage', '.coverage')
      : `${relRunDir}/coverage/.coverage`);
  const lcovOutputPath =
    options.lcovOutputPathOverride ??
    (options.targetRoot
      ? path.join(path.resolve(options.targetRoot), relRunDir, 'coverage', 'lcov.info')
      : `${relRunDir}/coverage/lcov.info`);

  const targets = options.testTargets ?? [];
  const baseEnv: Record<string, string> = {
    PYTHONDONTWRITEBYTECODE: '1',
  };

  const pytestCommand = [pythonExec, '-m', 'pytest', '-v', '-o', `cache_dir=${pytestCacheDir}`];
  if (options.junitXmlPath) {
    pytestCommand.push(`--junitxml=${options.junitXmlPath}`);
  }
  pytestCommand.push(...targets);

  const unittestCommand = [pythonExec, '-m', 'unittest', '-v', ...targets];

  const coverageRunCommand = [
    pythonExec,
    '-m',
    'coverage',
    'run',
    `--context=${options.scenarioId}`,
    '-m',
    'pytest',
    '-v',
    '-o',
    `cache_dir=${pytestCacheDir}`,
    ...targets,
  ];

  const coverageLcovCommand = [
    pythonExec,
    '-m',
    'coverage',
    'lcov',
    '-o',
    lcovOutputPath,
  ];

  return {
    pytest: {
      command: pytestCommand,
      env: { ...baseEnv },
      cacheDir: pytestCacheDir,
    },
    unittest: {
      command: unittestCommand,
      env: { ...baseEnv },
    },
    coverageRunPytest: {
      command: coverageRunCommand,
      env: {
        ...baseEnv,
        COVERAGE_FILE: coverageFile,
      },
      cacheDir: pytestCacheDir,
      coverageFile,
      lcovOutputPath,
    },
    coverageLcovExport: {
      command: coverageLcovCommand,
      env: {
        ...baseEnv,
        COVERAGE_FILE: coverageFile,
      },
      coverageFile,
      lcovOutputPath,
    },
  };
}

/**
 * Python `pytest -v` 및 `unittest -v` 출력을 파싱해
 * `observation` + `verdict(criterion: { kind: 'test' })` 레코드로 정규화한다.
 */
export function parsePythonTestOutput(
  outputText: string,
  options: ParsePythonTestOutputOptions,
): ParsedPythonTestOutput {
  const normalizedFile = normalizePosixRelativePath(options.file, 'pythonTest.file');
  const lines = splitLines(outputText);
  const tests: ParsedPythonTestCase[] = [];
  const seenNames = new Set<string>();

  // pytest -v verbose 줄: `tests/test_auth.py::test_login[valid user] PASSED [ 50%]`
  const pytestVerbosePattern =
    /^([^\s]+\.py::.+?)\s+(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)(?:\s+\(([^)]*)\))?(?:\s+\[\s*\d+%\])?$/;
  // pytest -rA short summary 줄: `PASSED tests/test_auth.py::test_login[valid user]`
  const pytestSummaryPattern =
    /^(PASSED|FAILED|ERROR|SKIPPED|XFAIL|XPASS)\s+([^\s]+\.py::.+?)(?:\s+-\s+(.*))?$/;
  // unittest -v 줄: `test_login (tests.test_auth.TestAuth.test_login) ... ok`
  const unittestPattern =
    /^([A-Za-z_]\w*\s+\([^)]+\))\s+\.\.\.\s+(ok|FAIL|ERROR|skipped(?:\s+['"](.*)['"])?|expected failure|unexpected success)$/i;

  const mapPytestStatus = (status: string): VerdictOutcome => {
    switch (status) {
      case 'PASSED':
        return 'pass';
      case 'FAILED':
      case 'ERROR':
      case 'XPASS':
        return 'fail';
      case 'SKIPPED':
      case 'XFAIL':
        return 'not-run';
      default:
        return 'fail';
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length === 0) continue;

    const pm = pytestVerbosePattern.exec(trimmed);
    if (pm) {
      const name = pm[1].trim();
      const status = pm[2];
      const reason = pm[3]?.trim() || undefined;
      if (!seenNames.has(name)) {
        seenNames.add(name);
        tests.push({
          name,
          outcome: mapPytestStatus(status),
          runner: 'pytest',
          ...(reason !== undefined ? { reason } : {}),
          lineNumber: i + 1,
        });
      }
      continue;
    }

    const ps = pytestSummaryPattern.exec(trimmed);
    if (ps) {
      const status = ps[1];
      const name = ps[2].trim();
      const reason = ps[3]?.trim() || undefined;
      if (!seenNames.has(name)) {
        seenNames.add(name);
        tests.push({
          name,
          outcome: mapPytestStatus(status),
          runner: 'pytest',
          ...(reason !== undefined ? { reason } : {}),
          lineNumber: i + 1,
        });
      }
      continue;
    }

    const um = unittestPattern.exec(trimmed);
    if (um) {
      const name = um[1].trim();
      const rawStatus = um[2].toLowerCase();
      const reason = um[3]?.trim() || undefined;
      let outcome: VerdictOutcome;
      if (rawStatus === 'ok' || rawStatus === 'expected failure') {
        outcome = 'pass';
      } else if (rawStatus.startsWith('skipped')) {
        outcome = 'not-run';
      } else {
        outcome = 'fail';
      }
      if (!seenNames.has(name)) {
        seenNames.add(name);
        tests.push({
          name,
          outcome,
          runner: 'unittest',
          ...(reason !== undefined ? { reason } : {}),
          lineNumber: i + 1,
        });
      }
    }
  }

  const baseLimits = dedupeLimits([PYTHON_TEST_VERDICT_LIMIT, ...(options.extraLimits ?? [])]);
  const observations: ObservationRecord[] = [];
  const verdicts: VerificationRecord[] = [];

  for (const tc of tests) {
    const obsLimits: string[] = [
      `Python ${tc.runner} 출력 줄 #${tc.lineNumber} (${tc.name}: ${tc.outcome}).`,
      ...(tc.outcome === 'not-run'
        ? [
            tc.reason
              ? `테스트가 건너뛰어졌다(skipped): ${tc.reason}`
              : '테스트가 건너뛰어졌다(not-run).',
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
      ? `${options.conditionPrefix}, ${tc.runner} ${tc.name}`
      : `${tc.runner} ${tc.name}`;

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

/** Python 테스트 파일(`test_*.py`)에서 `def test_*` 함수 정의와 동작 후보를 추출한다. */
export function extractPythonTestBehaviorsFromSource(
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

  let currentClass: { name: string; indent: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;

    if (currentClass !== null && indent <= currentClass.indent) {
      currentClass = null;
    }

    const classMatch = /^class\s+(Test\w*)\b/.exec(trimmed);
    if (classMatch) {
      currentClass = { name: classMatch[1], indent };
      continue;
    }

    const fnMatch = /^(?:async\s+)?def\s+(test_\w+)\s*\(/.exec(trimmed);
    if (!fnMatch) continue;

    const fnName = fnMatch[1];
    const qualified = currentClass ? `${currentClass.name}::${fnName}` : fnName;
    const startLine = i + 1;
    const endLine = findIndentedBlockEndLine(lines, i);

    const codeRec = createCodeRecord({
      commit,
      path: safePath,
      lines: [startLine, endLine],
      symbol: qualified,
      roles: ['definition', 'test'],
    });
    codeRecords.push(codeRec);

    const stem = safePath.replace(/\.py$/, '');
    const id = allocateUniqueBehaviorId(
      `python/${stem}/${qualified}`,
      usedBehaviorIds,
      'python-test',
    );
    suggestedBehaviors.push({
      id,
      label: `Python 테스트 ${qualified} (${safePath})`,
      origin: {
        kind: 'test',
        recordId: codeRec.id,
        note: `${safePath}#L${startLine}-L${endLine}`,
      },
    });
  }

  return { codeRecords, suggestedBehaviors };
}

/** 대상 커밋에서 Python 프로젝트(`pyproject.toml`, `uv.lock`, `requirements*.txt`)를 감지한다. */
export async function detectPythonProject(context: AdapterContext): Promise<PythonProjectDetection> {
  const files = await listCommitFilesSafe(context);
  const fileSet = files ? new Set(files) : null;

  const pyprojectText =
    fileSet === null || fileSet.has('pyproject.toml')
      ? await tryReadCommitText(context, 'pyproject.toml')
      : null;
  const hasPyprojectToml = pyprojectText !== null;

  const hasUvLock =
    fileSet !== null
      ? fileSet.has('uv.lock')
      : (await tryReadCommitText(context, 'uv.lock')) !== null;

  const requirementsFiles =
    files !== null
      ? files.filter(f => /(?:^|\/)requirements(?:-[^/]+)?\.txt$/.test(f))
      : (await tryReadCommitText(context, 'requirements.txt')) !== null
        ? ['requirements.txt']
        : [];

  const pythonVersionText =
    fileSet === null || fileSet.has('.python-version')
      ? await tryReadCommitText(context, '.python-version')
      : null;
  const pythonVersion = pythonVersionText?.trim().split(/\r?\n/)[0]?.trim() || undefined;

  const pyFiles = files ? files.filter(f => f.endsWith('.py')) : [];
  const testFiles = pyFiles.filter(isPythonTestFile);

  if (!hasPyprojectToml && !hasUvLock && requirementsFiles.length === 0 && pyFiles.length === 0) {
    return {
      detected: false,
      hasPyprojectToml: false,
      hasUvLock: false,
      requirementsFiles: [],
      testFiles: [],
      entryPoints: [],
      notes: [],
    };
  }

  const manifest = pyprojectText !== null ? parsePyprojectToml(pyprojectText) : undefined;
  const entryPoints: string[] = [];
  if (hasPyprojectToml) entryPoints.push('pyproject.toml');
  if (hasUvLock) entryPoints.push('uv.lock');
  entryPoints.push(...requirementsFiles);
  if (pythonVersion !== undefined) entryPoints.push('.python-version');

  const notes: string[] = [];
  if (pythonVersion) notes.push(`.python-version: ${pythonVersion}`);
  if (manifest?.usesSetuptoolsBackend) {
    notes.push(PYTHON_SETUPTOOLS_WARNING);
  }

  return {
    detected: true,
    hasPyprojectToml,
    hasUvLock,
    requirementsFiles,
    ...(pythonVersion !== undefined ? { pythonVersion } : {}),
    ...(manifest !== undefined ? { manifest } : {}),
    testFiles,
    entryPoints: Array.from(new Set(entryPoints)),
    notes,
  };
}

/** Python 1차 `StaticAdapter`를 생성한다 (`UL-COL-001`, `UL-COL-006`). */
export function createPythonStaticAdapter(): StaticAdapter {
  return {
    kind: 'static',
    name: 'python-static',
    languages: ['python'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectPythonProject(context);
      return {
        detected: info.detected,
        language: 'python',
        entryPoints: info.entryPoints,
        confidence:
          info.hasPyprojectToml || info.hasUvLock || info.requirementsFiles.length > 0
            ? 'high'
            : info.detected
              ? 'medium'
              : 'low',
        notes: info.notes,
      };
    },

    async collect(req: StaticCollectionRequest): Promise<StaticCollectionResult> {
      const { context } = req;
      const detection = await detectPythonProject(context);
      if (!detection.detected) {
        return {
          stage: req.preferredStage ?? 'source-read',
          records: [],
          suggestedBehaviors: [],
          implementationSearches: [],
          limits: [
            '대상 커밋에서 Python 프로젝트(pyproject.toml/uv.lock/requirements*.txt/.py)를 감지하지 못했다.',
          ],
        };
      }

      const tracker = new ImplementationSearchTracker();
      const plannedScopes = Array.from(
        new Set([
          ...(detection.hasPyprojectToml ? ['pyproject.toml'] : []),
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

        if (detection.hasPyprojectToml && detection.manifest) {
          const pyRec = createCodeRecord({
            commit: context.commit,
            path: 'pyproject.toml',
            symbol: detection.manifest.projectName ?? 'pyproject',
            roles: ['definition'],
          });
          codeRecords.push(pyRec);

          for (const [scriptName, target] of Object.entries(detection.manifest.scripts)) {
            const id = allocateUniqueBehaviorId(
              `python/script/${scriptName}`,
              usedIds,
              'python-script',
            );
            suggested.push({
              id,
              label: `Python CLI 진입점 '${scriptName}' (${target})`,
              origin: {
                kind: 'code',
                recordId: pyRec.id,
                note: `pyproject.toml [project.scripts] ${scriptName} = ${target}`,
              },
            });
          }

          for (const behaviorId of req.behaviorIds ?? []) {
            tracker.markInspected(behaviorId, ['pyproject.toml']);
          }
        }

        for (const testPath of detection.testFiles) {
          const text = await tryReadCommitText(context, testPath);
          if (text === null) continue;
          const extracted = extractPythonTestBehaviorsFromSource(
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
          limits: detection.manifest?.usesSetuptoolsBackend ? [PYTHON_SETUPTOOLS_WARNING] : [],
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
            reason: 'scip-python 색인 산출물이 현재 컨텍스트에 제공되지 않았다',
          }),
          lsp: () => ({
            available: false,
            reason: 'Python LSP 채널이 현재 컨텍스트에 열려 있지 않다',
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

/** Python 1차 `DynamicAdapter`를 생성한다 (`PYTHONDONTWRITEBYTECODE=1` + `pytest`/`unittest` + `coverage.py` LCOV). */
export function createPythonDynamicAdapter(): DynamicAdapter {
  return {
    kind: 'dynamic',
    name: 'python-dynamic',
    languages: ['python'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectPythonProject(context);
      return {
        detected: info.detected,
        language: 'python',
        entryPoints: info.entryPoints,
        confidence:
          info.hasPyprojectToml || info.hasUvLock || info.requirementsFiles.length > 0
            ? 'high'
            : info.detected
              ? 'medium'
              : 'low',
        notes: info.notes,
      };
    },

    async collect(req: DynamicCollectionRequest): Promise<DynamicCollectionResult> {
      const { context, scenario } = req;
      if (!context.runner) {
        throw new ToolUnavailableError('Python dynamic collection requires context.runner', {
          tool: 'runner',
        });
      }
      const runner = context.runner;
      const runOut = resolveRunOutputPaths(context.targetRoot, context.commit, scenario.id);
      const lcovHostPath = path.join(runOut.hostDir, 'coverage', 'lcov.info');
      const specs = buildPythonCommandSpecs({
        commit: context.commit,
        platform: context.platform,
        scenarioId: scenario.id,
        runStamp: runOut.runStamp,
        targetRoot: context.targetRoot,
        lcovOutputPathOverride: lcovHostPath,
      });

      const effectiveCommand = scenario.command.length > 0 ? scenario.command : specs.pytest.command;

      const executePythonRun = async (withCoverageEnv: boolean) => {
        const effectiveEnv: Record<string, string> = {
          PYTHONDONTWRITEBYTECODE: '1',
          ...(withCoverageEnv && specs.coverageRunPytest.coverageFile
            ? { COVERAGE_FILE: specs.coverageRunPytest.coverageFile }
            : {}),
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
          tool: effectiveCommand[0] ?? 'python3',
          version: execResult.environment.toolchains?.python3 ?? execResult.environment.toolchains?.python ?? 'unknown',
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

        // unittest -v는 stderr로, pytest -v는 stdout으로 출력하므로 둘 다 확인한다.
        const stdoutText = (await readTextFileSafe(execResult.stdoutPath)) ?? '';
        const stderrText = (await readTextFileSafe(execResult.stderrPath)) ?? '';
        const stdoutRel = artifactRelativeToRunDir(
          runOut.hostDir,
          execResult.stdoutPath,
          'process/stdout',
        );
        const stderrRel = artifactRelativeToRunDir(
          runOut.hostDir,
          execResult.stderrPath,
          'process/stderr',
        );

        const testCodeRecords = await listCommitTestCodeRecords(context);
        const initialStdout = parsePythonTestOutput(stdoutText, {
          commit: context.commit,
          runId: runRec.id,
          file: stdoutRel,
          platform: context.platform,
          conditionPrefix: `scenario=${scenario.id}`,
        });
        const initialStderr =
          initialStdout.tests.length === 0 && stderrText.length > 0
            ? parsePythonTestOutput(stderrText, {
                commit: context.commit,
                runId: runRec.id,
                file: stderrRel,
                platform: context.platform,
                conditionPrefix: `scenario=${scenario.id}`,
              })
            : null;
        const usedStderr = Boolean(initialStderr && initialStderr.tests.length > 0);
        const initialChosen = usedStderr ? initialStderr! : initialStdout;
        const matchedDefinitionIds = matchTestDefinitionIds(
          initialChosen.tests.map(tc => tc.name),
          testCodeRecords,
        );
        const chosen =
          Object.keys(matchedDefinitionIds).length > 0
            ? parsePythonTestOutput(usedStderr ? stderrText : stdoutText, {
                commit: context.commit,
                runId: runRec.id,
                file: usedStderr ? stderrRel : stdoutRel,
                platform: context.platform,
                conditionPrefix: `scenario=${scenario.id}`,
                definitionIds: matchedDefinitionIds,
              })
            : initialChosen;

        const records: (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[] = [
          runRec,
          ...chosen.observations,
          ...chosen.verdicts,
        ];
        const limits: string[] = [...chosen.limits];

        let hasLcov = false;
        if (withCoverageEnv) {
          const lcovText = await readTextFileSafe(lcovHostPath);
          if (lcovText !== null) {
            const parsedLcov = parseLcov(lcovText, {
              commit: context.commit,
              runId: runRec.id,
              file: 'coverage/lcov.info',
              targetRoot: context.targetRoot,
              scenario: scenario.id,
            });
            if (parsedLcov.observations.length > 0) {
              hasLcov = true;
              records.push(...parsedLcov.observations);
            }
            limits.push(...parsedLcov.limits);
          }
        }

        if (chosen.observations.length === 0 && !hasLcov) {
          const fallbackText = stdoutText.length > 0 ? stdoutText : stderrText;
          const fallbackRel = stdoutText.length > 0 ? stdoutRel : stderrRel;
          if (fallbackText.length > 0) {
            const lineCount = Math.max(1, splitLines(fallbackText).length);
            records.push(
              createObservationRecord({
                commit: context.commit,
                from: runRec.id,
                file: fallbackRel,
                lines: [1, lineCount],
                limits: ['프로세스 경계 테스트 출력 전체를 관찰 레코드로 기록했다.'],
              }),
            );
          }
        }

        return { runRec, records, limits, hasLcov };
      };

      let cachedBoundaryResult: Awaited<ReturnType<typeof executePythonRun>> | null = null;

      const fallbackResult = await runDynamicFallbackLadder<{
        readonly records: readonly (BuildRecord | RunRecord | ObservationRecord | VerificationRecord)[];
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          appmap: () => ({
            available: false,
            reason: 'Python AppMap 에이전트가 구성되지 않았다',
          }),
          dap: () => ({
            available: false,
            reason: 'debugpy DAP 대화형 세션이 구성되지 않았다',
          }),
          'runtime-trace': async () => {
            if (
              !effectiveCommand.includes('coverage') &&
              !effectiveCommand.includes('viztracer')
            ) {
              return {
                available: false,
                reason: '시나리오 명령에 coverage.py 또는 viztracer 계측이 지정되지 않았다',
              };
            }
            const res = await executePythonRun(true);
            if (!res.hasLcov) {
              cachedBoundaryResult = res;
              return {
                available: false,
                reason: 'coverage.py LCOV 산출물이 생성되지 않아 프로세스 경계 관찰로 강등한다',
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
            const res = cachedBoundaryResult ?? (await executePythonRun(false));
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
