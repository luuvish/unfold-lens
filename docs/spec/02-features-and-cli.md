# 02. 기능, 사용자 워크플로와 CLI 명세 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-FEAT`, `UL-CLI` |
| 근거 결정 | [00](../decisions/00-analysis-evidence-and-verification.md), [03](../decisions/03-target-constraints.md), [05](../decisions/05-record-format.md), [06](../decisions/06-behavior-review-core.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [09](../decisions/09-monorepo-and-packaging.md), [10](../decisions/10-cli-and-behavior-identity.md), [15](../decisions/15-pre-implementation-spec-hardening.md) |
| 해소된 미결 결정 | `OD-02`, `OD-03` → [10-cli-and-behavior-identity.md](../decisions/10-cli-and-behavior-identity.md) |
| 현재 구현 상태 | 구현됨(macOS arm64 검증) — `@unfold-lens/app`([packages/app/src/](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/index.ts))과 `unfold-lens` CLI([packages/cli/src/](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/index.ts))의 11개 명령 및 6단계 종료 코드가 구현되어 [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs)에서 종단 간 통과. Linux·Windows CI 실실행은 미확인. |

## 1. 목적과 대상 사용자

이 문서는 Unfold Lens가 제공하는 사용자 기능, End-to-End 워크플로, 대표 시나리오, 그리고 `unfold-lens` CLI의 명령 체계·입출력·종료 코드·무결성 전제 규약을 정의한다.

Unfold Lens의 사용자는 두 부류이며, CLI는 양쪽을 모두 일급 대상으로 지원한다.

- **사람 사용자(인수자·개발자·리뷰어·비개발자)**: 기능·시나리오·명세·관찰 결과로 들어가 요약과 비교표를 읽고, 각 문장에서 검증 기록·구현 코드·명세 원문까지 직접 확인한다.
- **에이전트(`skills/` 또는 코딩 에이전트)**: `--json`과 비대화형 옵션을 통해 수집·동작 후보 추출·연결/탐색 범위 등록·검토 계산·설명 정합성 검증을 반복 루프로 수행한다.

## 2. 핵심 기능 명세 (`UL-FEAT`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-FEAT-001` | 1 | `MUST` | 확정 | 분석 대상의 실행 가능 여부에 따라 4단계 분석 수준(L1 정적 전용, L2 외부 산출물 반입, L3 호스트 대리 실행, L4 대상 플랫폼 실행)을 지원하고, 각 결과의 관측 한계(`limits`)와 실행 환경(`environment`)을 함께 제시해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 2절 |
| `UL-FEAT-002` | 1 | `MUST` | 확정 | 명세→동작·구현·검증 방향과 동작→명세·구현·관찰·검증 방향의 **양방향 완결성 검토**를 제공하며, 명세 누락·구현 미확인·검증 미실행·불일치를 단일 점수로 합치지 않아야 한다. | [06 문서](../decisions/06-behavior-review-core.md), [07 문서](../decisions/07-core-input-output-and-link-rules.md) |
| `UL-FEAT-003` | 1 | `MUST` | 확정 | **시나리오 비교** 기능을 제공해, 결과가 다른 두 실행에서는 결과가 갈린 분기점과 조건 차이를, 결과가 같은 두 실행에서는 내부 호출·경로 차이를 근거와 함께 비교할 수 있어야 한다. | [01 원문](../origins/01-project-motivation.md), [02 원문](../origins/02-prior-art-review.md) |
| `UL-FEAT-004` | 1 | `MUST` | 확정 | 사용자가 관찰한 결과(예: 오류 코드, 출력 좌표)에서 원인이 된 실행 사건·분기 코드·명세로 역추적할 수 있어야 하며, 일어나지 않은 동작에 대한 질문에는 관측 범위 안에서 확인된 사실까지만 답해야 한다. | [01 원문](../origins/01-project-motivation.md), [02 원문](../origins/02-prior-art-review.md) |
| `UL-FEAT-005` | 1 | `MUST` | 확정 | 테스트 통과(`test`)·기준 출력 일치(`parity`)와 명세 부합(`specification`)을 명확히 분리해 표시해야 하며, 추론 연결(`inferred`)만으로 명세 부합을 선언하지 않아야 한다. | [00 문서](../decisions/00-analysis-evidence-and-verification.md), [07 문서](../decisions/07-core-input-output-and-link-rules.md) |
| `UL-FEAT-006` | 1 | `MUST` | 확정 | CI, 타 OS 머신, 특수 장비 등 외부 환경에서 수집된 실행 산출물과 레코드를 커밋 일치 및 `recordId()` 무결성 검증 후 반입(`import`)해 검토에 통합할 수 있어야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 3절 |
| `UL-FEAT-007` | 1 | `SHOULD` | 확정 | 서로 다른 두 커밋 또는 서로 다른 두 플랫폼의 검토 결과·실행 관찰·판정을 대조해 변화된 동작과 검증 상태 차이를 보고(`diff`)해야 한다. | [01 원문](../origins/01-project-motivation.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-FEAT-008` | 1 | `MUST` | 확정 | 프로젝트 진입점(`Cargo.toml`, `package.json` 등)과 동작 진입점(CLI, 공개 API, 테스트 모델)에서 도구가 동작 후보(`suggested`)를 추출하고, 사람·에이전트가 조건·결과별로 안정적 슬러그 `behaviorId`와 발견 출처 `origin`을 부여해 등록(`registered`)하는 2단계 절차를 제공해야 한다. | [06 문서](../decisions/06-behavior-review-core.md), [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-FEAT-009` | 1 | `MUST` | 확정 | 기존 불변 레코드와 실행 원본을 수정하지 않고 새 동작·연결·명세 탐색 범위·판정을 누적 추가한 뒤 검토 결과를 결정적으로 재계산할 수 있어야 한다. | [07 문서](../decisions/07-core-input-output-and-link-rules.md), [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-FEAT-010` | 1 | `MUST` | 확정 | 분석 실행 전에 대상 저장소의 git 상태, 감지된 언어·도구체인 선언, 사용 가능한 `Runner`(`local`/`container`), `ToolchainProvider`(`ambient`/`uv`/`mise`), 전역 분석 도구 캐시 상태를 진단(`doctor`)할 수 있어야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md), [10 문서](../decisions/10-cli-and-behavior-identity.md) |

## 3. End-to-End 워크플로와 대표 시나리오

```mermaid
flowchart LR
  S1["1. 준비·진단\n(init / doctor)"]
  S2["2. 수집·반출·반입\n(collect / export / import)"]
  S3["3. 동작·연결·범위 등록\n(annotate)"]
  S4["4. 완결성 검토\n(review)"]
  S5["5. 설명 생성·검증\n(explain)"]
  S6["6. 리포트·탐색·비교\n(report / serve / diff)"]

  S1 --> S2 --> S3 --> S4 --> S5 --> S6
  S4 -. "빈칸·미확인 발견 시\n추가 수집·탐색" .-> S2
```

### 대표 시나리오 3종

#### 시나리오 A: 실행 환경이 없는 호스트에서의 L1 정적 완결성 검토
1. 사용자가 `unfold-lens init` → `unfold-lens doctor`로 git 상태와 사용 가능한 정적 도구(SCIP/LSP 부재 시 텍스트 검색·읽기 대체)를 확인한다.
2. `unfold-lens collect --level L1`로 프로젝트 진입점, 동작 후보(`suggested`), 정적 근거(`code`, `doc`, `check`) 레코드를 생성한다.
3. `unfold-lens annotate`로 동작을 등록하고 명세·구현 후보 연결과 명세·구현 탐색 범위(`specificationSearches`, `implementationSearches`)를 누적 등록한 뒤 `unfold-lens review`를 실행한다.
4. 출력에서 동작별로 `specification`과 `implementation`의 상태(`linked` / `unconfirmed` / `not-found-in-scope` / `unknown`), `checks[].state = 'unknown'`이 합쳐지지 않고 드러난다.

#### 시나리오 B: L4 시나리오 비교와 원인 역추적
1. 두 시나리오(예: 존재하는 사용자 조회 vs 없는 사용자 조회, 또는 `elk-rs` Layered 모델들)를 `.unfold-lens/scenarios/`에 정의한다.
2. `unfold-lens collect --level L4 --scenario <이름>`으로 `local` 또는 `container` Runner에서 빌드·실행·관찰(`observation`)·판정(`verdict`) 레코드를 수집한다.
3. `unfold-lens review`로 `parity`/`test` 판정과 `conformance`(명세 부합)가 분리 계산된 결과를 확인한다.
4. `unfold-lens explain`으로 두 시나리오의 조건·분기 지점·결과를 비교하는 설명 JSON을 작성하고 문장-근거-`basis`-`commit` 정합성을 기계 검증한다.
5. `unfold-lens report` 또는 `unfold-lens serve`로 설명에서 실행 사건·코드·명세 원문까지 양방향 탐색한다.

#### 시나리오 C: CI 아티팩트 반입(`import`)과 크로스 플랫폼 비교
1. macOS 호스트에서 `unfold-lens collect --profile darwin-arm64`로 로컬 실행 결과를 수집한다(`verdict.platform = "darwin-arm64"`).
2. Linux·Windows CI에서 동일 커밋으로 수집한 뒤 `unfold-lens export --out <번들>`로 `manifest.json` 포함 반출 번들을 만들고, 로컬에서 `unfold-lens import <경로>`로 검증·등록한다(`verdict.platform = "linux-amd64"`, `"windows-amd64"`).
3. `unfold-lens review`로 각 플랫폼의 판정이 보존된 결과를 확인하고, `unfold-lens diff --platforms darwin-arm64,windows-amd64`로 플랫폼 간 결과 차이를 대조한다.

### 사람 워크플로 vs 에이전트 워크플로

- **사람 중심**: `init` → `doctor` → `collect` → `review`(요약 표) → `report`/`serve`(시각 탐색) 위주로 사용하며, 연결·설명 작성은 에이전트 스킬이나 보조 도구의 제안을 검토·승인한다.
- **에이전트 중심**: `doctor --json` → `collect --json` → `annotate --from-file --json` → `review --json`으로 빈칸(`unknown`, `unconfirmed`, `issues`)을 확인 → 추가 탐색·실행 반복 → 설명 JSON 작성 → `explain --validate --json`으로 문장별 근거 검증 통과까지 루프를 돈다.

## 4. CLI 공통 규약과 명령 명세

### 공통 플래그

| 플래그 | 기본값 | 설명 |
| --- | --- | --- |
| `--target <path>` | 현재 작업 디렉터리 | 분석 대상 git 저장소 루트 경로 |
| `--commit <sha>` | 대상의 `HEAD` | 분석·조회 기준 커밋(전체 해시 또는 해석 가능한 git rev; 내부에서는 전체 커밋 해시로 정규화) |
| `--profile <name>` | `env.json`의 `defaultProfile` 또는 자동 감지 | 사용할 Runner·도구체인 환경 프로필 |
| `--json` | `false` | `stdout`에 단일 유효 JSON 객체만 출력(진행 로그·경고·오류는 모두 `stderr`로 분리) |
| `--quiet` | `false` | `stderr` 진행 로그 억제 |
| `--non-interactive` | TTY 아니면 자동 `true` | 대화형 프롬프트 금지(CI·에이전트 실행용) |

### 작업 트리 무결성 전제 구분

- **수집·실행 명령(`collect`)**: 대상이 git 저장소여야 하며, 작업 트리가 지정된 `HEAD` 커밋과 일치하고 커밋되지 않은 변경(미추적 파일 포함)이 없어야 한다([03 문서](../decisions/03-target-constraints.md) 결정 8~9).
- **초기화·반입·등록 명령(`init`, `import`, `annotate`)**: 대상이 git 저장소이고 대상 커밋 객체가 존재해야 하며, `.unfold-lens/` 아래만 쓴다.
- **읽기 전용 명령(`doctor`, `export`, `review`, `explain --validate`, `diff`, `report`, `serve`)**: `.unfold-lens/`의 저장된 레코드와 `git show <commit>:<path>`를 읽으므로, 이미 수집된 과거 커밋은 작업 트리에 미커밋 변경이 있더라도 안전하게 조회·반출·검토할 수 있다.

### 종료 코드 체계

| 코드 | 의미 | 대응 오류 계층 ([01 문서](01-system-architecture.md) 5절) |
| :---: | --- | --- |
| `0` | 정상 완료 | 없음 (기본 `review`는 `issues`/`fail`이 있어도 리포팅 완료로 `0` 반환) |
| `1` | 일반 오류 / 잘못된 인자 | 예기치 못한 런타임 오류, CLI 옵션 오류 |
| `2` | **대상 무결성 위반** | `IntegrityError` (git 아님, 미커밋 변경, 실행 후 예외 밖 파일 변경 — 자동 복원 금지) |
| `3` | **데이터·스키마 위반** | `SchemaError` / `CorruptionError` (중복 ID, `recordId()` 불일치, 커밋 불일치 반입) |
| `4` | **검토·설명 정합성 게이트 실패** | `--strict` 모드 `review`의 `issues`/`conformance: fail`, `explain --validate` 위반 |
| `5` | **환경·도구 부재** | `ToolUnavailableError` / `EnvironmentError` (요청 수준을 대체 불가능하게 충족 실패) |

### 11개 최상위 하위 명령 명세

| 명령 | 성격 | 목적 | 주요 옵션 | 주요 출력 |
| --- | --- | --- | --- | --- |
| `unfold-lens init` | 쓰기(`.unfold-lens/`) | `.unfold-lens/` 디렉터리와 `.gitignore`(`*`) 초기화 | `--force-config` | 초기화된 경로 및 감지된 프로젝트 진입점 요약 |
| `unfold-lens doctor` | 읽기 | git 상태, 감지된 언어·선언 파일, 사용 가능한 Runner·Provider·전역 도구 캐시·Windows LongPaths 점검 | `--profile` | 점검 항목별 상태(`ok`/`warn`/`unavailable`) 표 또는 JSON |
| `unfold-lens collect` | 실행·쓰기(락 필수) | 대상 커밋에서 정적 색인·동작 후보·빌드·시나리오 실행·관찰·증명·판정 레코드 수집 | `--level L1\|L3\|L4`, `--scenario <name>`, `--profile`, `--adapter <name>`, `--timeout` | 생성된 레코드 ID 목록, 실행 환경 요약, 강등·한계(`limits`) |
| `unfold-lens export` | 읽기 + 외부 출력 | 지정 커밋의 `records/`·`runs/`를 `manifest.json`(`ImportManifest`, 파일 SHA-256 포함)과 함께 반출 번들로 생성(비밀 패턴 경고 포함) | `--out <dir\|archive>`, `--platform <p>`, `--scenario <name>` | 생성된 번들 경로, 포함된 레코드·산출물 수, 비밀 탐지 경고 |
| `unfold-lens import` | 쓰기(락 필수) | 외부 수집 번들(`manifest.json`, 레코드·`runs/` 산출물)의 커밋·`recordId`·SHA-256·경로 무결성 검증 후 등록 | `<bundle-path>`, `--dry-run` | 검증·등록된 레코드 수 및 거부 사유 |
| `unfold-lens annotate` | 쓰기(`.unfold-lens/`, 락 필수) | 동작(`behavior`), 연결(`link`), 명세·구현 탐색 범위(`search`), 수동 판정(`verdict`)을 스키마·참조 검증과 함께 누적 등록·갱신·철회 | 하위 명령: `behavior`, `link`, `search` (`--kind spec\|impl`), `verdict`; `--upsert`/`--replace`, `--remove <id>`, `--from-file <json>`(멱등) | 등록·갱신·철회된 항목 ID 및 참조 검증 결과 |
| `unfold-lens review` | 읽기 | 저장된 레코드·동작·연결·탐색 범위를 `@unfold-lens/core`로 계산 | `--behavior <id>`, `--spec <docId>`, `--status <filter>`, `--strict` | `ReviewOutput` (동작별 상태, `conformance`, `bySpecification`, `issues`) |
| `unfold-lens explain` | 읽기/쓰기(`.unfold-lens/`) | 설명 JSON의 문장-근거-`basis`-`commit` 기계 검증 및 초안 스캐폴딩 | `--validate`, `--name <slug>`, `--scaffold`, `--behavior <id>` | 검증 결과(`ExplanationViolation[]`) 또는 생성된 스캐폴드 경로 |
| `unfold-lens diff` | 읽기 | 두 커밋 또는 두 플랫폼 간 동작·판정·관찰 차이 비교 | `--base <commit>`, `--head <commit>`, `--platforms <a,b>` | 변화된 동작·판정·노후화 연결 요약 |
| `unfold-lens report` | 읽기 + 외부 출력 | 공유 `ViewModel`로 정적 리포트(HTML 또는 Markdown) 생성 | `--format html\|md`, `--out <dir>` | 생성된 리포트 경로 |
| `unfold-lens serve` | 읽기 | 로컬 HTTP 서버로 인터랙티브 탐색 화면 제공 | `--port <n>`, `--host 127.0.0.1` | 로컬 접속 URL |

## 5. CLI 요구사항 목록 (`UL-CLI`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-CLI-001` | 2 | `MUST` | 확정 | CLI는 `init`, `doctor`, `collect`, `export`, `import`, `annotate`(`behavior`/`link`/`search`/`verdict`), `review`, `explain`, `diff`, `report`, `serve`의 11개 최상위 명령 체계를 제공해야 한다. | [10 문서](../decisions/10-cli-and-behavior-identity.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-CLI-002` | 1 | `MUST` | 확정 | 모든 명령은 `--json` 기계 판독 출력을 지원하고, 4절의 6단계 종료 코드 체계(`0` 정상, `1` 일반 오류, `2` 무결성 위반, `3` 스키마 오류, `4` 게이트 실패, `5` 환경·도구 부재)를 따라야 한다. | [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-CLI-003` | 1 | `MUST` | 확정 | 대상 경로가 git 저장소가 아니거나 커밋되지 않은 변경(미추적 파일 포함)이 존재하면 `collect` 실행을 거부하고 원인 목록을 보고해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 8~9 |
| `UL-CLI-004` | 1 | `MUST` | 확정 | 실행 뒤 `.unfold-lens/`와 예외 목록 밖의 파일 변경이 감지되면 해당 실행을 무효화하고, 변경된 파일을 자동 되돌리지 않은 채 중단하고 변경 목록을 보고해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 10~11 |
| `UL-CLI-005` | 1 | `SHOULD` | 확정 | 모든 명령은 CI 및 에이전트 호출에서 대화형 프롬프트 없이 비대화형(`--non-interactive`)으로 실행할 수 있어야 한다. | 1절 |
| `UL-CLI-006` | 1 | `MUST` | 확정 | `--json` 모드가 켜졌을 때 `stdout`에는 단일 유효 JSON 문서만 출력하고, 진행 로그·경고·오류 메시지는 모두 `stderr`로 분리해야 한다. | [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-CLI-007` | 1 | `MUST` | 확정 | 읽기 전용 명령(`doctor`, `review`, `explain --validate`, `diff`, `report`, `serve`)은 이미 수집된 과거 커밋을 `git show <commit>:<path>`와 `.unfold-lens/`에서 조회하므로, 현재 작업 트리의 미커밋 변경 때문에 실패하지 않아야 한다. | [03 문서](../decisions/03-target-constraints.md), [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-CLI-008` | 1 | `SHOULD` | 확정 | `review`는 기본적으로 `issues`나 `conformance: fail`을 발견하더라도 검토 결과 보고 완료(종료 코드 `0`)로 끝나고, `--strict` 옵션이 주어진 경우에만 종료 코드 `4`로 실패해야 한다. | [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-CLI-009` | 1 | `MUST` | 확정 | `annotate`는 기본 중복 ID를 거부하되 `--upsert`/`--replace`로 `inferred` → `confirmed` 승격·보완을, `--remove <id>`로 잘못된 연결 철회를 지원해야 하며(`reviews/`만 갱신, 불변 `records/` 비수정), `--from-file` 일괄 등록은 동일 내용 재실행 시 멱등하게 동작해야 한다. | [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |

## 6. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-FEAT-001` ~ `010` | 구현됨 | `@unfold-lens/core`([packages/core/src/review-core.ts](../../packages/core/src/review-core.ts)), `@unfold-lens/app`([packages/app/src/workflows.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/workflows.ts), [orchestrator.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/orchestrator.ts)), `@unfold-lens/explorer`([packages/explorer/src/](../../packages/explorer/src/index.ts)), `@unfold-lens/incremental`([packages/incremental/src/](../../packages/incremental/src/index.ts)) 구현 및 [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 통과(macOS arm64). `container` 실마운트(L4 컨테이너)와 Linux/Windows 호스트 실행은 미확인. |
| `UL-CLI-001` ~ `009` | 구현됨 | `unfold-lens` CLI([packages/cli/src/parse.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/parse.ts), [main.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/main.ts), [format.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/format.ts), [bin.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/bin.ts))의 11개 최상위 명령, 6단계 종료 코드(`0`~`5`), `--json` `stdout`/`stderr` 분리, 더티 트리 읽기 전용 명령, `annotate` 멱등/`--upsert`/`--replace`/`--remove` 구현 및 [tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 통과(macOS arm64). |
