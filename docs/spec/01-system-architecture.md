# 01. 전체 시스템 아키텍처 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-ARCH` |
| 근거 결정 | [00](../decisions/00-analysis-evidence-and-verification.md), [01](../decisions/01-rea-result-format.md), [02](../decisions/02-evidence-source-formats.md), [03](../decisions/03-target-constraints.md), [05](../decisions/05-record-format.md), [06](../decisions/06-behavior-review-core.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [09](../decisions/09-monorepo-and-packaging.md), [15](../decisions/15-pre-implementation-spec-hardening.md) |
| 해소된 미결 결정 | `OD-01` → [09-monorepo-and-packaging.md](../decisions/09-monorepo-and-packaging.md) |
| 현재 구현 상태 | 1차 구현 완료(macOS arm64 검증) — 11개 패키지 `npm` workspaces 모노레포(`packages/*`)와 `tsc -b` 빌드·`check:deps` 행렬 검사·전체 테스트 109건이 macOS arm64에서 통과. Linux·Windows CI 검증과 2차 확장(`UL-ARCH-008` Node SEA, `remote`/`vm` Runner, A2UI)은 미구현·미확인. |

## 1. 목적과 아키텍처 원칙

이 문서는 Unfold Lens 프로그램 전체의 컴포넌트 경계, 정적 의존 규칙, 멀티 패키지 모노레포 구조와 인터페이스 계약, 실행 흐름, 오류·부분 성공 전파 규칙, 성능·동시성 경계, 크로스 플랫폼 런타임 불변 조건을 정의한다.

Unfold Lens의 구조는 다음 다섯 원칙을 따른다.

1. **순수 도메인 코어와 I/O 분리**: 검토 계산(`Core`)은 파일시스템, git, 프로세스 실행, UI, 외부 도구에 의존하지 않는다.
2. **단일 무결성 관문**: 대상 저장소 읽기·쓰기와 `.unfold-lens/` 접근은 `Store` 계층으로 일원화해 대상 비수정 원칙과 POSIX 경로 정규화를 강제한다.
3. **제어 평면과 실행 평면 분리**: Unfold Lens 본체(제어·검토·설명·탐색)와 실제 도구 실행(`Runner`)을 분리해 호스트와 대상의 OS·아키텍처 차이를 흡수한다.
4. **사실(레코드)과 해석(설명·추론)의 분리**: 도구 실행 사실과 원본 위치는 불변 레코드로 고정하고, 검토 상태는 입력에서 결정적으로 계산하며, 설명은 그 데이터를 읽어 표현한다.
5. **본체의 크로스 플랫폼 무의존성**: Unfold Lens 본체 자체는 순수 TypeScript와 Node.js 24+ 표준 모듈만 사용해 6개 호스트 플랫폼(macOS·Linux·Windows × `amd64`·`arm64`)에서 네이티브 컴파일 없이 동일하게 동작한다.

## 2. 컴포넌트 구조와 정적 의존성 규칙

```mermaid
flowchart TB
  subgraph Interface["5. 사용자·에이전트 진입 계층 (Interface)"]
    CLI["unfold-lens (packages/cli)"]
    EXP_UI["@unfold-lens/explorer (packages/explorer)"]
    SKILL["Agent Skills (skills/)"]
  end

  subgraph App["4. 오케스트레이션 계층 (Application)"]
    ORCH["@unfold-lens/app (packages/app)"]
    EXPLAIN["@unfold-lens/explainer (packages/explainer)"]
    INC["@unfold-lens/incremental (packages/incremental)"]
  end

  subgraph Exec["3. 수집·실행 계층 (Execution)"]
    ADAPT["@unfold-lens/adapters (packages/adapters)"]
    TOOL["@unfold-lens/toolchains (packages/toolchains)"]
    RUN["@unfold-lens/runners (packages/runners)"]
  end

  subgraph Data["2. 저장·무결성 계층 (Store)"]
    STORE["@unfold-lens/store (packages/store)"]
  end

  subgraph Domain["1. 순수 도메인 코어 및 플러그인 계약 (I/O 없음)"]
    CORE["@unfold-lens/core (packages/core)"]
    SDK["@unfold-lens/plugin-sdk (packages/plugin-sdk)"]
  end

  CLI --> ORCH
  CLI --> EXP_UI
  EXP_UI --> STORE
  EXP_UI --> CORE
  SKILL -. "CLI 호출 / JSON 입출력" .-> CLI

  ORCH --> CORE
  ORCH --> SDK
  ORCH --> STORE
  ORCH --> ADAPT
  ORCH --> RUN
  ORCH --> TOOL
  ORCH --> EXPLAIN
  ORCH --> INC

  EXPLAIN --> CORE
  EXPLAIN --> STORE
  INC --> CORE
  INC --> STORE

  ADAPT --> CORE
  ADAPT --> SDK
  ADAPT --> STORE
  RUN --> CORE
  RUN --> SDK
  RUN --> STORE
  TOOL --> CORE
  TOOL --> SDK
  TOOL --> STORE
  STORE --> CORE
  SDK --> CORE
```

### 정적 의존성 허용 행렬

각 워크스페이스 패키지는 아래 표에서 `허용`된 패키지만 `dependencies`에 선언하고 `import`할 수 있다. 순환 의존은 금지한다.

| 패키지 | `core` | `plugin-sdk` | `store` | `toolchains` | `runners` | `adapters` | `explainer` | `incremental` | `app` | `explorer` | `cli` | 허용 Node 표준 모듈 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| `core` | — | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | `node:crypto`만 허용 (무상태 순수 연산) |
| `plugin-sdk` | 허용 | — | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 없음 (타입·계약 전용, I/O 금지) |
| `store` | 허용 | 금지 | — | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | `node:fs`, `node:path`, `node:child_process`(git 전용), `node:crypto` |
| `toolchains` | 허용 | 허용 | 허용 | — | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | `node:fs`, `node:path`, `node:os`, `node:child_process` |
| `runners` | 허용 | 허용 | 허용 | 금지 | — | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | `node:fs`, `node:path`, `node:child_process`, `node:net`, `node:stream` |
| `adapters` | 허용 | 허용 | 허용 | 금지 | 금지 | — | 금지 | 금지 | 금지 | 금지 | 금지 | `node:path`, `node:stream` 등 |
| `explainer` | 허용 | 금지 | 허용(읽기) | 금지 | 금지 | 금지 | — | 금지 | 금지 | 금지 | 금지 | 표준 유틸리티만 |
| `incremental` | 허용 | 금지 | 허용(읽기) | 금지 | 금지 | 금지 | 금지 | — | 금지 | 금지 | 금지 | 표준 유틸리티만 |
| `app` | 허용 | 허용 | 허용 | 허용 | 허용 | 허용 | 허용 | 허용 | — | 금지 | 금지 | 표준 유틸리티만 |
| `explorer` | 허용 | 금지 | 허용(읽기) | 금지 | 금지 | 금지 | 허용(읽기) | 허용(읽기) | 금지 | — | 금지 | `node:http`(로컬 서버), `node:fs`(리포트 출력) |
| `cli` | 허용 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 금지 | 허용 | 허용 | — | `node:util`(`parseArgs`), `node:process` |

- 외부 npm 플러그인(`unfold-lens-adapter-*` 등)은 `@unfold-lens/plugin-sdk`와 `@unfold-lens/core` 타입에만 의존하면 되며, 내부 구현 패키지(`store`, `runners`, `toolchains`, `adapters`)에 직접 의존하지 않는다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)).

