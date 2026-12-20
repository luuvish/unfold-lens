import type { SyntaxNode, Tree } from '@lezer/common';
import type { AnalysisFile } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';

/** Lezer와 JS 문자열은 모두 UTF-16 오프셋을 사용한다. 원문은 1부터 세는 양끝 포함 줄 번호다. */
export function sourceRange(text: string) {
  const offsets = [0];
  for (const eol of text.matchAll(/\r\n?|\n/g)) offsets.push(eol.index + eol[0].length);
  const line = (position: number) => {
    let low = 0;
    let high = offsets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (offsets[mid] <= position) low = mid + 1;
      else high = mid;
    }
    return low;
  };
  return (node: SyntaxNode) => {
    let end = node.to;
    while (end > node.from && /\s/u.test(text[end - 1])) end--;
    return { start: line(node.from), end: line(Math.max(node.from, end - 1)) };
  };
}

export function sourceName(text: string, node: SyntaxNode): string {
  return text.slice(node.from, node.to);
}

export function collectSyntaxLimits(file: AnalysisFile, tree: Tree, sink: DraftSink): void {
  const errors: number[] = [];
  let count = 0;
  const range = sourceRange(file.text);
  tree.iterate({
    enter(node) {
      if (!node.type.isError) return;
      count++;
      if (errors.length < 5) {
        const line = range(node.node).start;
        if (!errors.includes(line)) errors.push(line);
      }
    },
  });
  if (count) sink.limit(`${file.path} — 구문 오류 ${count}건 (${errors.join(', ')}행). 오류 주변의 선언과 참조가 누락될 수 있습니다.`);
}
