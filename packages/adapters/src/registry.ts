import {
  SchemaError,
  normalizePosixRelativePath,
  type AnyRecord,
  type CodeRecord,
  type ImplementationSearch,
} from '@unfold-lens/core';
import type {
  Adapter,
  AdapterContext,
  AdapterDetection,
  DynamicAdapter,
  ProofAdapter,
  ResolvedToolchain,
  Runner,
  StaticAdapter,
} from '@unfold-lens/plugin-sdk';
import { getHostPlatform, type LensStore } from '@unfold-lens/store';
import {
  ImplementationSearchTracker,
  buildStaticStageLimits,
  type StageDegradation,
} from './fallback.js';
import {
  createJsTsDynamicAdapter,
  createJsTsStaticAdapter,
  detectJsTsProject,
} from './languages/js-ts.js';
import { createLeanProofAdapter, createLeanStaticAdapter } from './languages/lean.js';
import { createPythonDynamicAdapter, createPythonStaticAdapter } from './languages/python.js';
import { createRustDynamicAdapter, createRustStaticAdapter } from './languages/rust.js';
import { splitLines, type StoreBackedAdapterContext } from './languages/shared.js';
import { createCodeRecord, dedupeLimits } from './records.js';

/** 1차 우선 5개 언어 순서 ([03-target-constraints.md] 지원 순서). */
export const PRIORITY_LANGUAGES = [
  'rust',
  'lean',
  'javascript',
  'typescript',
  'python',
] as const;

export type PriorityLanguage = (typeof PRIORITY_LANGUAGES)[number];

export interface RegisterAdapterOptions {
  readonly replace?: boolean;
}

/** 내장 및 플러그인 등록 어댑터를 관리하는 레지스트리. */
export class AdapterRegistry {
  private readonly adaptersByName = new Map<string, Adapter>();

  register(adapter: Adapter, options: RegisterAdapterOptions = {}): this {
    if (!options.replace && this.adaptersByName.has(adapter.name)) {
      throw new SchemaError(`Duplicate adapter name: ${adapter.name}`, { path: 'adapter.name' });
    }
    this.adaptersByName.set(adapter.name, adapter);
    return this;
  }

  registerAll(adapters: readonly Adapter[], options: RegisterAdapterOptions = {}): this {
    for (const adapter of adapters) {
      this.register(adapter, options);
    }
    return this;
  }

  get(name: string): Adapter | undefined {
    return this.adaptersByName.get(name);
  }

  list(kind?: Adapter['kind']): readonly Adapter[] {
    const all = Array.from(this.adaptersByName.values());
    return kind === undefined ? all : all.filter(adapter => adapter.kind === kind);
  }

  getStaticAdapters(language?: string): readonly StaticAdapter[] {
    const normalized = language?.trim().toLowerCase();
    return this.list('static').filter(
      (adapter): adapter is StaticAdapter =>
        adapter.kind === 'static' &&
        (normalized === undefined ||
          adapter.languages.some(lang => lang.toLowerCase() === normalized)),
    );
  }

  getDynamicAdapters(language?: string): readonly DynamicAdapter[] {
    const normalized = language?.trim().toLowerCase();
    return this.list('dynamic').filter(
      (adapter): adapter is DynamicAdapter =>
        adapter.kind === 'dynamic' &&
        (normalized === undefined ||
          adapter.languages.some(lang => lang.toLowerCase() === normalized)),
    );
  }

  getProofAdapters(language?: string): readonly ProofAdapter[] {
    const normalized = language?.trim().toLowerCase();
    return this.list('proof').filter(
      (adapter): adapter is ProofAdapter =>
        adapter.kind === 'proof' &&
        (normalized === undefined ||
          adapter.languages.some(lang => lang.toLowerCase() === normalized)),
    );
  }

  getAdaptersForLanguage(language: string): readonly Adapter[] {
    const normalized = language.trim().toLowerCase();
    return this.list().filter(adapter =>
      adapter.languages.some(lang => lang.toLowerCase() === normalized),
    );
  }
}

/** 1차 우선 5개 언어(Rust, Lean, JS, TS, Python) 내장 어댑터 목록을 생성한다. */
export function createBuiltinAdapters(): readonly Adapter[] {
  return [
    createRustStaticAdapter(),
    createRustDynamicAdapter(),
    createLeanStaticAdapter(),
    createLeanProofAdapter(),
    createJsTsStaticAdapter(),
    createJsTsDynamicAdapter(),
    createPythonStaticAdapter(),
    createPythonDynamicAdapter(),
  ];
}