- `@unfold-lens/explorer`는 대상 저장소에 쓰거나 외부 도구를 실행할 수 없다(`runners`, `adapters`, `toolchains` 의존 금지).
- `skills/`는 TypeScript 패키지가 아니라 에이전트 지침·프롬프트 자산이며, `CLI`의 `--json` 입출력 및 [03-data-and-schema.md](03-data-and-schema.md)의 파일 스키마를 통해서만 상호작용한다.

## 3. 멀티 패키지 모노레포 구조와 공개 인터페이스 계약

[09-monorepo-and-packaging.md](../decisions/09-monorepo-and-packaging.md)와 [15-pre-implementation-spec-hardening.md](../decisions/15-pre-implementation-spec-hardening.md)에 따라 npm workspaces 기반 멀티 패키지 모노레포(11개 패키지)를 사용하며, 루트에 `package-lock.json`을 커밋해 크로스 OS 재현 설치(`npm ci`)를 보장한다. Node.js 24+가 `node_modules/` 아래 `.ts` 타입 스트리핑을 차단하므로, 각 워크스페이스 패키지는 TypeScript Project References(`composite: true`)와 `tsc -b`로 `dist/*.js`·`dist/*.d.ts`를 빌드하고 `package.json#exports`가 `dist/`를 가리킨다.

