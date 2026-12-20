import {
  validateExplanation,
  validateExplanationFile,
  type AnyRecord,
  type ExplanationFile,
  type ExplanationViolation,
  type ImplementationSearch,
  type Link,
  type ScopeSearch,
  type SpecificationSearch,
} from '@unfold-lens/core';
import type { CommitRecordSet, CommitReviews, LensStore } from '@unfold-lens/store';

export type ExplanationWarningCode =
  | 'unknown-contradicts-complete-search'
  | 'missing-cited-record-limits'
  | 'inferred-link-cited-as-confirmed';

export interface ExplanationWarning {
  readonly code: ExplanationWarningCode;
  readonly path: string;
  readonly message: string;
  readonly behaviorId?: string;
  readonly recordId?: string;
  readonly limit?: string;
}

export interface CommitExplanationValidationResult {
  readonly ok: boolean;
  readonly commit: string;
  readonly violations: readonly ExplanationViolation[];
  readonly warnings: readonly ExplanationWarning[];
  readonly citedRecordIds: readonly string[];
}

export interface ConsistencyCheckInput {
  readonly explanation: ExplanationFile;
  readonly recordsById: ReadonlyMap<string, AnyRecord>;
  readonly specificationSearches?: readonly SpecificationSearch[];
  readonly implementationSearches?: readonly ImplementationSearch[];
  readonly links?: readonly Link[];
}

interface CitationOccurrence {
  readonly recordId: string;
  readonly basis?: string;
  readonly path: string;
}

interface UnknownOccurrence {
  readonly text: string;
  readonly path: string;
}

function collectCitations(explanation: ExplanationFile): readonly CitationOccurrence[] {
  const citations: CitationOccurrence[] = [];
  for (let i = 0; i < explanation.sentences.length; i++) {
    const sentence = explanation.sentences[i];
    for (let j = 0; j < sentence.evidence.length; j++) {
      citations.push({
        recordId: sentence.evidence[j].id,
        basis: sentence.evidence[j].basis,
        path: `sentences[${i}].evidence[${j}]`,
      });
    }
    for (let j = 0; j < (sentence.against?.length ?? 0); j++) {
      citations.push({
        recordId: sentence.against![j].id,
        basis: sentence.against![j].basis,
        path: `sentences[${i}].against[${j}]`,
      });
    }
  }
  for (let ci = 0; ci < (explanation.comparisons?.length ?? 0); ci++) {
    const table = explanation.comparisons![ci];
    for (let coli = 0; coli < table.columns.length; coli++) {
      const runId = table.columns[coli].runId;
      if (runId !== undefined) {
        citations.push({
          recordId: runId,
          basis: 'run',
          path: `comparisons[${ci}].columns[${coli}].runId`,
        });
      }
    }
    for (let ri = 0; ri < table.rows.length; ri++) {
      const row = table.rows[ri];
      for (const [colId, cell] of Object.entries(row.cells)) {
        for (let ej = 0; ej < cell.evidence.length; ej++) {
          citations.push({
            recordId: cell.evidence[ej].id,
            basis: cell.evidence[ej].basis,
            path: `comparisons[${ci}].rows[${ri}].cells.${colId}.evidence[${ej}]`,
          });
        }
      }
    }
  }
  for (let di = 0; di < (explanation.diagrams?.length ?? 0); di++) {
    const diagram = explanation.diagrams![di];
    for (let ni = 0; ni < diagram.nodes.length; ni++) {
      const node = diagram.nodes[ni];
      for (let ej = 0; ej < (node.evidence?.length ?? 0); ej++) {
        citations.push({
          recordId: node.evidence![ej].id,
          basis: node.evidence![ej].basis,
          path: `diagrams[${di}].nodes[${ni}].evidence[${ej}]`,
        });
      }
    }
    for (let ei = 0; ei < diagram.edges.length; ei++) {
      const edge = diagram.edges[ei];
      for (let ej = 0; ej < (edge.evidence?.length ?? 0); ej++) {
        citations.push({
          recordId: edge.evidence![ej].id,
          basis: edge.evidence![ej].basis,
          path: `diagrams[${di}].edges[${ei}].evidence[${ej}]`,
        });
      }
    }
  }
  return citations;
}

