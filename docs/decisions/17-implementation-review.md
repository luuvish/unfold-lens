# 1차 구현 재검토

2026-12-20 · 검토 대상은 커밋 `362d7380a759600f8f47e8c7aedeb7af0efba289`의 구현과 기존 문서다. [기본 개념](16-program-analysis-and-explanation.md)에서 출발해 대표적인 수집·저장·검토·설명·조회 경로와 검증 범위를 살폈다. [명세별 검토](18-requirements-review.md)와 [재구성 계획](../milestones/reconstruction.md)을 함께 읽을 수 있다.

**핵심 판단** — 현재 코어는 등록한 동작에 대해 근거가 충분한지 검토하는 데 유용하다. 하지만 아직 동작으로 묶이지 않은 요구사항·공통 구현·검증도 처음부터 찾고, 하나의 요구를 어떤 검증이 어디까지 검사하는지 추적하려면 이들을 독립적으로 식별할 수 있어야 한다.

## 1. 같은 근거에서 무엇이 달라지는가

[elk-rs 예제의 저장된 검토 입력](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/examples/elk-rs-layered/review-input.json)을 읽어 메모리에서 조건만 바꾸었다. 2026-12-20 macOS arm64, Node.js `v26.15.1`에서 워크스페이스의 TypeScript 소스를 직접 불러 `reviewBehaviors` → `buildViewModel`, `scaffoldExplanation`을 호출했다. 모든 경우 `evidence` 29건과 원본 검증 판정 배열을 유지했다. 원본 파일은 변경하지 않았다.

| 실험 | 바꾼 부분 | 실제로 확인한 결과 | 설계에 주는 의미 |
| --- | --- | --- | --- |
| A | 원래 입력 | 등록 동작 3개, 기능 묶음 `coffman`·`edge`, 명세별 항목 2개. 검증 항목의 수행 상태는 모두 `executed` | 비교 기준으로 사용한다. |
| B | A의 모든 동작 ID와 이를 참조하는 `behaviorId` 앞에 `layout/`을 붙임 | 기능 묶음이 `layout` 하나로 바뀌었다. 명세별 항목 수와 수행 상태는 같았다. | 기능 그룹의 근거를 이름과 분리할 필요가 있다. |
| C | A의 `behaviors`, `links`, 두 탐색 범위 배열을 비움 | 문서 근거 2건이 남아 있지만 기능 및 명세별 목록은 모두 0건이다. 설명 초안은 등록 동작이 없다고 답했다. | 수집한 항목 목록과 관계가 확인된 항목 목록을 구분해야 한다. |
| D | A에서 `specification`, `implementation`, `check` 연결만 남김 | 수행 상태는 세 건 모두 `unknown`이다. 시나리오 목록은 한 묶음으로 ‘실행 시나리오 없음 (미실행)’이라고 표시했다. | 기록과의 연결이 없다는 이유로 미실행을 단정하는 표현을 고쳐야 한다. |