```text
unfold-lens/
├─ package.json                # npm workspaces 루트 ("workspaces": ["packages/*"])
├─ package-lock.json           # 크로스 OS 재현 설치용 잠금 파일 (구현 단계에서 생성)
├─ tsconfig.base.json          # 공통 TypeScript 설정 (strict, composite, erasableSyntaxOnly, verbatimModuleSyntax)
├─ skills/                     # 에이전트 스킬 자산
├─ examples/                   # 실제 대상 검증 예제
└─ packages/
   ├─ core/                    # @unfold-lens/core — 순수 도메인 코어 (I/O 없음)
   │  └─ src/
   │     ├─ record.ts          # recordId() 정규 JSON SHA-256
   │     ├─ review-core.ts     # reviewBehaviors() 완결성·conformance·conflict·역방향 인덱스 계산
   │     ├─ explain-check.ts   # 설명 JSON 문장·비교표·흐름도 근거 기계 검증
   │     ├─ schema.ts          # 레코드·검토 입력·ImportManifest·설정 구조 유효성 검사
   │     └─ errors.ts          # 오류 계층 타입 정의
   ├─ plugin-sdk/              # @unfold-lens/plugin-sdk — 외부·내부 공용 Runner/Toolchain/Adapter 계약 (I/O 없음)
   │  └─ src/
   │     └─ index.ts           # pluginApiVersion, Runner, ToolchainProvider, Adapter, PluginRegistry 계약
   ├─ store/                   # @unfold-lens/store — 대상 git 저장소 및 .unfold-lens/ 단일 관문
   │  └─ src/
   │     ├─ paths.ts           # POSIX 경로 정규화, OS 캐시 경로, 경로 길이 검증
   │     ├─ git.ts             # 커밋 해시 확인, git show <commit>:<path> 원문 조회, diff
   │     ├─ integrity.ts       # 실행 전후 git status 대조, 예외 목록 뒤처리, 대상 락
   │     └─ lens-store.ts      # .unfold-lens/ 초기화, 레코드·산출물·설명 읽기/쓰기
   ├─ toolchains/              # @unfold-lens/toolchains — 도구체인 감지·해결·격리·분석 도구 캐시
   │  └─ src/
   │     ├─ provider.ts        # ToolchainProvider 인터페이스 및 해결 오케스트레이션
   │     ├─ detector.ts        # 대상 버전 선언 파일 자동 감지
   │     ├─ tool-cache.ts      # Unfold Lens 전용 전역 분석 도구 캐시 관리
   │     ├─ ambient.ts         # 기존 PATH / .venv / node_modules 재사용
   │     ├─ uv.ts              # UV_PROJECT_ENVIRONMENT + --frozen + --with 주입
   │     └─ mise.ts            # mise exec + 절대 경로 MISE_DATA_DIR
   ├─ runners/                 # @unfold-lens/runners — 실행 백엔드 추상화
   │  └─ src/
   │     ├─ runner.ts          # Runner 인터페이스 및 공통 사전/사후 무결성 래퍼
   │     ├─ local.ts           # 1차: 호스트 로컬 프로세스 실행
   │     ├─ import.ts          # 1차: 외부 아티팩트 검증 및 반입
   │     ├─ container.ts       # 1차: Docker/Podman :ro + .unfold-lens :rw 실행
   │     └─ remote.ts          # 2차: SSH/VM 원격 임시 체크아웃 실행
   ├─ adapters/                # @unfold-lens/adapters — 언어·도구 어댑터 및 단계적 대체
   │  └─ src/
   │     ├─ adapter.ts         # StaticAdapter / DynamicAdapter / ProofAdapter 계약
   │     ├─ fallback.ts        # SCIP -> LSP -> 텍스트 검색 -> 코드 읽기 단계적 대체
   │     ├─ formats/           # scip, lsp, dap, lcov, junit, appmap, waveform 파서
   │     └─ languages/         # rust, lean, js-ts, python 등 언어별 파이프라인
   ├─ explainer/               # @unfold-lens/explainer — 설명 파일 생성 보조·검증
   ├─ incremental/             # @unfold-lens/incremental — 커밋 간 변경 감지, 연결 노후화, diff
   ├─ app/                     # @unfold-lens/app — 워크플로 조합 오케스트레이터
   ├─ explorer/                # @unfold-lens/explorer — 공유 ViewModel, HTML/MD 리포터, 로컬 UI 서버
   └─ cli/                     # unfold-lens — 명령행 파싱, 표/--json 출력, 종료 코드 매핑
```

