import { updateBranch } from '@unfold-lens/app';
import process from 'node:process';
import { EXIT_CODES, getExitCode, type ExitCode } from '@unfold-lens/core';
import { startExplorerServer } from '@unfold-lens/explorer';
import { CLI_VERSION, formatErrorForStderr, formatHelp, formatJson } from './format.js';
import { parseCliArgs } from './parse.js';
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

export async function runCli(
  argv: readonly string[],
  ioOverrides?: Partial<CliIo>,
): Promise<ExitCode> {
  const io = createDefaultIo(ioOverrides);

  try {
    const parsed = parseCliArgs(argv);
    const { global } = parsed;
    if (parsed.command === 'help') {
      const text = formatHelp();
      io.stdout(global.json ? formatJson({ command: 'help', text }) : text);
    } else if (parsed.command === 'version') {
      io.stdout(global.json ? formatJson({ name: 'unfold-lens', version: CLI_VERSION }) : 'unfold-lens ' + CLI_VERSION + '\n');
    } else if (parsed.command === 'analysis') {
      const root = global.target ?? io.cwd();
      const payload = parsed.payload;
      if (payload.action === 'watch') {
        const controller = new AbortController();
        const stop = () => controller.abort();
        if (!payload.once && !io.signal) {
          process.once('SIGINT', stop);
          process.once('SIGTERM', stop);
        }
        const signal = io.signal ?? controller.signal;
        try {
          let base = payload.base;
          let last;
          do {
            last = await updateBranch(root, payload.branch, base);
            base = undefined;
            if (payload.once || signal.aborted) break;
            if (last.updates.length) io.stderr('진단 갱신 ' + last.updates.length + '건 · ' + last.result + '\n');
            await new Promise<void>(resolve => {
              const done = () => {
                clearTimeout(timer);
                signal.removeEventListener('abort', done);
                resolve();
              };
              const timer = setTimeout(done, 5000);
              signal.addEventListener('abort', done, { once: true });
            });
          } while (!signal.aborted);
          io.stdout(global.json ? formatJson(last) : last.branch + ' · ' + last.head + ' · ' + last.result + '\n' +
            last.updates.map(r => '  ' + r.commit + ' · ' + r.id + ' · 재검토 ' + r.reviews.length + '\n').join(''));
        } finally {
          process.off('SIGINT', stop);
          process.off('SIGTERM', stop);
        }
      } else if (payload.action !== 'serve') {
        io.stdout(await runAnalysisCommand(root, global, payload));
      } else {
        const handle = await startExplorerServer({ analysisRoot: root, host: payload.host, port: payload.port });
        try {
          const { url, host, port } = handle;
          io.stdout(global.json ? formatJson({ url, host, port }) : 'Unfold Lens 현황판 ' + url + '/results\n');
          await waitForShutdownSignal(io.signal);
        } finally {
          await handle.close();
        }
      }
    }
    return EXIT_CODES.OK;
  } catch (error) {
    io.stderr(formatErrorForStderr(error));
    return getExitCode(error);
  }
}
