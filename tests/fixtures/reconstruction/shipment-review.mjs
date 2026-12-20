// 출고 사례를 검토한 사람이 CLI에 제공하는 가상 입력. 분석되는 Git 저장소 밖에 둔다.
function findId(snapshot, fields) {
  const matches = snapshot.items.filter(item =>
    Object.entries(fields).every(([name, value]) => item[name] === value));
  if (matches.length !== 1) throw new Error('출고 사례의 항목을 식별할 수 없습니다. ' + JSON.stringify(fields));
  return matches[0].id;
}

export function shipmentReview(snapshot) {
  const clause = start => findId(snapshot, { path: 'docs/rules.md', start });
  const behavior = condition => findId(snapshot, { path: 'src/order.ts', kind: 'behavior', condition });
  const s2 = clause(7);
  const s3 = clause(8);
  const s4 = clause(9);
  const i3 = behavior('available < requested');
  const i4 = behavior('!(available < requested)');
  const v1 = findId(snapshot, { kind: 'test', name: 'reject shortage' });
  const v2 = findId(snapshot, { kind: 'test', name: 'approve equal' });
  const source = '인수 계획 1판 J';
  const required = { method: 'test', environment: 'H' };
  return {
    reason: '출고 규정·검증 계획·처리 경로·시험 단언 대조 및 보고서 8번 반입',
    relations: [
      { from: i3, to: s2, kind: 'implements', state: 'confirmed', reason: '가용 재고가 부족하면 거절한다.' },
      { from: i3, to: s3, kind: 'implements', state: 'candidate', reason: '기록 추가 전에 반환한다. 다른 경로의 쓰기는 미확인이다.' },
      { from: i4, to: s4, kind: 'implements', state: 'confirmed', reason: '같은 수량을 포함하는 승인 경로다.' },
      { from: v1, to: s2, kind: 'verifies', state: 'confirmed', condition: 'requested=6', reason: '반환값이 거절인지 검사한다.' },
      { from: v2, to: s4, kind: 'verifies', state: 'confirmed', condition: 'requested=5', reason: '같은 수량의 승인 응답을 검사한다.' },
    ],
    runs: [{
      id: 'E1', itemId: v1, commit: snapshot.commit, environment: 'H', report: '보고서 8번', event: '12',
      status: 'passed', condition: 'requested=6', expected: 'rejected', observed: 'rejected',
    }],
    plan: {
      scope: { source: '출고 개선 계획 1판 F, 검증 계획 1판 D, 인수 계획 1판 J', complete: true },
      obligations: [
        { ...required, id: 'O1', specId: s2, procedureIds: [v1], source: 'docs/verification.md#L5', condition: 'requested=6', expected: 'rejected' },
        { ...required, id: 'O2', specId: s3, procedureIds: [], source: 'docs/verification.md#L6', condition: 'requested=6' },
        { ...required, id: 'O3', specId: s4, procedureIds: [v2], source: 'docs/verification.md#L7', condition: 'requested=5', expected: 'approved' },
      ],
      decisions: [
        { id: 'D1', subject: '같은 수량', source: '경계값 결정 기록 G 초안', choice: '거절' },
        { id: 'D2', subject: '같은 수량', source: '경계값 결정 기록 G', choice: '승인', supersedes: 'D1', commits: [snapshot.commit] },
      ],
      criteria: [
        { id: 'C1', obligationIds: ['O1'], implementationIds: [i3], rule: 'all', source },
        { id: 'C2', obligationIds: ['O3'], implementationIds: [i4], decisionId: 'D2', rule: 'all', source },
        { id: 'C3', obligationIds: ['O2'], candidateIds: [i3], rule: 'all', source },
      ],
      stages: [
        { id: 'G1', criterionIds: ['C1', 'C2'], rule: 'all', source },
        { id: 'G2', criterionIds: ['C3'], after: ['G1'], rule: 'all', source },
      ],
      tasks: [
        { id: 'W0', title: '출고 개선', scope: 'goal', stageIds: [], source },
        { id: 'W1', title: '응답 처리', scope: 'included', stageIds: ['G1'], rule: 'all', source, reported: '작업 보고 M에서 구현 완료 보고' },
        { id: 'W2', title: '기록 보호', scope: 'included', stageIds: ['G2'], rule: 'all', source },
        { id: 'W3', title: '고객 알림', scope: 'held', stageIds: [], source: '출고 개선 계획 F에서 발송 정책 결정까지 보류' },
      ],
    },
  };
}

export function shipmentReport2(snapshot) {
  return {
    reason: '같은 판본의 경계값 시험 보고서 9번 반입',
    runs: [{
      id: 'E2', itemId: findId(snapshot, { kind: 'test', name: 'approve equal' }),
      commit: snapshot.commit, environment: 'H', report: '보고서 9번', event: '4', status: 'passed',
      condition: 'requested=5', expected: 'approved', observed: 'approved',
    }],
  };
}