### 주요 패키지 경계 계약 (개념 시그니처)

세부 데이터 타입 필드는 [03-data-and-schema.md](03-data-and-schema.md)와 [04-collectors-and-runners.md](04-collectors-and-runners.md)에서 확정한다.

```ts
// 1. @unfold-lens/core: 순수 결정적 계산 (I/O 없음)
function recordId(record: Readonly<Record<string, unknown>>): string;
function reviewBehaviors(input: ReviewInput): ReviewOutput;
function validateExplanation(input: ExplanationValidationInput): readonly ExplanationViolation[];

// 2. @unfold-lens/store: 대상 저장소 읽기 전용 조회 및 .unfold-lens/ 격리 저장
interface LensStore {
  readonly targetRoot: string;
  readCommitFile(commit: string, posixPath: string): Promise<string>;
  checkCleanliness(allowedExceptions: readonly string[]): Promise<IntegritySnapshot>;
  putRecord(record: AnyRecord): Promise<string>; // recordId 검증 후 불변 저장
  loadCommitRecords(commit: string): Promise<CommitRecordSet>;
  readArtifactSlice(commit: string, ref: ObservationAddress): Promise<string>;
  acquireWriteLock(): Promise<AsyncDisposable>;
}

// 3. @unfold-lens/toolchains: 대상 환경 해결 및 도구 격리 주입
interface ToolchainProvider {
  readonly name: 'ambient' | 'uv' | 'mise' | string;
  detect(targetRoot: string): Promise<DetectedToolchain | null>;
  prepare(req: ToolchainRequest): Promise<ResolvedToolchain>; // 주입 env, 실행 래퍼, 버전 메타데이터
}

// 4. @unfold-lens/runners: 실행 백엔드 (무결성 검증 + 환경 스냅샷 + 산출물 회수 + 채널 중계)
interface Runner {
  readonly kind: 'local' | 'import' | 'container' | 'remote';
  probe(): Promise<RunnerAvailability>;
  execute(req: ExecutionRequest): Promise<ExecutionResult>; // stdout/stderr 파일 스트리밍 + environment 스냅샷
  openChannel?(req: ChannelRequest): Promise<InteractiveChannel>; // DAP / LSP stdio·포트 중계
}

// 5. @unfold-lens/explorer: 읽기 전용 ViewModel 생성 (정적 리포트와 인터랙티브 화면이 공유)
function buildViewModel(input: ViewModelInput): ExplorerViewModel;
```

## 4. 주요 실행 흐름

### (1) L3/L4 동적 수집·검토·설명·탐색 전체 흐름

