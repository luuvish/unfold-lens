import process from 'node:process';
import {
  EXIT_CODES,
  getExitCode,
  type ExitCode,
} from '@unfold-lens/core';
import {
  prepareExplorerInput,
  runAnnotate,
  runCollect,
  runDiff,
  runDoctor,
  runExplain,
  runExport,
  runImport,
  runInit,
  runReview,
  type AnnotateOptions,
  type CollectOptions,
  type DiffOptions,
} from '@unfold-lens/app';
import {
  buildViewModel,
  renderStaticHtml,
  renderStaticMarkdown,
  scanReportSecrets,
  startExplorerServer,
  writeStaticReport,
} from '@unfold-lens/explorer';
import {
  CLI_VERSION,
  formatAnnotateResult,
  formatCollectResult,
  formatDiffResult,
  formatDoctorResult,
  formatErrorForStderr,
  formatExplainResult,
  formatExportResult,
  formatHelp,
  formatImportResult,
  formatInitResult,
  formatJson,
  formatReportWrittenResult,
  formatReviewResult,
} from './format.js';
import { parseCliArgs, type ParsedAnnotateCommand } from './parse.js';
import { runAnalysisCommand } from './analysis.js';

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: () => string;
  readonly isTTY: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** `serve` 종료 대기용 선택적 AbortSignal (테스트용). 미지정 시 `SIGINT`/`SIGTERM`을 대기한다. */
  readonly signal?: AbortSignal;
}

function createDefaultIo(overrides?: Partial<CliIo>): CliIo {
  return {
    stdout: overrides?.stdout ?? (text => {
      process.stdout.write(text);
    }),
    stderr: overrides?.stderr ?? (text => {
      process.stderr.write(text);
    }),
    cwd: overrides?.cwd ?? (() => process.cwd()),
    isTTY: overrides?.isTTY ?? Boolean(process.stdout.isTTY),
    env: overrides?.env ?? process.env,
    ...(overrides?.signal !== undefined ? { signal: overrides.signal } : {}),
  };
}

function toAnnotateOptions(
  targetRoot: string,
  commit: string | undefined,
  payload: ParsedAnnotateCommand,
): AnnotateOptions {
  switch (payload.subcommand) {
    case 'from-file':
      return {
        kind: 'from-file',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        filePath: payload.filePath,
        writeMode: payload.writeMode,
        idempotent: true,
      };
    case 'behavior':
      return {
        kind: 'behavior',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        writeMode: payload.writeMode,
        ...(payload.removeId !== undefined ? { removeId: payload.removeId } : {}),
        ...(payload.id !== undefined ? { id: payload.id } : {}),
        ...(payload.label !== undefined ? { label: payload.label } : {}),
        ...(payload.condition !== undefined ? { condition: payload.condition } : {}),
        ...(payload.originKind !== undefined ? { originKind: payload.originKind } : {}),
        ...(payload.originRecordId !== undefined ? { originRecordId: payload.originRecordId } : {}),
        ...(payload.originNote !== undefined ? { originNote: payload.originNote } : {}),
      };
    case 'link':
      return {
        kind: 'link',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        writeMode: payload.writeMode,
        ...(payload.removeId !== undefined ? { removeId: payload.removeId } : {}),
        ...(payload.id !== undefined ? { id: payload.id } : {}),
        ...(payload.behaviorId !== undefined ? { behaviorId: payload.behaviorId } : {}),
        ...(payload.linkKind !== undefined ? { linkKind: payload.linkKind } : {}),
        ...(payload.targetId !== undefined ? { targetId: payload.targetId } : {}),
        ...(payload.confidence !== undefined ? { confidence: payload.confidence } : {}),
        ...(payload.evidenceIds !== undefined ? { evidenceIds: payload.evidenceIds } : {}),
        ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      };
    case 'search':
      return {
        kind: 'search',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        writeMode: payload.writeMode,
        axis: payload.axis,
        ...(payload.removeId !== undefined ? { removeId: payload.removeId } : {}),
        ...(payload.behaviorId !== undefined ? { behaviorId: payload.behaviorId } : {}),
        ...(payload.planned !== undefined ? { planned: payload.planned } : {}),
        ...(payload.inspected !== undefined ? { inspected: payload.inspected } : {}),
        ...(payload.state !== undefined ? { state: payload.state } : {}),
      };
    case 'verdict':
      return {
        kind: 'verdict',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        ...(payload.removeId !== undefined ? { removeId: payload.removeId } : {}),
        criterion: payload.criterion ?? { kind: 'test', label: '' },
        condition: payload.condition ?? '',
        evidenceIds: payload.evidenceIds ?? [],
        ...(payload.definitionId !== undefined ? { definitionId: payload.definitionId } : {}),
        ...(payload.platform !== undefined ? { platform: payload.platform } : {}),
        outcome: payload.outcome ?? 'not-run',
        ...(payload.from !== undefined ? { from: payload.from } : {}),
        ...(payload.limits !== undefined ? { limits: payload.limits } : {}),
      };
    case 'doc':
      return {
        kind: 'doc',
        targetRoot,
        ...(commit !== undefined ? { commit } : {}),
        ...(payload.removeId !== undefined ? { removeId: payload.removeId } : {}),
        ...(payload.path !== undefined ? { path: payload.path } : {}),
        ...(payload.lines !== undefined ? { lines: payload.lines } : {}),
        ...(payload.section !== undefined ? { section: payload.section } : {}),
        ...(payload.specId !== undefined ? { specId: payload.specId } : {}),
        ...(payload.specRevision !== undefined ? { specRevision: payload.specRevision } : {}),
        ...(payload.url !== undefined ? { url: payload.url } : {}),
        ...(payload.limits !== undefined ? { limits: payload.limits } : {}),
      };
  }
}

