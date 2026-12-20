import { SchemaError } from './errors.js';
import type {
  EvidenceBasis,
  EvidenceRef,
  ExplanationFile,
  RecordKind,
} from './schema.js';

/** 6종 `basis` ↔ 허용 레코드 `kind` 정합성 표 ([03-data-and-schema.md] 5절). */
export const BASIS_ALLOWED_KINDS: Readonly<Record<EvidenceBasis, readonly RecordKind[]>> = {
  run: ['observation', 'run'],
  proof: ['proof'],
  code: ['code'],
  inference: ['code'],
  spec: ['doc'],
  verdict: ['verdict'],
};

export interface ExplanationRecordRef {
  readonly id: string;
  readonly kind: RecordKind;
  readonly commit: string;
}

export interface ExplanationValidationInput {
  readonly explanation: ExplanationFile;
  readonly records: readonly ExplanationRecordRef[] | ReadonlyMap<string, ExplanationRecordRef>;
}

export type ExplanationViolationCode =
  | 'missing-evidence-or-unknown'
  | 'unknown-record'
  | 'commit-mismatch'
  | 'basis-kind-mismatch'
  | 'invalid-basis'
  | 'unknown-column'
  | 'unknown-node';

export interface ExplanationViolation {
  readonly code: ExplanationViolationCode;
  readonly path: string;
  readonly message: string;
  readonly recordId?: string;
  readonly basis?: string;
  readonly expectedKinds?: readonly RecordKind[];
  readonly actualKind?: RecordKind;
  readonly expectedCommit?: string;
  readonly actualCommit?: string;
}

function buildRecordMap(
  records: readonly ExplanationRecordRef[] | ReadonlyMap<string, ExplanationRecordRef>,
): ReadonlyMap<string, ExplanationRecordRef> {
  if (records instanceof Map) {
    return records;
  }
  const map = new Map<string, ExplanationRecordRef>();
  for (const record of records as readonly ExplanationRecordRef[]) {
    if (map.has(record.id)) {
      throw new SchemaError(`Duplicate record id in explanation validation input: ${record.id}`, {
        path: 'records',
      });
    }
    map.set(record.id, record);
  }
  return map;
}

function hasNonEmptyUnknown(unknownText: string | undefined): boolean {
  return typeof unknownText === 'string' && unknownText.trim().length > 0;
}

/**
 * 설명 JSON의 문장·비교표·흐름도에 대해 다음을 기계 검증한다 (`UL-DATA-009`, `UL-DATA-012`, `UL-EXP-005`):
 * 1. 모든 `sentences[]`와 `comparisons[].rows[].cells`는 `evidence.length >= 1` 또는 비어 있지 않은 `unknown`을 가져야 한다.
 * 2. `sentences`, `comparisons`, `diagrams`의 모든 `EvidenceRef`는 설명과 동일한 `commit`의 레코드여야 하며 `basis`↔`kind` 표와 일치해야 한다.
 * 3. `comparisons[].columns[].runId`, `comparisons[].rows[].cells`의 열 ID, `diagrams[].edges[]`의 `from`/`to` 노드 참조가 유효해야 한다.
 */
