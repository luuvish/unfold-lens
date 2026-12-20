import { parseArgs, type ParseArgsConfig } from 'node:util';
import {
  BEHAVIOR_ORIGIN_KINDS,
  EXIT_CODES,
  LINK_CONFIDENCES,
  LINK_KINDS,
  SEARCH_STATES,
  UnfoldLensError,
  VERDICT_OUTCOMES,
  isValidRecordId,
  type BehaviorOriginKind,
  type LinkConfidence,
  type LinkKind,
  type SearchState,
  type VerdictCriterion,
  type VerdictOutcome,
} from '@unfold-lens/core';
import type { CollectLevel } from '@unfold-lens/app';
import type { ReportFormat } from '@unfold-lens/explorer';

export const CLI_COMMANDS = [
  'init',
  'doctor',
  'collect',
  'export',
  'import',
  'annotate',
  'review',
  'explain',
  'diff',
  'report',
  'serve',
  'analysis',
] as const;

export type CliCommandName = (typeof CLI_COMMANDS)[number];

export class CliUsageError extends UnfoldLensError {
  readonly command?: CliCommandName;

  constructor(message: string, command?: CliCommandName) {
    super(message, {
      code: 'CLI_USAGE_ERROR',
      exitCode: EXIT_CODES.GENERAL_ERROR,
      ...(command !== undefined ? { details: { command } } : {}),
    });
    if (command !== undefined) {
      this.command = command;
    }
  }
}

export interface GlobalCliOptions {
  readonly target?: string;
  readonly commit?: string;
  readonly profile?: string;
  readonly json: boolean;
  readonly quiet: boolean;
  readonly nonInteractive: boolean;
  readonly help: boolean;
  readonly version: boolean;
}

export type ParsedAnnotateCommand =
  | {
      readonly subcommand: 'from-file';
      readonly filePath: string;
      readonly writeMode: 'add' | 'upsert' | 'replace';
    }
  | {
      readonly subcommand: 'behavior';
      readonly writeMode: 'add' | 'upsert' | 'replace';
      readonly removeId?: string;
      readonly id?: string;
      readonly label?: string;
      readonly condition?: string;
      readonly originKind?: BehaviorOriginKind;
      readonly originRecordId?: string;
      readonly originNote?: string;
    }
  | {
      readonly subcommand: 'link';
      readonly writeMode: 'add' | 'upsert' | 'replace';
      readonly removeId?: string;
      readonly id?: string;
      readonly behaviorId?: string;
      readonly linkKind?: LinkKind;
      readonly targetId?: string;
      readonly confidence?: LinkConfidence;
      readonly evidenceIds?: readonly string[];
      readonly reason?: string;
    }
  | {
      readonly subcommand: 'search';
      readonly writeMode: 'add' | 'upsert' | 'replace';
      readonly removeId?: string;
      readonly axis: 'specification' | 'implementation';
      readonly behaviorId?: string;
      readonly planned?: readonly string[];
      readonly inspected?: readonly string[];
      readonly state?: SearchState;
    }
  | {
      readonly subcommand: 'verdict';
      readonly removeId?: string;
      readonly criterion?: VerdictCriterion;
      readonly condition?: string;
      readonly evidenceIds?: readonly string[];
      readonly definitionId?: string;
      readonly platform?: string;
      readonly outcome?: VerdictOutcome;
      readonly from?: string;
      readonly limits?: readonly string[];
    }
  | {
      readonly subcommand: 'doc';
      readonly removeId?: string;
      readonly path?: string;
      readonly lines?: readonly [number, number];
      readonly section?: string;
      readonly specId?: string;
      readonly specRevision?: number;
      readonly url?: string;
      readonly limits?: readonly string[];
    };

export type AnalysisAction =
  | { action: 'scan'; base?: string }
  | { action: 'list' }
  | { action: 'migrate'; input: string }
  | { action: 'show'; result: string; item?: string; find?: string; format?: 'html' | 'markdown' }
  | { action: 'apply' | 'attach'; result: string; input: string }
  | { action: 'diff'; base: string; result: string };

