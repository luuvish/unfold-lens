import { createHash } from 'node:crypto';
import type { AnalysisFile, Extraction, ItemDraft, RelationDraft } from '@unfold-lens/core';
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

export const ANALYSIS_EXTRACTOR = 'markdown-js-ts-rust-lean-python/3';

export function supportsAnalysisFile(path: string): boolean {
  return markdown.test(path) || languages.some(lang => lang.pattern.test(path));
}

/** 원본 키는 한 경로 안의 선언·문장을 식별한다. 경로 이동과 의미 보존 판단은 분석기가 담당한다. */
export interface DraftSink {
  add: (item: Omit<ItemDraft, 'key'>, anchor: string) => string;
  link: (relation: RelationDraft) => void;
  limit: (reason: string) => void;
}

export function extractProgram(files: readonly AnalysisFile[]): Extraction {
  const items: ItemDraft[] = [];
  const relations: RelationDraft[] = [];
  const limits = new Set<string>();
  const occurrences = new Map<string, number>();
  const sink: DraftSink = {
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
    if (markdown.test(file.path)) extractMarkdown(file, sink);
    else {
      const lang = sources.find(entry => entry.pattern.test(file.path));
      if (lang) lang.files.push(file);
      else sink.limit(file.path + ' — 지원하지 않는 형식');
    }
  }
  for (const lang of sources) if (lang.files.length) lang.extract(lang.files, sink);
  return { items, relations, limits: [...limits] };
}