export function validateExplanation(
  input: ExplanationValidationInput,
): readonly ExplanationViolation[] {
  const { explanation } = input;
  const recordMap = buildRecordMap(input.records);
  const violations: ExplanationViolation[] = [];

  const checkRef = (ref: EvidenceRef, path: string): void => {
    const allowedKinds = typeof ref.basis === 'string' && Object.hasOwn(BASIS_ALLOWED_KINDS, ref.basis)
      ? BASIS_ALLOWED_KINDS[ref.basis as EvidenceBasis]
      : undefined;
    if (!allowedKinds) {
      violations.push({
        code: 'invalid-basis',
        path,
        message: `Unsupported evidence basis '${String(ref.basis)}'`,
        recordId: ref.id,
        basis: String(ref.basis),
      });
      return;
    }
    const record = recordMap.get(ref.id);
    if (!record) {
      violations.push({
        code: 'unknown-record',
        path,
        message: `Referenced record '${ref.id}' was not found`,
        recordId: ref.id,
        basis: ref.basis,
      });
      return;
    }
    if (record.commit !== explanation.commit) {
      violations.push({
        code: 'commit-mismatch',
        path,
        message: `Record '${ref.id}' belongs to commit '${record.commit}', expected '${explanation.commit}'`,
        recordId: ref.id,
        basis: ref.basis,
        expectedCommit: explanation.commit,
        actualCommit: record.commit,
      });
    }
    if (!allowedKinds.includes(record.kind)) {
      violations.push({
        code: 'basis-kind-mismatch',
        path,
        message: `Basis '${ref.basis}' requires record kind ${allowedKinds.join(' or ')}, got '${record.kind}'`,
        recordId: ref.id,
        basis: ref.basis,
        expectedKinds: allowedKinds,
        actualKind: record.kind,
      });
    }
  };

  for (let i = 0; i < explanation.sentences.length; i++) {
    const sentence = explanation.sentences[i];
    const basePath = `sentences[${i}]`;
    if (sentence.evidence.length === 0 && !hasNonEmptyUnknown(sentence.unknown)) {
      violations.push({
        code: 'missing-evidence-or-unknown',
        path: basePath,
        message: 'Sentence must provide at least one evidence reference or a non-empty unknown explanation',
      });
    }
    for (let j = 0; j < sentence.evidence.length; j++) {
      checkRef(sentence.evidence[j], `${basePath}.evidence[${j}]`);
    }
    if (sentence.against !== undefined) {
      for (let j = 0; j < sentence.against.length; j++) {
        checkRef(sentence.against[j], `${basePath}.against[${j}]`);
      }
    }
  }

  if (explanation.comparisons !== undefined) {
    for (let ci = 0; ci < explanation.comparisons.length; ci++) {
      const table = explanation.comparisons[ci];
      const tablePath = `comparisons[${ci}]`;
      const columnIds = new Set<string>();
      for (let coli = 0; coli < table.columns.length; coli++) {
        const col = table.columns[coli];
        columnIds.add(col.id);
        if (col.runId !== undefined) {
          const runPath = `${tablePath}.columns[${coli}].runId`;
          const runRecord = recordMap.get(col.runId);
          if (!runRecord) {
            violations.push({
              code: 'unknown-record',
              path: runPath,
              message: `Column runId '${col.runId}' was not found`,
              recordId: col.runId,
            });
          } else {
            if (runRecord.commit !== explanation.commit) {
              violations.push({
                code: 'commit-mismatch',
                path: runPath,
                message: `Column runId '${col.runId}' belongs to commit '${runRecord.commit}', expected '${explanation.commit}'`,
                recordId: col.runId,
                expectedCommit: explanation.commit,
                actualCommit: runRecord.commit,
              });
            }
            if (runRecord.kind !== 'run') {
              violations.push({
                code: 'basis-kind-mismatch',
                path: runPath,
                message: `Column runId '${col.runId}' must reference a 'run' record, got '${runRecord.kind}'`,
                recordId: col.runId,
                expectedKinds: ['run'],
                actualKind: runRecord.kind,
              });
            }
          }
        }
      }

      for (let ri = 0; ri < table.rows.length; ri++) {
        const row = table.rows[ri];
        for (const [colId, cell] of Object.entries(row.cells)) {
          const cellPath = `${tablePath}.rows[${ri}].cells.${colId}`;
          if (!columnIds.has(colId)) {
            violations.push({
              code: 'unknown-column',
              path: cellPath,
              message: `Cell references unknown column '${colId}'`,
            });
          }
          if (cell.evidence.length === 0 && !hasNonEmptyUnknown(cell.unknown)) {
            violations.push({
              code: 'missing-evidence-or-unknown',
              path: cellPath,
              message: 'ComparisonCell must provide at least one evidence reference or a non-empty unknown explanation',
            });
          }
          for (let ej = 0; ej < cell.evidence.length; ej++) {
            checkRef(cell.evidence[ej], `${cellPath}.evidence[${ej}]`);
          }
        }
      }
    }
  }

  if (explanation.diagrams !== undefined) {
    for (let di = 0; di < explanation.diagrams.length; di++) {
      const diagram = explanation.diagrams[di];
      const diagramPath = `diagrams[${di}]`;
      const nodeIds = new Set<string>();
      for (let ni = 0; ni < diagram.nodes.length; ni++) {
        const node = diagram.nodes[ni];
        nodeIds.add(node.id);
        if (node.evidence !== undefined) {
          for (let ej = 0; ej < node.evidence.length; ej++) {
            checkRef(node.evidence[ej], `${diagramPath}.nodes[${ni}].evidence[${ej}]`);
          }
        }
      }
      for (let ei = 0; ei < diagram.edges.length; ei++) {
        const edge = diagram.edges[ei];
        const edgePath = `${diagramPath}.edges[${ei}]`;
        if (!nodeIds.has(edge.from)) {
          violations.push({
            code: 'unknown-node',
            path: `${edgePath}.from`,
            message: `Edge references unknown source node '${edge.from}'`,
          });
        }
        if (!nodeIds.has(edge.to)) {
          violations.push({
            code: 'unknown-node',
            path: `${edgePath}.to`,
            message: `Edge references unknown target node '${edge.to}'`,
          });
        }
        if (edge.evidence !== undefined) {
          for (let ej = 0; ej < edge.evidence.length; ej++) {
            checkRef(edge.evidence[ej], `${edgePath}.evidence[${ej}]`);
          }
        }
      }
    }
  }

  return violations;
}
