import type {
  EvidenceRef,
  ExplanationFile,
  ScopeSearch,
} from '@unfold-lens/core';
import { scanSecretPatterns, type SecretWarning } from '@unfold-lens/store';
import {
  behaviorAnchorId,
  evidenceAnchorId,
  lookupReportSnippet,
  selectReportEvidence,
  specAnchorId,
  type BehaviorView,
  type EntryGroup,
  type EvidenceSummary,
  type ExplorerViewModel,
  type RenderReportOptions,
  type ReportSnippetsMap,
  type SpecEntry,
} from './view-model.js';

/** HTML 본문 및 속성 값용 엄격한 XSS 이스케이프. */
export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('`', '&#96;');
}

/** `<script type="application/json">` 내부에 안전하게 JSON을 내장하기 위한 이스케이프 (`</script>` 탈출 방지). */
export function safeJsonForScriptTag(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

/** 외부 URL은 `http:` / `https:`만 허용해 `javascript:` 등 XSS 경로를 차단한다. */
function safeExternalUrl(rawUrl: string | undefined): string | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/** 정적 리포트 출력 텍스트에서 흔한 비밀 토큰 패턴을 탐지한다 (`UL-SAFE-002`). */
export function scanReportSecrets(content: string, reportPath?: string): readonly SecretWarning[] {
  return scanSecretPatterns(content, reportPath !== undefined ? { path: reportPath } : {});
}

function renderEvidenceLink(
  id: string,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
  basis?: string,
): string {
  const summary = evidenceIndex[id];
  const anchor = evidenceAnchorId(id);
  const label = summary ? summary.label : id;
  const basisBadge = basis ? `<span class="badge badge-basis">${escapeHtml(basis)}</span> ` : '';
  return `<a class="ref-link" href="#${anchor}">${basisBadge}<code>${escapeHtml(id.slice(0, 15))}</code> <span class="ref-label">${escapeHtml(label)}</span></a>`;
}

function renderEvidenceRefs(
  refs: readonly EvidenceRef[] | undefined,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  if (!refs || refs.length === 0) return '<span class="muted">없음</span>';
  return `<ul class="inline-refs">${refs
    .map(ref => `<li>${renderEvidenceLink(ref.id, evidenceIndex, ref.basis)}</li>`)
    .join('')}</ul>`;
}

function renderEntryGroup(
  group: EntryGroup,
  behaviorMap: ReadonlyMap<string, BehaviorView>,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  const desc = group.description
    ? `<p class="muted">${escapeHtml(group.description)}</p>`
    : '';
  const items = group.behaviorIds
    .map(bId => {
      const b = behaviorMap.get(bId);
      const label = b ? `${b.label} (${b.id})` : bId;
      return `<li><a href="#${behaviorAnchorId(bId)}">${escapeHtml(label)}</a></li>`;
    })
    .join('');
  const runLinks =
    group.runIds && group.runIds.length > 0
      ? `<div class="muted">실행 기록: ${group.runIds
          .map(rid => renderEvidenceLink(rid, evidenceIndex))
          .join(', ')}</div>`
      : '';
  return `<div class="entry-group"><h4>${escapeHtml(group.label)} <span class="count">(${group.behaviorIds.length})</span></h4>${desc}<ul>${items}</ul>${runLinks}</div>`;
}

function renderSearchList(title: string, searches: readonly ScopeSearch[]): string {
  if (searches.length === 0) {
    return `<p class="muted">${escapeHtml(title)}: 기록된 탐색 범위 없음</p>`;
  }
  const rows = searches
    .map(
      search =>
        `<tr><td><span class="badge badge-search-${escapeHtml(search.state)}">${escapeHtml(search.state)}</span></td><td>${escapeHtml(search.planned.join(', ') || '(없음)')}</td><td>${escapeHtml(search.inspected.join(', ') || '(없음)')}</td></tr>`,
    )
    .join('');
  return `<h5>${escapeHtml(title)}</h5><table class="data-table"><thead><tr><th>상태</th><th>예정 범위 (planned)</th><th>확인 범위 (inspected)</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBehaviorCard(
  behavior: BehaviorView,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
  specIdSet: ReadonlySet<string>,
): string {
  const anchor = behaviorAnchorId(behavior.id);
  const sharedCodeSet = new Set(behavior.sharedCodeIds);

  const conditionHtml = behavior.condition
    ? `<p class="meta"><strong>조건:</strong> ${escapeHtml(behavior.condition)}</p>`
    : '';
  const originHtml = behavior.origin
    ? `<p class="meta"><strong>발견 출처:</strong> ${escapeHtml(behavior.origin.kind)}${
        behavior.origin.recordId
          ? ` (${renderEvidenceLink(behavior.origin.recordId, evidenceIndex)})`
          : ''
      }${behavior.origin.note ? ` — ${escapeHtml(behavior.origin.note)}` : ''}</p>`
    : '';

  // 모순 판정 경고 (conformanceConflicts)
  const conflictsHtml =
    behavior.conformanceConflicts.length > 0
      ? `<div class="conflict-box"><h5>명세 부합 판정 충돌 (conformanceConflicts: ${behavior.conformanceConflicts.length}건)</h5><ul>${behavior.conformanceConflicts
          .map(conflict => {
            const specHref = specIdSet.has(conflict.specificationId)
              ? `<a href="#${specAnchorId(conflict.specificationId)}"><code>${escapeHtml(conflict.specificationId.slice(0, 15))}</code></a>`
              : renderEvidenceLink(conflict.specificationId, evidenceIndex);
            const platformLabel = conflict.platform
              ? escapeHtml(conflict.platform)
              : '플랫폼 무관';
            const passLinks = conflict.passVerificationIds
              .map(id => renderEvidenceLink(id, evidenceIndex, 'verdict'))
              .join(', ');
            const failLinks = conflict.failVerificationIds
              .map(id => renderEvidenceLink(id, evidenceIndex, 'verdict'))
              .join(', ');
            return `<li>명세 ${specHref} | 조건: <strong>${escapeHtml(conflict.condition)}</strong> | 플랫폼: <code>${platformLabel}</code> — pass: [${passLinks}] vs fail: [${failLinks}]</li>`;
          })
          .join('')}</ul></div>`
      : '';

  // 명세 부합(conformance) 표
  const conformanceHtml =
    behavior.conformance.length > 0
      ? `<h5>명세 부합 판정 (conformance — specification 기준)</h5><table class="data-table"><thead><tr><th>결과</th><th>명세 조항</th><th>적용 조건</th><th>플랫폼</th><th>판정 레코드</th></tr></thead><tbody>${behavior.conformance
          .map(item => {
            const specCell = specIdSet.has(item.specificationId)
              ? `<a href="#${specAnchorId(item.specificationId)}">${escapeHtml(evidenceIndex[item.specificationId]?.label ?? item.specificationId)}</a>`
              : renderEvidenceLink(item.specificationId, evidenceIndex, 'spec');
            return `<tr><td><span class="badge badge-conf-${escapeHtml(item.outcome)}">${escapeHtml(item.outcome)}</span></td><td>${specCell}</td><td>${escapeHtml(item.condition)}</td><td><code>${escapeHtml(item.platform ?? '(미지정)')}</code></td><td>${renderEvidenceLink(item.verificationId, evidenceIndex, 'verdict')}</td></tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">명세 부합 판정 (conformance): 없음</p>';

  // test / parity 검증 판정 표 (conformance와 엄격 분리)
  const nonSpecVerdicts = behavior.verifications.filter(v => v.criterion.kind !== 'specification');
  const testParityHtml =
    nonSpecVerdicts.length > 0
      ? `<h5>테스트·기준값 판정 (verifications — test / parity, 명세 부합과 별개)</h5><table class="data-table"><thead><tr><th>기준 종류</th><th>결과</th><th>기준 설명</th><th>조건</th><th>플랫폼</th><th>판정 레코드</th></tr></thead><tbody>${nonSpecVerdicts
          .map(verdict => {
            const critLabel =
              verdict.criterion.kind === 'specification'
                ? verdict.criterion.specificationId
                : verdict.criterion.label;
            return `<tr><td><span class="badge badge-neutral">${escapeHtml(verdict.criterion.kind)}</span></td><td><span class="badge badge-outcome-${escapeHtml(verdict.outcome)}">${escapeHtml(verdict.outcome)}</span></td><td>${escapeHtml(critLabel)}</td><td>${escapeHtml(verdict.condition)}</td><td><code>${escapeHtml(verdict.platform ?? '(미지정)')}</code></td><td>${renderEvidenceLink(verdict.id, evidenceIndex, 'verdict')}</td></tr>`;
          })
          .join('')}</tbody></table>`
      : '<p class="muted">테스트·기준값 판정 (test/parity): 없음</p>';

  // 검증 정의 실행 상태 (checks[])
  const checksHtml =
    behavior.checks.length > 0
      ? `<h5>검증 정의 실행 상태 (checks)</h5><ul>${behavior.checks
          .map(
            check =>
              `<li><span class="badge badge-check-${escapeHtml(check.state)}">${escapeHtml(check.state)}</span> ${renderEvidenceLink(check.definitionId, evidenceIndex, 'code')}${
                check.verificationIds.length > 0
                  ? ` — 판정: ${check.verificationIds
                      .map(vid => renderEvidenceLink(vid, evidenceIndex, 'verdict'))
                      .join(', ')}`
                  : ''
              }</li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">연결된 검증 정의 (checks): 없음</p>';

  // 형식 증명 (proofs[])
  const proofsHtml =
    behavior.proofs.length > 0
      ? `<h5>형식 증명 (proofs)</h5><ul>${behavior.proofs
          .map(proof => `<li>${renderEvidenceLink(proof.id, evidenceIndex, 'proof')}</li>`)
          .join('')}</ul>`
      : '';

  // 고유 구현/근거 연결 먼저 노출, 공통 구현(sharedCodeIds)은 기본 접힘 (<details>, UL-UI-004)
  const uniqueLinks = behavior.links.filter(link => !sharedCodeSet.has(link.targetId));
  const sharedLinks = behavior.links.filter(link => sharedCodeSet.has(link.targetId));

  const renderLinkRow = (link: BehaviorView['links'][number]): string => {
    const targetCell =
      link.kind === 'specification' && specIdSet.has(link.targetId)
        ? `<a href="#${specAnchorId(link.targetId)}">${escapeHtml(evidenceIndex[link.targetId]?.label ?? link.targetId)}</a> (${renderEvidenceLink(link.targetId, evidenceIndex)})`
        : renderEvidenceLink(link.targetId, evidenceIndex);
    return `<tr><td><span class="badge badge-neutral">${escapeHtml(link.kind)}</span></td><td><span class="badge badge-conf-${escapeHtml(link.confidence)}">${escapeHtml(link.confidence)}</span></td><td>${targetCell}</td><td>${escapeHtml(link.reason)}</td></tr>`;
  };

  const uniqueLinksHtml =
    uniqueLinks.length > 0
      ? `<h5>동작 고유 연결 (${uniqueLinks.length}건)</h5><table class="data-table"><thead><tr><th>종류</th><th>신뢰도</th><th>대상</th><th>이유</th></tr></thead><tbody>${uniqueLinks
          .map(renderLinkRow)
          .join('')}</tbody></table>`
      : '<p class="muted">동작 고유 연결: 없음</p>';

  const sharedCodeHtml =
    behavior.sharedCodeIds.length > 0 || sharedLinks.length > 0
      ? `<details class="shared-code" data-shared-code="true"><summary>공통 구현 코드 및 공유 연결 (${behavior.sharedCodeIds.length}개 코드, 기본 접힘 — UL-UI-004)</summary><div class="shared-code-body">${
          behavior.sharedCodeIds.length > 0
            ? `<ul>${behavior.sharedCodeIds
                .map(codeId => `<li>${renderEvidenceLink(codeId, evidenceIndex, 'code')}</li>`)
                .join('')}</ul>`
            : ''
        }${
          sharedLinks.length > 0
            ? `<table class="data-table"><thead><tr><th>종류</th><th>신뢰도</th><th>대상</th><th>이유</th></tr></thead><tbody>${sharedLinks
                .map(renderLinkRow)
                .join('')}</tbody></table>`
            : ''
        }</div></details>`
      : '';

  const searchesHtml = `<div class="searches-grid">${renderSearchList(
    '명세 탐색 범위 (specificationSearches)',
    behavior.specificationSearches,
  )}${renderSearchList(
    '구현 탐색 범위 (implementationSearches)',
    behavior.implementationSearches,
  )}</div>`;

  return `<article id="${anchor}" class="card behavior-card" data-behavior-id="${escapeHtml(behavior.id)}" data-spec="${escapeHtml(behavior.specification)}" data-impl="${escapeHtml(behavior.implementation)}" data-conf="${escapeHtml(behavior.conformanceSummary)}" data-search-text="${escapeHtml(`${behavior.id} ${behavior.label} ${behavior.condition ?? ''}`.toLowerCase())}">
  <header class="card-header">
    <div>
      <h3>${escapeHtml(behavior.label)} <code class="slug">${escapeHtml(behavior.id)}</code></h3>
      ${conditionHtml}${originHtml}
    </div>
    <div class="axis-badges">
      <span class="badge badge-spec-${escapeHtml(behavior.specification)}">명세: ${escapeHtml(behavior.specification)}</span>
      <span class="badge badge-impl-${escapeHtml(behavior.implementation)}">구현: ${escapeHtml(behavior.implementation)}</span>
      <span class="badge badge-conf-${escapeHtml(behavior.conformanceSummary)}">부합: ${escapeHtml(behavior.conformanceSummary)}</span>
      <span class="badge badge-neutral">검증 정의: ${behavior.checks.length}건</span>
    </div>
  </header>
  ${conflictsHtml}
  ${conformanceHtml}
  ${testParityHtml}
  ${checksHtml}
  ${proofsHtml}
  ${uniqueLinksHtml}
  ${sharedCodeHtml}
  ${searchesHtml}
</article>`;
}

function renderSpecCard(
  spec: SpecEntry,
  behaviorMap: ReadonlyMap<string, BehaviorView>,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  const anchor = specAnchorId(spec.specificationId);
  const extUrl = safeExternalUrl(spec.url);
  const extHtml = extUrl
    ? ` · <a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">외부 링크</a>`
    : '';
  const metaParts: string[] = [];
  if (spec.specId) metaParts.push(`specId=${spec.specId}`);
  if (spec.specRevision !== undefined) metaParts.push(`rev=${spec.specRevision}`);
  if (spec.path) {
    metaParts.push(
      `${spec.path}${spec.lines ? `#L${spec.lines[0]}-L${spec.lines[1]}` : ''}`,
    );
  }
  if (spec.section) metaParts.push(`§${spec.section}`);

  const behaviorLinks = spec.links
    .map(link => {
      const b = behaviorMap.get(link.behaviorId);
      const label = b ? `${b.label} (${b.id})` : link.behaviorId;
      return `<li><a href="#${behaviorAnchorId(link.behaviorId)}">${escapeHtml(label)}</a> <span class="badge badge-conf-${escapeHtml(link.confidence)}">${escapeHtml(link.confidence)}</span> — ${escapeHtml(link.reason)}</li>`;
    })
    .join('');

  const confHtml =
    spec.conformance.length > 0
      ? `<ul>${spec.conformance
          .map(
            item =>
              `<li><a href="#${behaviorAnchorId(item.behaviorId)}">${escapeHtml(item.behaviorId)}</a>: <span class="badge badge-conf-${escapeHtml(item.outcome)}">${escapeHtml(item.outcome)}</span> (${escapeHtml(item.condition)}${item.platform ? `, ${escapeHtml(item.platform)}` : ''}) — ${renderEvidenceLink(item.verificationId, evidenceIndex, 'verdict')}</li>`,
          )
          .join('')}</ul>`
      : '<p class="muted">이 명세 조항에 대한 명세 부합 판정 없음</p>';

  return `<article id="${anchor}" class="card spec-card">
  <h3>${escapeHtml(spec.label)}${spec.hasConflict ? ' <span class="badge badge-conf-conflict">충돌 존재</span>' : ''}</h3>
  <p class="meta">${escapeHtml(metaParts.join(' · ') || spec.specificationId)} · 근거 원본: ${renderEvidenceLink(spec.specificationId, evidenceIndex, 'spec')}${extHtml}</p>
  <h5>연결된 동작 (역방향 색인)</h5>
  <ul>${behaviorLinks}</ul>
  <h5>명세 부합 판정</h5>
  ${confHtml}
</article>`;
}

function renderExplanationCard(
  explanation: ExplanationFile,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  const behaviorTags =
    explanation.behaviorIds && explanation.behaviorIds.length > 0
      ? `<p class="meta">관련 동작: ${explanation.behaviorIds
          .map(bId => `<a href="#${behaviorAnchorId(bId)}"><code>${escapeHtml(bId)}</code></a>`)
          .join(', ')}</p>`
      : '';

  const sentencesHtml = `<ol class="sentence-list">${explanation.sentences
    .map(sentence => {
      const evHtml =
        sentence.evidence.length > 0
          ? `<div class="sentence-refs"><strong>근거:</strong> ${renderEvidenceRefs(sentence.evidence, evidenceIndex)}</div>`
          : '';
      const againstHtml =
        sentence.against && sentence.against.length > 0
          ? `<div class="sentence-against"><strong>반박/상충 근거:</strong> ${renderEvidenceRefs(sentence.against, evidenceIndex)}</div>`
          : '';
      const unknownHtml = sentence.unknown
        ? `<div class="sentence-unknown"><strong>미확인·한계:</strong> ${escapeHtml(sentence.unknown)}</div>`
        : '';
      return `<li><p>${escapeHtml(sentence.text)}</p>${evHtml}${againstHtml}${unknownHtml}</li>`;
    })
    .join('')}</ol>`;

  const comparisonsHtml = (explanation.comparisons ?? [])
    .map(table => {
      const headers = table.columns
        .map(col => {
          const runHtml = col.runId
            ? `<div class="muted">${renderEvidenceLink(col.runId, evidenceIndex, 'run')}</div>`
            : '';
          return `<th>${escapeHtml(col.label)}${runHtml}</th>`;
        })
        .join('');
      const bodyRows = table.rows
        .map(row => {
          const cells = table.columns
            .map(col => {
              const cell = row.cells[col.id];
              if (!cell) return '<td class="muted">—</td>';
              const evPart =
                cell.evidence.length > 0
                  ? renderEvidenceRefs(cell.evidence, evidenceIndex)
                  : '';
              const unkPart = cell.unknown
                ? `<div class="cell-unknown">미확인: ${escapeHtml(cell.unknown)}</div>`
                : '';
              return `<td><div>${escapeHtml(cell.text)}</div>${evPart}${unkPart}</td>`;
            })
            .join('');
          return `<tr><th>${escapeHtml(row.label)}</th>${cells}</tr>`;
        })
        .join('');
      return `<div class="comparison-block"><h4>${escapeHtml(table.title)}</h4><table class="data-table"><thead><tr><th>항목</th>${headers}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
    })
    .join('');

  const diagramsHtml = (explanation.diagrams ?? [])
    .map(diagram => {
      const nodesHtml = diagram.nodes
        .map(
          node =>
            `<li><code>${escapeHtml(node.id)}</code>: <strong>${escapeHtml(node.label)}</strong>${
              node.evidence && node.evidence.length > 0
                ? ` — ${renderEvidenceRefs(node.evidence, evidenceIndex)}`
                : ''
            }</li>`,
        )
        .join('');
      const edgesHtml = diagram.edges
        .map(
          edge =>
            `<li${edge.diverged ? ' class="edge-diverged"' : ''}><code>${escapeHtml(edge.from)}</code> → <code>${escapeHtml(edge.to)}</code>${
              edge.label ? ` [${escapeHtml(edge.label)}]` : ''
            }${edge.diverged ? ' <span class="badge badge-conf-conflict">분기 지점</span>' : ''}${
              edge.evidence && edge.evidence.length > 0
                ? ` — ${renderEvidenceRefs(edge.evidence, evidenceIndex)}`
                : ''
            }</li>`,
        )
        .join('');
      return `<div class="diagram-block"><h4>${escapeHtml(diagram.title)} <span class="badge badge-neutral">${escapeHtml(diagram.kind)}</span></h4><h5>노드</h5><ul>${nodesHtml}</ul><h5>간선</h5><ul>${edgesHtml}</ul></div>`;
    })
    .join('');

  return `<article class="card explanation-card">
  <h3>${escapeHtml(explanation.title)}</h3>
  ${behaviorTags}
  ${sentencesHtml}
  ${comparisonsHtml}
  ${diagramsHtml}
</article>`;
}

function renderEvidenceCard(
  ev: EvidenceSummary,
  snippets: ReportSnippetsMap | undefined,
  maxSnippetChars: number,
  specIdSet: ReadonlySet<string>,
): string {
  const anchor = evidenceAnchorId(ev.id);
  const sharedBadge = ev.isSharedCode
    ? ' <span class="badge badge-shared">공통 구현 (sharedCodeIds)</span>'
    : '';
  const specBacklink = specIdSet.has(ev.id)
    ? ` · <a href="#${specAnchorId(ev.id)}">명세 역방향 색인 보기</a>`
    : '';
  const extUrl = safeExternalUrl(ev.url);
  const extHtml = extUrl
    ? ` · <a href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">원본 URL</a>`
    : '';
  const fromHtml = ev.from
    ? `<p class="meta"><strong>산출 출처 (from):</strong> <a href="#${evidenceAnchorId(ev.from)}"><code>${escapeHtml(ev.from)}</code></a></p>`
    : '';
  const limitsHtml =
    ev.limits.length > 0
      ? `<div class="limits-box"><strong>관측 한계 (limits):</strong><ul>${ev.limits
          .map(lim => `<li>${escapeHtml(lim)}</li>`)
          .join('')}</ul></div>`
      : '';
  const refBehaviorsHtml =
    ev.referencedByBehaviorIds.length > 0
      ? `<p class="meta"><strong>참조 동작 (역방향):</strong> ${ev.referencedByBehaviorIds
          .map(bId => `<a href="#${behaviorAnchorId(bId)}"><code>${escapeHtml(bId)}</code></a>`)
          .join(', ')}</p>`
      : '';
  const refExpsHtml =
    ev.referencedByExplanationTitles.length > 0
      ? `<p class="meta"><strong>참조 설명:</strong> ${ev.referencedByExplanationTitles
          .map(title => escapeHtml(title))
          .join(', ')}</p>`
      : '';

  const snippet = lookupReportSnippet(snippets, ev.id, maxSnippetChars);
  let snippetHtml = '';
  if (snippet !== null) {
    if (snippet.encoding === 'binary') {
      snippetHtml = `<div class="binary-meta"><strong>바이너리 파일 메타 요약:</strong> encoding=<code>binary</code>, byteLength=<code>${snippet.byteLength ?? 0}</code>, sha256=<code>${escapeHtml(snippet.sha256 ?? '')}</code></div>`;
    } else {
      const truncNote = snippet.truncated
        ? '\n... (일부 구간만 인용됨 — 전체 원본은 지연 슬라이스 API로 조회)'
        : '';
      snippetHtml = `<pre class="snippet"><code>${escapeHtml((snippet.text ?? '') + truncNote)}</code></pre>`;
    }
  }

  return `<article id="${anchor}" class="card evidence-card${ev.isSharedCode ? ' is-shared-code' : ''}">
  <h4><span class="badge badge-neutral">${escapeHtml(ev.kind)}</span> <code>${escapeHtml(ev.id)}</code>${sharedBadge}</h4>
  <p class="meta"><strong>위치:</strong> ${escapeHtml(ev.location)}${specBacklink}${extHtml}</p>
  ${fromHtml}
  ${refBehaviorsHtml}
  ${refExpsHtml}
  ${limitsHtml}
  ${snippetHtml}
</article>`;
}

const REPORT_CSS = `
:root {
  color-scheme: light;
  --bg: #f8fafc;
  --card: #ffffff;
  --border: #cbd5e1;
  --text: #0f172a;
  --muted: #475569;
  --accent: #1d4ed8;
  --ok-bg: #dcfce7;
  --ok-fg: #166534;
  --warn-bg: #fef3c7;
  --warn-fg: #92400e;
  --err-bg: #fee2e2;
  --err-fg: #991b1b;
  --unk-bg: #e2e8f0;
  --unk-fg: #334155;
  --conflict-bg: #fce7f3;
  --conflict-fg: #9d174d;
}
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: var(--bg); color: var(--text); line-height: 1.5; }
main { max-width: 1200px; margin: 0 auto; padding: 24px; }
h1, h2, h3, h4, h5 { margin: 0 0 8px 0; }
h2 { margin-top: 32px; padding-bottom: 6px; border-bottom: 2px solid var(--border); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; background: #f1f5f9; padding: 1px 4px; border-radius: 3px; }
.muted { color: var(--muted); font-size: 0.92em; }
.card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 16px; margin-bottom: 16px; }
.card-header { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 12px; align-items: flex-start; margin-bottom: 12px; }
.dashboard-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin: 16px 0; }
.axis-card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
.axis-card ul { list-style: none; padding: 0; margin: 6px 0 0 0; }
.axis-card li { display: flex; justify-content: space-between; padding: 2px 0; }
.entries-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 12px; }
.entry-group { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px; }
.filter-bar { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px; margin: 16px 0; }
.filter-bar input, .filter-bar select { padding: 6px 8px; border: 1px solid var(--border); border-radius: 4px; font-size: 0.92em; }
.badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 0.8em; font-weight: 600; }
.badge-neutral, .badge-basis { background: var(--unk-bg); color: var(--unk-fg); }
.badge-shared { background: #ede9fe; color: #5b21b6; }
.badge-spec-linked, .badge-impl-linked, .badge-conf-pass, .badge-outcome-pass, .badge-check-executed, .badge-conf-confirmed, .badge-search-complete { background: var(--ok-bg); color: var(--ok-fg); }
.badge-spec-unconfirmed, .badge-impl-unconfirmed, .badge-conf-inferred, .badge-search-partial, .badge-check-not-run, .badge-outcome-not-run { background: var(--warn-bg); color: var(--warn-fg); }
.badge-conf-fail, .badge-outcome-fail, .badge-search-failed { background: var(--err-bg); color: var(--err-fg); }
.badge-conf-conflict { background: var(--conflict-bg); color: var(--conflict-fg); }
.badge-spec-not-found-in-scope, .badge-impl-not-found-in-scope, .badge-spec-unknown, .badge-impl-unknown, .badge-conf-none, .badge-check-unknown { background: var(--unk-bg); color: var(--unk-fg); }
.axis-badges { display: flex; flex-wrap: wrap; gap: 6px; }
.data-table { width: 100%; border-collapse: collapse; margin: 8px 0 12px 0; font-size: 0.92em; }
.data-table th, .data-table td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
.data-table th { background: #f1f5f9; }
.conflict-box { background: var(--conflict-bg); border: 1px solid #f472b6; border-radius: 6px; padding: 10px 12px; margin-bottom: 12px; color: var(--conflict-fg); }
.limits-box, .sentence-unknown, .cell-unknown { background: var(--warn-bg); border-left: 3px solid #d97706; padding: 6px 10px; margin-top: 6px; font-size: 0.9em; }
.sentence-against { background: var(--err-bg); border-left: 3px solid #dc2626; padding: 6px 10px; margin-top: 6px; font-size: 0.9em; }
.shared-code { background: #f8fafc; border: 1px dashed var(--border); border-radius: 6px; padding: 8px 12px; margin: 10px 0; }
.shared-code summary { cursor: pointer; font-weight: 600; color: var(--muted); }
.inline-refs { list-style: none; padding: 0; margin: 4px 0 0 0; display: flex; flex-wrap: wrap; gap: 6px; }
.snippet { background: #0f172a; color: #f8fafc; padding: 12px; border-radius: 6px; overflow-x: auto; font-size: 0.86em; }
.snippet code { background: transparent; color: inherit; padding: 0; }
.binary-meta { background: #f1f5f9; border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; font-size: 0.9em; }
.edge-diverged { font-weight: 600; }
.searches-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 12px; margin-top: 10px; }
.meta { margin: 4px 0; font-size: 0.92em; }
.hidden { display: none !important; }
`;

const REPORT_JS = `
(function () {
  var q = document.getElementById('filter-query');
  var spec = document.getElementById('filter-spec');
  var impl = document.getElementById('filter-impl');
  var conf = document.getElementById('filter-conf');
  var countEl = document.getElementById('filter-visible-count');
  var cards = Array.prototype.slice.call(document.querySelectorAll('.behavior-card'));
  function applyFilters() {
    var needle = q ? q.value.trim().toLowerCase() : '';
    var sVal = spec ? spec.value : '';
    var iVal = impl ? impl.value : '';
    var cVal = conf ? conf.value : '';
    var visible = 0;
    for (var i = 0; i < cards.length; i++) {
      var card = cards[i];
      var text = card.getAttribute('data-search-text') || '';
      var ok = (!needle || text.indexOf(needle) !== -1)
        && (!sVal || card.getAttribute('data-spec') === sVal)
        && (!iVal || card.getAttribute('data-impl') === iVal)
        && (!cVal || card.getAttribute('data-conf') === cVal);
      card.classList.toggle('hidden', !ok);
      if (ok) visible += 1;
    }
    if (countEl) countEl.textContent = String(visible) + ' / ' + String(cards.length);
  }
  if (q) q.addEventListener('input', applyFilters);
  if (spec) spec.addEventListener('change', applyFilters);
  if (impl) impl.addEventListener('change', applyFilters);
  if (conf) conf.addEventListener('change', applyFilters);
  applyFilters();
})();
`;

/**
 * 외부 UI 프레임워크 의존성 없이 오프라인 자체 완결 HTML 정적 리포트를 생성한다 (`UL-UI-001`, `UL-UI-003`, `UL-UI-004`, `UL-UI-005`, `UL-UI-006`).
 * - 모든 대상 텍스트·스니펫·경로·내장 JSON에 엄격한 XSS 이스케이프를 적용한다.
 * - 인용된 짧은 스니펫만 내장하고 대용량 원본을 통째로 인라인하지 않는다.
 */
export function renderStaticHtml(
  viewModel: ExplorerViewModel,
  snippets?: ReportSnippetsMap,
  options: RenderReportOptions = {},
): string {
  const maxSnippetChars = options.maxSnippetChars ?? 2048;
  const embedViewModelJson = options.embedViewModelJson ?? true;

  const behaviorMap = new Map(viewModel.behaviors.map(b => [b.id, b]));
  const specIdSet = new Set(viewModel.entries.bySpecification.map(s => s.specificationId));
  const counts = viewModel.statusCounts;

  const dashboardHtml = `<section id="status-summary">
  <h2>4축 완결성 현황 (비병합 — 단일 점수로 합치지 않음)</h2>
  <p class="muted">전체 동작: <strong>${counts.behaviorsTotal}</strong> · 검토 문제(issues): <strong>${counts.issuesCount}</strong> · 공통 구현 코드(sharedCodeIds): <strong>${viewModel.sharedCodeIds.length}</strong></p>
  <div class="dashboard-grid">
    <div class="axis-card">
      <h4>명세 연결 (specification)</h4>
      <ul>
        <li><span>linked</span><strong>${counts.specification.linked}</strong></li>
        <li><span>unconfirmed</span><strong>${counts.specification.unconfirmed}</strong></li>
        <li><span>not-found-in-scope</span><strong>${counts.specification['not-found-in-scope']}</strong></li>
        <li><span>unknown</span><strong>${counts.specification.unknown}</strong></li>
      </ul>
    </div>
    <div class="axis-card">
      <h4>구현 연결 (implementation)</h4>
      <ul>
        <li><span>linked</span><strong>${counts.implementation.linked}</strong></li>
        <li><span>unconfirmed</span><strong>${counts.implementation.unconfirmed}</strong></li>
        <li><span>not-found-in-scope</span><strong>${counts.implementation['not-found-in-scope']}</strong></li>
        <li><span>unknown</span><strong>${counts.implementation.unknown}</strong></li>
      </ul>
    </div>
    <div class="axis-card">
      <h4>명세 부합 (conformance)</h4>
      <ul>
        <li><span>pass</span><strong>${counts.conformance.pass}</strong></li>
        <li><span>fail</span><strong>${counts.conformance.fail}</strong></li>
        <li><span>conflict</span><strong>${counts.conformance.conflict}</strong></li>
        <li><span>none</span><strong>${counts.conformance.none}</strong></li>
      </ul>
    </div>
  </div>
</section>`;

  const entriesHtml = `<section id="entries">
  <h2>4대 진입점 (기능 · 시나리오 · 명세 · 결과/질문)</h2>
  <div class="entries-grid">
    <div>
      <h3>1. 기능별 (byFeature)</h3>
      ${
        viewModel.entries.byFeature.length > 0
          ? viewModel.entries.byFeature
              .map(g => renderEntryGroup(g, behaviorMap, viewModel.evidenceIndex))
              .join('')
          : '<p class="muted">등록된 기능 없음</p>'
      }
    </div>
    <div>
      <h3>2. 시나리오별 (byScenario)</h3>
      ${
        viewModel.entries.byScenario.length > 0
          ? viewModel.entries.byScenario
              .map(g => renderEntryGroup(g, behaviorMap, viewModel.evidenceIndex))
              .join('')
          : '<p class="muted">기록된 실행 시나리오 없음</p>'
      }
    </div>
    <div>
      <h3>3. 명세별 (bySpecification)</h3>
      ${
        viewModel.entries.bySpecification.length > 0
          ? viewModel.entries.bySpecification
              .map(
                spec =>
                  `<div class="entry-group"><h4><a href="#${specAnchorId(spec.specificationId)}">${escapeHtml(spec.label)}</a> <span class="count">(${spec.behaviorIds.length})</span>${spec.hasConflict ? ' <span class="badge badge-conf-conflict">conflict</span>' : ''}</h4><ul>${spec.behaviorIds
                    .map(
                      bId =>
                        `<li><a href="#${behaviorAnchorId(bId)}">${escapeHtml(behaviorMap.get(bId)?.label ?? bId)}</a></li>`,
                    )
                    .join('')}</ul></div>`,
              )
              .join('')
          : '<p class="muted">연결된 명세 조항 없음</p>'
      }
    </div>
    <div>
      <h3>4. 결과·질문별 (byQuestionOrOutcome)</h3>
      ${
        viewModel.entries.byQuestionOrOutcome.length > 0
          ? viewModel.entries.byQuestionOrOutcome
              .map(g => renderEntryGroup(g, behaviorMap, viewModel.evidenceIndex))
              .join('')
          : '<p class="muted">분류된 결과 항목 없음</p>'
      }
    </div>
  </div>
</section>`;

  const filterBarHtml = `<div class="filter-bar" role="search">
  <label>검색 <input id="filter-query" type="search" placeholder="동작 ID / 이름"></label>
  <label>명세 <select id="filter-spec"><option value="">전체</option><option value="linked">linked</option><option value="unconfirmed">unconfirmed</option><option value="not-found-in-scope">not-found-in-scope</option><option value="unknown">unknown</option></select></label>
  <label>구현 <select id="filter-impl"><option value="">전체</option><option value="linked">linked</option><option value="unconfirmed">unconfirmed</option><option value="not-found-in-scope">not-found-in-scope</option><option value="unknown">unknown</option></select></label>
  <label>명세 부합 <select id="filter-conf"><option value="">전체</option><option value="pass">pass</option><option value="fail">fail</option><option value="conflict">conflict</option><option value="none">none</option></select></label>
  <span class="muted">표시 중: <strong id="filter-visible-count"></strong></span>
</div>`;

  const behaviorsHtml = `<section id="behaviors">
  <h2>동작별 상세 검토 (${viewModel.behaviors.length})</h2>
  ${filterBarHtml}
  ${
    viewModel.behaviors.length > 0
      ? viewModel.behaviors
          .map(b => renderBehaviorCard(b, viewModel.evidenceIndex, specIdSet))
          .join('\n')
      : '<p class="muted">검토할 동작이 없다.</p>'
  }
</section>`;

  const specsHtml = `<section id="specifications">
  <h2>명세 조항별 역방향 색인 (${viewModel.entries.bySpecification.length})</h2>
  ${
    viewModel.entries.bySpecification.length > 0
      ? viewModel.entries.bySpecification
          .map(spec => renderSpecCard(spec, behaviorMap, viewModel.evidenceIndex))
          .join('\n')
      : '<p class="muted">연결된 명세 조항이 없다.</p>'
  }
</section>`;

  const explanationsHtml = `<section id="explanations">
  <h2>동작 설명 (${viewModel.explanations.length})</h2>
  ${
    viewModel.explanations.length > 0
      ? viewModel.explanations
          .map(exp => renderExplanationCard(exp, viewModel.evidenceIndex))
          .join('\n')
      : '<p class="muted">등록된 설명 파일이 없다.</p>'
  }
</section>`;

  const selectedEvidence = selectReportEvidence(viewModel, specIdSet, options);
  const evidenceValues = selectedEvidence.displayed;
  const omittedBannerHtml =
    selectedEvidence.omittedUnreferencedCount > 0
      ? `<p class="muted"><strong>참고:</strong> 동작·명세·설명에 연결되지 않은 정적 <code>code</code>/<code>index</code> 레코드 <strong>${selectedEvidence.omittedUnreferencedCount}</strong>건(전체 ${selectedEvidence.totalCount}건 중)은 리포트 경량화를 위해 생략했다. 전체 레코드는 <code>unfold-lens serve</code>(<code>/api/v1</code>) 또는 <code>unfold-lens report --all-evidence</code>로 조회할 수 있다.</p>`
      : '';
  const evidenceHtml = `<section id="evidence">
  <h2>근거 레코드 색인 (${evidenceValues.length}${selectedEvidence.omittedUnreferencedCount > 0 ? ` / 전체 ${selectedEvidence.totalCount}` : ''})</h2>
  ${omittedBannerHtml}
  ${
    evidenceValues.length > 0
      ? evidenceValues
          .map(ev => renderEvidenceCard(ev, snippets, maxSnippetChars, specIdSet))
          .join('\n')
      : '<p class="muted">표시할 근거 레코드가 없다.</p>'
  }
</section>`;

  const issuesHtml = `<section id="issues">
  <h2>검토 문제 (issues: ${viewModel.issues.length})</h2>
  ${
    viewModel.issues.length > 0
      ? `<table class="data-table"><thead><tr><th>linkId</th><th>problem</th></tr></thead><tbody>${viewModel.issues
          .map(
            issue =>
              `<tr><td><code>${escapeHtml(issue.linkId)}</code></td><td><span class="badge badge-conf-fail">${escapeHtml(issue.problem)}</span></td></tr>`,
          )
          .join('')}</tbody></table>`
      : '<p class="muted">검토 문제 없음 (0건)</p>'
  }
</section>`;

  const embeddedViewModel: ExplorerViewModel =
    selectedEvidence.omittedUnreferencedCount > 0
      ? {
          ...viewModel,
          evidenceIndex: Object.fromEntries(evidenceValues.map(ev => [ev.id, ev])),
        }
      : viewModel;
  const embeddedJsonScript = embedViewModelJson
    ? `<script id="unfold-lens-view-model" type="application/json">${safeJsonForScriptTag(embeddedViewModel)}</script>`
    : '';

  return `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Unfold Lens 리포트 — ${escapeHtml(viewModel.commit.slice(0, 12))}</title>
  <style>${REPORT_CSS}</style>
</head>
<body>
  <main>
    <header>
      <h1>Unfold Lens 검토·탐색 리포트</h1>
      <p class="meta">스키마: <code>${escapeHtml(viewModel.schemaVersion)}</code> · 커밋: <code>${escapeHtml(viewModel.commit)}</code> · 생성 시각: <code>${escapeHtml(viewModel.generatedAt)}</code></p>
      <nav class="meta">
        <a href="#status-summary">4축 현황</a> ·
        <a href="#entries">4대 진입점</a> ·
        <a href="#behaviors">동작 상세</a> ·
        <a href="#specifications">명세 역방향 색인</a> ·
        <a href="#explanations">설명</a> ·
        <a href="#evidence">근거 색인</a> ·
        <a href="#issues">문제</a>
      </nav>
    </header>
    ${dashboardHtml}
    ${entriesHtml}
    ${behaviorsHtml}
    ${specsHtml}
    ${explanationsHtml}
    ${evidenceHtml}
    ${issuesHtml}
  </main>
  ${embeddedJsonScript}
  <script>${REPORT_JS}</script>
</body>
</html>
`;
}
