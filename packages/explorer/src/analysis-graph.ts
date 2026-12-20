import type { AnalysisView } from '@unfold-lens/core';
import { escapeHtml } from './report-html.js';

/** 각 관계를 출발 노드와 도착 노드 사이의 간선으로 보여 준다. 노드를 선택하면 해당 원문으로 이동한다. */
export function renderAnalysisGraph(view: AnalysisView): string {
  const edges = view.relations.slice(0, 18);
  if (!edges.length) return '';
  const items = new Map(view.items.map(i => [i.id, i]));
  const positions = (ids: string[]) => {
    const ys = new Map<string, number>();
    const unique = [...new Set(ids)];
    unique.forEach((id, i) => ys.set(id, Math.round((i + .5) * edges.length * 64 / unique.length)));
    return ys;
  };
  const left = positions(edges.map(e => e.from));
  const right = positions(edges.map(e => e.to));
  const label = (s: string, max: number) => escapeHtml(s.length <= max ? s : s.slice(0, max - 1) + '…');
  function nodes(ys: Map<string, number>, x: number) {
    return [...ys.entries()].map(([id, y]) => {
      const item = items.get(id)!;
      return '<a href="#' + escapeHtml(id) + '"><title>' + escapeHtml(item.name) +
        '</title><rect x="' + x + '" y="' + (y - 25) + '" width="254" height="50" rx="6" fill="#e0f3ef"/>' +
        '<text x="' + (x + 10) + '" y="' + (y - 4) + '">' + label(item.name, 18) + '</text>' +
        '<text x="' + (x + 10) + '" y="' + (y + 15) + '">' + label(item.kind + ' · ' + item.path + ':' + item.start, 26) +
        '</text></a>';
    }).join('');
  }
  const paths = edges.map((e, i) => {
    const y = i * 64 + 32;
    const dash = e.state === 'candidate' ? ' stroke-dasharray="6 4"' : '';
    return '<g><title>' + escapeHtml(e.reason) + '</title><path d="M268 ' + left.get(e.from) +
      ' C330 ' + left.get(e.from) + ' 332 ' + y + ' 380 ' + y + ' H500 C548 ' + y +
      ' 550 ' + right.get(e.to) + ' 610 ' + right.get(e.to) + '" fill="none" stroke="#49747a"' + dash +
      ' marker-end="url(#arrow)"/><text x="440" y="' + (y - 6) + '" text-anchor="middle">' +
      label(e.kind, 12) + '</text></g>';
  }).join('');
  return '<section id="graph"><h2>관계 그래프</h2>전체 ' + view.relations.length + '개 관계 중 처음 ' +
    edges.length + '개를 표시합니다. 점선은 후보이며 화살표는 관계의 방향입니다.' +
    '<div class="table"><svg width="880" height="' + (edges.length * 64) + '" aria-label="항목 간 관계">' +
    '<defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">' +
    '<path d="M0 0 L8 4 L0 8 Z" fill="#49747a"/></marker></defs>' +
    paths + nodes(left, 14) + nodes(right, 612) + '</svg></div></section>';
}