B는 [기능명 추출](../../packages/explorer/src/view-model.ts#L299-L305)과 [기능별 묶음 생성](../../packages/explorer/src/view-model.ts#L711-L725)으로 설명된다. C에서는 [명세 역색인이 연결에서 만들어지고](../../packages/core/src/review-core.ts#L280-L287) [설명 초안이 선택된 동작을 기준으로 작성된다](../../packages/explainer/src/scaffold.ts#L849-L865). D에서는 [코어의 실행 판정 기준](../../packages/core/src/review-core.ts#L243-L251)과 [시나리오 분류에 붙이는 문구](../../packages/explorer/src/view-model.ts#L737-L747)가 다르다. 이 실험은 저장된 입력에 대한 검토 결과이며 Rust나 Java를 다시 실행한 결과는 아니다.

## 2. 일반 문서에서도 같은 단위로 추출되는가

`collectSpecDocRecords`에 메모리에서 만든 두 파일을 제공했다. `README.md`에는 제목과 ‘재고가 부족하면 출고하지 않는다’라는 문장, `docs/spec.md`에는 같은 문장을 `WH-001`과 `UL-ABC-001`로 표시한 두 표 행을 넣었다. 두 행의 판본은 1이다. 임시 입력은 실제 명세에 추가하지 않았다.

**관찰** — 문서 전체를 가리키는 레코드 2건과 `UL-ABC-001` 행을 가리키는 레코드 1건이 나왔다. `WH-001` 행과 일반 문장은 파일 단위 레코드에서 읽을 수 있었고 개별 조항 ID는 생성되지 않았다.

**코드 해석** — [현재 Markdown 수집기](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/app/src/orchestrator.ts#L267-L353)는 파일 전체와 특정 형식의 요구사항 표 행을 추출한다. 다른 문서에 대해서는 [수동 문서 등록 경로](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/app/src/workflows.ts#L1512-L1605)도 있다. 이번 실험은 자동 추출 함수만 다뤘다.

**제안** — 문서 원본을 보존한 채 절·표·문장 범위에서 항목을 추출하도록 한다. 원문에 번호가 없어도 검토 가능한 후보를 만들고, 도구가 읽은 번호와 분석기가 부여한 ID를 나눈다. 같은 문장인지 여부만으로 합치지 않는다.

## 3. 기존 코드에서 보존할 것과 다시 설계할 것

아래는 소스에서 읽은 책임과 그에 따른 **제안**이다. 패키지별로 새 소속을 일대일로 정하지 않는다. 같은 파일에 섞인 책임은 사용자 요청, 분석 판단, 설명 생성 단계로 나누어 검토한다.

### 프로그램 분석기

| 현재 근거 | 보존할 점 | 다시 설계할 점 |
| --- | --- | --- |
| [core의 관계](../../packages/core/src/schema.ts#L263-L302)와 [판정](../../packages/core/src/review-core.ts#L201-L263) | 근거와 이유 검사, 실행·미실행·미확인, 기준별 판정과 충돌 구분 | `Link`의 출발점이 항상 `behaviorId`다. 임의의 두 항목 간 관계, 그룹 소속, 수행과 판정을 각각 표현해야 한다. |
| [store의 레코드](../../packages/store/src/lens-store.ts#L1063-L1119)와 [검토 파일](../../packages/store/src/lens-store.ts#L1187-L1210) | 불변 원본, ID 검증, [대상 보호](../../packages/store/src/integrity.ts#L338-L405) | 동일한 커밋에 자료가 추가될 때 이전 설명이 인용한 분석 시점과 각 항목의 판본을 재현하는 방법이 필요하다. |
| [adapters](../../packages/adapters/src/registry.ts#L117-L139)와 [시험 이름 대조](../../packages/adapters/src/languages/shared.ts#L373-L399) | 원본 위치와 도구별 한계, 모호한 시험 대응을 구분하는 처리 | 소스 위치, 개념 항목, 검증 방법, 개별 수행을 나눈다. 이름 대응만으로 요구사항과의 관계를 확정하지 않는다. |
| [plugin-sdk](../../packages/plugin-sdk/src/index.ts#L139-L222), [runners](../../packages/runners/src/lifecycle.ts#L165-L219), [toolchains](../../packages/toolchains/src/provider.ts#L106-L153) | 환경·실행·수집 수단의 분리와 무결성 보호 | 외부 수집기가 제공할 수 있는 관찰과 후보를 명시하고 최종 관계를 확인할 책임을 분리한다. |
| [incremental의 승계 제한](../../packages/incremental/src/staleness.ts#L555-L569)과 [버전 비교](../../packages/incremental/src/diff.ts#L43-L97) | 이전 실행 판정의 자동 승계 금지 | 항목 이동, 이름 변경, 분리·통합, 그룹 재편, 규칙의 의미 변경을 분리해 설명 영향까지 추적한다. |

### 프로그램 현황판

| 현재 근거 | 보존할 점 | 다시 설계할 점 |
| --- | --- | --- |
| [explainer의 흐름도](../../packages/explainer/src/scaffold.ts#L683-L761), [설명 검사](../../packages/core/src/explain-check.ts#L79-L133) | 문장·셀·노드에서 근거를 찾고 미확인 사유를 남기는 방식 | 현재 기본 흐름도의 ‘진입 → 동작 → 결과’는 검토를 요약한다. 구성 요소 간 의존, 실제 사건 순서와 구분해야 한다. |
| [explorer의 표시 데이터](../../packages/explorer/src/view-model.ts#L95-L111)와 [공통 코드 분류](../../packages/explorer/src/view-model.ts#L609-L649) | 리포트와 API가 공유하는 조회 결과, 원본 위치와 공유 코드 | 참조된 동일 코드와 실제 구성 요소의 책임을 구분한다. 미연결 항목, 그룹, 관계의 조건으로도 찾아야 한다. |
| [app의 조회 준비](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/app/src/workflows.ts#L2602-L2624)와 [서버의 조회 준비](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/explorer/src/server.ts#L156-L185) | 저장된 근거를 읽어 재계산하고 결과를 표시하는 흐름 | 두 경로가 각각 검토 입력을 조립한다. 같은 분석 시점과 필터에 같은 대답을 주는 조회 규칙으로 합친다. |

### 사용자 도구와 스킬

[cli의 명령 처리](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/cli/src/main.ts#L312-L444)는 인자 전달, 결과 포맷 선택, 리포트 생성, 서버 시작을 함께 조율한다. [app의 수집](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/app/src/workflows.ts#L933-L1026)과 [검토](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/app/src/workflows.ts#L2143-L2160)는 후보 수집과 등록된 동작 검토를 구분한다. 이 구분을 살려 사용자가 검색한 항목이 **발견됐는지, 검토됐는지, 검증됐는지**를 구별해 안내해야 한다.

| 현재 자료 | 재구성 방향 |
| --- | --- |
| [통합 스킬](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/skills/unfold-lens/SKILL.md) | 사용자 질문을 조회와 새 조사로 구분하고 선택한 결과를 유지한다. |
| [검토 스킬](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/skills/unfold-lens-review/SKILL.md) | 동작 등록 외에도 항목 경계, 그룹 근거, 직접 관계와 추론 후보를 검토한다. |
| [설명 스킬](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/skills/unfold-lens-explain/SKILL.md) | 사용자의 용어로 설명하면서 항목·관계·근거를 각각 가리킨다. |
| [비교 스킬](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/skills/unfold-lens-compare/SKILL.md) | 비교 조건을 정하는 분석 작업과 차이를 풀이하는 설명 작업을 나눈다. |

## 4. 현재 검증으로 어디까지 말할 수 있는가

- **저장소 자체 분석** — [자기 적용 테스트](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/tests/dogfood.test.mjs#L323-L453)는 102개 조항의 위치·판본 대조와 6개 영역의 대표 동작 등록을 별도로 검사한다. [M5 실행 기록](../milestones/M5-incremental-diff-and-dogfooding.md#L58-L68)은 커밋 `7c68e04`의 전체 테스트 130개 중 128개 통과, 2개 건너뜀과 별도 Docker 시험 2개 통과를 남겼다. 102개 전부에 대해 개별 구현과 수행 근거를 확정했다는 뜻은 아니다.
- **실제 프로그램** — [elk-rs의 세 모델](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/examples/elk-rs-layered/README.md#L12-L36)에서 기준값은 모두 일치했다. 특정 입력 하나만 명세 부합 판정이 있었다. 내부 구현 위치와의 연결은 확인되지 않았다. 이 차이를 새 구조의 비교 기준으로 유지한다.
- **환경** — [M3 기록](../milestones/M3-runners-toolchains-and-adapters.md#L90-L102)은 macOS Colima에서의 마운트 실증과 남은 검증 범위를 구분한다. [다른 OS와 CI](../milestones/cross-os-and-ci-plan.md)는 보류 상태다. [원격 실행기](../../packages/runners/src/remote.ts#L17-L43)는 미가용 상태를 반환한다.
- **이번 검토** — 기존 TypeScript 소스를 직접 읽어 실행한 코어·예제 테스트 27개와 [탐색기 테스트](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/tests/explorer.test.mjs) 6개가 통과했다. [조회 전용 규칙](../spec/05-explanation-and-explorer.md#L162)은 [메서드 검사](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/packages/explorer/src/server.ts#L285-L300)와 이어진다. [조회 시험](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/tests/explorer.test.mjs#L738-L750)은 `200`, [다른 네 메서드 시험](https://github.com/luuvish/unfold-lens/blob/362d7380a759600f8f47e8c7aedeb7af0efba289/tests/explorer.test.mjs#L866-L873)은 `405`를 확인했다. `405`는 이 구현의 선택이며 해당 조항은 허용 메서드를 규정한다. 이번 검토에서는 전체 빌드나 외부 실행 환경을 재검증하지 않았다.

[다음 단계에서 확인할 일](../milestones/reconstruction.md)은 A~D의 결과와 문서 추출 사례를 재현하고, 바꿔야 할 결과와 유지할 결과를 먼저 시험으로 표현하는 것이다.
