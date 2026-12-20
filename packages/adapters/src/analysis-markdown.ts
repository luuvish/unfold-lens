import type { AnalysisFile } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';

function classify(section: string, statement: string): string {
  if (/금지|제약|않는?다|안 된다|must not|shall not|prohibited|constraint/i.test(statement)) return 'constraint';
  if (/용어|정의|glossary|definition/i.test(section)) return 'definition';
  if (/규약|프로토콜|contract|protocol|\b(?:LSP|MCP)\b/i.test(section + ' ' + statement)) return 'contract';
  if (/제약|constraint/i.test(section)) return 'constraint';
  return 'requirement';
}

// 긴 문단도 한 번 순회한다. 코드 구간 안의 마침표와 이스케이프한 |는 구분자가 아니다.
function splitOutsideCode(line: string, table: boolean): string[] {
  const parts: string[] = [];
  let start = 0;
  let ticks = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') {
      i++;
    } else if (line[i] === '`') {
      let count = 1;
      while (line[i + count] === '`') count++;
      if (!ticks) ticks = count;
      else if (count === ticks) ticks = 0;
      i += count - 1;
    } else if (!ticks && (table ? line[i] === '|' : /[.!?。？！]/.test(line[i]) && /\s/.test(line[i + 1] ?? ''))) {
      parts.push(line.slice(start, table ? i : i + 1).trim());
      start = i + 1;
    }
  }
  parts.push(line.slice(start).trim());
  return parts;
}

function cells(line: string): string[] {
  const row = line.replace(/^\||\|$/g, '');
  return splitOutsideCode(row, true).map(cell => cell.replace(/\\\|/g, '|'));
}

function plain(value: string): string {
  return value.replace(/^[*`\s]+|[*`\s]+$/g, '');
}

const clause = /^(?:\*\*|`|\[)?([A-Z][A-Z0-9_]*(?:[-.][A-Z0-9_]+)*[-.]\d+|[A-Z]+\d+)(?:\*\*|`|\])?(?:\s*[:：–—-]\s*|\s+|$)/u;

/** 제목은 그룹으로, 본문은 문장별로, 명세 표는 ID와 의미 열로 나누어 보존한다. */
export function extractMarkdown({ path, text }: AnalysisFile, sink: DraftSink): void {
  const lines = text.split(/\r\n?|\n/);
  const headings: string[] = [];
  let fence = '';
  let headers: string[] | undefined;
  let comment = false;
  let frontMatter = /^---\s*$/.test(lines[0]) && lines.slice(1).some(s => /^(?:---|\.\.\.)\s*$/.test(s));

  function emit(row: number, body: string, id?: string, revision?: string) {
    const section = headings.filter(Boolean).join(' / ');
    for (const name of splitOutsideCode(body, false)) {
      if (!name || /^\[[^\]]+\]\([^)]*\)$/.test(name)) continue;
      sink.add({
        path, start: row, end: row, area: 'spec',
        kind: classify(section, name), name, group: section ? path + ' › ' + section : path,
        ...(id ? { externalId: id } : {}),
        ...(revision ? { externalRevision: revision } : {}),
      }, id ? 'id/' + id : 'text/' + name);
    }
  }

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].trim();
    if (frontMatter) {
      if (i > 0 && /^(?:---|\.\.\.)$/.test(line)) frontMatter = false;
      continue;
    }
    if (fence) {
      if (line.startsWith(fence) && [...line].every(ch => ch === fence[0])) fence = '';
      continue;
    }
    const marker = line.match(/^([`~])\1{2,}/);
    if (marker) {
      fence = marker[0];
      continue;
    }
    if (comment) {
      if (!line.includes('-->')) continue;
      line = line.slice(line.indexOf('-->') + 3).trim();
      comment = false;
    }
    line = line.replace(/<!--.*?-->/g, '').trim();
    if (line.includes('<!--')) {
      comment = true;
      line = line.slice(0, line.indexOf('<!--')).trim();
    }

    if (line.includes('|') && lines[i + 1]?.includes('|') &&
        cells(lines[i + 1].trim()).every(c => /^:?-{3,}:?$/.test(c))) {
      headers = cells(line).map(c => plain(c).toLowerCase());
      i++;
      continue;
    }
    if (headers && line.includes('|')) {
      const row = cells(line);
      const idColumn = headers.findIndex(h => /^(?:id|번호|식별자|요구사항 id|requirement id)$/.test(h));
      const bodyColumn = headers.findIndex(h => /^(?:내용|요구사항|요구와 근거|규칙|명세|설명|조건|requirement|description|rule|statement)$/.test(h));
      const revColumn = headers.findIndex(h => /^(?:판본|버전|revision|version)$/.test(h));
      const id = plain(row[idColumn] ?? '');
      const body = row[bodyColumn] ?? row.filter((_, index) => index !== idColumn).join(' | ');
      emit(i + 1, body, id, plain(row[revColumn] ?? ''));
      continue;
    }
    headers = undefined;
    if (!line || /^([-*_])(?:\s*\1){2,}$/.test(line)) continue;
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      headings.length = heading[1].length - 1;
      line = heading[2].replace(/\s+#+$/, '');
      headings.push(line);
      if (!clause.test(line)) continue;
    }
    line = line.replace(/^(?:>\s*)+/, '').replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[xX ]\]\s*)?/, '');
    const number = clause.exec(line);
    emit(i + 1, number ? line.slice(number[0].length) : line, number?.[1]);
  }
  if (fence || comment) sink.limit(path + ' — 닫히지 않은 코드 블록이나 주석 이후는 조사하지 못했다.');
}
