import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BASIS_ALLOWED_KINDS,
  SCHEMA_VERSIONS,
  SchemaError,
  validateExplanation,
} from '@unfold-lens/core';

const commit = 'a'.repeat(40);
const otherCommit = 'b'.repeat(40);

const records = [
  { id: 'rec-run', kind: 'run', commit },
  { id: 'rec-obs', kind: 'observation', commit },
  { id: 'rec-proof', kind: 'proof', commit },
  { id: 'rec-code', kind: 'code', commit },
  { id: 'rec-doc', kind: 'doc', commit },
  { id: 'rec-verdict', kind: 'verdict', commit },
  { id: 'rec-build', kind: 'build', commit },
  { id: 'rec-other-commit', kind: 'observation', commit: otherCommit },
];

const validExplanation = {
  schemaVersion: SCHEMA_VERSIONS.EXPLANATION,
  title: '빈 입력 동작 설명',
  commit,
  behaviorIds: ['empty-input'],
  sentences: [
    {
      text: '실행에서 빈 입력 시 오류 종료가 확인됐다.',
      evidence: [
        { id: 'rec-obs', basis: 'run' },
        { id: 'rec-run', basis: 'run' },
      ],
    },
    {
      text: '명세에 빈 입력 처리 규칙이 적혀 있고 검증 판정도 통과했다.',
      evidence: [
        { id: 'rec-doc', basis: 'spec' },
        { id: 'rec-verdict', basis: 'verdict' },
      ],
      against: [{ id: 'rec-proof', basis: 'proof' }],
    },
    {
      text: '구현 코드와 추론으로 분기 조건을 확인했다.',
      evidence: [
        { id: 'rec-code', basis: 'code' },
        { id: 'rec-code', basis: 'inference' },
      ],
    },
    {
      text: '대용량 입력에서의 동작은 아직 측정하지 않았다.',
      evidence: [],
      unknown: '대용량 시나리오를 실행하지 않았으므로 관측 범위 밖이다.',
    },
  ],
  comparisons: [
    {
      id: 'cmp-1',
      title: '빈 입력 vs 정상 입력',
      columns: [
        { id: 'empty', label: '빈 입력', runId: 'rec-run' },
        { id: 'normal', label: '정상 입력' },
      ],
      rows: [
        {
          label: '결과',
          cells: {
            empty: { text: '오류 반환', evidence: [{ id: 'rec-verdict', basis: 'verdict' }] },
            normal: { text: '미측정', evidence: [], unknown: '정상 입력은 이번 실행에서 다루지 않았다.' },
          },
        },
      ],
    },
  ],
  diagrams: [
    {
      id: 'diag-1',
      title: '분기 흐름',
      kind: 'branch',
      nodes: [
        { id: 'n1', label: '입력 수신', evidence: [{ id: 'rec-code', basis: 'code' }] },
        { id: 'n2', label: '오류 반환', evidence: [{ id: 'rec-obs', basis: 'run' }] },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'length === 0', diverged: true, evidence: [{ id: 'rec-doc', basis: 'spec' }] },
      ],
    },
  ],
};

test('6종 basis와 문장·비교표·흐름도가 모두 정합하면 위반 0건을 반환한다 (UL-DATA-009, UL-DATA-012)', () => {
  assert.deepEqual(Object.keys(BASIS_ALLOWED_KINDS).sort(), ['code', 'inference', 'proof', 'run', 'spec', 'verdict']);
  const violations = validateExplanation({ explanation: validExplanation, records });
  assert.deepEqual(violations, []);

  // Map 입력도 동일하게 동작한다.
  const recordMap = new Map(records.map(r => [r.id, r]));
  assert.deepEqual(validateExplanation({ explanation: validExplanation, records: recordMap }), []);
});

test('근거와 unknown이 모두 없는 문장과 ComparisonCell을 위반으로 잡아낸다', () => {
  const broken = {
    ...validExplanation,
    sentences: [
      { text: '근거 없는 단정', evidence: [] },
      { text: '공백 unknown은 무효', evidence: [], unknown: '   ' },
      { text: 'against만으로는 근거 요건을 충족하지 못한다', evidence: [], against: [{ id: 'rec-code', basis: 'code' }] },
    ],
    comparisons: [
      {
        id: 'cmp-bad',
        title: '비교표',
        columns: [{ id: 'c1', label: '열1' }],
        rows: [
          {
            label: '행1',
            cells: {
              c1: { text: '근거 없는 셀', evidence: [] },
            },
          },
          {
            label: '행2',
            cells: {
              c1: { text: '공백 unknown 셀', evidence: [], unknown: '\t' },
            },
          },
        ],
      },
    ],
  };

  const violations = validateExplanation({ explanation: broken, records });
  assert.deepEqual(JSON.parse(JSON.stringify(violations)), violations);
  assert.deepEqual(
    violations.map(v => [v.code, v.path]),
    [
      ['missing-evidence-or-unknown', 'sentences[0]'],
      ['missing-evidence-or-unknown', 'sentences[1]'],
      ['missing-evidence-or-unknown', 'sentences[2]'],
      ['missing-evidence-or-unknown', 'comparisons[0].rows[0].cells.c1'],
      ['missing-evidence-or-unknown', 'comparisons[0].rows[1].cells.c1'],
    ],
  );
});

