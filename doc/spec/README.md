# 프로그램 전체 구조

[기본 개념](../decisions/16-program-analysis-and-explanation.md)에서 **프로그램 분석기·프로그램 현황판·사용자 도구**의 역할을 정했다. 아래의 데이터 전달 방식과 세부 기능은 **재구성 설계안**이다. 현재 코드에 적용되는 [1차 명세](#기존-구현의-명세)는 별도로 보존한다.

현재 사용할 수 있는 [분석 CLI와 웹 조회](analysis-cli.md), [검증·계획·성능 입력](evaluation-input.md), [요구사항별 검증 조건](reconstruction-requirements.md)은 [구현 및 검증 기록](../milestones/reconstruction-progress.md)과 함께 읽는다.

개발자는 [계획 항목과 설계 결정](analysis-data.md#기획과-개발-진행은-어디에-속하는가)을 출발점으로 선택할 수 있다. 각 작업의 인수 기준에서 명세·구현·검증을 대조한 결과가 [개발 상태와 검증 단계별 현황](development-status.md)으로 이어진다.

## 사용자가 질문하면 무엇이 일어나는가

“재고가 부족할 때 출고를 막는 규칙은 어디에서 확인하는가?”라는 질문을 생각해 보자. 사용자는 이미 분석한 프로그램을 열 수도 있고 처음부터 분석을 요청할 수도 있다. 둘의 차이는 근거를 새로 수집하는지에 있다.

```mermaid
flowchart LR
    U["사용자"] <-->|요청과 응답| T["사용자 도구"]
    T <-->|조사 요청과 결과 식별자| A["프로그램 분석기"]
    P["대상 프로그램과 개발 자료"] -->|기획·명세·구현·검증| A
    A -->|저장한 분석 데이터| D["프로그램 현황판"]
    T <-->|질문과 근거가 담긴 설명| D
```

| 사용자가 하는 일 | [프로그램 분석기](analyzer.md) | [프로그램 현황판](dashboard.md) | [사용자 도구](user-tools.md) |
| --- | --- | --- | --- |
| 소스를 처음 분석한다 | 구성을 조사하고 근거와 연결을 저장한다 | 확인한 부분과 남은 범위를 개요로 보여준다 | 대상과 범위를 받아 진행 상황과 결과를 알린다 |
| 목표별 진행을 확인한다 | 계획·결정·기준과 판정, 지표별 집계 근거를 제공한다 | 작업별 상태, 검증 단계, 미확인 범위와 이유를 보여준다 | 선택한 목표와 기준 시점, 판본과 환경을 유지한다 |
| [성능 목표](performance.md)를 확인한다 | 지표와 측정 경계, 계획과 실제 조건, 측정값과 기준별 판정을 연결한다 | 절대 한계와 기준 판본 대비 변화, 비교할 수 없는 조건을 설명한다 | 대상과 기준 판본, 부하, 환경, 측정 ID를 유지한다 |
| 저장한 결과에 질문한다 | 기존 분석 데이터를 제공한다 | 질문과 관련된 부분을 골라 원문과 함께 설명한다 | CLI, 웹 서버, 스킬로 결과를 전달한다 |
| 실행 기록을 추가로 확인한다 | 선택한 조건의 실행 자료를 수집하고 출처를 남긴다 | 이전 답변에서 무엇이 달라졌는지 보여준다 | 추가 분석 요청과 단순 조회를 구분한다 |

## 세 부분이 공유할 내용

[프로그램 분석의 필수 개념](analysis-data.md)은 명세·구현·검증에서 무엇을 구분하는지 설명한다. [분석 데이터 명세](analysis-records.md)는 이를 기록하는 데 필요한 정보와 조건을 정의한다. 세 부분이 같은 분석 결과에서 같은 규칙·구현·검증을 가리키고, 같은 근거로 돌아갈 수 있어야 한다.

구현 언어나 파일 형식을 정하기 전에 다음 세 가지를 주고받을 수 있어야 한다. 한 프로그램에 여러 버전, 같은 버전에 여러 번의 실행이 있는 경우를 포함한다.

| 전달할 내용 | 누가 만들고 누가 쓰는가 | 정보가 부족하면 |
| --- | --- | --- |
| **조사 요청** — 대상 버전, 관심 영역, 확인할 조건, 사용 가능한 자료와 실행 범위 | 사용자 도구 → 분석기 | 대상이 모호하면 후보를 알려 준다. 실행할 수 없는 조건은 조사 한계로 남긴다. |
| **분석 결과** — 대상 판본과 조사 범위, 항목·그룹·관계와 근거, 성질별 의무·절차·수행·관찰·판정 | 분석기 → 현황판, 사용자 도구 | 어느 단계까지 확인했는지와 남은 질문을 보존한다. |
| **설명** — 어떤 결과를 읽었는지, 요약과 세부 내용, 근거로 가는 경로, 답변의 한계 | 현황판 → 사용자 도구 | 원본을 열 수 없는 경우 원래 위치와 열지 못한 이유를 표시한다. |

분석 결과를 고를 때 **대상 버전과 분석 시점**을 함께 구분한다. 같은 버전에 실행 결과를 보태도 이전에 작성한 설명이 어떤 자료를 읽었는지 알 수 있어야 한다. 한 화면에서 여러 결과를 대조할 때는 조건과 환경을 각각 밝힌다.

## 역할이 겹치는 도구를 다루는 방법

- CLI의 명령 이름, 인자, 종료 상태는 사용자 도구에서 정한다. 표에 어느 관계와 근거를 표시할지는 현황판에서 정한다.
- 웹 서버를 시작하고 접속하는 과정은 사용자 도구에 속한다. 조회 API의 답변과 그래프·테이블의 내용은 현황판에 속한다. 읽기 전용 조회에서 분석이나 테스트를 실행하지 않는다.
- 사용자의 요청을 받아 작업을 고르는 스킬, 근거를 수집하고 관계를 검토하는 스킬, 결과를 설명하는 스킬은 각각 다른 일을 맡는다.

이 구분으로 패키지 개수나 서버 프로세스 수를 정하지 않는다. [한 사례를 처음부터 끝까지 따라가기](walkthrough.md)에서 구분이 실제 질문에 맞는지 확인한다.

## 기존 구현의 명세

1차 구현은 아래 여섯 문서의 `UL-*` 102개 조항을 기준으로 삼았다. 기존 식별자와 판본은 그대로 보존한다. [조항별 재검토](../decisions/18-requirements-review.md)는 다음 설계를 위한 제안이다.

| 1차 명세 | 다루던 내용 |
| --- | --- |
| [01 아키텍처](01-system-architecture.md) | 패키지 의존, 실행 흐름과 시스템 제약 |
| [02 기능과 CLI](02-features-and-cli.md) | 분석 수준, 워크플로, 명령과 종료 코드 |
| [03 데이터와 스키마](03-data-and-schema.md) | 근거 레코드와 검토 입력, 설명 및 저장 형식 |
| [04 수집과 실행](04-collectors-and-runners.md) | 언어별 도구, 실행 환경과 산출물 |
| [05 설명과 탐색기](05-explanation-and-explorer.md) | 스킬, 정적 리포트, 읽기 전용 API |
| [06 증분 분석과 안전성](06-incremental-and-safety.md) | 버전 비교, 보호 규칙과 수용 기준 |

<details>
<summary>1차 명세의 관계도, 작성 규약, 용어와 당시의 결정 목록</summary>

## 1. 명세 구성과 상호 관계

```mermaid
flowchart TD
  DEC["설계 결정 기록 (doc/decisions/00~08)"]
  ARCH["01. 전체 시스템 아키텍처 (UL-ARCH)"]
  CLI["02. 기능·워크플로·CLI (UL-FEAT, UL-CLI)"]
  DATA["03. 데이터 모델·스키마 (UL-DATA)"]
  COL["04. 수집기·Runner·도구체인 (UL-RUN, UL-TOOL, UL-COL)"]
  EXP["05. 설명·스킬·탐색기 (UL-EXP, UL-UI)"]
  OPS["06. 변경 감지·안전·수용 기준 (UL-INC, UL-SAFE, UL-ACC)"]

  DEC --> ARCH
  ARCH --> CLI
  ARCH --> DATA
  ARCH --> COL
  ARCH --> EXP
  ARCH --> OPS
  DATA --> CLI
  DATA --> COL
  DATA --> EXP
  DATA --> OPS
  COL --> EXP
  CLI --> EXP
```

| 번호 | 문서 | 식별자 접두사 | 주요 근거 결정 | 상세화 상태 |
| --- | --- | --- | --- | --- |
| 01 | [전체 시스템 아키텍처](01-system-architecture.md) | `UL-ARCH` | [02](../decisions/02-evidence-source-formats.md), [06](../decisions/06-behavior-review-core.md), [08](../decisions/08-execution-environments-and-runners.md), [09](../decisions/09-monorepo-and-packaging.md) | **확정** |
| 02 | [기능, 사용자 워크플로와 CLI 명세](02-features-and-cli.md) | `UL-FEAT`, `UL-CLI` | [00](../decisions/00-analysis-evidence-and-verification.md), [06](../decisions/06-behavior-review-core.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [10](../decisions/10-cli-and-behavior-identity.md) | **확정** |
| 03 | [데이터 모델, 저장소 배치와 JSON 스키마 명세](03-data-and-schema.md) | `UL-DATA` | [01](../decisions/01-rea-result-format.md), [03](../decisions/03-target-constraints.md), [05](../decisions/05-record-format.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [10](../decisions/10-cli-and-behavior-identity.md), [11](../decisions/11-schemas-and-review-storage.md) | **확정** |
| 04 | [수집기, 실행 백엔드와 도구체인 명세](04-collectors-and-runners.md) | `UL-RUN`, `UL-TOOL`, `UL-COL` | [02](../decisions/02-evidence-source-formats.md), [03](../decisions/03-target-constraints.md), [04](../decisions/04-execution-trace-tools.md), [08](../decisions/08-execution-environments-and-runners.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md) | **확정** |
| 05 | [설명 생성, 에이전트 스킬과 탐색기 명세](05-explanation-and-explorer.md) | `UL-EXP`, `UL-UI` | [00](../decisions/00-analysis-evidence-and-verification.md), [05](../decisions/05-record-format.md), [06](../decisions/06-behavior-review-core.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md), [13](../decisions/13-explanation-skills-and-explorer-api.md), [01 원문](../origins/01-project-motivation.md), [02 원문](../origins/02-prior-art-review.md) | **확정** |
| 06 | [변경 감지, 증분 분석, 안전성과 수용 검증 기준](06-incremental-and-safety.md) | `UL-INC`, `UL-SAFE`, `UL-ACC` | [02](../decisions/02-evidence-source-formats.md), [03](../decisions/03-target-constraints.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [12](../decisions/12-plugins-and-implementation-search.md), [13](../decisions/13-explanation-skills-and-explorer-api.md), [14](../decisions/14-incremental-diff-and-windows-paths.md) | **확정** |

## 2. 명세 식별자와 작성 규약

Unfold Lens의 명세 조항은 향후 Unfold Lens 자신이 스스로의 구현과 테스트를 검토하는 데 직접 참조할 수 있도록 구조화한다.

### 식별자 규칙

- 형식: `UL-<영역>-<3자리 숫자>` (예: `UL-ARCH-001`, `UL-DATA-012`).
- **삭제된 번호는 재사용하지 않는다.** 폐기된 요구사항은 상태를 `폐기`로 표시하고 이유를 남긴다.
- **판본(`판본` 열, 정수 `1`부터 시작)**: [02 문서](../decisions/02-evidence-source-formats.md) 1절의 OpenFastTrace 원칙을 따라, 요구사항의 **의미가 바뀔 때만** 판본을 올린다. 오탈자 수정이나 표현 다듬기에는 올리지 않는다.

### 규범 수준과 상태

| 구분 | 값 | 뜻 |
| --- | --- | --- |
| **규범 수준** | `MUST` | 반드시 만족해야 하는 필수 요구사항 |
| | `SHOULD` | 타당한 사유가 없으면 따라야 하는 권장 요구사항 |
| | `MAY` | 선택적으로 제공할 수 있는 요구사항 |
| **명세 상태** | `확정` | [doc/decisions/](../decisions/)에서 이미 합의된 결정에서 도출된 요구사항 |
| | `초안` | 이번 명세 뼈대에서 제안한 요구사항. 해당 문서 상세화 시 확정한다 |
| | `미결` | 관련 미결 결정(`OD-*`)의 선택에 따라 세부 규칙이 정해질 요구사항 |

- **실제 구현 상태**는 명세 상태와 섞지 않고 각 문서 상단의 메타 테이블과 구현 추적 절에 따로 적는다(`미구현` / `부분 구현` / `구현됨`).

## 3. 공통 용어집

| 용어 | 코드/식별자 | 뜻 |
| --- | --- | --- |
| 대상 | Target | 분석하려는 git 저장소. 커밋되지 않은 변경이 없는 상태에서 특정 커밋을 기준으로 분석한다([03 문서](../decisions/03-target-constraints.md)). |
| 커밋 | `commit` | 대상 저장소의 전체 40자 git 커밋 해시. 모든 레코드·검토·설명의 기준 단위다. |
| 동작 | `Behavior` | 외부에 드러나거나 검토 단위로 식별한 대상 프로그램의 행위. 조건과 결과가 다르면 동작을 나눌 수 있다([06 문서](../decisions/06-behavior-review-core.md)). |
| 시나리오 | `scenario` | 특정 동작을 관찰하기 위한 입력·초기 상태·설정 조건의 묶음. 실행과 별개다([00 문서](../decisions/00-analysis-evidence-and-verification.md)). |
| 실행 | `run` | 특정 커밋과 환경에서 시나리오나 도구를 실제로 한 번 실행한 기록([05 문서](../decisions/05-record-format.md)). |
| 관찰 | `observation` | 실행 산출물·로그·출력·파형·코드·문서에서 "무슨 일이 일어났는가"를 확인한 사실. |
| 근거 | `EvidenceAddress` | 소스와 산출물을 복사하지 않고 원본 위치(커밋·경로·줄·심볼·사건 번호 등)와 한계(`limits`)를 가리키는 불변 주소 레코드. |
| 검증 정의 | `check` | 무엇을 검사할지 적은 테스트·검증 코드(`code` 레코드). 존재 자체는 실행을 뜻하지 않는다([07 문서](../decisions/07-core-input-output-and-link-rules.md)). |
| 검증 판정 | `verdict` | 관찰을 특정 기준(`test`, `parity`, `specification`)에 적용 조건·플랫폼과 함께 대조한 판단 결과(`pass`, `fail`, `not-run`). |
| 증명 | `proof` | Lean 정리와 그 정리가 의존하는 공리 목록 등 형식 검증 근거. 검증의 일부다([04 문서](../decisions/04-execution-trace-tools.md)). |
| 명세 부합 | `conformance` | 확인된 명세 연결과 확인된 `specification` 기준 판정으로 계산된 조건부 부합(`pass`) 또는 불일치(`fail`). |
| 연결 | `Link` | 동작과 근거(명세·구현·관찰·검증 정의·검증 판정/증명)를 잇는 관계. `confirmed`와 `inferred`, 근거 주소, 이유를 가진다. |
| 탐색 범위 | `SpecificationSearch`, `ImplementationSearch` | 특정 동작의 명세 또는 구현을 찾기 위해 예정한 범위(`planned`), 실제로 읽은 범위(`inspected`), 완료 여부(`complete`/`partial`/`failed`). |
| 설명 | `Explanation` | 사람이 읽는 문장·비교표·다이어그램 묶음. 문장마다 뒷받침 근거(`evidence`), 반박 근거(`against`), 또는 미확인 범위(`unknown`)를 연결한다. |
| 실행 백엔드 | `Runner` | 실제 도구 실행(`index`, `build`, `run`, DAP/LSP 중계)을 담당하는 실행기(`local`, `import`, `container`, `remote`/`vm`). |
| 도구체인 프로바이더 | `ToolchainProvider` | 대상 프로젝트의 런타임·빌드 도구 버전을 해결하고 격리 주입하는 계층(`ambient`, `uv`, `mise` 등). |
| 어댑터 | `Adapter` | 특정 언어·도구(SCIP, LSP, DAP, LCOV, JUnit, AppMap, Lean 등)의 출력을 Unfold Lens 레코드로 변환하는 모듈. |
| 뷰 모델 | `ViewModel` | 정적 리포트와 인터랙티브 탐색 화면이 공유하는 읽기 전용 표시 데이터 구조. |

## 4. 전체 미결 결정 목록 (`OD-*`)

각 문서를 차례로 상세화하면서 확정해야 할 결정 목록이다. 결정이 확정되면 해당 `doc/decisions/` 기록을 남기고 관련 `UL-*` 조항의 상태를 `확정`으로 바꾼다.

| ID | 담당 문서 | 결정해야 할 내용 | 상태 |
| --- | --- | --- | --- |
| `OD-01` | [01](01-system-architecture.md) | TypeScript 패키지 관리자, 단일 패키지 vs 모노레포 구조, 크로스 플랫폼 배포 방식(npm 패키지 vs 단일 실행 파일) | **확정** ([09 문서](../decisions/09-monorepo-and-packaging.md)) |
| `OD-02` | [02](02-features-and-cli.md) | CLI 명령 이름 체계(`init`, `doctor`, `collect`, `export`, `import`, `annotate`, `review`, `explain`, `diff`, `report`, `serve`)와 사람용/기계용(`--json`) 출력·종료 코드 규약 | **확정** ([10 문서](../decisions/10-cli-and-behavior-identity.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md)) |
| `OD-03` | [02](02-features-and-cli.md) | 동작(`Behavior`)의 발견 절차와 결정적/안정적 `behaviorId` 생성 규칙 | **확정** ([10 문서](../decisions/10-cli-and-behavior-identity.md)) |
| `OD-04` | [03](03-data-and-schema.md) | 스키마 버전(`schemaVersion`) 정책과 `behaviors`, `links`, `specificationSearches`의 `.unfold-lens/` 물리 저장 파일 배치 | **확정** ([11 문서](../decisions/11-schemas-and-review-storage.md)) |
| `OD-05` | [03](03-data-and-schema.md) | 산출 레코드 `at.environment`와 `.unfold-lens/config/env.json`, `scenarios/<시나리오>/`의 최종 JSON 키 스키마 | **확정** ([11 문서](../decisions/11-schemas-and-review-storage.md)) |
| `OD-06` | [03](03-data-and-schema.md) | `explanations/<커밋>/<이름>.json`에서 문장 외 비교표·다이어그램 블록 및 `verdict` 근거 표현 | **확정** ([11 문서](../decisions/11-schemas-and-review-storage.md)) |
| `OD-07` | [04](04-collectors-and-runners.md) | `Runner`·`Adapter` 확장 구조(1차 npm 동적 `import()` 플러그인)와 2차 `remote`/`vm`의 `git bundle`·SSH 중계·`import` 검증 규약 | **확정** ([12 문서](../decisions/12-plugins-and-implementation-search.md)) |
| `OD-08` | [04](04-collectors-and-runners.md) | 구현 연결(`implementation`)에도 명세처럼 탐색 범위(`implementationSearches`)를 도입해 `not-found-in-scope`를 구분할지 | **확정** ([12 문서](../decisions/12-plugins-and-implementation-search.md)) |
| `OD-09` | [05](05-explanation-and-explorer.md) | 하이브리드 설명 구성과 역할별 3종+통합 1종 `skills/` 체계 및 CLI 경유 경계 | **확정** ([13 문서](../decisions/13-explanation-skills-and-explorer-api.md)) |
| `OD-10` | [05](05-explanation-and-explorer.md) | CLI 코어·읽기 전용 탐색 HTTP API(`/api/v1`) 분리, UI 프레임워크 비종속성, A2UI 2차 선택 어댑터 | **확정** ([13 문서](../decisions/13-explanation-skills-and-explorer-api.md)) |
| `OD-11` | [06](06-incremental-and-safety.md) | 커밋 간 미변경 레코드 명시적 승계(copy-on-verify), 실행 판정 비승계 안전선, `@unfold-lens/incremental` 노후화 판별 전담 | **확정** ([14 문서](../decisions/14-incremental-diff-and-windows-paths.md)) |
| `OD-12` | [06](06-incremental-and-safety.md) | Windows 260자 경로(`MAX_PATH`) 3단계 대응(`LongPathsEnabled`/`\\?\`/`cacheRoot`) 및 통합 `DiffResult`(`mode: 'commit' \| 'platform'`) 스키마 | **확정** ([14 문서](../decisions/14-incremental-diff-and-windows-paths.md)) |

## 5. 1차 기준선 완료 상태와 다음 단계

1차 공식 명세 6편(`01`~`06`), 결정 목록 `OD-01`~`OD-12`, 구현 전 명세 보강([15 문서](../decisions/15-pre-implementation-spec-hardening.md))이 모두 확정됐다(2026-12-20). 향후 구현 순서, 단계별 체크리스트, M3 전 사전 PoC 게이트와 완료 기준은 [구현 마일스톤](../milestones/README.md)(M1~M6)에서 관리한다.

</details>
