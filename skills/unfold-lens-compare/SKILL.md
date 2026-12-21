---
name: unfold-lens-compare
description: Unfold Lens의 두 analysis 결과 ID를 비교해 변경된 항목, 근거, 재검토할 관계, 검증·성능 판정과 범위 차이를 설명한다.
---

# Unfold Lens 두 분석 결과 비교 (`unfold-lens-compare`)

## 분석 결과 ID로 비교하기

`BASE`와 `RESULT`에 비교할 **결과 ID 두 개**를 지정한다. 커밋이 같아도 보고서나 계획이 달라질 수 있다. 비교는 읽기 전용으로 수행하며 새 자료를 저장하거나 대상 프로그램을 실행하지 않는다.

```sh
unfold-lens analysis diff --target "$PROJECT" --base "$BASE" --result "$RESULT" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$BASE" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

1. 양쪽 `commit`과 `scope`를 먼저 대조한다. `added`·`removed`·`changed`·`moved`를 구별하고 `relationsToReview`와 `possiblyAffected`는 영향 확인이 필요한 후보로 설명한다.
2. `reviews`에서 전후 위치와 재검토 사유를 읽는다. `evidence`의 반입 시점과 실제 수행 시점을 구분한다. `runsAdded`·`runsAbsent`와 `planChanged`를 확인한다. 한 결과에 없는 기록은 수행하지 않았다는 근거가 되지 않는다. 다른 판본의 통과를 현재 판본의 판정으로 승계하지 않는다.
3. `before.coverage`와 `after.coverage`에서 `members`·`confirmed`·`remaining`을 대조해 분모 변화와 같은 대상의 진행을 나눈다. 성능은 측정 단위·환경·부하·기준 판본을 대조한 뒤 판정 근거를 연결한다.

`--json` 응답은 성공한 경우 표준 출력의 JSON 한 건을 읽는다. 실패했다면 표준 오류와 종료 코드를 확인하고 분석 결과나 대상 소스를 직접 수정하지 않는다.