```mermaid
sequenceDiagram
  actor User as 사용자 / 에이전트
  participant CLI as cli / app
  participant Store as store (.unfold-lens/)
  participant Tool as toolchains
  participant Run as runners (local/container)
  participant Adapt as adapters
  participant Core as core (reviewBehaviors)
  participant Exp as explainer / explorer

  User->>CLI: collect / review / explain
  CLI->>Store: acquireWriteLock() + checkCleanliness(before)
  Store-->>CLI: commit 해시 확인, 깨끗한 작업 트리
  CLI->>Tool: 대상 환경 감지 및 격리 준비 (.unfold-lens/env/)
  Tool-->>CLI: 주입 env, 실행 래퍼, 도구 버전
  CLI->>Run: execute(build / run / DAP)
  Run->>Store: stdout·stderr·도구 산출물 스트리밍 저장 (runs/)
  Run-->>CLI: exitCode + environment 스냅샷
  CLI->>Store: checkCleanliness(after) + 예외 목록 뒤처리
  alt 예외 밖 변경 감지
    Store-->>CLI: IntegrityError (자동 복원 금지, 실행 무효화)
  else 정상
    CLI->>Adapt: 도구 출력 → 정규화 레코드 변환 (POSIX 경로)
    Adapt->>Store: putRecord() (records/<commit>/<id>.json)
    CLI->>Core: reviewBehaviors(ReviewInput)
    Core-->>CLI: ReviewOutput (상태, conformance, bySpecification, issues)
    CLI->>Exp: 설명 검증 또는 ViewModel/리포트 생성
    Exp-->>User: 결과 출력
  end
```

### (2) 분석 수준별 경량 경로

- **L1(정적 분석 전용)**: `Runner.execute` 없이 `Store.readCommitFile`과 정적 `Adapter`(SCIP/LSP/검색/읽기)만 수행해 `doc`, `code`, `index`, `check` 레코드를 만들고 `Core`로 넘긴다. 실행이 없으므로 구현 연결은 `inferred`, `checks[].state`는 `unknown`으로 계산된다.
- **L2(외부 산출물 반입 `import`)**: `import` Runner가 외부 아티팩트의 `commit` 일치, `recordId()` 재계산 일치, 참조 산출물 존재, `environment` 메타데이터 유무를 검증한 뒤 `Store`에 등록하고 `Core`로 넘긴다.

## 5. 오류 계층과 부분 성공 전파 규칙

Unfold Lens는 **분석 도구의 실패**, **대상 프로그램의 실패**, **무결성 위반**을 엄격히 구분한다.

| 오류 계층 | 발생 원인 예시 | 전파 및 처리 규칙 | 결과 저장 여부 |
| --- | --- | --- | --- |
| **1. `IntegrityError`** (치명적 무결성 오류) | git 저장소 아님, 사전 미커밋/미추적 파일 존재, 실행 뒤 `.unfold-lens/`·예외 목록 밖 변경 발생 | **즉시 중단.** 변경된 파일을 자동 되돌리지 않고 변경 목록을 출력한다. 해당 실행의 레코드는 무효화한다. | 해당 실행 결과 저장 금지 |
| **2. `SchemaError` / `CorruptionError`** (데이터 오류) | 중복 ID, `recordId()` 해시 불일치, 깨진 JSON, 반입 아티팩트의 커밋 불일치 | 해당 등록·계산 작업을 거부하고 위반 위치와 원인을 보고한다. 기존 불변 레코드는 손상하지 않는다. | 잘못된 입력 반영 금지 |
| **3. `ToolUnavailableError` / `EnvironmentError`** (환경·도구 실패) | SCIP 색인기·DAP·Docker 미설치, 대상 빌드 환경 구성 실패, 명령 타임아웃 | 무결성 훼손이 없으면 즉시 전체 분석을 폐기하지 않고 **단계적 대체**(예: SCIP → LSP → 검색 → 코드 읽기) 또는 L1 부분 수집으로 강등한다. 실패 사실은 `limits` 또는 `SpecificationSearch.state = 'failed'`로 남긴다. | 가능한 범위의 레코드와 한계 기록 |
| **4. `TargetRuntimeFailure`** (대상 실행 실패) | 대상 프로그램의 테스트 실패(`exitCode !== 0`), 크래시, 기준 출력 불일치 | **Unfold Lens의 오류가 아니다.** 정상적인 관찰 사실이므로 산출물을 `runs/`에 보관하고 `observation`과 `verdict(outcome: 'fail')`를 정상 생성한다. | 정상 저장 |
| **5. `ReviewIssue` / `ExplanationViolation`** (검토·설명 문제) | 커밋 불일치·근거 누락 연결, 근거와 `unknown`이 모두 없는 설명 문장, `basis` 불일치 | 예외로 프로세스를 비정상 종료하지 않고 구조화된 `issues` 또는 위반 목록에 담아 반환한다. | 구조화 출력에 포함 |