function collectUnknownTexts(explanation: ExplanationFile): readonly UnknownOccurrence[] {
  const out: UnknownOccurrence[] = [];
  for (let i = 0; i < explanation.sentences.length; i++) {
    const unknown = explanation.sentences[i].unknown;
    if (typeof unknown === 'string' && unknown.trim().length > 0) {
      out.push({ text: unknown, path: `sentences[${i}].unknown` });
    }
  }
  for (let ci = 0; ci < (explanation.comparisons?.length ?? 0); ci++) {
    const table = explanation.comparisons![ci];
    for (let ri = 0; ri < table.rows.length; ri++) {
      for (const [colId, cell] of Object.entries(table.rows[ri].cells)) {
        if (typeof cell.unknown === 'string' && cell.unknown.trim().length > 0) {
          out.push({
            text: cell.unknown,
            path: `comparisons[${ci}].rows[${ri}].cells.${colId}.unknown`,
          });
        }
      }
    }
  }
  return out;
}

function tokenizeForLimitCheck(text: string): readonly string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9가-힣_-]+/i)
    .filter(token => token.length >= 2);
}

function isLimitReflected(limitText: string, combinedUnknownLower: string): boolean {
  const normalizedLimit = limitText.trim().toLowerCase();
  if (normalizedLimit.length === 0) return true;
  if (combinedUnknownLower.includes(normalizedLimit)) return true;

  const tokens = tokenizeForLimitCheck(normalizedLimit);
  if (tokens.length === 0) return true;
  let matched = 0;
  for (const token of tokens) {
    if (combinedUnknownLower.includes(token)) {
      matched += 1;
    }
  }
  return matched / tokens.length >= 0.6;
}

function isCompleteScopeSearch(searches: readonly ScopeSearch[]): boolean {
  return (
    searches.length > 0 &&
    searches.every(
      search =>
        search.state === 'complete' &&
        search.planned.length > 0 &&
        search.planned.every(item => search.inspected.includes(item)),
    )
  );
}

