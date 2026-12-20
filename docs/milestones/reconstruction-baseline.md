# RW-01 · 출고 프로그램 검증 기준

[재작성 계획](reconstruction.md) · [인수 시험](reconstruction-checks.md) · [작업별 검증 조건](../spec/reconstruction-requirements.md)

출고 프로그램에서 가용량 5개에 요청 6개를 넣으면 거절한다. 이때 기록을 추가하지 않았다는 사실은 거절 응답만으로 확인할 수 없다. 이 차이를 정적 조사·검토·직접 실행 단계에서 각각 확인한다.

## AT-01 분석 입력과 기대 결과

[임시 Git 저장소 준비](../../tests/reconstruction-helpers.mjs)에 사용하는 파일은 다섯 개다. 검토자의 입력과 보고서는 조사 대상에서 분리한다.

| 입력 | 대조할 내용 |
| --- | --- |
| [출고 규정](../../tests/fixtures/reconstruction/shipment/docs/rules.md#L7-L9) | 재고 부족 시 거절, 기록 추가 금지, 수량이 같을 때 승인을 서로 다른 항목으로 구별한다. |
| [검증 계획](../../tests/fixtures/reconstruction/shipment/docs/verification.md) | 거절 응답·기록 보호·경계값 승인에 필요한 검증을 구별한다. |
| [주문 모듈](../../tests/fixtures/reconstruction/shipment/src/order.ts) | 부족 시 반환 경로와 그 뒤의 기록·승인 경로를 구별한다. |
| [재고 모듈](../../tests/fixtures/reconstruction/shipment/src/stock.ts) | 재고 조회 접점과 계산식을 확인한다. |
| [시험 정의](../../tests/fixtures/reconstruction/shipment/tests/order.test.ts) | 6~8행 거절 시험, 10~12행 승인 시험, 14~16행 재고 조회 시험이 있다. 기록 추가 사건을 검사하는 단언은 없다. |

`analysis scan` 직후에는 시험 정의만 있다. [가상 검토 자료](../../tests/fixtures/reconstruction/shipment-review.mjs)를 `analysis apply`로 추가했을 때와 실제로 `analysis run`에서 세 시험을 수행했을 때의 근거는 구분한다. [구현 및 검증 기록](reconstruction-progress.md)과 [실행 방법](../spec/analysis-cli.md)에서 비교할 수 있다.

## 판정 기록

[요구사항 추적표](../spec/reconstruction-requirements.md)의 담당 작업과 인수 시험이 대응하는지 검사한다. 매핑 검사는 각 요구의 구현 여부를 판단하지 않는다. 실제 수행 결과와 남은 범위는 입력·대상 판본·실행 환경을 명시해 기록한다.