## 6. 성능·메모리·동시성 경계

1. **비인라인·지연 로딩**: 실행 산출물(VCD/FST 파형, 대용량 AppMap JSON, 테스트 로그)은 `.unfold-lens/runs/`에 파일로만 두고, 레코드와 `ReviewInput`에는 주소(`file`, `lines`, `pointer`, 사건 번호 등)만 적재한다. 원본 내용 읽기는 설명 생성이나 탐색 화면에서 특정 근거를 열 때 `Store.readArtifactSlice()`로 구간 조회한다.
2. **스트리밍 출력 저장**: `Runner`가 외부 명령을 실행할 때 표준 출력·표준 오류는 대용량 메모리 버퍼에 쌓지 않고 `.unfold-lens/runs/.../process/{stdout,stderr}` 파일로 직접 스트리밍한다.
3. **읽기 병렬·쓰기 직렬화**:
   - 읽기 전용 작업(`git show`, 레코드 검증, `reviewBehaviors`, 정적 리포트 생성)은 병렬 실행을 허용한다.
   - 대상 작업 트리 또는 `.unfold-lens/` 상태를 바꾸는 작업(`build`, `run`, `import`, `init`)은 대상 저장소 단위 파일 락(`acquireWriteLock`)으로 직렬화해, 두 실행이 서로의 사전/사후 `git status` 무결성 검사를 오염시키는 것을 막는다.
4. **실행 타임아웃**: 모든 외부 도구 실행은 설정 가능한 타임아웃을 가지며, 시간 초과 시 프로세스 트리를 종료하고 타임아웃 사실을 `run` 레코드의 `limits`에 남긴다.

## 7. 크로스 플랫폼 런타임 불변 조건

macOS, Linux, Windows의 `amd64`·`arm64` 6개 호스트에서 동일한 동작과 결정적 레코드 ID를 보장하기 위해 다음 조건을 둔다.