// `범위 밖`/`그 밖의`/`outside scope`를 제외한 "탐색 자체 미수행/미완료" 단정 패턴
const SPEC_UNSEARCHED_PATTERNS: readonly RegExp[] = [
  /명세\s*(?:탐색|검색|조사)(?:을|이|은|는)?\s*(?:하지\s*않|안\s*했|수행하지|진행하지|미수행|미완료|없)/i,
  /명세(?:를|는)?\s*(?:아직\s*)?(?:찾아보지|살펴보지|탐색하지|확인하지)\s*않/i,
  /문서\s*탐색(?:을|이)?\s*(?:하지\s*않|수행하지|미수행|미완료|없)/i,
  /\b(?:specification|spec|doc|docs)\s+search\s+(?:was\s+)?(?:not\s+(?:performed|run|done|completed|started)|incomplete|failed|missing)\b/i,
  /\b(?:did\s+not|never|haven't|has\s+not)\s+(?:search|inspect|check)\s+(?:any\s+)?(?:spec|specification|docs?)\b/i,
  /\bno\s+(?:specification|spec)\s+search\b/i,
];

const IMPL_UNSEARCHED_PATTERNS: readonly RegExp[] = [
  /구현\s*(?:탐색|검색|조사)(?:을|이|은|는)?\s*(?:하지\s*않|안\s*했|수행하지|진행하지|미수행|미완료|없)/i,
  /구현(?:을|은|는)?\s*(?:아직\s*)?(?:찾아보지|살펴보지|탐색하지|확인하지)\s*않/i,
  /코드\s*탐색(?:을|이)?\s*(?:하지\s*않|수행하지|미수행|미완료|없)/i,
  /\b(?:implementation|code)\s+search\s+(?:was\s+)?(?:not\s+(?:performed|run|done|completed|started)|incomplete|failed|missing)\b/i,
  /\b(?:did\s+not|never|haven't|has\s+not)\s+(?:search|inspect|check)\s+(?:any\s+)?(?:implementation|code)\b/i,
  /\bno\s+(?:implementation|code)\s+search\b/i,
];

const GENERIC_UNSEARCHED_PATTERNS: readonly RegExp[] = [
  /탐색(?:을|이)?\s*(?:아직\s*)?(?:하지\s*않|수행하지\s*않|완료되지\s*않|미수행|미완료)/i,
  /탐색\s*범위(?:가|는)?\s*(?:아직\s*)?(?:기록되지\s*않|없)/i,
  /\bsearch\s+(?:was\s+)?(?:not\s+(?:performed|completed|done)|incomplete)\b/i,
];

const SPEC_AXIS_MENTION = /명세|문서|\b(?:spec|specification|docs?)\b/i;
const IMPL_AXIS_MENTION = /구현|코드|\b(?:impl|implementation|code)\b/i;

function isScopedToOtherAxis(
  axis: 'specification' | 'implementation',
  text: string,
): boolean {
  const mentionsSpec = SPEC_AXIS_MENTION.test(text);
  const mentionsImpl = IMPL_AXIS_MENTION.test(text);
  if (axis === 'specification') {
    return mentionsImpl && !mentionsSpec;
  }
  return mentionsSpec && !mentionsImpl;
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unknownClaimsLocationUninspected(unknownText: string, inspectedItem: string): boolean {
  const escaped = escapeRegExp(inspectedItem);
  const koPattern = new RegExp(
    `${escaped}(?:을|를|은|는|도)?\\s*(?:아직\\s*)?(?:확인하지|살펴보지|읽지|탐색하지|검사하지)\\s*않`,
    'i',
  );
  const enPattern = new RegExp(
    `(?:did\\s+not|never|has\\s+not|haven't)\\s+(?:inspect|check|read|search)\\s+${escaped}|${escaped}\\s+(?:was|is)\\s+(?:not\\s+(?:inspected|checked|read)|uninspected)`,
    'i',
  );
  return koPattern.test(unknownText) || enPattern.test(unknownText);
}

/**
 * `UL-EXP-007` 일관성 보조 검사를 수행해 구조화 경고 목록을 반환한다.
 * - `unknown` 서술이 완료된(`complete`) `SpecificationSearch`/`ImplementationSearch`와 모순되는지 검사한다.
 * - 인용된 레코드에 선언된 `limits`가 설명의 `unknown`/한계 서술에서 누락됐는지 검사한다.
 * - `inferred`로만 연결된 구현 코드 레코드를 확인된 구현(`basis: 'code'`)으로 인용한 경우를 경고한다.
 */
export function checkExplanationConsistency(
  input: ConsistencyCheckInput,
): readonly ExplanationWarning[] {
  const { explanation, recordsById } = input;
  const warnings: ExplanationWarning[] = [];

  const citations = collectCitations(explanation);
  const unknownItems = collectUnknownTexts(explanation);
  const combinedUnknownLower = unknownItems.map(u => u.text.toLowerCase()).join('\n');

  // 1. 인용된 레코드의 limits 누락 검사 (UL-EXP-007)
  const seenLimitChecks = new Set<string>();
  for (const citation of citations) {
    const record = recordsById.get(citation.recordId);
    if (!record || record.commit !== explanation.commit) continue;
    for (const rawLimit of record.limits) {
      const limit = rawLimit.trim();
      if (limit.length === 0) continue;
      const dedupKey = `${record.id}\0${limit}`;
      if (seenLimitChecks.has(dedupKey)) continue;
      seenLimitChecks.add(dedupKey);

      if (!isLimitReflected(limit, combinedUnknownLower)) {
        warnings.push({
          code: 'missing-cited-record-limits',
          path: citation.path,
          recordId: record.id,
          limit,
          message: `Cited record '${record.id}' declares limit "${limit}", which is omitted from explanation unknown/limitation notes (UL-EXP-007).`,
        });
      }
    }
  }

  // 2. 완료된 SpecificationSearch / ImplementationSearch와 unknown 모순 검사 (UL-EXP-007)
  const targetBehaviorIds = explanation.behaviorIds ?? [];
  const checkAxisContradiction = (
    axis: 'specification' | 'implementation',
    searches: readonly ScopeSearch[],
    axisPatterns: readonly RegExp[],
  ): void => {
    if (searches.length === 0 || unknownItems.length === 0) return;

    // 대상 동작 ID별로 묶는다. behaviorIds가 지정되면 해당 동작만, 없으면 모든 검색 동작을 확인한다.
    const byBehavior = new Map<string, ScopeSearch[]>();
    for (const search of searches) {
      if (targetBehaviorIds.length > 0 && !targetBehaviorIds.includes(search.behaviorId)) {
        continue;
      }
      const list = byBehavior.get(search.behaviorId) ?? [];
      list.push(search);
      byBehavior.set(search.behaviorId, list);
    }

    const completeBehaviors: { readonly behaviorId: string; readonly inspected: readonly string[] }[] = [];
    let hasIncompleteTarget = false;

    for (const [behaviorId, list] of byBehavior.entries()) {
      if (isCompleteScopeSearch(list)) {
        completeBehaviors.push({
          behaviorId,
          inspected: Array.from(new Set(list.flatMap(s => s.inspected))),
        });
      } else {
        hasIncompleteTarget = true;
      }
    }
    if (targetBehaviorIds.some(id => !byBehavior.has(id))) {
      hasIncompleteTarget = true;
    }

    if (completeBehaviors.length === 0) return;

    for (const item of unknownItems) {
      // (a) 완료된 탐색에서 이미 확인한 개별 항목을 "확인하지 않았다"고 서술한 경우
      let flaggedByItem = false;
      for (const comp of completeBehaviors) {
        for (const inspectedLoc of comp.inspected) {
          if (unknownClaimsLocationUninspected(item.text, inspectedLoc)) {
            warnings.push({
              code: 'unknown-contradicts-complete-search',
              path: item.path,
              behaviorId: comp.behaviorId,
              message: `unknown statement claims '${inspectedLoc}' was not inspected, contradicting complete ${axis} search for behavior '${comp.behaviorId}' (UL-EXP-007).`,
            });
            flaggedByItem = true;
          }
        }
      }
      if (flaggedByItem) continue;

      // (b) 해당 동작(또는 대상 동작 전체)이 해당 축에서 complete 탐색을 마쳤는데 "탐색을 하지 않았다/미완료"라고 서술한 경우
      const mentionsAxisUnsearched = axisPatterns.some(pattern => pattern.test(item.text));
      const mentionsGenericUnsearched =
        !isScopedToOtherAxis(axis, item.text) &&
        GENERIC_UNSEARCHED_PATTERNS.some(pattern => pattern.test(item.text));

      if (mentionsAxisUnsearched || mentionsGenericUnsearched) {
        const cellMatch = /\.cells\.([^.]+)\.unknown$/.exec(item.path);
        const scopedBehaviors = cellMatch
          ? completeBehaviors.filter(comp => comp.behaviorId === cellMatch[1])
          : !hasIncompleteTarget
            ? completeBehaviors
            : [];
        for (const comp of scopedBehaviors) {
          warnings.push({
            code: 'unknown-contradicts-complete-search',
            path: item.path,
            behaviorId: comp.behaviorId,
            message: `unknown statement contradicts complete ${axis} search for behavior '${comp.behaviorId}' (inspected: ${comp.inspected.join(', ')}) (UL-EXP-007).`,
          });
        }
      }
    }
  };

  checkAxisContradiction(
    'specification',
    input.specificationSearches ?? [],
    SPEC_UNSEARCHED_PATTERNS,
  );
  checkAxisContradiction(
    'implementation',
    input.implementationSearches ?? [],
    IMPL_UNSEARCHED_PATTERNS,
  );

  // 3. inferred로만 연결된 구현 코드를 확인된 구현(basis: 'code')으로 인용한 경우 경고
  const links = input.links ?? [];
  if (links.length > 0) {
    const scopedLinks =
      targetBehaviorIds.length > 0
        ? links.filter(link => targetBehaviorIds.includes(link.behaviorId))
        : links;
    const confirmedCodeTargets = new Set(
      scopedLinks
        .filter(
          link =>
            link.confidence === 'confirmed' &&
            (link.kind === 'implementation' || link.kind === 'check'),
        )
        .map(link => link.targetId),
    );
    const inferredImplTargets = new Set(
      scopedLinks
        .filter(link => link.confidence === 'inferred' && link.kind === 'implementation')
        .map(link => link.targetId),
    );

    const warnedInferred = new Set<string>();
    for (const citation of citations) {
      if (citation.basis !== 'code') continue;
      if (
        inferredImplTargets.has(citation.recordId) &&
        !confirmedCodeTargets.has(citation.recordId) &&
        !warnedInferred.has(citation.recordId)
      ) {
        warnedInferred.add(citation.recordId);
        warnings.push({
          code: 'inferred-link-cited-as-confirmed',
          path: citation.path,
          recordId: citation.recordId,
          message: `Record '${citation.recordId}' is only linked as an inferred implementation candidate; consider using basis 'inference' until confirmed.`,
        });
      }
    }
  }

  return warnings;
}

export type ExplainerStoreReader = Pick<LensStore, 'loadCommitRecords' | 'loadReviews'>;

/**
 * 저장소에서 커밋의 전체 레코드와 검토 탐색 범위를 읽어 설명 JSON을 기계 검증한다 (`UL-EXP-005`, `UL-EXP-007`).
 * - `@unfold-lens/core`의 `validateExplanation()` 위반(`violations`)
 * - `UL-EXP-007` 일관성 경고(`warnings`: `complete` 탐색 모순, 인용 레코드 `limits` 누락 등)
 */
export async function validateCommitExplanation(
  store: ExplainerStoreReader,
  commit: string,
  explanation: ExplanationFile,
): Promise<CommitExplanationValidationResult> {
  const validatedExplanation = validateExplanationFile(explanation);
  const [recordSet, reviews]: readonly [CommitRecordSet, CommitReviews] = await Promise.all([
    store.loadCommitRecords(commit),
    store.loadReviews(commit),
  ]);

  const coreViolations = validateExplanation({
    explanation: validatedExplanation,
    records: recordSet.byId,
  });

  const violations: ExplanationViolation[] = [...coreViolations];
  if (validatedExplanation.commit !== commit) {
    violations.unshift({
      code: 'commit-mismatch',
      path: 'commit',
      message: `Explanation commit '${validatedExplanation.commit}' does not match target commit '${commit}'`,
      expectedCommit: commit,
      actualCommit: validatedExplanation.commit,
    });
  }

  const warnings = checkExplanationConsistency({
    explanation: validatedExplanation,
    recordsById: recordSet.byId,
    specificationSearches: reviews.specificationSearches,
    implementationSearches: reviews.implementationSearches,
    links: reviews.links,
  });

  const citedRecordIds = Array.from(
    new Set(collectCitations(validatedExplanation).map(c => c.recordId)),
  ).sort();

  return {
    ok: violations.length === 0,
    commit,
    violations,
    warnings,
    citedRecordIds,
  };
}
