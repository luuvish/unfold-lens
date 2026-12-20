# RW-01 · 재작성 전 동작 재현

2026-12-20 · [작업 계획](reconstruction.md) · [인수 시험](reconstruction-checks.md) · [요구사항별 담당 작업](../spec/reconstruction-requirements.md)

**1차 수집기는 출고 문서 두 개와 시험 선언 세 개를 저장했다.** 같은 결과로 명세 목록을 열면 비어 있었지만 문서 ID로 직접 요청하면 읽을 수 있었다. 문서 발견, 조항 추출, 동작과의 연결을 따로 살펴야 하는 이유다.

## 실제로 수행한 범위

macOS arm64, Node.js `v26.15.1`, npm `11.21.3`에서 1차 구현 커밋 `362d7380a759600f8f47e8c7aedeb7af0efba289`을 별도 디렉터리에 풀고 [검증 코드](../../tests/reconstruction-baseline.test.mjs), [임시 저장소 준비 코드](../../tests/reconstruction-helpers.mjs), [출고 원본](../../tests/fixtures/reconstruction/shipment/)을 추가했다. 아래 명령의 AT-01 시험 세 건을 모두 통과했다.

```sh
base=$(mktemp -d)
git archive 362d7380a759600f8f47e8c7aedeb7af0efba289 | tar -xf - -C "$base"
mkdir -p "$base/tests/fixtures/reconstruction"
cp -R tests/fixtures/reconstruction/shipment "$base/tests/fixtures/reconstruction/"
cp tests/reconstruction-baseline.test.mjs tests/reconstruction-helpers.mjs "$base/tests/"
(
  cd "$base" &&
  npm ci --offline --no-audit --no-fund &&
  npm run build &&
  UNFOLD_LENS_REPLAY_BASELINE=1 node --test --test-name-pattern=AT-01 tests/reconstruction-baseline.test.mjs
)
```

위의 `--offline`은 패키지 캐시가 있던 환경에서 사용했다. 일반 회귀 시험에서는 재현용 환경 변수를 설정하지 않는다. `node --test tests/reconstruction-baseline.test.mjs`는 1차 공개 규약과 [기존 102개 및 신규 17개 요구](../spec/reconstruction-requirements.md)의 작업·시험 대응을 검사한다. 이 네 건도 통과했다. 개별 요구의 구현 여부는 각 인수 시험에서 확인한다.

## AT-01 관찰과 다음 시험의 기준

[기존 검토 입력](../../examples/elk-rs-layered/review-input.json)의 근거 29개와 판정 배열을 유지하고 [실험 A~D](../decisions/17-implementation-review.md)를 반복했다. 원본에 대응하는 프로그램을 다시 실행한 적은 없다.

| 입력 | 1차 프로그램에서 관찰한 결과 | 재작성 후 확인할 조건 |
| --- | --- | --- |
| A · 원래 입력 | 기능 그룹 `coffman`·`edge`, 명세 2개, 검사 3건 모두 `executed` | AT-15에서 원본별 변환 결과를 추적한다. |
| B · 동작 ID에 `layout/` 추가 | 기능 그룹이 `layout` 하나로 변경됐다. 명세 수와 수행 상태는 같았다. | AT-02·16에서 이름과 그룹 소속을 구분한다. |
| C · 등록 동작, 연결과 탐색 목록 제거 | 문서 근거 2건, 기능·명세 목록 0건, 설명은 등록 동작이 없다고 답했다. | AT-04·16에서 미연결 항목을 찾는다. |
| D · 명세·구현·검사 연결만 유지 | 검사 3건이 모두 `unknown`이지만 화면에 ‘실행 시나리오 없음 (미실행)’으로 분류됐다. | AT-07·13에서 수행 여부를 모를 때 미확인으로 표시한다. |
| 같은 문장과 두 개의 서로 다른 번호 | 파일 전체 2건과 `UL-ABC-001` 1판 한 행만 수집됐다. 일반 문장과 `WH-001` 행은 별도 조항으로 추출되지 않았다. | AT-05에서 문장과 행을 원문 위치로 구별한다. |

## 출고 프로그램의 1차 공개 규약

조사 대상은 테스트가 만든 Git 커밋 `14cd0363a9b441452875ff87994e0f6199e958c0`이다. [규정](../../tests/fixtures/reconstruction/shipment/docs/rules.md#L7-L9), [계획](../../tests/fixtures/reconstruction/shipment/docs/verification.md), [출고 처리](../../tests/fixtures/reconstruction/shipment/src/order.ts), [재고 조회](../../tests/fixtures/reconstruction/shipment/src/stock.ts), [시험](../../tests/fixtures/reconstruction/shipment/tests/order.test.ts) 다섯 파일만 포함한다.

| 조작 | 실제 결과 |
| --- | --- |
| `init --json`, `collect --level L1 --json` | 두 명령 모두 종료 코드 0. 동작 후보 3개, 문서 2개, 코드 3개. 코드 위치는 시험 선언 6~8·10~12·14~16행이다. 수행 시나리오는 없다. |
| `review`, `review --json` | 두 명령 모두 종료 코드 0. ‘표시할 동작이 없다’는 설명과 빈 명세 목록을 확인했다. 저장소와 JSON에서 근거 5건이 일치했다. |
| `review --badflag --json` | 종료 코드 1. 표준 출력은 비어 있고 표준 오류에 `CLI_USAGE_ERROR`가 기록됐다. |
| 커밋별 `view-model`, 문서 ID별 `specifications` 조회 | 둘 다 HTTP 200. 근거 색인 5건, 명세 목록 0건, 규정 문서 단건 조회 성공. |
| `POST /api/v1/commits` | HTTP 405, `METHOD_NOT_ALLOWED` |

별도 명령 `node --test tests/fixtures/reconstruction/shipment/tests/order.test.ts`에서 시험 세 건이 통과했다. 이 실행은 원본 예제의 동작 확인에 한정했다. 분석용 임시 저장소에 이 실행 결과를 넣지 않았다. [출고 규정 8행](../../tests/fixtures/reconstruction/shipment/docs/rules.md#L8)의 기록 보호는 [거절 시험](../../tests/fixtures/reconstruction/shipment/tests/order.test.ts#L6-L8)에서 단언하지 않는다. 보고서 8번을 반입하는 AT-04에서는 이 차이를 확인한다.