/** 내장 어댑터가 모두 등록된 기본 `AdapterRegistry`를 생성한다. */
export function createDefaultAdapterRegistry(): AdapterRegistry {
  return new AdapterRegistry().registerAll(createBuiltinAdapters());
}

export interface CreateStoreAdapterContextOptions {
  readonly platform?: string;
  readonly runner?: Runner;
  readonly toolchain?: ResolvedToolchain;
  readonly toolsCacheDir?: string;
  /**
   * 정적 수집 범위를 특정 POSIX 경로 접두사(예: `plugins/org.eclipse.elk.alg.radial`)로 한정한다.
   * 루트 매니페스트(`Cargo.toml`, `package.json`, `README.md` 등)는 프로젝트 감지를 위해 유지한다.
   */
  readonly pathPrefixes?: readonly string[];
}

function matchesPathScope(posixPath: string, normalizedPrefixes: readonly string[]): boolean {
  if (!posixPath.includes('/')) return true;
  for (const prefix of normalizedPrefixes) {
    if (posixPath === prefix || posixPath.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

/**
 * `@unfold-lens/store`의 `LensStore`와 커밋 해시로 읽기 전용 `AdapterContext`를 구성한다.
 * - 파일 목록은 `gitListCommitFiles(commit)` 결과를 커밋 단위로 캐시한다.
 * - 파일 본문은 `readCommitFile(commit, path)`를 호출하며 바이너리 파일은 UTF-8 텍스트로 강제 디코딩하지 않는다.
 */
export function createStoreAdapterContext(
  store: LensStore,
  commit: string,
  options: CreateStoreAdapterContextOptions = {},
): StoreBackedAdapterContext {
  let cachedFiles: Promise<readonly string[]> | null = null;
  let cachedRecords: Promise<readonly AnyRecord[]> | null = null;
  const cachedTexts = new Map<string, Promise<string>>();
  const normalizedPrefixes =
    options.pathPrefixes && options.pathPrefixes.length > 0
      ? options.pathPrefixes.map(p => normalizePosixRelativePath(p, 'path'))
      : null;

  return {
    targetRoot: store.targetRoot,
    commit,
    platform: options.platform ?? getHostPlatform(),
    ...(options.runner !== undefined ? { runner: options.runner } : {}),
    ...(options.toolchain !== undefined ? { toolchain: options.toolchain } : {}),
    ...(options.toolsCacheDir !== undefined ? { toolsCacheDir: options.toolsCacheDir } : {}),
    listCommitFiles: () => {
      if (cachedFiles === null) {
        cachedFiles = store.gitListCommitFiles(commit).then(files =>
          normalizedPrefixes !== null
            ? files.filter(f => matchesPathScope(f, normalizedPrefixes))
            : files,
        );
      }
      return cachedFiles;
    },
    listCommitRecords: () => {
      if (cachedRecords === null) {
        cachedRecords = store.loadCommitRecords(commit).then(set => set.records);
      }
      return cachedRecords;
    },
    readCommitFile: (posixPath: string) => {
      let pending = cachedTexts.get(posixPath);
      if (pending === undefined) {
        pending = store.readCommitFile(commit, posixPath).then(content => {
          if (content.encoding === 'binary') {
            throw new SchemaError(`Commit file '${posixPath}' is binary and cannot be decoded as UTF-8`, {
              path: posixPath,
            });
          }
          return content.text;
        });
        cachedTexts.set(posixPath, pending);
      }
      return pending;
    },
  };
}

export interface DetectedLanguage {
  readonly language: string;
  readonly confidence: 'high' | 'medium' | 'low';
  readonly entryPoints: readonly string[];
  readonly adapterNames: readonly string[];
  readonly notes: readonly string[];
}

export interface DetectLanguagesOptions {
  readonly registry?: AdapterRegistry;
  readonly platform?: string;
}

function confidenceRank(confidence: 'high' | 'medium' | 'low' | undefined): number {
  if (confidence === 'high') return 3;
  if (confidence === 'medium') return 2;
  return 1;
}

function languagePriorityIndex(lang: string): number {
  const idx = PRIORITY_LANGUAGES.indexOf(lang as PriorityLanguage);
  return idx >= 0 ? idx : PRIORITY_LANGUAGES.length + 100;
}

/**
 * `LensStore`의 특정 커밋을 읽어 프로젝트에서 사용된 언어와 적합한 어댑터를 감지한다.
 * 작업 트리를 수정하지 않고 `gitListCommitFiles` / `readCommitFile`만 사용한다.
 */
export async function detectLanguages(
  store: LensStore,
  commit: string,
  options: DetectLanguagesOptions = {},
): Promise<readonly DetectedLanguage[]> {
  const registry = options.registry ?? createDefaultAdapterRegistry();
  const context = createStoreAdapterContext(store, commit, { platform: options.platform });

  const aggregated = new Map<
    string,
    {
      confidence: 'high' | 'medium' | 'low';
      entryPoints: Set<string>;
      adapterNames: Set<string>;
      notes: Set<string>;
    }
  >();

  const mergeDetection = (
    language: string,
    adapterName: string,
    det: AdapterDetection,
  ): void => {
    const key = language.trim().toLowerCase();
    const conf = det.confidence ?? 'medium';
    let slot = aggregated.get(key);
    if (!slot) {
      slot = {
        confidence: conf,
        entryPoints: new Set(),
        adapterNames: new Set(),
        notes: new Set(),
      };
      aggregated.set(key, slot);
    } else if (confidenceRank(conf) > confidenceRank(slot.confidence)) {
      slot.confidence = conf;
    }
    slot.adapterNames.add(adapterName);
    for (const ep of det.entryPoints ?? []) slot.entryPoints.add(ep);
    for (const note of det.notes ?? []) slot.notes.add(note);
  };

  for (const adapter of registry.list()) {
    const det = await adapter.detect(context);
    if (!det.detected) continue;

    // js-ts 어댑터는 JS와 TS가 공존하는 저장소에서 두 언어를 모두 정확히 보고한다.
    if (
      adapter.languages.includes('javascript') &&
      adapter.languages.includes('typescript') &&
      (adapter.name === 'js-ts-static' || adapter.name === 'js-ts-dynamic')
    ) {
      const jsTsInfo = await detectJsTsProject(context);
      for (const lang of jsTsInfo.languages) {
        mergeDetection(lang, adapter.name, { ...det, language: lang });
      }
      continue;
    }

    mergeDetection(det.language, adapter.name, det);
  }

  return Array.from(aggregated.entries())
    .sort(([a], [b]) => {
      const pa = languagePriorityIndex(a);
      const pb = languagePriorityIndex(b);
      if (pa !== pb) return pa - pb;
      return a < b ? -1 : a > b ? 1 : 0;
    })
    .map(([language, data]) => ({
      language,
      confidence: data.confidence,
      entryPoints: Array.from(data.entryPoints),
      adapterNames: Array.from(data.adapterNames),
      notes: Array.from(data.notes),
    }));
}

// ---------------------------------------------------------------------------
// `@unfold-lens/store` 기반 텍스트 검색 정적 대체 (`UL-COL-001`, `UL-COL-006`)
// ---------------------------------------------------------------------------

export interface SearchCommitTextOptions {
  readonly query: string | RegExp;
  readonly caseSensitive?: boolean;
  readonly pathPrefixes?: readonly string[];
  readonly extensions?: readonly string[];
  readonly maxFiles?: number;
  readonly maxMatches?: number;
  readonly behaviorId?: string;
  readonly degradations?: readonly StageDegradation[];
  readonly extraLimits?: readonly string[];
}

export interface TextSearchMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
  readonly recordId: string;
}

export interface SearchCommitTextResult {
  readonly stage: 'text-search';
  readonly matches: readonly TextSearchMatch[];
  readonly records: readonly CodeRecord[];
  readonly planned: readonly string[];
  readonly inspected: readonly string[];
  readonly skippedBinaryFiles: readonly string[];
  readonly truncated: boolean;
  readonly implementationSearch?: ImplementationSearch;
  readonly limits: readonly string[];
}

function matchesFilter(
  posixPath: string,
  pathPrefixes?: readonly string[],
  extensions?: readonly string[],
): boolean {
  if (pathPrefixes !== undefined && pathPrefixes.length > 0) {
    const prefixOk = pathPrefixes.some(raw => {
      const prefix = raw.replace(/^\/+|\/+$/g, '');
      return posixPath === prefix || posixPath.startsWith(`${prefix}/`);
    });
    if (!prefixOk) return false;
  }
  if (extensions !== undefined && extensions.length > 0) {
    const extOk = extensions.some(rawExt => {
      const ext = rawExt.startsWith('.') ? rawExt.toLowerCase() : `.${rawExt.toLowerCase()}`;
      return posixPath.toLowerCase().endsWith(ext);
    });
    if (!extOk) return false;
  }
  return true;
}

function buildLineMatcher(query: string | RegExp, caseSensitive: boolean): (line: string) => boolean {
  if (query instanceof RegExp) {
    // 상태가 남는 `g`/`y` 플래그로 인한 매칭 누락을 방지한다.
    const flags = query.flags.replace(/[gy]/g, '');
    const safeRegex = new RegExp(query.source, flags);
    return (line: string) => safeRegex.test(line);
  }
  if (query.length === 0) {
    throw new SchemaError('Text search query must be a non-empty string or RegExp', {
      path: 'query',
    });
  }
  if (caseSensitive) {
    return (line: string) => line.includes(query);
  }
  const needle = query.toLowerCase();
  return (line: string) => line.toLowerCase().includes(needle);
}

/**
 * SCIP/LSP를 쓸 수 없을 때 `@unfold-lens/store`의 `gitListCommitFiles` + `readCommitFile`로
 * 대상 커밋 원본을 직접 텍스트 검색해 `code` 레코드와 `implementationSearches`를 생성한다 (`UL-COL-001`, `UL-COL-006`).
 */
export async function searchCommitText(
  store: LensStore,
  commit: string,
  options: SearchCommitTextOptions,
): Promise<SearchCommitTextResult> {
  const caseSensitive = options.caseSensitive ?? true;
  const matchLine = buildLineMatcher(options.query, caseSensitive);

  const allFiles = await store.gitListCommitFiles(commit);
  const planned = allFiles.filter(f => matchesFilter(f, options.pathPrefixes, options.extensions));

  const tracker = new ImplementationSearchTracker();
  if (options.behaviorId !== undefined) {
    tracker.plan(options.behaviorId, planned);
  }

  const degradations: readonly StageDegradation[] = options.degradations ?? [
    { stage: 'scip', reason: 'SCIP 색인이 없어 텍스트 검색으로 대체했다' },
    { stage: 'lsp', reason: 'LSP 질의를 사용할 수 없어 텍스트 검색으로 대체했다' },
  ];
  const stageLimits = buildStaticStageLimits('text-search', degradations);

  const inspected: string[] = [];
  const skippedBinaryFiles: string[] = [];
  const matches: TextSearchMatch[] = [];
  const records: CodeRecord[] = [];
  const seenRecordIds = new Set<string>();
  let truncated = false;

  const maxFiles = options.maxFiles;
  const maxMatches = options.maxMatches;

  for (const filePath of planned) {
    if (maxFiles !== undefined && inspected.length >= maxFiles) {
      truncated = true;
      break;
    }
    if (maxMatches !== undefined && matches.length >= maxMatches) {
      truncated = true;
      break;
    }

    const content = await store.readCommitFile(commit, filePath);
    if (content.encoding === 'binary') {
      skippedBinaryFiles.push(filePath);
      inspected.push(filePath);
      if (options.behaviorId !== undefined) {
        tracker.markInspected(options.behaviorId, [filePath]);
      }
      continue;
    }

    const lines = splitLines(content.text);
    let stoppedMidFile = false;
    for (let i = 0; i < lines.length; i++) {
      if (maxMatches !== undefined && matches.length >= maxMatches) {
        truncated = true;
        stoppedMidFile = true;
        break;
      }
      const lineText = lines[i];
      if (!matchLine(lineText)) continue;

      const lineNo = i + 1;
      const codeRec = createCodeRecord({
        commit,
        path: filePath,
        lines: [lineNo, lineNo],
        limits: [...stageLimits, ...(options.extraLimits ?? [])],
      });
      if (!seenRecordIds.has(codeRec.id)) {
        seenRecordIds.add(codeRec.id);
        records.push(codeRec);
      }
      matches.push({
        path: filePath,
        line: lineNo,
        text: lineText,
        recordId: codeRec.id,
      });
    }

    if (stoppedMidFile) {
      if (options.behaviorId !== undefined) {
        tracker.markPartial(options.behaviorId);
      }
      break;
    }

    inspected.push(filePath);
    if (options.behaviorId !== undefined) {
      tracker.markInspected(options.behaviorId, [filePath]);
    }
  }

  if (truncated && options.behaviorId !== undefined) {
    tracker.markPartial(options.behaviorId);
  }

  const limits: string[] = [...stageLimits, ...(options.extraLimits ?? [])];
  if (skippedBinaryFiles.length > 0) {
    limits.push(
      `바이너리 파일 ${skippedBinaryFiles.length}건은 텍스트 강제 디코딩 없이 건너뛰었다.`,
    );
  }
  if (truncated) {
    limits.push(
      `검색 상한(maxFiles/maxMatches)에 도달해 예정 범위 ${planned.length}건 중 ${inspected.length}건만 검사했다(partial).`,
    );
  }

  const implementationSearch =
    options.behaviorId !== undefined ? (tracker.snapshot(options.behaviorId) ?? undefined) : undefined;

  return {
    stage: 'text-search',
    matches,
    records,
    planned,
    inspected,
    skippedBinaryFiles,
    truncated,
    ...(implementationSearch !== undefined ? { implementationSearch } : {}),
    limits: dedupeLimits(limits),
  };
}
