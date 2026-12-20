# 재작성 구현 및 검증 기록

2026-12-21 · [작업 순서](reconstruction.md) · [인수 시험](reconstruction-checks.md) · [요구사항 대응](../spec/reconstruction-requirements.md) · [실행 방법](../spec/analysis-cli.md)

**출고 프로그램의 규정·코드·시험을 동작 등록 없이 조사하고, 검토와 보고서를 더한 뒤 별도 CLI 프로세스에서 재조회했다.** [언어별 지원과 검증 기록](language-transition.md)에 직접 실행과 형식별 한계를 기록한다.

## 이번에 확인한 범위

출고 사례를 적용한 커밋은 `47d544b`, 자체 분석 중 표 처리 문제를 보완한 커밋은 `dc17a03`이다. 이후에 확장한 언어와 실행 경로는 별도 기록을 따른다.

| 작업 | 확인한 결과와 근거 | 남은 범위 |
| --- | --- | --- |
| RW-01 | [출고 프로그램](reconstruction-baseline.md)의 원본과 검토 자료를 분리하고 초기 조항 102개와 독립 요구 17개를 작업·시험에 배정했다. | 작업을 배정한 사실만으로 시험 통과를 판정하지 않는다. |
| RW-02 | [모델 시험](../../tests/reconstruction-model.test.mjs)과 [저장소 시험](../../tests/reconstruction-store.test.mjs)에서 항목·판본·그룹·분리 이력, 복수 결과, 잠금·중단·변조·경로 보호를 확인했다. | 모호한 항목의 동일성과 통합은 검토 자료가 필요하다. |
| RW-03 | [CLI 시험](../../tests/reconstruction-cli.test.mjs)에서 정적 분석 → 검토 → 보고서 반입 → 새 프로세스의 조회·비교를 확인했다. | 사람이 검토한 대응을 사용했다. 자연어 명세와 코드의 의미상 일치를 자동 확정하지 않는다. |
| RW-04 | [추출 시험](../../tests/reconstruction-extract.test.mjs)과 [변경 시험](../../tests/reconstruction-incremental.test.mjs)으로 Markdown·JS·TS의 경로, 접점과 호출, 문서 이동·수정·삭제를 대조했다. | 증분 재사용은 같은 수집기 버전의 최초 정적 결과 중 바뀌지 않은 문서로 제한한다. 코드 관계는 다시 조사한다. 추가 언어의 정적 조사 범위는 [검증 기록](language-transition.md)에서 확인한다. |
| RW-05 | [CLI 직접 실행](../../tests/reconstruction-cli.test.mjs)에서 TAP 출력을 시험 정의와 대조한다. [판정 시험](../../tests/reconstruction-evaluation.test.mjs)은 증명 전제, 감사 범위, 상충과 판본 차이를 구별한다. | 출력과 일치하는 절차만 자동 연결한다. 명세상 기대한 값이나 부수 효과를 대조할 때는 개별 관찰 자료가 필요하다. |
| RW-06 | [평가 입력](../spec/evaluation-input.md)으로 기획·결정·인수·단계·범위별 분모를 검증했다. | 사용자 제공 계획을 사용한다. 기획 시스템 동기화와 계측 기반 코드 커버리지는 미지원이다. |
| RW-07 | [성능 판정](../../packages/core/src/evaluation-performance.ts)에서 가상 표본으로 절대 한계와 증가율, 부하 불일치·표본 누락·기준값 0을 대조했다. | 정수 백분위와 비교 가능한 판본별 한 건을 지원한다. 새 부하 발생, 반복 측정의 결합과 회귀 원인 진단은 수행하지 않는다. |
| RW-08 | [현황판 및 API 시험](../../tests/reconstruction-explorer.test.mjs)과 [스킬 시험](../../tests/reconstruction-skills.test.mjs)으로 표·그래프·검색, 조회 전후 불변, HTTP 쓰기 거부, 스킬 예시 명령을 확인했다. | 스킬 문서의 명령을 실행한 결과다. 실제 사용자 질문에 대한 에이전트별 설명 품질과 대규모 화면 성능은 평가하지 않았다. |
| RW-09 | [공개 규약](reconstruction-checks.md#4-공개-규약과-데이터-경계)을 항목 단위 분석 경로로 한정했다. | 실제 검증한 형식과 환경은 [언어별 기록](language-transition.md)에서 확인한다. |

## 시험 보고서 두 건으로 확인한 차이

[출고 프로그램](../../tests/fixtures/reconstruction/shipment/)을 정적으로 조사해 규정 7~9행을 각각 추출했다. [검토자가 제공한 가상 입력](../../tests/fixtures/reconstruction/shipment-review.mjs)에서 보고서 8번은 요청 6의 거절만 확인한다. 같은 커밋에 보고서 9번을 추가하면 요청 5의 승인도 확인한다.

| 인수 범위 | 보고서 8번 | 보고서 8·9번 |
| --- | ---: | ---: |
| 완료를 확인한 작업 | 0/2 | 1/2 |
| 구현 근거가 있는 조건 | 2/3 | 2/3 |
| 검증 절차 연결 | 2/3 | 2/3 |
| 필수 검증 의무 충족 | 1/3 | 2/3 |
| 판정이 있는 시험 수행 중 통과 | 1/1 | 2/2 |

기록 보호는 절차 미연결이다. 이 예시와 별개로 직접 실행한 시험 3건에는 재고 조회 시험도 들어 있다. 직접 실행의 판정은 가상 보고서의 사건 번호나 관찰값으로 사용하지 않았다.

## 자체 분석을 재현하려면

커밋 `dc17a0388cae5eb3d766233f04df8232983b50aa`에서 179개 파일을 읽고 51개를 제외했다. 항목 후보 12,021개와 관계 9,188개가 나왔다. 이 수치는 검토를 마친 명세나 검증이 끝난 기능의 개수가 아니다. 이전 조사에서는 규약표의 참고 링크를 새 요구로 중복 추출했다. [Markdown 수집기](../../packages/adapters/src/analysis-markdown.ts)에서 이를 바로잡고 문서에 적힌 판본도 보존했다.

[UL2-ITEM-004](../spec/reconstruction-requirements.md#L16)는 문서·코드·시험을 따로 찾아 관계의 확정 여부를 구별할 것을 요구한다. 당시 [검토 입력](evidence/dc17a03-at04.json)의 원문 위치는 해당 커밋 기준이다. [TAP 결과](evidence/dc17a03-at04.tap#L2-L3)는 해당 사례의 실행 근거다. 현재 커밋의 수행 여부는 그 커밋에서 다시 확인한다.

아래는 이 저장소 루트에서 빌드한 뒤 현재 커밋에 대해 독립적으로 확인하는 예다. 마지막 줄은 대상 코드를 실행한다. 실행을 요청한 경우에만 깨끗한 HEAD에서 수행한다.

```sh
cli=packages/cli/dist/bin.js
base=$(node "$cli" analysis scan --json |
  node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).id")
node "$cli" analysis show --result "$base" --find UL2-ITEM-004
node "$cli" analysis run --result "$base" --format tap -- \
  node --test --test-reporter=tap --test-name-pattern=AT-04 tests/reconstruction-cli.test.mjs
```

실행 후 결과의 `runs`에서 시험 ID·사건 위치·환경과 출력의 대응을 확인한다. 다른 판본에 사용한 검토 입력을 그대로 적용하지 않는다. [평가 입력 규약](../spec/evaluation-input.md)에 따라 해당 판본의 명세와 시험을 대조한 판단을 별도로 남긴다.

## 실행 환경과 검사 기록

앞의 자체 분석은 macOS arm64, Node.js `v26.15.1`, npm `11.21.3`에서 수행했다. 이 환경은 당시 조사 범위다. 현재 검사 결과와 미검증 조건은 [언어 전환 기록](language-transition.md), 다른 운영체제와 CI의 검증 범위는 [별도 계획](cross-os-and-ci-plan.md)에서 확인한다.
