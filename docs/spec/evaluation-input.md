# 수행 기록과 평가 계획 반입

[재작성 명세](reconstruction-requirements.md) · [개발 진행과 검증 커버리지](development-status.md) · [성능 요구와 측정](performance.md) · [출고 사례](walkthrough.md)

**거절 응답을 시험한 것만으로 기록 보호까지 확인했는가?** 검토자가 응답과 기록 보호에 각각 필요한 의무를 지정한다. 응답을 확인한 시험은 첫 의무에만 연결한다. 이때 시험이 통과해도 기록 보호는 절차 미연결로 남는다.

신규 결과는 `unfold-lens/analysis/2`를 사용한다. `/1` 원본의 내용 ID와 판정 방식은 그대로 유지한다. 검토 자료가 실제로 추가되면 `/2` 자식 결과를 저장한다. [입력 검사](../../packages/core/src/evaluation-plan.ts), [검증·진행 판정](../../packages/core/src/evaluation.ts), [성능 판정](../../packages/core/src/evaluation-performance.ts)을 구분한다. 평가는 저장된 자료를 읽어 다시 계산하며 대상 코드를 실행하지 않는다.

## 1. 한 건의 시험 보고서를 추가하는 방법

`analysis show --result`로 명세와 시험의 실제 항목 ID를 확인한다. 원래 문서의 번호와 내부 항목 ID가 다를 수 있다. 다음 예시의 `S2`·`S3`·`V1`을 해당 ID로, `commit`을 실제 수행 판본으로 바꾸고 검토 내용을 별도 JSON 파일에 둔다. 예시의 보고서 번호와 사건 번호는 가상 자료다.

```json
{
  "reason": "부족분 시험의 반환값과 출고 규정 대조",
  "runs": [
    {
      "id": "E1", "itemId": "V1", "commit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "environment": "H", "condition": "requested=6", "status": "passed",
      "expected": "rejected", "observed": "rejected", "report": "보고서 8번", "event": "12"
    }
  ],
  "plan": {
    "scope": { "source": "검증 계획 D, 요청 6의 두 의무", "complete": true },
    "obligations": [
      {
        "id": "O1", "specId": "S2", "method": "test", "source": "검증 계획 D 첫 조건",
        "procedureIds": ["V1"], "environment": "H", "condition": "requested=6", "expected": "rejected"
      },
      {
        "id": "O2", "specId": "S3", "method": "test", "source": "검증 계획 D 둘째 조건",
        "procedureIds": [], "environment": "H", "condition": "requested=6"
      }
    ]
  }
}
```

