import { parseArgs } from 'node:util';
import { UnfoldLensError } from '@unfold-lens/core';
import type { AnalysisRunFormat } from '@unfold-lens/app';

export const CLI_COMMANDS = ['analysis'] as const;
export type CliCommandName = (typeof CLI_COMMANDS)[number];
export class CliUsageError extends UnfoldLensError {
  constructor(message: string) { super(message, { code: 'CLI_USAGE_ERROR' }); }
}

export interface GlobalCliOptions {
  target?: string;
  commit?: string;
  json: boolean;
  nonInteractive: boolean;
}

export type AnalysisAction =
  | { action: 'scan'; base?: string }
  | { action: 'list' }
  | { action: 'show'; result: string; item?: string; find?: string; format?: 'html' | 'markdown' }
  | { action: 'apply'; result: string; input: string }
  | { action: 'diff'; base: string; result: string }
  | { action: 'serve'; host: string; port: number }
  | { action: 'run'; result: string; format: AnalysisRunFormat; args: string[]; timeoutMs?: number };

export type ParsedCliCommand =
  | { command: 'version' | 'help'; global: GlobalCliOptions }
  | { command: 'analysis'; global: GlobalCliOptions; payload: AnalysisAction };

const options = {
  target: { type: 'string' }, commit: { type: 'string' },
  json: { type: 'boolean' }, 'non-interactive': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
  result: { type: 'string' }, item: { type: 'string' }, input: { type: 'string' },
  base: { type: 'string' }, format: { type: 'string' }, find: { type: 'string' },
  host: { type: 'string' }, port: { type: 'string' }, timeout: { type: 'string' },
} as const;

export function parseCliArgs(argv: readonly string[]): ParsedCliCommand {
  const separator = argv.indexOf('--');
  const args = separator === -1 ? [...argv] : argv.slice(0, separator);
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true, tokens: true });
  } catch (error) {
    throw new CliUsageError((error as Error).message);
  }
  const { values, positionals } = parsed;
  const seen = new Set<string>();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue;
    if (seen.has(token.name)) throw new CliUsageError('--' + token.name + ' 옵션은 한 번만 지정하세요.');
    seen.add(token.name);
  }
  const [command, action] = positionals;
  const global = {
    target: values.target, commit: values.commit, json: !!values.json,
    nonInteractive: !!values['non-interactive'],
  };
  if (command && command !== 'analysis' && !(command === 'help' && (!action || action === 'analysis'))) {
    throw new CliUsageError('지원하는 명령은 analysis입니다. --help로 사용법을 확인하세요.');
  }
  if (values.version) return { command: 'version', global };
  if (values.help || command === 'help' || (command === 'analysis' && !action)) return { command: 'help', global };
  if (positionals.length !== 2 || (action !== 'run' && separator !== -1)) {
    throw new CliUsageError('analysis 하위 명령 한 개가 필요합니다.');
  }
  function accept(...keys: string[]) {
    const common = ['target', 'json', 'non-interactive'];
    const bad = Object.keys(values).find(k => !common.includes(k) && !keys.includes(k));
    if (bad) throw new CliUsageError('analysis ' + action + '에서 --' + bad + ' 옵션을 지원하지 않습니다.');
    if (Object.values(values).some(v => typeof v === 'string' && !v.trim())) {
      throw new CliUsageError('빈 옵션 값은 사용할 수 없습니다.');
    }
  }
  function requireOption(key: 'result' | 'input' | 'base') {
    const value = values[key];
    if (!value) throw new CliUsageError('--' + key + ' 값이 필요합니다.');
    return value;
  }
  function integer(raw: string, min: number, max: number) {
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
      throw new CliUsageError(`${min}~${max} 범위의 정수가 필요합니다.`);
    }
    return Number(raw);
  }
  let payload: AnalysisAction;
  switch (action) {
    case 'scan':
      accept('commit', 'base');
      payload = { action, base: values.base };
      break;
    case 'list':
      accept();
      payload = { action };
      break;
    case 'apply':
      accept('result', 'input');
      payload = { action, result: requireOption('result'), input: requireOption('input') };
      break;
    case 'diff':
      accept('base', 'result');
      payload = { action, base: requireOption('base'), result: requireOption('result') };
      break;
    case 'show': {
      accept('result', 'item', 'find', 'format');
      const { item, find, format } = values;
      if (item && find) throw new CliUsageError('--item과 --find는 함께 지정할 수 없습니다.');
      if (format !== undefined && format !== 'html' && format !== 'markdown') throw new CliUsageError('--format은 html 또는 markdown입니다.');
      payload = { action, result: requireOption('result'), item, find, format };
      break;
    }
    case 'run': {
      accept('result', 'format', 'timeout');
      const { format, timeout } = values;
      if (format !== 'tap' && format !== 'rust' && format !== 'python' && format !== 'lean') {
        throw new CliUsageError('시험 출력 형식을 --format tap|rust|python|lean으로 지정하세요.');
      }
      if (separator < 0 || !argv[separator + 1]?.trim()) throw new CliUsageError('-- 뒤에 실행할 명령이 필요합니다.');
      payload = { action, result: requireOption('result'), format, args: argv.slice(separator + 1),
        timeoutMs: timeout ? integer(timeout, 1, 2147483647) : undefined };
      break;
    }
    case 'serve': {
      accept('host', 'port');
      const host = values.host ?? '127.0.0.1';
      if (!['127.0.0.1', '::1', 'localhost'].includes(host)) throw new CliUsageError('루프백 주소만 사용할 수 있습니다.');
      payload = { action, host, port: integer(values.port ?? '0', 0, 65535) };
      break;
    }
    default: throw new CliUsageError('analysis --help에서 지원하는 하위 명령을 확인하세요.');
  }
  return { command: 'analysis', global, payload };
}