export type ParsedCliCommand =
  | { readonly command: 'analysis'; readonly global: GlobalCliOptions; readonly payload: AnalysisAction }
  | { readonly command: 'help'; readonly topic?: CliCommandName; readonly global: GlobalCliOptions }
  | { readonly command: 'version'; readonly global: GlobalCliOptions }
  | { readonly command: 'init'; readonly global: GlobalCliOptions; readonly forceConfig: boolean }
  | { readonly command: 'doctor'; readonly global: GlobalCliOptions }
  | {
      readonly command: 'collect';
      readonly global: GlobalCliOptions;
      readonly level: CollectLevel;
      readonly scenario?: string;
      readonly commandArgs?: readonly string[];
      readonly saveScenario?: boolean;
      readonly paths?: readonly string[];
      readonly adapter?: string;
      readonly timeoutMs?: number;
      readonly behaviorIds?: readonly string[];
    }
  | {
      readonly command: 'export';
      readonly global: GlobalCliOptions;
      readonly outDir: string;
      readonly platform?: string;
      readonly scenario?: string;
    }
  | {
      readonly command: 'import';
      readonly global: GlobalCliOptions;
      readonly bundleDir: string;
      readonly dryRun: boolean;
    }
  | {
      readonly command: 'annotate';
      readonly global: GlobalCliOptions;
      readonly payload: ParsedAnnotateCommand;
    }
  | {
      readonly command: 'review';
      readonly global: GlobalCliOptions;
      readonly behaviorId?: string;
      readonly specId?: string;
      readonly status?: string;
      readonly strict: boolean;
      readonly compact: boolean;
    }
  | {
      readonly command: 'explain';
      readonly global: GlobalCliOptions;
      readonly mode: 'validate' | 'scaffold';
      readonly name?: string;
      readonly title?: string;
      readonly behaviorIds?: readonly string[];
    }
  | {
      readonly command: 'diff';
      readonly global: GlobalCliOptions;
      readonly mode: 'commit' | 'platform';
      readonly base?: string;
      readonly head?: string;
      readonly platforms?: readonly string[];
    }
  | {
      readonly command: 'report';
      readonly global: GlobalCliOptions;
      readonly format: ReportFormat;
      readonly outDir?: string;
      readonly allEvidence: boolean;
    }
  | {
      readonly command: 'serve';
      readonly global: GlobalCliOptions;
      readonly host: string;
      readonly port: number;
    };

const GLOBAL_VALUE_FLAGS = new Set(['--target', '--commit', '--profile']);
const GLOBAL_BOOL_FLAGS = new Set([
  '--json',
  '--quiet',
  '--non-interactive',
  '--help',
  '-h',
  '--version',
  '-v',
]);

const GLOBAL_OPTIONS_CONFIG = {
  target: { type: 'string' },
  commit: { type: 'string' },
  profile: { type: 'string' },
  json: { type: 'boolean', default: false },
  quiet: { type: 'boolean', default: false },
  'non-interactive': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
} as const satisfies NonNullable<ParseArgsConfig['options']>;

function isCliCommandName(value: string): value is CliCommandName {
  return (CLI_COMMANDS as readonly string[]).includes(value);
}

function splitListValues(values: readonly string[] | undefined): readonly string[] | undefined {
  if (!values || values.length === 0) return undefined;
  const out: string[] = [];
  for (const raw of values) {
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        out.push(trimmed);
      }
    }
  }
  return out;
}

function parsePositiveIntOption(
  raw: string | undefined,
  flagName: string,
  command: CliCommandName,
  allowZero = false,
): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new CliUsageError(
      `Option --${flagName} expects a${allowZero ? ' non-negative' : ' positive'} integer, got '${raw}'`,
      command,
    );
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(num) || (!allowZero && num <= 0)) {
    throw new CliUsageError(
      `Option --${flagName} expects a${allowZero ? ' non-negative' : ' positive'} integer, got '${raw}'`,
      command,
    );
  }
  return num;
}

function extractGlobalOptions(values: Record<string, unknown>): GlobalCliOptions {
  return {
    ...(typeof values.target === 'string' ? { target: values.target } : {}),
    ...(typeof values.commit === 'string' ? { commit: values.commit } : {}),
    ...(typeof values.profile === 'string' ? { profile: values.profile } : {}),
    json: values.json === true,
    quiet: values.quiet === true,
    nonInteractive: values['non-interactive'] === true,
    help: values.help === true,
    version: values.version === true,
  };
}

