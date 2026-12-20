# Unfold Lens 프로그램 공식 명세

이 디렉터리는 Unfold Lens 프로그램 전체의 **현행 구조·기능·스키마·실행·설명·안전성 공식 명세**를 담는다. 설계가 왜 이렇게 정해졌는지의 이력은 [doc/decisions/](../decisions/)에, 초기 배경은 [doc/origins/](../origins/)에 보존한다.

현재 단계는 **6개 공식 명세 문서(`01`~`06`), 12개 핵심 설계 결정(`OD-01`~`OD-12`), 구현 전 명세 보강([15 문서](../decisions/15-pre-implementation-spec-hardening.md))이 모두 1차 기준선으로 확정된 상태**다. 실제 구현은 별도 단계로 분리해 진행한다.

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