1. **본체 네이티브 애드온 비의존**: Unfold Lens 본체(`core`, `store`, `runners`, `cli` 등)는 플랫폼별 컴파일이 필요한 네이티브 Node 애드온(`.node`)에 의존하지 않는다.
2. **경로 정규화 단일 관문**: 호스트 OS 경로(`\` 포함)와 레코드 내부 POSIX 상대 경로(`/`)의 변환은 `@unfold-lens/store`의 `paths.ts`가 전담한다. `@unfold-lens/core`에는 항상 정규화된 POSIX 경로만 전달한다.
3. **셸-독립 프로세스 호출**: 외부 명령 호출은 `shell: true` 문자열 조합 대신 인자 배열(`execFile`/`spawn`)을 기본으로 사용해 POSIX 셸과 Windows CMD/PowerShell 간 인용·이스케이프 차이를 배제한다.
4. **전역 도구 캐시 표준 위치**: 분석 도구 캐시는 OS 표준 사용자 캐시 경로(Linux `$XDG_CACHE_HOME/unfold-lens/tools`, macOS `~/Library/Caches/unfold-lens/tools`, Windows `%LOCALAPPDATA%\unfold-lens\tools`)를 기본값으로 하고 환경 변수로 재지정할 수 있게 한다.

## 8. 요구사항 목록 (`UL-ARCH`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-ARCH-001` | 1 | `MUST` | 확정 | Unfold Lens 본체는 TypeScript를 기준으로 구현하며 macOS, Linux, Windows의 `amd64`와 `arm64`(6개 조합)에서 동작해야 한다. | [AGENTS.md](../../AGENTS.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-ARCH-002` | 1 | `MUST` | 확정 | 검토 코어(`@unfold-lens/core`)는 저장소 탐색·프로세스 실행·UI에 의존하지 않는 순수 계층이어야 하며, 동일한 입력에 대해 항상 동일한 JSON 직렬화 가능 결과를 반환해야 한다. | [07 문서](../decisions/07-core-input-output-and-link-rules.md) |
| `UL-ARCH-003` | 1 | `MUST` | 확정 | 제어·검토 계층(본체)과 실제 도구 실행 계층(`@unfold-lens/runners`)을 분리해 호스트와 대상 프로그램의 OS·아키텍처 차이를 흡수해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-ARCH-004` | 1 | `MUST` | 확정 | 모든 분석 데이터 접근과 대상 무결성 검사는 `@unfold-lens/store` 계층을 거쳐 대상 저장소 비수정 원칙과 `.unfold-lens/` 격리 배치를 강제해야 한다. | [03 문서](../decisions/03-target-constraints.md) |
| `UL-ARCH-005` | 1 | `MUST` | 확정 | 파서·색인기·커버리지·디버거 등 외부 도구는 `@unfold-lens/adapters`를 통해 공통 레코드 형식으로 정규화하며, 특정 외부 분석 엔진(예: REA)을 코어의 필수 의존성으로 삼지 않아야 한다. | [00 문서](../decisions/00-analysis-evidence-and-verification.md), [01 문서](../decisions/01-rea-result-format.md), [02 문서](../decisions/02-evidence-source-formats.md) |
| `UL-ARCH-006` | 1 | `MUST` | 확정 | 설명과 탐색 화면은 코어가 계산한 구조화 데이터와 근거 레코드를 읽어야 하며, 자연어 설명문을 재해석해야만 동작-근거 관계를 복원할 수 있는 구조여서는 안 된다. | [06 문서](../decisions/06-behavior-review-core.md) |
| `UL-ARCH-007` | 1 | `SHOULD` | 확정 | 패키지 간 의존은 2절의 정적 의존성 허용 행렬을 준수해야 하며, 순환 의존을 허용하지 않아야 한다. | 2절, [09 문서](../decisions/09-monorepo-and-packaging.md) |
| `UL-ARCH-008` | 2 | `MUST` | 확정 | 프로젝트는 `npm` workspaces 기반 멀티 패키지 모노레포(`packages/*`, 11개 패키지)와 커밋된 `package-lock.json`으로 구성하며, Node.js 24+ `node_modules/` 타입 스트리핑 제한에 대응해 `tsc -b`로 각 패키지의 `dist/*.js`·`dist/*.d.ts`를 빌드해 `exports`로 제공하고, 1차는 순수 ESM npm 패키지로 배포하며 2차에서 Node SEA 등 단일 실행 바이너리를 선택 추가한다. | [09 문서](../decisions/09-monorepo-and-packaging.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-ARCH-009` | 1 | `MUST` | 확정 | 탐색 패키지(`@unfold-lens/explorer`)는 읽기 전용 계층으로 유지하며 대상 저장소 수정, `runners` 호출, `adapters` 실행 경로에 의존하지 않아야 한다. | 2절, [09 문서](../decisions/09-monorepo-and-packaging.md) |
| `UL-ARCH-010` | 1 | `MUST` | 확정 | 5절의 오류 계층을 구분해 처리해야 하며, 특히 대상 프로그램의 테스트·실행 실패(`TargetRuntimeFailure`)는 도구 오류가 아니라 정상 관찰·판정 레코드로 기록하고, 무결성 위반(`IntegrityError`)은 실행을 무효화하고 파일을 자동 되돌리지 않은 채 중단해야 한다. | [03 문서](../decisions/03-target-constraints.md), 5절 |
| `UL-ARCH-011` | 1 | `MUST` | 확정 | 도구·환경 부재(`ToolUnavailableError`) 발생 시 무결성 훼손이 없는 한 단계적 대체 또는 부분 수집으로 강등하고 관측 한계(`limits`)를 기록해야 한다. | [02 문서](../decisions/02-evidence-source-formats.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-ARCH-012` | 1 | `MUST` | 확정 | 실행 산출물 본문은 레코드나 검토 입력에 인라인하지 않고 파일로 스트리밍 저장하며, 원본 조회 시 필요한 구간만 지연 로딩해야 한다. | [05 문서](../decisions/05-record-format.md), 6절 |
| `UL-ARCH-013` | 1 | `MUST` | 확정 | 대상 저장소와 `.unfold-lens/`에 쓰기를 수행하는 작업(`build`, `run`, `import`, `init`)은 저장소 단위 락으로 직렬화해 동시 실행 간 무결성 오염을 막아야 한다. | 6절 |
| `UL-ARCH-014` | 1 | `MUST` | 확정 | Unfold Lens 본체는 플랫폼별 네이티브 애드온에 의존하지 않으며, 외부 도구 실행은 인자 배열 기반의 셸-독립 호출을 기본으로 해야 한다. | 7절, [09 문서](../decisions/09-monorepo-and-packaging.md) |
| `UL-ARCH-015` | 1 | `MUST` | 확정 | 호스트 OS 경로와 레코드 POSIX(`/`) 경로 간 변환은 `@unfold-lens/store` 계층으로 일원화하고 `@unfold-lens/core`에는 정규화된 POSIX 경로만 전달해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md), 7절 |
| `UL-ARCH-016` | 1 | `MUST` | 확정 | 외부 npm 플러그인과 내부 실행 계층이 공유하는 `Runner`·`ToolchainProvider`·`Adapter` 인터페이스와 `pluginApiVersion`은 I/O가 없는 독립 계약 패키지 `@unfold-lens/plugin-sdk`로 분리해야 한다. | [15 문서](../decisions/15-pre-implementation-spec-hardening.md), 2~3절 |

## 9. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-ARCH-001` | 부분 구현 | TypeScript 7.1.2 + Node 24+ `erasableSyntaxOnly` + `npm` workspaces([package.json](../../package.json), [tsconfig.base.json](../../tsconfig.base.json), [tsconfig.json](../../tsconfig.json))가 macOS arm64(`v26.15.1`)에서 빌드·테스트 통과. Linux·Windows 호스트 및 Node 24 LTS 실실행은 미확인. |
| `UL-ARCH-002` | 구현됨 | [packages/core/src/](../../packages/core/src/index.ts)(`record.ts`, `review-core.ts`, `explain-check.ts`, `schema.ts`, `errors.ts`) 구현 및 [tests/record.test.mjs](../../tests/record.test.mjs)·[tests/review-core.test.mjs](../../tests/review-core.test.mjs)·[tests/explain-check.test.mjs](../../tests/explain-check.test.mjs)·[tests/schema.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/schema.test.mjs)·[tests/errors.test.mjs](../../tests/errors.test.mjs) 통과. |
| `UL-ARCH-003` ~ `007`, `009` ~ `016` | 구현됨 | 11개 패키지(`plugin-sdk`, `store`, `toolchains`, `runners`, `adapters`, `explainer`, `incremental`, `app`, `explorer`, `cli`)와 정적 의존성 행렬 검사([scripts/check-deps.mjs](../../scripts/check-deps.mjs), 11개 패키지·68개 소스 파일·0순환) 구현·단위/통합 테스트 통과(macOS arm64; `container` 실마운트 PoC-1·Linux/Windows CI는 미확인). |
| `UL-ARCH-008` | 부분 구현 | 1차 배포 형태(`npm` workspaces + `tsc -b` `dist/` ESM exports + `package-lock.json` + `unfold-lens` `bin`) 구현·검증 완료. 2차 단일 실행 바이너리(Node SEA, M6)는 미구현. |
