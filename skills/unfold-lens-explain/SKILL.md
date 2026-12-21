---
name: unfold-lens-explain
description: Unfold Lens의 analysis 결과 ID와 근거로 프로그램 구조, 구현 범위, 검증 미확인 사유, 개발 진행률과 성능 판정을 설명한다.
---

# Unfold Lens 분석 결과와 근거 설명 (`unfold-lens-explain`)

## 분석 결과 ID로 설명하기

**읽기 전용**으로 `RESULT`를 고정하고 설명할 항목의 ID를 `ITEM`에 넣는다. 새 자료를 저장하거나 대상 프로그램을 실행하지 않는다.

```sh
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --item "$ITEM" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --format markdown --json --non-interactive
```

- 첫 명령은 선택한 항목과 그 이웃을 보여준다. `evaluation.coverage`의 분모는 전체 계획을 기준으로 한다. 집계의 다른 항목을 설명하려면 같은 결과 ID로 항목 필터를 풀고 조회한다. 두 번째 명령의 보고서는 `content`에 있다.
- 사용자의 질문에 먼저 답하고 `commit`, `items`의 경로·줄 범위·근거 ID, `relations`의 조건·상태와 `runs`의 보고서·사건 번호를 연결한다. `candidate`는 추론으로 표시한다. 정적 호출을 실행 순서로 설명하지 않는다.
- `evaluation.tasks`의 보고 상태와 완료 판정, `stages`의 진입과 통과를 구분한다. 시험의 통과를 전체 의무 충족으로 확대하지 않는다. `denominator`가 `null`이면 비율을 계산하지 않고 누락된 자료를 설명한다.
- 성능은 `measurements`에서 비교 가능한 조건과 제외 사유를 읽고 `performance`의 절대 시간과 변화율을 따로 보고한다. 비교 기준이 없으면 회귀를 단정하지 않는다.

`--json` 응답은 성공한 경우 표준 출력의 JSON 한 건을 읽는다. 실패했다면 표준 오류와 종료 코드를 확인하고 분석 결과나 대상 소스를 직접 수정하지 않는다.

`diagnosis.overview`에서 전체 현황을 먼저 확인한다. `groups`의 추론 근거와 `conditions`의 적용 근거, `unresolved`의 기준 미확인 사유를 연결한다. `methods`에서 절차·단언·설정 후보와 현재 수행 기록을 구별한다. `missing-check`는 해당 의무와 단언의 대응 근거가 필요한 상태다.