test('6종 basis ↔ 레코드 kind 불일치를 모두 잡아낸다', () => {
  const mismatched = {
    ...validExplanation,
    sentences: [
      {
        text: 'basis 불일치 모음',
        evidence: [
          { id: 'rec-code', basis: 'run' },
          { id: 'rec-build', basis: 'run' },
          { id: 'rec-verdict', basis: 'proof' },
          { id: 'rec-doc', basis: 'code' },
          { id: 'rec-obs', basis: 'inference' },
          { id: 'rec-code', basis: 'spec' },
          { id: 'rec-obs', basis: 'verdict' },
        ],
      },
    ],
    comparisons: undefined,
    diagrams: undefined,
  };

  const violations = validateExplanation({ explanation: mismatched, records });
  assert.equal(violations.length, 7);
  for (const v of violations) {
    assert.equal(v.code, 'basis-kind-mismatch');
  }
  assert.deepEqual(violations[6].expectedKinds, ['verdict']);
  assert.equal(violations[6].actualKind, 'observation');
});

test('sentences·comparisons·diagrams 전역의 commit 불일치, 누락 레코드, 열/노드 오류를 잡아낸다', () => {
  const bad = {
    ...validExplanation,
    sentences: [
      {
        text: '커밋 불일치와 없는 레코드',
        evidence: [{ id: 'rec-other-commit', basis: 'run' }],
        against: [{ id: 'does-not-exist', basis: 'code' }],
      },
    ],
    comparisons: [
      {
        id: 'cmp-err',
        title: '비교표 오류',
        columns: [
          { id: 'c1', label: '열1', runId: 'rec-code' },
          { id: 'c2', label: '열2', runId: 'rec-other-commit' },
        ],
        rows: [
          {
            label: '행1',
            cells: {
              c1: { text: '커밋 불일치 셀', evidence: [{ id: 'rec-other-commit', basis: 'run' }] },
              ghostCol: { text: '없는 열', evidence: [{ id: 'rec-doc', basis: 'spec' }] },
            },
          },
        ],
      },
    ],
    diagrams: [
      {
        id: 'diag-err',
        title: '흐름도 오류',
        kind: 'sequence',
        nodes: [
          { id: 'n1', label: '노드1', evidence: [{ id: 'rec-other-commit', basis: 'run' }] },
        ],
        edges: [
          {
            from: 'n1',
            to: 'missing-node',
            evidence: [{ id: 'rec-other-commit', basis: 'run' }],
          },
        ],
      },
    ],
  };

  const violations = validateExplanation({ explanation: bad, records });
  assert.deepEqual(
    violations.map(v => [v.code, v.path]),
    [
      ['commit-mismatch', 'sentences[0].evidence[0]'],
      ['unknown-record', 'sentences[0].against[0]'],
      ['basis-kind-mismatch', 'comparisons[0].columns[0].runId'],
      ['commit-mismatch', 'comparisons[0].columns[1].runId'],
      ['basis-kind-mismatch', 'comparisons[0].columns[1].runId'],
      ['commit-mismatch', 'comparisons[0].rows[0].cells.c1.evidence[0]'],
      ['unknown-column', 'comparisons[0].rows[0].cells.ghostCol'],
      ['commit-mismatch', 'diagrams[0].nodes[0].evidence[0]'],
      ['unknown-node', 'diagrams[0].edges[0].to'],
      ['commit-mismatch', 'diagrams[0].edges[0].evidence[0]'],
    ],
  );

  // 중복 레코드 ID 배열은 SchemaError
  assert.throws(() => validateExplanation({
    explanation: validExplanation,
    records: [records[0], records[0]],
  }), SchemaError);
});

test('프로토타입 속성 이름(toString, constructor 등) basis도 TypeError 없이 invalid-basis로 보고한다', () => {
  const protoBasis = {
    ...validExplanation,
    sentences: [
      {
        text: '프로토타입 키 테스트',
        evidence: [
          { id: 'rec-obs', basis: /** @type {any} */ ('toString') },
          { id: 'rec-doc', basis: /** @type {any} */ ('constructor') },
          { id: 'rec-code', basis: /** @type {any} */ ('__proto__') },
        ],
      },
    ],
    comparisons: undefined,
    diagrams: undefined,
  };
  const violations = validateExplanation({ explanation: protoBasis, records });
  assert.deepEqual(
    violations.map(v => [v.code, v.path, v.basis]),
    [
      ['invalid-basis', 'sentences[0].evidence[0]', 'toString'],
      ['invalid-basis', 'sentences[0].evidence[1]', 'constructor'],
      ['invalid-basis', 'sentences[0].evidence[2]', '__proto__'],
    ],
  );
});
