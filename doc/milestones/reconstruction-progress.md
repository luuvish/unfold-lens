# 재작성 구현 및 검증 기록

2026-12-20 · [작업 순서](reconstruction.md) · [인수 시험](reconstruction-checks.md) · [요구사항 대응](../spec/reconstruction-requirements.md) · [실행 방법](../spec/analysis-cli.md)

**출고 프로그램의 규정·코드·시험을 동작 등록 없이 조사하고, 검토와 보고서를 더한 뒤 별도 CLI 프로세스에서 재조회했다.** 새 기능은 `analysis`로 선택한다. 기존 명령 11개와 저장 자료를 유지하고 있다.

## 이번에 확인한 범위

기준 실험은 `362d738`, 재작성 코드는 `47d544b`, 자체 분석에서 발견한 표 처리 보완은 `dc17a03`이다. 아래의 ‘확인’은 명시한 입력과 시험에 한한다.

| 작업 | 확인한 결과와 근거 | 남은 범위 |
| --- | --- | --- |
| RW-01 | [기준 실험](reconstruction-baseline.md)에서 기존 A~D와 조항 누락을 재현했다. 1차 조항 102개와 새 요구 17개를 작업·시험에 배정했다. | 보류 조항과 OS별 시험은 [별도 계획](cross-os-and-ci-plan.md)에서 추적한다. |
| RW-02 | [모델 시험](../../tests/reconstruction-model.test.mjs)과 [저장소 시험](../../tests/reconstruction-store.test.mjs)에서 항목·판본·그룹·분리 이력, 복수 결과, 잠금·중단·변조·경로 보호를 확인했다. | 모호한 항목의 동일성과 통합은 검토 자료가 필요하다. |
| RW-03 | [CLI 시험](../../tests/reconstruction-cli.test.mjs)에서 정적 분석 → 검토 → 보고서 반입 → 새 프로세스의 조회·비교를 확인했다. | 사람이 검토한 대응을 사용했다. 자연어 명세와 코드의 의미상 일치를 자동 확정하지 않는다. |
| RW-04 | [추출 시험](../../tests/reconstruction-extract.test.mjs)과 [변경 시험](../../tests/reconstruction-incremental.test.mjs)으로 Markdown·JS·TS의 경로, 접점과 호출, 문서 이동·수정·삭제를 대조했다. | 증분 재사용은 같은 수집기 버전의 최초 정적 결과 중 바뀌지 않은 문서로 제한한다. 코드 관계는 다시 조사한다. 외부 모듈·동적 호출과 추가 언어는 미지원이다. |
| RW-05 | [직접 실행과 반입](../../tests/reconstruction-cli.test.mjs)에서 `collect`가 만든 시험 판정 3건을 연결했다. [평가 시험](../../tests/reconstruction-evaluation.test.mjs)에서 증명 전제, 감사 범위, 상충과 판본 불일치를 구분했다. | 검토자가 지정한 절차·조건이 필요하다. 증명기와 감사 도구의 직접 실행 연동은 남아 있다. |
| RW-06 | [평가 입력](../spec/evaluation-input.md)으로 기획·결정·인수·단계·범위별 분모를 검증했다. | 사용자 제공 계획을 사용한다. 기획 시스템 동기화와 계측 기반 코드 커버리지는 미지원이다. |
| RW-07 | [성능 판정](../../packages/core/src/evaluation-performance.ts)에서 가상 표본으로 절대 한계와 증가율, 부하 불일치·표본 누락·기준값 0을 대조했다. | 정수 백분위와 비교 가능한 판본별 한 건을 지원한다. 새 부하 발생, 반복 측정의 결합과 회귀 원인 진단은 수행하지 않는다. |
| RW-08 | [현황판 및 API 시험](../../tests/reconstruction-explorer.test.mjs)과 [스킬 시험](../../tests/reconstruction-skills.test.mjs)으로 표·그래프·검색, 조회 전후 불변, HTTP 쓰기 거부, 스킬 예시 명령을 확인했다. | 스킬 문서의 명령을 실행한 결과다. 실제 사용자 질문에 대한 에이전트별 설명 품질과 대규모 화면 성능은 평가하지 않았다. |
| RW-09 | [공개 예제 이전과 복귀](reconstruction-legacy.md), [손상·반복 반입 시험](../../tests/reconstruction-legacy.test.mjs)과 아래 자체 분석을 수행했다. | 1차 저장소 전체, 실행 산출물·설명 파일의 일괄 이전과 기본 경로 전환은 남아 있다. |

## 시험 보고서 두 건으로 확인한 차이

[출고 프로그램](../../tests/fixtures/reconstruction/shipment/)에서 1차 조회는 동작과 명세 목록이 비었다. 새 경로는 정적 조사에서 규정 7~9행을 각각 추출했다. [검토자가 제공한 가상 입력](../../tests/fixtures/reconstruction/shipment-review.mjs)에서 보고서 8번은 요청 6의 거절만 확인한다. 같은 커밋에 보고서 9번을 추가하면 요청 5의 승인도 확인한다.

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

[UL2-ITEM-004](../spec/reconstruction-requirements.md#L16)에 대해 [조사·검토·조회 함수](../../packages/app/src/analysis.ts#L32-L98) 3개와 [CLI 시험](../../tests/reconstruction-cli.test.mjs#L17-L65) 1개를 연결했다. 다음 명령으로 직접 수행한 [TAP 결과 1번](evidence/dc17a03-at04.tap#L2-L3)을 [검토 입력](evidence/dc17a03-at04.json)에 연결해 해당 의무의 충족을 확인했다. **분모는 이 출고 사례 하나**다.

```sh
node --test --test-reporter=tap --test-name-pattern=AT-04 tests/reconstruction-cli.test.mjs
```

아래 명령은 기록된 시험을 사용해 같은 판본에서 연결과 판정을 재현한다. 결과 ID는 분석 시각에 따라 달라진다.

```sh
cli=packages/cli/dist/bin.js
result_id() { node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).id"; }
base=$(node "$cli" analysis scan --commit dc17a03 --json | result_id)
review=$(node "$cli" analysis apply --result "$base" --input doc/milestones/evidence/dc17a03-at04.json --json | result_id)
item=$(node "$cli" analysis show --result "$review" --find UL2-ITEM-004 --json |
  node -p "JSON.parse(require('node:fs').readFileSync(0,'utf8')).items.find(i=>i.externalId==='UL2-ITEM-004').id")
node "$cli" analysis show --result "$review" --item "$item"
```

## 실행 환경과 검사 기록

macOS arm64, Node.js `v26.15.1`, npm `11.21.3`에서 `npm ci --offline` 후 빌드했다. 루트 빌드는 TypeScript 7.1.2를 유지하고 `packages/adapters`에 정적 구문 분석용 TypeScript 6.0.3을 별도로 고정했다.

- `npm run build`, `npm run typecheck`, `npm run check:deps`, `npm run check:docs`, `npm run verify:determinism` 통과. 결정성 검사는 기존 공개 예제와 합성 레코드에 대한 로컬 검사다.
- `npm test`에서 170건 중 168건 통과, 실패 0건, 실컨테이너 시험 2건 건너뜀. Docker 데몬에 연결할 수 없었고 사용 가능한 Colima 인스턴스가 없었다. 추가 운영체제에서 실행한 결과는 없다.
- 실제 전환 전에 1차 저장소별 이전 누락과 호환성을 대조하고 복귀 절차를 검증한다. 기존 자료 삭제와 기본 명령의 의미 변경은 이번 구현에 포함하지 않았다.