function runParseArgs<T extends NonNullable<ParseArgsConfig['options']>>(
  args: readonly string[],
  options: T,
  command?: CliCommandName,
): {
  readonly values: Record<string, unknown>;
  readonly positionals: readonly string[];
} {
  try {
    const parsed = parseArgs({
      args: [...args],
      options,
      allowPositionals: true,
      strict: true,
    });
    return {
      values: parsed.values as Record<string, unknown>,
      positionals: parsed.positionals,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CliUsageError(message, command);
  }
}

/**
 * `argv` 선두의 글로벌 플래그를 건너뛰고 첫 번째 최상위 하위 명령 위치와 나머지 인자를 분리한다.
 */
function locateTopLevelCommand(argv: readonly string[]): {
  readonly command?: string;
  readonly remainingArgs: readonly string[];
} {
  const preGlobalArgs: string[] = [];
  let i = 0;

  while (i < argv.length) {
    const token = argv[i];
    if (token === '--') {
      preGlobalArgs.push(...argv.slice(i));
      return { remainingArgs: preGlobalArgs };
    }
    if (GLOBAL_BOOL_FLAGS.has(token)) {
      preGlobalArgs.push(token);
      i += 1;
      continue;
    }
    if (GLOBAL_VALUE_FLAGS.has(token)) {
      preGlobalArgs.push(token);
      if (i + 1 < argv.length) {
        preGlobalArgs.push(argv[i + 1]);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    const eqIdx = token.indexOf('=');
    if (eqIdx > 0 && GLOBAL_VALUE_FLAGS.has(token.slice(0, eqIdx))) {
      preGlobalArgs.push(token);
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      preGlobalArgs.push(token);
      i += 1;
      continue;
    }
    // 첫 번째 비-옵션 토큰이 최상위 명령이다.
    return {
      command: token,
      remainingArgs: [...preGlobalArgs, ...argv.slice(i + 1)],
    };
  }

  return { remainingArgs: preGlobalArgs };
}

function resolveWriteMode(
  values: Record<string, unknown>,
  command: CliCommandName,
): 'add' | 'upsert' | 'replace' {
  const upsert = values.upsert === true;
  const replace = values.replace === true;
  if (upsert && replace) {
    throw new CliUsageError('Cannot specify both --upsert and --replace', command);
  }
  if (replace) return 'replace';
  if (upsert) return 'upsert';
  return 'add';
}

function parseLineRangeOption(
  raw: string | undefined,
  command: CliCommandName,
): readonly [number, number] | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  const singleMatch = /^(\d+)$/.exec(trimmed);
  if (singleMatch) {
    const n = Number.parseInt(singleMatch[1], 10);
    if (!Number.isSafeInteger(n) || n < 1) {
      throw new CliUsageError(`Invalid --lines '${raw}' (expected <start>-<end> or <line>, >= 1)`, command);
    }
    return [n, n];
  }
  const rangeMatch = /^(\d+)\s*[-:,]\s*(\d+)$/.exec(trimmed);
  if (!rangeMatch) {
    throw new CliUsageError(`Invalid --lines '${raw}' (expected <start>-<end> or <line>)`, command);
  }
  const start = Number.parseInt(rangeMatch[1], 10);
  const end = Number.parseInt(rangeMatch[2], 10);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start) {
    throw new CliUsageError(
      `Invalid --lines '${raw}' (requires 1 <= start <= end)`,
      command,
    );
  }
  return [start, end];
}

function parseAnnotateArgs(
  remainingArgs: readonly string[],
): { readonly global: GlobalCliOptions; readonly help: boolean; readonly payload?: ParsedAnnotateCommand } {
  // 하위 명령(`behavior|link|search|verdict|doc`)이 있는지 먼저 확인하되, `--from-file`만 단독 지정도 허용한다.
  const subcommands = new Set(['behavior', 'link', 'search', 'verdict', 'doc']);
  let subcommand: string | undefined;
  const filteredArgs: string[] = [];

  for (let i = 0; i < remainingArgs.length; i++) {
    const token = remainingArgs[i];
    if (subcommand === undefined && subcommands.has(token)) {
      // 이전 토큰이 값 받는 플래그가 아니면 하위 명령으로 인식한다.
      const prev = i > 0 ? remainingArgs[i - 1] : undefined;
      const prevExpectsValue =
        prev !== undefined &&
        (GLOBAL_VALUE_FLAGS.has(prev) ||
          prev === '--from-file' ||
          prev === '--remove' ||
          prev === '--id' ||
          prev === '--label' ||
          prev === '--condition' ||
          prev === '--behavior' ||
          prev === '--kind' ||
          prev === '--target' ||
          prev === '--target-id' ||
          prev === '--link-target' ||
          prev === '--record' ||
          prev === '--confidence' ||
          prev === '--evidence' ||
          prev === '--reason' ||
          prev === '--planned' ||
          prev === '--inspected' ||
          prev === '--state' ||
          prev === '--criterion-kind' ||
          prev === '--criterion-label' ||
          prev === '--spec' ||
          prev === '--specification-id' ||
          prev === '--definition' ||
          prev === '--platform' ||
          prev === '--outcome' ||
          prev === '--from' ||
          prev === '--limit' ||
          prev === '--path' ||
          prev === '--lines' ||
          prev === '--section' ||
          prev === '--spec-id' ||
          prev === '--spec-revision' ||
          prev === '--url' ||
          prev === '--origin-kind' ||
          prev === '--origin-record' ||
          prev === '--origin-note');
      if (!prevExpectsValue) {
        subcommand = token;
        continue;
      }
    }
    filteredArgs.push(token);
  }

  const annotateOptions = {
    ...GLOBAL_OPTIONS_CONFIG,
    'from-file': { type: 'string' },
    upsert: { type: 'boolean', default: false },
    replace: { type: 'boolean', default: false },
    remove: { type: 'string' },
    id: { type: 'string' },
    label: { type: 'string' },
    condition: { type: 'string' },
    'origin-kind': { type: 'string' },
    'origin-record': { type: 'string' },
    'origin-note': { type: 'string' },
    behavior: { type: 'string' },
    kind: { type: 'string' },
    'target-id': { type: 'string' },
    'link-target': { type: 'string' },
    record: { type: 'string' },
    confidence: { type: 'string' },
    evidence: { type: 'string', multiple: true },
    reason: { type: 'string' },
    planned: { type: 'string', multiple: true },
    inspected: { type: 'string', multiple: true },
    state: { type: 'string' },
    'criterion-kind': { type: 'string' },
    'criterion-label': { type: 'string' },
    spec: { type: 'string' },
    'specification-id': { type: 'string' },
    definition: { type: 'string' },
    platform: { type: 'string' },
    outcome: { type: 'string' },
    from: { type: 'string' },
    limit: { type: 'string', multiple: true },
    path: { type: 'string' },
    lines: { type: 'string' },
    section: { type: 'string' },
    'spec-id': { type: 'string' },
    'spec-revision': { type: 'string' },
    url: { type: 'string' },
  } as const satisfies NonNullable<ParseArgsConfig['options']>;

  const { values, positionals } = runParseArgs(filteredArgs, annotateOptions, 'annotate');
  const global = extractGlobalOptions(values);
  if (global.help) {
    return { global, help: true };
  }

  const writeMode = resolveWriteMode(values, 'annotate');
  const fromFile = typeof values['from-file'] === 'string' ? values['from-file'] : undefined;

  if (fromFile !== undefined) {
    return {
      global,
      help: false,
      payload: {
        subcommand: 'from-file',
        filePath: fromFile,
        writeMode,
      },
    };
  }

  if (subcommand === undefined) {
    const unknown = positionals[0];
    if (unknown !== undefined) {
      throw new CliUsageError(
        `Unknown annotate subcommand '${unknown}' (expected behavior|link|search|verdict|doc, or --from-file <json>)`,
        'annotate',
      );
    }
    throw new CliUsageError(
      'annotate requires a subcommand (behavior|link|search|verdict|doc) or --from-file <json>',
      'annotate',
    );
  }

  if (positionals.length > 0) {
    throw new CliUsageError(
      `Unexpected positional argument(s) for 'annotate ${subcommand}': ${positionals.join(', ')}`,
      'annotate',
    );
  }

  const removeId = typeof values.remove === 'string' ? values.remove : undefined;

  if (subcommand === 'behavior') {
    const originKindRaw = typeof values['origin-kind'] === 'string' ? values['origin-kind'] : undefined;
    if (
      originKindRaw !== undefined &&
      !(BEHAVIOR_ORIGIN_KINDS as readonly string[]).includes(originKindRaw)
    ) {
      throw new CliUsageError(
        `Invalid --origin-kind '${originKindRaw}' (expected ${BEHAVIOR_ORIGIN_KINDS.join('|')})`,
        'annotate',
      );
    }
    return {
      global,
      help: false,
      payload: {
        subcommand: 'behavior',
        writeMode,
        ...(removeId !== undefined ? { removeId } : {}),
        ...(typeof values.id === 'string' ? { id: values.id } : {}),
        ...(typeof values.label === 'string' ? { label: values.label } : {}),
        ...(typeof values.condition === 'string' ? { condition: values.condition } : {}),
        ...(originKindRaw !== undefined ? { originKind: originKindRaw as BehaviorOriginKind } : {}),
        ...(typeof values['origin-record'] === 'string'
          ? { originRecordId: values['origin-record'] }
          : {}),
        ...(typeof values['origin-note'] === 'string'
          ? { originNote: values['origin-note'] }
          : {}),
      },
    };
  }

  if (subcommand === 'link') {
    const linkKindRaw = typeof values.kind === 'string' ? values.kind : undefined;
    if (linkKindRaw !== undefined && !(LINK_KINDS as readonly string[]).includes(linkKindRaw)) {
      throw new CliUsageError(
        `Invalid --kind '${linkKindRaw}' for annotate link (expected ${LINK_KINDS.join('|')})`,
        'annotate',
      );
    }
    const confRaw = typeof values.confidence === 'string' ? values.confidence : undefined;
    if (confRaw !== undefined && !(LINK_CONFIDENCES as readonly string[]).includes(confRaw)) {
      throw new CliUsageError(
        `Invalid --confidence '${confRaw}' (expected ${LINK_CONFIDENCES.join('|')})`,
        'annotate',
      );
    }
    let targetId =
      typeof values['target-id'] === 'string'
        ? values['target-id']
        : typeof values['link-target'] === 'string'
          ? values['link-target']
          : typeof values.record === 'string'
            ? values.record
            : undefined;
    let effectiveGlobal = global;
    if (targetId === undefined && global.target !== undefined && isValidRecordId(global.target)) {
      targetId = global.target;
      effectiveGlobal = {
        ...(global.commit !== undefined ? { commit: global.commit } : {}),
        ...(global.profile !== undefined ? { profile: global.profile } : {}),
        json: global.json,
        quiet: global.quiet,
        nonInteractive: global.nonInteractive,
        help: global.help,
        version: global.version,
      };
    }
    const evidenceIds = splitListValues(values.evidence as readonly string[] | undefined);
    return {
      global: effectiveGlobal,
      help: false,
      payload: {
        subcommand: 'link',
        writeMode,
        ...(removeId !== undefined ? { removeId } : {}),
        ...(typeof values.id === 'string' ? { id: values.id } : {}),
        ...(typeof values.behavior === 'string' ? { behaviorId: values.behavior } : {}),
        ...(linkKindRaw !== undefined ? { linkKind: linkKindRaw as LinkKind } : {}),
        ...(targetId !== undefined ? { targetId } : {}),
        ...(confRaw !== undefined ? { confidence: confRaw as LinkConfidence } : {}),
        ...(evidenceIds !== undefined ? { evidenceIds } : {}),
        ...(typeof values.reason === 'string' ? { reason: values.reason } : {}),
      },
    };
  }

  if (subcommand === 'search') {
    const kindRaw = typeof values.kind === 'string' ? values.kind.trim().toLowerCase() : undefined;
    let axis: 'specification' | 'implementation';
    if (kindRaw === 'spec' || kindRaw === 'specification') {
      axis = 'specification';
    } else if (kindRaw === 'impl' || kindRaw === 'implementation') {
      axis = 'implementation';
    } else {
      throw new CliUsageError(
        `annotate search requires --kind spec|impl (got '${String(values.kind ?? '')}')`,
        'annotate',
      );
    }
    const stateRaw = typeof values.state === 'string' ? values.state : undefined;
    if (stateRaw !== undefined && !(SEARCH_STATES as readonly string[]).includes(stateRaw)) {
      throw new CliUsageError(
        `Invalid --state '${stateRaw}' (expected ${SEARCH_STATES.join('|')})`,
        'annotate',
      );
    }
    const planned = splitListValues(values.planned as readonly string[] | undefined);
    const inspected = splitListValues(values.inspected as readonly string[] | undefined);
    return {
      global,
      help: false,
      payload: {
        subcommand: 'search',
        writeMode,
        axis,
        ...(removeId !== undefined ? { removeId } : {}),
        ...(typeof values.behavior === 'string' ? { behaviorId: values.behavior } : {}),
        ...(planned !== undefined ? { planned } : {}),
        ...(inspected !== undefined ? { inspected } : {}),
        ...(stateRaw !== undefined ? { state: stateRaw as SearchState } : {}),
      },
    };
  }

  if (subcommand === 'doc') {
    const docPath = typeof values.path === 'string' ? values.path : undefined;
    const docUrl = typeof values.url === 'string' ? values.url : undefined;
    const docLines = parseLineRangeOption(
      typeof values.lines === 'string' ? values.lines : undefined,
      'annotate',
    );
    const docSpecRevision = parsePositiveIntOption(
      typeof values['spec-revision'] === 'string' ? values['spec-revision'] : undefined,
      'spec-revision',
      'annotate',
    );
    if (removeId === undefined && !docPath && !docUrl) {
      throw new CliUsageError(
        'annotate doc requires --path <posix-path> or --url <url>',
        'annotate',
      );
    }
    return {
      global,
      help: false,
      payload: {
        subcommand: 'doc',
        ...(removeId !== undefined ? { removeId } : {}),
        ...(docPath !== undefined ? { path: docPath } : {}),
        ...(docLines !== undefined ? { lines: docLines } : {}),
        ...(typeof values.section === 'string' ? { section: values.section } : {}),
        ...(typeof values['spec-id'] === 'string' ? { specId: values['spec-id'] } : {}),
        ...(docSpecRevision !== undefined ? { specRevision: docSpecRevision } : {}),
        ...(docUrl !== undefined ? { url: docUrl } : {}),
        ...(Array.isArray(values.limit) && values.limit.length > 0
          ? { limits: values.limit as readonly string[] }
          : {}),
      },
    };
  }

  // subcommand === 'verdict'
  const critKindRaw =
    typeof values['criterion-kind'] === 'string'
      ? values['criterion-kind']
      : typeof values.kind === 'string'
        ? values.kind
        : undefined;
  const specId =
    typeof values['specification-id'] === 'string'
      ? values['specification-id']
      : typeof values.spec === 'string'
        ? values.spec
        : undefined;
  const critLabel =
    typeof values['criterion-label'] === 'string'
      ? values['criterion-label']
      : typeof values.label === 'string'
        ? values.label
        : undefined;

  let criterion: VerdictCriterion | undefined;
  if (removeId === undefined) {
    if (critKindRaw === 'specification' || critKindRaw === 'spec') {
      if (!specId) {
        throw new CliUsageError(
          'annotate verdict with --criterion-kind specification requires --spec <docId>',
          'annotate',
        );
      }
      criterion = { kind: 'specification', specificationId: specId };
    } else if (critKindRaw === 'test' || critKindRaw === 'parity') {
      if (!critLabel) {
        throw new CliUsageError(
          `annotate verdict with --criterion-kind ${critKindRaw} requires --criterion-label <text>`,
          'annotate',
        );
      }
      criterion = { kind: critKindRaw, label: critLabel };
    } else {
      throw new CliUsageError(
        `annotate verdict requires --criterion-kind test|parity|specification (got '${String(critKindRaw ?? '')}')`,
        'annotate',
      );
    }
  }

  const outcomeRaw = typeof values.outcome === 'string' ? values.outcome : undefined;
  if (
    removeId === undefined &&
    (outcomeRaw === undefined || !(VERDICT_OUTCOMES as readonly string[]).includes(outcomeRaw))
  ) {
    throw new CliUsageError(
      `annotate verdict requires --outcome ${VERDICT_OUTCOMES.join('|')}`,
      'annotate',
    );
  }
  const evidenceIds = splitListValues(values.evidence as readonly string[] | undefined);
  const condition = typeof values.condition === 'string' ? values.condition : undefined;
  if (removeId === undefined && (!condition || !evidenceIds || evidenceIds.length === 0)) {
    throw new CliUsageError(
      'annotate verdict requires --condition <text> and --evidence <recordId,...>',
      'annotate',
    );
  }

  return {
    global,
    help: false,
    payload: {
      subcommand: 'verdict',
      ...(removeId !== undefined ? { removeId } : {}),
      ...(criterion !== undefined ? { criterion } : {}),
      ...(condition !== undefined ? { condition } : {}),
      ...(evidenceIds !== undefined ? { evidenceIds } : {}),
      ...(typeof values.definition === 'string' ? { definitionId: values.definition } : {}),
      ...(typeof values.platform === 'string' ? { platform: values.platform } : {}),
      ...(outcomeRaw !== undefined ? { outcome: outcomeRaw as VerdictOutcome } : {}),
      ...(typeof values.from === 'string' ? { from: values.from } : {}),
      ...(Array.isArray(values.limit) && values.limit.length > 0
        ? { limits: values.limit as readonly string[] }
        : {}),
    },
  };
}

/**
 * `unfold-lens` CLI 인자 배열을 파싱·검증해 타입 안전한 명령 구조로 변환한다 (`UL-CLI-001`).
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliCommand {
  const located = locateTopLevelCommand(argv);

  if (located.command === undefined) {
    const { values } = runParseArgs(located.remainingArgs, GLOBAL_OPTIONS_CONFIG);
    const global = extractGlobalOptions(values);
    if (global.version) {
      return { command: 'version', global };
    }
    if (global.help) {
      return { command: 'help', global };
    }
    throw new CliUsageError(
      `Missing command. Available commands: ${CLI_COMMANDS.join(', ')}. Use --help for usage.`,
    );
  }

  if (located.command === 'help') {
    const { values, positionals } = runParseArgs(located.remainingArgs, GLOBAL_OPTIONS_CONFIG);
    const global = extractGlobalOptions(values);
    const topic = positionals[0];
    if (topic !== undefined && !isCliCommandName(topic)) {
      throw new CliUsageError(`Unknown command '${topic}'`);
    }
    return { command: 'help', ...(topic !== undefined ? { topic } : {}), global };
  }

  if (!isCliCommandName(located.command)) {
    throw new CliUsageError(
      `Unknown command '${located.command}'. Available commands: ${CLI_COMMANDS.join(', ')}`,
    );
  }

  const command = located.command;
  const remaining = located.remainingArgs;

  switch (command) {
    case 'analysis': {
      const { values, positionals } = runParseArgs(remaining, {
        ...GLOBAL_OPTIONS_CONFIG,
        result: { type: 'string' }, item: { type: 'string' }, input: { type: 'string' },
        base: { type: 'string' }, format: { type: 'string' }, find: { type: 'string' },
      }, command);
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: command, global };
      const [action] = positionals;
      function option(key: string) {
        const value = values[key];
        if (typeof value !== 'string' || !value.trim()) {
          throw new CliUsageError('analysis ' + action + '에 --' + key + ' 값이 필요합니다.', 'analysis');
        }
        return value;
      }
      function accept(...keys: string[]) {
        const bad = ['commit', 'profile', 'base', 'result', 'item', 'input', 'format', 'find']
          .find(key => values[key] !== undefined && !keys.includes(key));
        if (bad) throw new CliUsageError('analysis ' + action + '에서 --' + bad + ' 옵션을 지원하지 않습니다.', 'analysis');
      }
      if (positionals.length !== 1) throw new CliUsageError('analysis 하위 명령 한 개가 필요합니다.', command);
      let payload: AnalysisAction;
      switch (action) {
        case 'scan':
          accept('commit', 'base');
          payload = { action, base: values.base === undefined ? undefined : option('base') };
          break;
        case 'list':
          accept();
          payload = { action };
          break;
        case 'attach':
        case 'apply':
          accept('result', 'input');
          payload = { action, result: option('result'), input: option('input') };
          break;
        case 'migrate':
          accept('input');
          payload = { action, input: option('input') };
          break;
        case 'diff':
          accept('result', 'base');
          payload = { action, result: option('result'), base: option('base') };
          break;
        case 'show': {
          accept('result', 'item', 'find', 'format');
          if (values.item !== undefined && values.find !== undefined) {
            throw new CliUsageError('--item과 --find는 함께 지정할 수 없습니다.', command);
          }
          const format = values.format;
          if (format !== undefined && format !== 'html' && format !== 'markdown') {
            throw new CliUsageError('--format은 html 또는 markdown이어야 합니다.', command);
          }
          payload = { action, result: option('result'), format,
            find: values.find === undefined ? undefined : option('find'),
            item: values.item === undefined ? undefined : option('item') };
          break;
        }
        default: throw new CliUsageError('analysis --help에서 지원하는 하위 명령을 확인하세요.', command);
      }
      return { command, global, payload };
    }
    case 'init': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          'force-config': { type: 'boolean', default: false },
        },
        'init',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'init', global };
      if (positionals.length > 0) {
        throw new CliUsageError(`Unexpected argument(s) for init: ${positionals.join(', ')}`, 'init');
      }
      return { command: 'init', global, forceConfig: values['force-config'] === true };
    }

    case 'doctor': {
      const { values, positionals } = runParseArgs(remaining, GLOBAL_OPTIONS_CONFIG, 'doctor');
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'doctor', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for doctor: ${positionals.join(', ')}`,
          'doctor',
        );
      }
      return { command: 'doctor', global };
    }

    case 'collect': {
      const dashIdx = remaining.indexOf('--');
      const flagPart = dashIdx >= 0 ? remaining.slice(0, dashIdx) : remaining;
      const commandArgs = dashIdx >= 0 ? remaining.slice(dashIdx + 1) : undefined;

      const { values, positionals } = runParseArgs(
        flagPart,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          level: { type: 'string', default: 'L1' },
          scenario: { type: 'string' },
          'save-scenario': { type: 'boolean', default: false },
          path: { type: 'string', multiple: true },
          adapter: { type: 'string' },
          timeout: { type: 'string' },
          behavior: { type: 'string', multiple: true },
        },
        'collect',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'collect', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for collect: ${positionals.join(', ')} (pass ad-hoc execution commands after '--')`,
          'collect',
        );
      }
      if (dashIdx >= 0 && (!commandArgs || commandArgs.length === 0)) {
        throw new CliUsageError(
          "Expected an execution command after '--' for collect (e.g. -- cargo test --locked)",
          'collect',
        );
      }
      const rawLevel = typeof values.level === 'string' ? values.level.toUpperCase() : 'L1';
      if (rawLevel !== 'L1' && rawLevel !== 'L3' && rawLevel !== 'L4') {
        throw new CliUsageError(
          `Invalid --level '${String(values.level)}' (expected L1, L3, or L4; use 'import' for L2)`,
          'collect',
        );
      }
      const timeoutMs = parsePositiveIntOption(
        typeof values.timeout === 'string' ? values.timeout : undefined,
        'timeout',
        'collect',
      );
      const behaviorIds = splitListValues(values.behavior as readonly string[] | undefined);
      const paths = splitListValues(values.path as readonly string[] | undefined);
      return {
        command: 'collect',
        global,
        level: rawLevel,
        ...(typeof values.scenario === 'string' ? { scenario: values.scenario } : {}),
        ...(commandArgs && commandArgs.length > 0 ? { commandArgs } : {}),
        ...(values['save-scenario'] === true ? { saveScenario: true } : {}),
        ...(paths !== undefined ? { paths } : {}),
        ...(typeof values.adapter === 'string' ? { adapter: values.adapter } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(behaviorIds !== undefined ? { behaviorIds } : {}),
      };
    }

    case 'export': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          out: { type: 'string' },
          platform: { type: 'string' },
          scenario: { type: 'string' },
        },
        'export',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'export', global };
      const outDir =
        typeof values.out === 'string'
          ? values.out
          : positionals.length === 1
            ? positionals[0]
            : undefined;
      if (!outDir) {
        throw new CliUsageError('export requires --out <dir>', 'export');
      }
      if (typeof values.out === 'string' && positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for export: ${positionals.join(', ')}`,
          'export',
        );
      }
      return {
        command: 'export',
        global,
        outDir,
        ...(typeof values.platform === 'string' ? { platform: values.platform } : {}),
        ...(typeof values.scenario === 'string' ? { scenario: values.scenario } : {}),
      };
    }

    case 'import': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          bundle: { type: 'string' },
          'dry-run': { type: 'boolean', default: false },
        },
        'import',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'import', global };
      const bundleDir =
        typeof values.bundle === 'string'
          ? values.bundle
          : positionals[0];
      if (!bundleDir) {
        throw new CliUsageError('import requires <bundle-path>', 'import');
      }
      if (positionals.length > 1 || (typeof values.bundle === 'string' && positionals.length > 0)) {
        throw new CliUsageError(
          `Unexpected argument(s) for import: ${positionals.join(', ')}`,
          'import',
        );
      }
      return {
        command: 'import',
        global,
        bundleDir,
        dryRun: values['dry-run'] === true,
      };
    }

    case 'annotate': {
      const parsed = parseAnnotateArgs(remaining);
      if (parsed.help || !parsed.payload) {
        return { command: 'help', topic: 'annotate', global: parsed.global };
      }
      return {
        command: 'annotate',
        global: parsed.global,
        payload: parsed.payload,
      };
    }

    case 'review': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          behavior: { type: 'string' },
          spec: { type: 'string' },
          status: { type: 'string' },
          strict: { type: 'boolean', default: false },
          compact: { type: 'boolean', default: false },
        },
        'review',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'review', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for review: ${positionals.join(', ')}`,
          'review',
        );
      }
      return {
        command: 'review',
        global,
        ...(typeof values.behavior === 'string' ? { behaviorId: values.behavior } : {}),
        ...(typeof values.spec === 'string' ? { specId: values.spec } : {}),
        ...(typeof values.status === 'string' ? { status: values.status } : {}),
        strict: values.strict === true,
        compact: values.compact === true,
      };
    }

    case 'explain': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          validate: { type: 'boolean', default: false },
          scaffold: { type: 'boolean', default: false },
          name: { type: 'string' },
          title: { type: 'string' },
          behavior: { type: 'string', multiple: true },
        },
        'explain',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'explain', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for explain: ${positionals.join(', ')}`,
          'explain',
        );
      }
      const isValidate = values.validate === true;
      const isScaffold = values.scaffold === true;
      if (isValidate && isScaffold) {
        throw new CliUsageError('Cannot specify both --validate and --scaffold', 'explain');
      }
      const mode: 'validate' | 'scaffold' = isScaffold ? 'scaffold' : 'validate';
      const behaviorIds = splitListValues(values.behavior as readonly string[] | undefined);
      return {
        command: 'explain',
        global,
        mode,
        ...(typeof values.name === 'string' ? { name: values.name } : {}),
        ...(typeof values.title === 'string' ? { title: values.title } : {}),
        ...(behaviorIds !== undefined ? { behaviorIds } : {}),
      };
    }

    case 'diff': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          base: { type: 'string' },
          head: { type: 'string' },
          platforms: { type: 'string' },
        },
        'diff',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'diff', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for diff: ${positionals.join(', ')}`,
          'diff',
        );
      }
      const base = typeof values.base === 'string' ? values.base : undefined;
      const head = typeof values.head === 'string' ? values.head : undefined;
      const platformsRaw = typeof values.platforms === 'string' ? values.platforms : undefined;

      const hasCommitArgs = base !== undefined || head !== undefined;
      const hasPlatformArgs = platformsRaw !== undefined;

      if (hasCommitArgs && hasPlatformArgs) {
        throw new CliUsageError(
          'diff accepts either (--base and --head) or (--platforms), not both',
          'diff',
        );
      }
      if (hasCommitArgs) {
        if (!base || !head) {
          throw new CliUsageError('Commit diff requires both --base <rev> and --head <rev>', 'diff');
        }
        return { command: 'diff', global, mode: 'commit', base, head };
      }
      if (hasPlatformArgs) {
        const platforms = platformsRaw
          .split(',')
          .map(p => p.trim())
          .filter(Boolean);
        if (platforms.length < 2) {
          throw new CliUsageError(
            'Platform diff requires at least two comma-separated platform names (--platforms a,b)',
            'diff',
          );
        }
        return { command: 'diff', global, mode: 'platform', platforms };
      }
      throw new CliUsageError(
        'diff requires either (--base <rev> --head <rev>) or (--platforms <a,b>)',
        'diff',
      );
    }

    case 'report': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          format: { type: 'string', default: 'html' },
          out: { type: 'string' },
          'all-evidence': { type: 'boolean', default: false },
        },
        'report',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'report', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for report: ${positionals.join(', ')}`,
          'report',
        );
      }
      const fmtRaw = typeof values.format === 'string' ? values.format.toLowerCase() : 'html';
      const format: ReportFormat =
        fmtRaw === 'html'
          ? 'html'
          : fmtRaw === 'md' || fmtRaw === 'markdown'
            ? 'md'
            : (() => {
                throw new CliUsageError(
                  `Invalid --format '${String(values.format)}' (expected html or md)`,
                  'report',
                );
              })();
      return {
        command: 'report',
        global,
        format,
        ...(typeof values.out === 'string' ? { outDir: values.out } : {}),
        allEvidence: values['all-evidence'] === true,
      };
    }

    case 'serve': {
      const { values, positionals } = runParseArgs(
        remaining,
        {
          ...GLOBAL_OPTIONS_CONFIG,
          host: { type: 'string', default: '127.0.0.1' },
          port: { type: 'string', default: '4310' },
        },
        'serve',
      );
      const global = extractGlobalOptions(values);
      if (global.help) return { command: 'help', topic: 'serve', global };
      if (positionals.length > 0) {
        throw new CliUsageError(
          `Unexpected argument(s) for serve: ${positionals.join(', ')}`,
          'serve',
        );
      }
      const host = typeof values.host === 'string' && values.host.trim().length > 0
        ? values.host.trim()
        : '127.0.0.1';
      const port = parsePositiveIntOption(
        typeof values.port === 'string' ? values.port : '4310',
        'port',
        'serve',
        true,
      )!;
      if (port > 65535) {
        throw new CliUsageError(`Option --port must be between 0 and 65535, got ${port}`, 'serve');
      }
      return { command: 'serve', global, host, port };
    }
  }
}