async function waitForShutdownSignal(signal?: AbortSignal): Promise<void> {
  if (signal) {
    if (signal.aborted) return;
    await new Promise<void>(resolve => {
      const onAbort = (): void => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    return;
  }

  await new Promise<void>(resolve => {
    const onSignal = (): void => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      resolve();
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  });
}

/**
 * `unfold-lens` CLI 메인 진입점 (`UL-CLI-001`..`UL-CLI-009`).
 * 6단계 종료 코드(`0`..`5`)를 반환하며, `--json` 모드에서는 `stdout`에 단일 유효 JSON만,
 * 로그·경고·오류는 모두 `stderr`로 엄격 분리한다 (`UL-CLI-006`).
 */
export async function runCli(
  argv: readonly string[],
  ioOverrides?: Partial<CliIo>,
): Promise<ExitCode> {
  const io = createDefaultIo(ioOverrides);

  try {
    const parsed = parseCliArgs(argv);
    const { global } = parsed;
    const targetRoot = global.target ?? io.cwd();
    const isJson = global.json;
    const isQuiet = global.quiet;
    // 비대화형 모드는 TTY가 아니거나 --non-interactive 지정 시 자동 활성 (`UL-CLI-005`)
    void (global.nonInteractive || !io.isTTY);

    const writeStderrWarning = (message: string): void => {
      io.stderr(`[WARN] ${message}\n`);
    };
    const writeStderrInfo = (message: string): void => {
      if (!isQuiet) {
        io.stderr(`${message}\n`);
      }
    };

    switch (parsed.command) {
      case 'analysis':
        io.stdout(await runAnalysisCommand(targetRoot, parsed.global, parsed.payload));
        return EXIT_CODES.OK;
      case 'help': {
        const text = formatHelp(parsed.topic);
        if (isJson) {
          io.stdout(formatJson({ command: 'help', topic: parsed.topic ?? null, text }));
        } else {
          io.stdout(text);
        }
        return EXIT_CODES.OK;
      }

      case 'version': {
        if (isJson) {
          io.stdout(formatJson({ name: 'unfold-lens', version: CLI_VERSION }));
        } else {
          io.stdout(`unfold-lens ${CLI_VERSION}\n`);
        }
        return EXIT_CODES.OK;
      }

      case 'init': {
        const result = await runInit({
          targetRoot,
          forceConfig: parsed.forceConfig,
        });
        io.stdout(isJson ? formatJson(result) : formatInitResult(result));
        return EXIT_CODES.OK;
      }

      case 'doctor': {
        const result = await runDoctor({
          targetRoot,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          ...(global.profile !== undefined ? { profile: global.profile } : {}),
        });
        io.stdout(isJson ? formatJson(result) : formatDoctorResult(result));
        return EXIT_CODES.OK;
      }

      case 'collect': {
        const collectOpts: CollectOptions = {
          targetRoot,
          level: parsed.level,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          ...(global.profile !== undefined ? { profile: global.profile } : {}),
          ...(parsed.scenario !== undefined ? { scenario: parsed.scenario } : {}),
          ...(parsed.commandArgs !== undefined ? { command: parsed.commandArgs } : {}),
          ...(parsed.saveScenario === true ? { saveScenario: true } : {}),
          ...(parsed.paths !== undefined ? { paths: parsed.paths } : {}),
          ...(parsed.adapter !== undefined ? { adapter: parsed.adapter } : {}),
          ...(parsed.timeoutMs !== undefined ? { timeoutMs: parsed.timeoutMs } : {}),
          ...(parsed.behaviorIds !== undefined ? { behaviorIds: parsed.behaviorIds } : {}),
        };
        const result = await runCollect(collectOpts);
        for (const warning of result.warnings) {
          writeStderrWarning(warning);
        }
        io.stdout(isJson ? formatJson(result) : formatCollectResult(result));
        return EXIT_CODES.OK;
      }

      case 'export': {
        const result = await runExport({
          targetRoot,
          outDir: parsed.outDir,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          ...(parsed.platform !== undefined ? { platform: parsed.platform } : {}),
          ...(parsed.scenario !== undefined ? { scenario: parsed.scenario } : {}),
        });
        for (const warning of result.warnings) {
          writeStderrWarning(warning.message);
        }
        io.stdout(isJson ? formatJson(result) : formatExportResult(result));
        return EXIT_CODES.OK;
      }

      case 'import': {
        const result = await runImport({
          targetRoot,
          bundleDir: parsed.bundleDir,
          dryRun: parsed.dryRun,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
        });
        for (const warning of result.warnings) {
          writeStderrWarning(warning.message);
        }
        io.stdout(isJson ? formatJson(result) : formatImportResult(result));
        return EXIT_CODES.OK;
      }

      case 'annotate': {
        const annotateOpts = toAnnotateOptions(targetRoot, global.commit, parsed.payload);
        const result = await runAnnotate(annotateOpts);
        io.stdout(isJson ? formatJson(result) : formatAnnotateResult(result));
        return EXIT_CODES.OK;
      }

      case 'review': {
        const result = await runReview({
          targetRoot,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          ...(parsed.behaviorId !== undefined ? { behaviorId: parsed.behaviorId } : {}),
          ...(parsed.specId !== undefined ? { specId: parsed.specId } : {}),
          ...(parsed.status !== undefined ? { status: parsed.status } : {}),
          strict: parsed.strict,
          compact: parsed.compact,
        });
        if (isJson) {
          io.stdout(formatJson(result.review));
        } else {
          io.stdout(formatReviewResult(result));
        }
        if (result.strict && result.strictFailed) {
          writeStderrInfo(
            `review --strict gate failed (issues=${result.review.issues.length})`,
          );
          return EXIT_CODES.GATE_FAILED;
        }
        return EXIT_CODES.OK;
      }

      case 'explain': {
        const result = await runExplain({
          targetRoot,
          mode: parsed.mode,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          ...(parsed.title !== undefined ? { title: parsed.title } : {}),
          ...(parsed.behaviorIds !== undefined ? { behaviorIds: parsed.behaviorIds } : {}),
        });
        for (const warning of result.warnings) {
          writeStderrWarning(`${warning.path} (${warning.code}): ${warning.message}`);
        }
        io.stdout(isJson ? formatJson(result) : formatExplainResult(result));
        if (result.mode === 'validate' && !result.ok) {
          writeStderrInfo(
            `explain --validate gate failed (violations=${result.violations.length})`,
          );
          return EXIT_CODES.GATE_FAILED;
        }
        return EXIT_CODES.OK;
      }

      case 'diff': {
        const diffOpts: DiffOptions =
          parsed.mode === 'commit'
            ? {
                mode: 'commit',
                targetRoot,
                base: parsed.base!,
                head: parsed.head!,
              }
            : {
                mode: 'platform',
                targetRoot,
                ...(global.commit !== undefined ? { commit: global.commit } : {}),
                ...(parsed.platforms !== undefined ? { platforms: parsed.platforms } : {}),
              };
        const result = await runDiff(diffOpts);
        io.stdout(isJson ? formatJson(result) : formatDiffResult(result));
        return EXIT_CODES.OK;
      }

      case 'report': {
        const prepared = await prepareExplorerInput({
          targetRoot,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          loadSnippets: true,
        });
        const viewModel = buildViewModel(prepared.viewModelInput);
        const renderOptions = parsed.allEvidence ? { includeUnreferencedEvidence: true } : {};
        const content =
          parsed.format === 'html'
            ? renderStaticHtml(viewModel, prepared.snippets, renderOptions)
            : renderStaticMarkdown(viewModel, prepared.snippets, renderOptions);

        if (parsed.outDir !== undefined) {
          const written = await writeStaticReport(parsed.outDir, parsed.format, content);
          for (const warning of written.warnings) {
            writeStderrWarning(warning.message);
          }
          const summary = {
            commit: prepared.commit,
            format: written.format,
            outDir: written.outDir,
            reportPath: written.reportPath,
            byteLength: written.byteLength,
            warningsCount: written.warnings.length,
            warnings: written.warnings,
          };
          io.stdout(
            isJson
              ? formatJson(summary)
              : formatReportWrittenResult(prepared.commit, written),
          );
        } else {
          const warnings = scanReportSecrets(content);
          for (const warning of warnings) {
            writeStderrWarning(warning.message);
          }
          if (isJson) {
            io.stdout(
              formatJson({
                commit: prepared.commit,
                format: parsed.format,
                content,
                warningsCount: warnings.length,
                warnings,
              }),
            );
          } else {
            io.stdout(content);
          }
        }
        return EXIT_CODES.OK;
      }

      case 'serve': {
        const prepared = await prepareExplorerInput({
          targetRoot,
          ...(global.commit !== undefined ? { commit: global.commit } : {}),
          loadSnippets: false,
        });
        const handle = await startExplorerServer({
          analysisRoot: targetRoot,
          store: prepared.store,
          host: parsed.host,
          port: parsed.port,
          diffProvider: prepared.diffProvider,
        });

        try {
          const info = {
            url: handle.url,
            host: handle.host,
            port: handle.port,
            commit: prepared.commit,
          };
          if (isJson) {
            io.stdout(formatJson(info));
          } else {
            io.stdout(`Unfold Lens 현황판 ${handle.url}/results (커밋 ${prepared.commit.slice(0, 12)})\n`);
          }
          writeStderrInfo(`Listening on ${handle.url} (GET /api/v1 read-only; press Ctrl+C to stop)`);
          await waitForShutdownSignal(io.signal);
        } finally {
          await handle.close();
        }
        return EXIT_CODES.OK;
      }
    }
  } catch (error) {
    const exitCode = getExitCode(error);
    io.stderr(formatErrorForStderr(error));
    return exitCode;
  }
}
