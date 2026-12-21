import { createHash } from 'node:crypto';
import type { AnalysisFile, Extraction, ItemDraft, RelationDraft } from '@unfold-lens/core';
import { extractWorkflow, workflow } from './analysis-workflow.js';
import { extractMarkdown } from './analysis-markdown.js';
import { extractCode } from './analysis-code.js';
import { extractRust } from './analysis-rust.js';
import { extractLean } from './analysis-lean.js';
import { extractPython } from './analysis-python.js';

const markdown = /\.(?:md|markdown)$/i;
const languages = [
  { pattern: /\.(?:[cm]?[jt]s|[jt]sx)$/i, extract: extractCode },
  { pattern: /\.rs$/i, extract: extractRust },
  { pattern: /\.lean$/i, extract: extractLean },
  { pattern: /\.pyi?$/i, extract: extractPython },
];

export const ANALYSIS_EXTRACTOR = 'markdown-js-ts-rust-lean-python-workflow/4';

export function supportsAnalysisFile(path: string): boolean {
  return workflow.test(path) || markdown.test(path) || languages.some(lang => lang.pattern.test(path));
}

/** 원본 키는 한 경로 안의 선언·문장을 식별한다. 경로 이동과 의미 보존 판단은 분석기가 담당한다. */
export interface DraftSink {
  configure: (step: string, path: string) => void;
  add: (item: Omit<ItemDraft, 'key'>, anchor: string) => string;
  link: (relation: RelationDraft) => void;
  limit: (reason: string) => void;
}

export function extractProgram(files: readonly AnalysisFile[]): Extraction {
  const items: ItemDraft[] = [];
  const relations: RelationDraft[] = [];
  const limits = new Set<string>();
  const occurrences = new Map<string, number>();
  const settings = new Map<string, Set<string>>();
  const sink: DraftSink = {
    configure(step, path) {
      if (!settings.has(path)) settings.set(path, new Set());
      settings.get(path)!.add(step);
    },
    add(item, anchor) {
      const identity = JSON.stringify([item.path, item.area, item.kind, anchor]);
      const occurrence = (occurrences.get(identity) ?? 0) + 1;
      occurrences.set(identity, occurrence);
      const digest = createHash('sha256').update(identity).digest('hex');
      const key = item.path + '#' + digest + '/' + occurrence;
      items.push({ key, ...item });
      return key;
    },
    link: relation => relations.push(relation),
    limit: reason => limits.add(reason),
  };
  const sources = languages.map(lang => ({ ...lang, files: [] as AnalysisFile[] }));
  for (const file of [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)) {
    if (workflow.test(file.path)) extractWorkflow(file, sink);
    else if (markdown.test(file.path)) extractMarkdown(file, sink);
    else {
      const lang = sources.find(entry => entry.pattern.test(file.path));
      if (lang) lang.files.push(file);
      else sink.limit(file.path + ' — 지원하지 않는 형식');
    }
  }
  for (const lang of sources) if (lang.files.length) lang.extract(lang.files, sink);
  const lines = new Map(files.map(f => [f.path, f.text.split(/\r\n?|\n/)]));
  for (const item of items) {
    if (item.kind === 'test') {
      const scope = /(?:^|[./_-])(unit|integration|e2e)(?=[./_-])/i.exec(item.path)?.[1];
      if (scope) item.testScope = scope.toLowerCase() as ItemDraft['testScope'];
      for (const step of settings.get(item.path) ?? []) {
        sink.link({ from: step, to: item.key, kind: 'configures', state: 'candidate',
          reason: '워크플로 단계에 시험 파일 경로가 명시됨' });
      }
    }
    if (item.area === 'spec' || !['function','test','proof'].includes(item.kind)) continue;
    const source = lines.get(item.path)!;
    const comments: string[] = [];
    for (let n = item.start - 2; n >= Math.max(0, item.start - 9); n--) {
      if (!/^\s*(?:\/\/|\/\*|\*|#|--)/.test(source[n])) break;
      comments.push(source[n]);
    }
    const ids = [...comments.join('\n').matchAll(/@(?:implements|verifies|requirement|spec)\s+([A-Z][A-Z0-9_.-]*)/g)]
      .map(m => m[1]);
    if (ids.length) item.references = [...new Set(ids)];
  }
  return { items, relations, limits: [...limits] };
}