```sh
unfold-lens analysis apply --target "$PROJECT" --result "$BASE" --input "$REVIEW_JSON" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

`BASE`는 기존 분석 결과 ID이며 `RESULT`는 `apply` 응답의 `id`다. 동일 수행 ID에 같은 내용을 다시 넣으면 한 번만 센다. 같은 ID에 다른 내용을 넣으면 오류다. **`plan`을 생략하면 기존 계획을 유지하고 지정하면 계획 전체를 교체한다.** 기존 결과 ID로 이전 계획과 판정을 조회할 수 있다.

`runs`의 `externalId`는 외부 기록 식별자다. `performedAt`은 시간대가 포함된 실제 수행 시각이다. 시각을 모르면 생략한다. `importedAt`은 처음 반입할 때 시스템이 부여한다. 원시 출력은 [외부 보고서](analysis-cli.md#3-정적-분석과-외부-보고서) 입력도 지원한다.

`runs`에서 `condition`·`expected`·`observed`는 선택 사항이다. `status`는 절차 자체의 통과 `passed`, 실패 `failed`, 명시적 미수행 `skipped`, 실행기 오류 `error`를 구분한다. 보고서에 수행 기록이 없으면 빈 수행을 만들지 않는다.

## 2. 검토한 조건과 계획을 입력하는 규칙

`plan` 아래의 모든 배열은 생략할 수 있다. 검토자가 원문을 대조해 확인한 조건만 등록한다. 각 행은 `id`와 `source`로 식별자와 출처를 남긴다. `evidence`는 `id` 대신 `runId`를 쓴다. 참조는 같은 분석 결과 안에서 해석한다. 알 수 없는 필드, 끊어진 참조, 중복 ID, 검증 방법 불일치는 반입을 거부한다.

| 배열 | 필수 필드와 의미 | 선택 사항과 한계 |
| --- | --- | --- |
| `obligations` | `specId` 명세 항목, `method` 검사·시험·증명·감사 중 하나(`check`, `test`, `proof`, `audit`), `environment`, `procedureIds` 검토한 절차 ID 목록 | `condition`과 `expected`는 적용할 조건과 명세 기대값이다. `requirement`는 `required`가 기본이며 보강 `supplemental`, 비적용 `not-applicable`, 미검토 `unreviewed`, 미확인 `unknown`도 허용한다. |
| `evidence` | 증명은 `proof.assumptions`와 `proof.remaining` 문자열 배열, 감사는 `audit.population`과 `audit.sampled` 양의 정수 및 `audit.selection` 선정 방식 | 전제가 없다는 사실도 빈 배열로 나타낸다. 미완료 증명과 모집단 일부만 확인한 감사는 판단을 보류한다. 의무에 `auditScope: "sample"`을 명시하면 해당 표본만 판단한다. |
| `decisions` | `subject` 적용 범위, `choice` 선택한 방안 | `commits`로 적용 판본을 한정하고 `supersedes`로 같은 범위의 과거 결정을 대체한다. 유효한 결정이 여럿이면 재검토한다. |
| `criteria` | `obligationIds` 기능·성능 의무 ID 목록 | `decisionId`를 지정하면 현재 유효한 결정일 때만 판정한다. 처리 코드는 `implementationIds`, 확인 전 후보는 `candidateIds`에 넣는다. |
| `stages` | `criterionIds` 인수 기준 ID 목록 | `after`는 선행 단계 ID 목록이다. 순환하면 진입 판단을 보류한다. `entry` 진입 조건과 `execution` 수행 기록을 따로 읽는다. |
| `tasks` | `title`, `stageIds`, `scope` 집계 대상 `included`·목표 `goal`·보류 `held`·제외 `excluded` | `reported`에 담당자의 원문 보고를 적는다. `category`는 기능 `feature`가 기본이며 `performance`는 기능 작업 집계에서 분리한다. |

- `criteria`·`stages`·`tasks`의 `rule`은 적용할 기준이 모두 필요한 `all` 또는 하나 이상 필요한 `any`다. 규칙이나 대상 목록이 없으면 완료를 단정하지 않는다.
- 의무 하나는 성질과 환경·입력 한 조합이다. 절차에 해당하는 같은 커밋·환경의 수행만 적용하며 `condition`을 지정하면 같은 문자열이 필요하다. 적용하지 않은 수행과 이유는 `evaluation.obligations[].excluded`에 남는다.
- `expected`를 지정하면 `observed`와 직접 대조한다. 관찰값이 없으면 판정 불가다. `/1`에서 `expected`를 생략하면 절차 판정을 채택한다. `/2`에서 시험 의무의 `expected`를 생략하면 `checks`로 해당 시험의 단언을 채택한 이유까지 지정해야 한다. 근거가 없으면 `missing-check`로 남는다. 반환값 성공만으로 여러 성질을 확인했다고 등록하지 않는다.
- `checks`는 `{ "procedureId": "V1", "assertionId": "A1", "reason": "거절 여부를 직접 대조했다" }` 형태의 배열이다. 같은 결과에서 추출한 시험과 그 안의 단언 ID를 사용한다. `testScope`는 계획에 명시된 `unit`·`integration`·`e2e` 중 하나를 선택한다. 경로에서만 추정한 범위는 `diagnosis.methods[].scopeCandidate`로 구분한다.
- 원문이 참고·제안·보류·대체 상태이면 필수 의무나 성능 목표로 지정할 수 없다. 상태 미확인 원문은 출처가 있는 외부 계획이 필수 의무로 지정할 경우 그 계획의 범위에서만 적용한다.
- `evaluation.procedures`는 계획이 없어도 시험 정의와 수행 여부를 보여준다. `evaluation.obligations`는 미연결 `unlinked`, 수행 미확인 `missing-run`, 적용 가능한 수행 없음 `no-applicable-run` 등을 구별한다. `assessments`에서 근거가 된 각 수행을 확인한다. 종합 판정은 `met`·`unmet`·`conflict`·`unknown`이다.

## 3. 성능 자료를 반입하는 방법

기능 의무와 별도로 `plan`에 아래 세 배열을 넣는다. [예시 표본과 기준](performance.md#측정-기록과-계산)을 그대로 실행하는 예는 [판정 시험](../../tests/reconstruction-evaluation.test.mjs)의 `measurementPlan`이다.

| 배열 | 기록할 값 |
| --- | --- |
| `metrics` | `implementationId` 측정할 구현, `procedureId` 부하 시험, `condition`, `environment`, `boundary` 측정 경계, `unit` 단위, `load` 초당 요청 수, `warmup` 앞에서 제외할 수, `sampleCount` 유효 표본 수, `percentile` 1~100 사이 정수 |
| `measurements` | `metricId`, `runId`, 실제 `boundary`·`unit`·`load`·`warmup`, 예열을 포함해 시간순으로 나열한 `samples`, 오류·누락 건수 `errors`, 원문 보고값 `reported`는 선택 사항 |
| `performance` | 명세 `specId`, `metricId`, `operator`(`<=` 또는 `>=`), `limit` 한계값, `basis` 절대값 `absolute` 또는 증가율 `changePercent`. 증가율에는 `baselineCommit` 기준 판본이 필요하다. |

실제 판본·환경·입력은 수행에서 읽는다. 부하나 단위가 다르거나 표본 수 불일치·오류가 있으면 `evaluation.measurements[].reasons`로 사유를 남긴다. 예열을 제외한 표본을 정렬해 `ceil(백분위 × 표본 수 / 100)`번째 값을 뽑는다. 보고값과 차이는 `reportedMatches`에서 확인한다. 현재는 판본마다 조건에 맞는 측정이 하나일 때만 판정한다. 증가율은 반올림 전 값으로 비교하며 기준값이 0이거나 기준 측정이 없으면 상대 판정만 보류한다.

## 4. 집계의 의미와 현재 한계

`plan.scope`의 `source`로 계획 범위를 밝히고 그 전체를 확인했을 때만 `complete: true`를 쓴다. `evaluation.coverage`에서 `members`는 대상 ID, `confirmed`는 충족 ID, `remaining`은 나머지 ID다. `numerator`와 `denominator`는 각 건수다. 분모를 모르면 `null`, 적용할 항목이 없으면 `0`이다. 항목 필터를 걸어도 집계는 같은 계획 전체를 사용한다.

- `tasks`·`implementation`은 포함된 기능 작업과 그 인수 기준을 센다. `linked`·`satisfied`는 명시한 필수 의무만 센다. `tests`는 해당 의무와 연결된 현 판본의 판정 가능한 시험 수행을 중복 없이 세며, ID가 다른 재시도는 각각 센다.
- `execution`은 절차와 환경 조합을 센다. 필수 의무에 절차가 하나라도 빠졌다면 전체 분모를 보류한다. `code`는 이 입력에서 계측 자료를 처리하지 않아 미확인이다.
- `measured`는 판정에 필요한 측정값을 확보한 성능 의무, `performance`는 요구를 충족한 성능 의무를 센다.
- 현재 `analysis apply`는 검토자가 지정한 대응과 보고서의 기록을 반입한다. 판본 간 증거 승계, 자동 증명·감사 수행, 직접 부하 시험과 임의 통계량 집계는 이 입력 경로에서 지원하지 않는다.

[출고 검토 입력 예시](../../tests/fixtures/reconstruction/shipment-review.mjs)에서 `shipmentReview`는 규칙·행동·시험·보고서·인수 기준을 연결한다. `shipmentReport2`로 같은 판본의 보고서만 추가하면 나머지 계획을 보존하면서 완료가 확인된 기능 작업은 0/2에서 1/2로 달라진다.
