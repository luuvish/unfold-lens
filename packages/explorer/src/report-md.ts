import type { EvidenceRef, ScopeSearch } from '@unfold-lens/core';
import { escapeHtml } from './report-html.js';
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
} from './view-model.js';

/** Markdown 텍스트에서 raw HTML / `<script>` 주입을 차단한다. */
export function escapeMarkdownText(value: string): string {
  return escapeHtml(value);
}

/** Markdown 표 셀용 이스케이프 (HTML XSS + 파이프 + 줄바꿈 안전 처리). */
export function escapeMarkdownCell(value: string): string {
  return escapeHtml(value)
    .replaceAll('|', '\\|')
    .replaceAll('\r\n', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('\r', ' ');
}

function mdCode(value: string): string {
  return `<code>${escapeHtml(value)}</code>`;
}

function mdEvidenceRef(
  id: string,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
  basis?: string,
): string {
  const summary = evidenceIndex[id];
  const label = summary ? summary.label : id;
  const prefix = basis ? `[${escapeMarkdownText(basis)}] ` : '';
  return `${prefix}[${mdCode(id.slice(0, 15))} (${escapeMarkdownText(label)})](#${evidenceAnchorId(id)})`;
}

function mdEvidenceRefList(
  refs: readonly EvidenceRef[] | undefined,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  if (!refs || refs.length === 0) return '없음';
  return refs.map(ref => mdEvidenceRef(ref.id, evidenceIndex, ref.basis)).join(', ');
}

function renderEntryGroupsMd(
  groups: readonly EntryGroup[],
  behaviorMap: ReadonlyMap<string, BehaviorView>,
  evidenceIndex: Readonly<Record<string, EvidenceSummary>>,
): string {
  if (groups.length === 0) return '_항목 없음_\n';
  const lines: string[] = [];
  for (const group of groups) {
    lines.push(`#### ${escapeMarkdownText(group.label)} (${group.behaviorIds.length})`);
    if (group.description) {
      lines.push(`- ${escapeMarkdownText(group.description)}`);
    }
    for (const bId of group.behaviorIds) {
      const b = behaviorMap.get(bId);
      const label = b ? `${b.label} (${b.id})` : bId;
      lines.push(`- [${escapeMarkdownText(label)}](#${behaviorAnchorId(bId)})`);
    }
    if (group.runIds && group.runIds.length > 0) {
      lines.push(
        `- 실행 기록: ${group.runIds.map(rid => mdEvidenceRef(rid, evidenceIndex)).join(', ')}`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

function renderSearchesMd(title: string, searches: readonly ScopeSearch[]): string {
  if (searches.length === 0) {
    return `- **${escapeMarkdownText(title)}**: 기록된 탐색 범위 없음\n`;
  }
  const lines: string[] = [
    `#### ${escapeMarkdownText(title)}`,
    '| 상태 | 예정 범위 (planned) | 확인 범위 (inspected) |',
    '| --- | --- | --- |',
  ];
  for (const search of searches) {
    lines.push(
      `| ${mdCode(search.state)} | ${escapeMarkdownCell(search.planned.join(', ') || '(없음)')} | ${escapeMarkdownCell(search.inspected.join(', ') || '(없음)')} |`,
    );
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * `ExplorerViewModel` 기반의 깔끔한 오프라인 Markdown 정적 리포트를 생성한다 (`UL-UI-001`, `UL-UI-003`, `UL-UI-004`, `UL-UI-005`, `UL-UI-006`).
 * - 모든 대상 텍스트와 스니펫에서 raw HTML / `<script>` 태그를 이스케이프한다.
 * - 4축 상태, `test`/`parity` vs `conformance`(`platform`), `conformanceConflicts`를 분리 표기한다.
 */
export function renderStaticMarkdown(
  viewModel: ExplorerViewModel,
  snippets?: ReportSnippetsMap,
  options: RenderReportOptions = {},
): string {
  const maxSnippetChars = options.maxSnippetChars ?? 2048;
  const behaviorMap = new Map(viewModel.behaviors.map(b => [b.id, b]));
  const specIdSet = new Set(viewModel.entries.bySpecification.map(s => s.specificationId));
  const counts = viewModel.statusCounts;

  const out: string[] = [];

  out.push('# Unfold Lens 검토·탐색 리포트');
  out.push('');
  out.push(`- **스키마**: ${mdCode(viewModel.schemaVersion)}`);
  out.push(`- **커밋**: ${mdCode(viewModel.commit)}`);
  out.push(`- **생성 시각**: ${mdCode(viewModel.generatedAt)}`);
  out.push(
    `- **전체 동작**: ${counts.behaviorsTotal} · **검토 문제 (issues)**: ${counts.issuesCount} · **공통 구현 코드 (sharedCodeIds)**: ${viewModel.sharedCodeIds.length}`,
  );
  out.push('');

  // 4축 비병합 요약
  out.push('## 1. 4축 완결성 현황 (비병합 — 단일 점수로 합치지 않음)');
  out.push('');
  out.push('### 명세·구현 연결 축');
  out.push('| 축 | linked | unconfirmed | not-found-in-scope | unknown |');
  out.push('| --- | ---: | ---: | ---: | ---: |');
  out.push(
    `| specification (명세) | ${counts.specification.linked} | ${counts.specification.unconfirmed} | ${counts.specification['not-found-in-scope']} | ${counts.specification.unknown} |`,
  );
  out.push(
    `| implementation (구현) | ${counts.implementation.linked} | ${counts.implementation.unconfirmed} | ${counts.implementation['not-found-in-scope']} | ${counts.implementation.unknown} |`,
  );
  out.push('');
  out.push('### 명세 부합 축 (conformance)');
  out.push('| pass | fail | conflict | none |');
  out.push('| ---: | ---: | ---: | ---: |');
  out.push(
    `| ${counts.conformance.pass} | ${counts.conformance.fail} | ${counts.conformance.conflict} | ${counts.conformance.none} |`,
  );
  out.push('');

  // 4대 진입점
  out.push('## 2. 4대 진입점');
  out.push('');
  out.push('### 2.1 기능별 (byFeature)');
  out.push(renderEntryGroupsMd(viewModel.entries.byFeature, behaviorMap, viewModel.evidenceIndex));

  out.push('### 2.2 시나리오별 (byScenario)');
  out.push(renderEntryGroupsMd(viewModel.entries.byScenario, behaviorMap, viewModel.evidenceIndex));

  out.push('### 2.3 명세별 (bySpecification)');
  if (viewModel.entries.bySpecification.length === 0) {
    out.push('_연결된 명세 조항 없음_');
    out.push('');
  } else {
    for (const spec of viewModel.entries.bySpecification) {
      const conflictTag = spec.hasConflict ? ' **[CONFLICT]**' : '';
      out.push(
        `- [${escapeMarkdownText(spec.label)}](#${specAnchorId(spec.specificationId)})${conflictTag} — 연결 동작: ${spec.behaviorIds
          .map(bId => `[${escapeMarkdownText(behaviorMap.get(bId)?.label ?? bId)}](#${behaviorAnchorId(bId)})`)
          .join(', ')}`,
      );
    }
    out.push('');
  }

  out.push('### 2.4 결과·질문별 (byQuestionOrOutcome)');
  out.push(
    renderEntryGroupsMd(
      viewModel.entries.byQuestionOrOutcome,
      behaviorMap,
      viewModel.evidenceIndex,
    ),
  );

  // 동작별 상세
  out.push(`## 3. 동작별 상세 검토 (${viewModel.behaviors.length})`);
  out.push('');
  if (viewModel.behaviors.length === 0) {
    out.push('_검토할 동작이 없다._');
    out.push('');
  } else {
    for (const behavior of viewModel.behaviors) {
      const sharedCodeSet = new Set(behavior.sharedCodeIds);
      out.push(`<a id="${behaviorAnchorId(behavior.id)}"></a>`);
      out.push(`### ${escapeMarkdownText(behavior.label)} (${mdCode(behavior.id)})`);
      out.push('');
      if (behavior.condition) {
        out.push(`- **조건**: ${escapeMarkdownText(behavior.condition)}`);
      }
      if (behavior.origin) {
        out.push(
          `- **발견 출처**: ${mdCode(behavior.origin.kind)}${
            behavior.origin.recordId
              ? ` (${mdEvidenceRef(behavior.origin.recordId, viewModel.evidenceIndex)})`
              : ''
          }${behavior.origin.note ? ` — ${escapeMarkdownText(behavior.origin.note)}` : ''}`,
        );
      }
      out.push(
        `- **명세 (specification)**: ${mdCode(behavior.specification)} · **구현 (implementation)**: ${mdCode(behavior.implementation)} · **명세 부합 (conformance)**: ${mdCode(behavior.conformanceSummary)} · **검증 정의 (checks)**: ${behavior.checks.length}건`,
      );
      out.push('');

      // 모순 판정
      if (behavior.conformanceConflicts.length > 0) {
        out.push(`> **명세 부합 판정 충돌 (conformanceConflicts: ${behavior.conformanceConflicts.length}건)**`);
        for (const conflict of behavior.conformanceConflicts) {
          const specRef = specIdSet.has(conflict.specificationId)
            ? `[${mdCode(conflict.specificationId.slice(0, 15))}](#${specAnchorId(conflict.specificationId)})`
            : mdEvidenceRef(conflict.specificationId, viewModel.evidenceIndex, 'spec');
          const passList = conflict.passVerificationIds
            .map(id => mdEvidenceRef(id, viewModel.evidenceIndex, 'verdict'))
            .join(', ');
          const failList = conflict.failVerificationIds
            .map(id => mdEvidenceRef(id, viewModel.evidenceIndex, 'verdict'))
            .join(', ');
          out.push(
            `> - 명세 ${specRef} | 조건: ${escapeMarkdownText(conflict.condition)} | 플랫폼: ${mdCode(conflict.platform ?? '플랫폼 무관')} — pass: [${passList}] vs fail: [${failList}]`,
          );
        }
        out.push('');
      }

      // 명세 부합 표
      out.push('#### 명세 부합 판정 (conformance — specification 기준)');
      if (behavior.conformance.length === 0) {
        out.push('_없음_');
      } else {
        out.push('| 결과 | 명세 조항 | 적용 조건 | 플랫폼 | 판정 레코드 |');
        out.push('| --- | --- | --- | --- | --- |');
        for (const item of behavior.conformance) {
          const specCell = specIdSet.has(item.specificationId)
            ? `[${escapeMarkdownCell(viewModel.evidenceIndex[item.specificationId]?.label ?? item.specificationId)}](#${specAnchorId(item.specificationId)})`
            : mdEvidenceRef(item.specificationId, viewModel.evidenceIndex, 'spec');
          out.push(
            `| ${mdCode(item.outcome)} | ${specCell} | ${escapeMarkdownCell(item.condition)} | ${mdCode(item.platform ?? '(미지정)')} | ${mdEvidenceRef(item.verificationId, viewModel.evidenceIndex, 'verdict')} |`,
          );
        }
      }
      out.push('');

      // test/parity 판정 표 (conformance와 별개)
      const nonSpecVerdicts = behavior.verifications.filter(
        v => v.criterion.kind !== 'specification',
      );
      out.push('#### 테스트·기준값 판정 (verifications — test / parity, 명세 부합과 별개)');
      if (nonSpecVerdicts.length === 0) {
        out.push('_없음_');
      } else {
        out.push('| 기준 종류 | 결과 | 기준 설명 | 조건 | 플랫폼 | 판정 레코드 |');
        out.push('| --- | --- | --- | --- | --- | --- |');
        for (const v of nonSpecVerdicts) {
          const critLabel =
            v.criterion.kind === 'specification' ? v.criterion.specificationId : v.criterion.label;
          out.push(
            `| ${mdCode(v.criterion.kind)} | ${mdCode(v.outcome)} | ${escapeMarkdownCell(critLabel)} | ${escapeMarkdownCell(v.condition)} | ${mdCode(v.platform ?? '(미지정)')} | ${mdEvidenceRef(v.id, viewModel.evidenceIndex, 'verdict')} |`,
          );
        }
      }
      out.push('');

      // checks
      out.push('#### 검증 정의 실행 상태 (checks)');
      if (behavior.checks.length === 0) {
        out.push('_없음_');
      } else {
        for (const check of behavior.checks) {
          const vSuffix =
            check.verificationIds.length > 0
              ? ` — 판정: ${check.verificationIds
                  .map(vid => mdEvidenceRef(vid, viewModel.evidenceIndex, 'verdict'))
                  .join(', ')}`
              : '';
          out.push(
            `- ${mdCode(check.state)} ${mdEvidenceRef(check.definitionId, viewModel.evidenceIndex, 'code')}${vSuffix}`,
          );
        }
      }
      out.push('');

      if (behavior.proofs.length > 0) {
        out.push('#### 형식 증명 (proofs)');
        for (const proof of behavior.proofs) {
          out.push(`- ${mdEvidenceRef(proof.id, viewModel.evidenceIndex, 'proof')}`);
        }
        out.push('');
      }

      // 고유 연결 우선 노출 + 공통 구현 코드 접힘 (UL-UI-004)
      const uniqueLinks = behavior.links.filter(link => !sharedCodeSet.has(link.targetId));
      const sharedLinks = behavior.links.filter(link => sharedCodeSet.has(link.targetId));

      out.push(`#### 동작 고유 연결 (${uniqueLinks.length}건)`);
      if (uniqueLinks.length === 0) {
        out.push('_없음_');
      } else {
        out.push('| 종류 | 신뢰도 | 대상 | 이유 |');
        out.push('| --- | --- | --- | --- |');
        for (const link of uniqueLinks) {
          const targetCell =
            link.kind === 'specification' && specIdSet.has(link.targetId)
              ? `[${escapeMarkdownCell(viewModel.evidenceIndex[link.targetId]?.label ?? link.targetId)}](#${specAnchorId(link.targetId)}) (${mdEvidenceRef(link.targetId, viewModel.evidenceIndex)})`
              : mdEvidenceRef(link.targetId, viewModel.evidenceIndex);
          out.push(
            `| ${mdCode(link.kind)} | ${mdCode(link.confidence)} | ${targetCell} | ${escapeMarkdownCell(link.reason)} |`,
          );
        }
      }
      out.push('');

      if (behavior.sharedCodeIds.length > 0 || sharedLinks.length > 0) {
        out.push('<details>');
        out.push(
          `<summary>공통 구현 코드 및 공유 연결 (${behavior.sharedCodeIds.length}개 코드, 기본 접힘 — UL-UI-004)</summary>`,
        );
        out.push('');
        for (const codeId of behavior.sharedCodeIds) {
          out.push(`- ${mdEvidenceRef(codeId, viewModel.evidenceIndex, 'code')}`);
        }
        for (const link of sharedLinks) {
          out.push(
            `- ${mdCode(link.kind)} (${mdCode(link.confidence)}) ${mdEvidenceRef(link.targetId, viewModel.evidenceIndex)} — ${escapeMarkdownText(link.reason)}`,
          );
        }
        out.push('');
        out.push('</details>');
        out.push('');
      }

      out.push(
        renderSearchesMd('명세 탐색 범위 (specificationSearches)', behavior.specificationSearches),
      );
      out.push(
        renderSearchesMd('구현 탐색 범위 (implementationSearches)', behavior.implementationSearches),
      );
    }
  }

  // 명세 역방향 색인
  out.push(`## 4. 명세 조항별 역방향 색인 (${viewModel.entries.bySpecification.length})`);
  out.push('');
  if (viewModel.entries.bySpecification.length === 0) {
    out.push('_연결된 명세 조항이 없다._');
    out.push('');
  } else {
    for (const spec of viewModel.entries.bySpecification) {
      out.push(`<a id="${specAnchorId(spec.specificationId)}"></a>`);
      out.push(
        `### ${escapeMarkdownText(spec.label)}${spec.hasConflict ? ' [CONFLICT]' : ''}`,
      );
      out.push('');
      out.push(
        `- **근거 원본**: ${mdEvidenceRef(spec.specificationId, viewModel.evidenceIndex, 'spec')}`,
      );
      for (const link of spec.links) {
        const b = behaviorMap.get(link.behaviorId);
        const label = b ? `${b.label} (${b.id})` : link.behaviorId;
        out.push(
          `- 연결 동작: [${escapeMarkdownText(label)}](#${behaviorAnchorId(link.behaviorId)}) (${mdCode(link.confidence)}) — ${escapeMarkdownText(link.reason)}`,
        );
      }
      for (const conf of spec.conformance) {
        out.push(
          `- 명세 부합: [${escapeMarkdownText(conf.behaviorId)}](#${behaviorAnchorId(conf.behaviorId)}) => ${mdCode(conf.outcome)} (${escapeMarkdownText(conf.condition)}${conf.platform ? `, ${escapeMarkdownText(conf.platform)}` : ''}) ${mdEvidenceRef(conf.verificationId, viewModel.evidenceIndex, 'verdict')}`,
        );
      }
      out.push('');
    }
  }

  // 설명
  out.push(`## 5. 동작 설명 (${viewModel.explanations.length})`);
  out.push('');
  if (viewModel.explanations.length === 0) {
    out.push('_등록된 설명 파일이 없다._');
    out.push('');
  } else {
    for (const exp of viewModel.explanations) {
      out.push(`### ${escapeMarkdownText(exp.title)}`);
      out.push('');
      if (exp.behaviorIds && exp.behaviorIds.length > 0) {
        out.push(
          `- **관련 동작**: ${exp.behaviorIds
            .map(bId => `[${mdCode(bId)}](#${behaviorAnchorId(bId)})`)
            .join(', ')}`,
        );
        out.push('');
      }
      for (let i = 0; i < exp.sentences.length; i++) {
        const sentence = exp.sentences[i];
        out.push(`${i + 1}. ${escapeMarkdownText(sentence.text)}`);
        if (sentence.evidence.length > 0) {
          out.push(`   - 근거: ${mdEvidenceRefList(sentence.evidence, viewModel.evidenceIndex)}`);
        }
        if (sentence.against && sentence.against.length > 0) {
          out.push(
            `   - 반박/상충 근거: ${mdEvidenceRefList(sentence.against, viewModel.evidenceIndex)}`,
          );
        }
        if (sentence.unknown) {
          out.push(`   - 미확인·한계: ${escapeMarkdownText(sentence.unknown)}`);
        }
      }
      out.push('');

      for (const table of exp.comparisons ?? []) {
        out.push(`#### 비교표: ${escapeMarkdownText(table.title)}`);
        out.push(
          `| 항목 | ${table.columns.map(col => escapeMarkdownCell(col.label)).join(' | ')} |`,
        );
        out.push(`| --- | ${table.columns.map(() => '---').join(' | ')} |`);
        for (const row of table.rows) {
          const cellStrings = table.columns.map(col => {
            const cell = row.cells[col.id];
            if (!cell) return '—';
            const parts = [escapeMarkdownCell(cell.text)];
            if (cell.evidence.length > 0) {
              parts.push(`근거: ${mdEvidenceRefList(cell.evidence, viewModel.evidenceIndex)}`);
            }
            if (cell.unknown) {
              parts.push(`미확인: ${escapeMarkdownCell(cell.unknown)}`);
            }
            return parts.join(' / ');
          });
          out.push(`| ${escapeMarkdownCell(row.label)} | ${cellStrings.join(' | ')} |`);
        }
        out.push('');
      }

      for (const diagram of exp.diagrams ?? []) {
        out.push(
          `#### 흐름도: ${escapeMarkdownText(diagram.title)} (${mdCode(diagram.kind)})`,
        );
        for (const node of diagram.nodes) {
          const evPart =
            node.evidence && node.evidence.length > 0
              ? ` — ${mdEvidenceRefList(node.evidence, viewModel.evidenceIndex)}`
              : '';
          out.push(`- 노드 ${mdCode(node.id)}: ${escapeMarkdownText(node.label)}${evPart}`);
        }
        for (const edge of diagram.edges) {
          const evPart =
            edge.evidence && edge.evidence.length > 0
              ? ` — ${mdEvidenceRefList(edge.evidence, viewModel.evidenceIndex)}`
              : '';
          out.push(
            `- 간선 ${mdCode(edge.from)} → ${mdCode(edge.to)}${
              edge.label ? ` [${escapeMarkdownText(edge.label)}]` : ''
            }${edge.diverged ? ' **[분기 지점]**' : ''}${evPart}`,
          );
        }
        out.push('');
      }
    }
  }

  // 근거 색인
  const selectedEvidence = selectReportEvidence(viewModel, specIdSet, options);
  const evidenceList = selectedEvidence.displayed;
  out.push(
    `## 6. 근거 레코드 색인 (${evidenceList.length}${selectedEvidence.omittedUnreferencedCount > 0 ? ` / 전체 ${selectedEvidence.totalCount}` : ''})`,
  );
  out.push('');
  if (selectedEvidence.omittedUnreferencedCount > 0) {
    out.push(
      `> **참고:** 미연결 정적 \`code\`/\`index\` 레코드 ${selectedEvidence.omittedUnreferencedCount}건(전체 ${selectedEvidence.totalCount}건 중)은 생략했다. 전체 조회는 \`unfold-lens serve\` 또는 \`unfold-lens report --all-evidence\`를 사용한다.`,
    );
    out.push('');
  }
  if (evidenceList.length === 0) {
    out.push('_표시할 근거 레코드가 없다._');
    out.push('');
  } else {
    for (const ev of evidenceList) {
      out.push(`<a id="${evidenceAnchorId(ev.id)}"></a>`);
      out.push(
        `### ${mdCode(ev.kind)} ${mdCode(ev.id)}${ev.isSharedCode ? ' [공통 구현]' : ''}`,
      );
      out.push('');
      out.push(`- **위치**: ${escapeMarkdownText(ev.location)}`);
      if (ev.from) {
        out.push(`- **산출 출처 (from)**: [${mdCode(ev.from)}](#${evidenceAnchorId(ev.from)})`);
      }
      if (specIdSet.has(ev.id)) {
        out.push(`- **명세 역방향 색인**: [명세 조항 보기](#${specAnchorId(ev.id)})`);
      }
      if (ev.referencedByBehaviorIds.length > 0) {
        out.push(
          `- **참조 동작 (역방향)**: ${ev.referencedByBehaviorIds
            .map(bId => `[${mdCode(bId)}](#${behaviorAnchorId(bId)})`)
            .join(', ')}`,
        );
      }
      if (ev.limits.length > 0) {
        out.push(`- **관측 한계 (limits)**: ${ev.limits.map(escapeMarkdownText).join(' / ')}`);
      }
      const snippet = lookupReportSnippet(snippets, ev.id, maxSnippetChars);
      if (snippet !== null) {
        if (snippet.encoding === 'binary') {
          out.push(
            `- **바이너리 메타 요약**: encoding=${mdCode('binary')}, byteLength=${mdCode(String(snippet.byteLength ?? 0))}, sha256=${mdCode(snippet.sha256 ?? '')}`,
          );
        } else {
          const truncNote = snippet.truncated
            ? '\n... (일부 구간만 인용됨 — 전체 원본은 지연 슬라이스 API로 조회)'
            : '';
          out.push('');
          out.push(`<pre><code>${escapeHtml((snippet.text ?? '') + truncNote)}</code></pre>`);
        }
      }
      out.push('');
    }
  }

  // 문제
  out.push(`## 7. 검토 문제 (issues: ${viewModel.issues.length})`);
  out.push('');
  if (viewModel.issues.length === 0) {
    out.push('_검토 문제 없음 (0건)_');
  } else {
    out.push('| linkId | problem |');
    out.push('| --- | --- |');
    for (const issue of viewModel.issues) {
      out.push(`| ${mdCode(issue.linkId)} | ${mdCode(issue.problem)} |`);
    }
  }
  out.push('');

  return out.join('\n');
}
