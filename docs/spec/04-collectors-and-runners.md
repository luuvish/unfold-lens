# 04. 수집기, 실행 백엔드와 도구체인 명세 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-RUN`, `UL-TOOL`, `UL-COL` |
| 근거 결정 | [02](../decisions/02-evidence-source-formats.md), [03](../decisions/03-target-constraints.md), [04](../decisions/04-execution-trace-tools.md), [08](../decisions/08-execution-environments-and-runners.md), [09](../decisions/09-monorepo-and-packaging.md), [10](../decisions/10-cli-and-behavior-identity.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md), [15](../decisions/15-pre-implementation-spec-hardening.md) |
| 해소된 미결 결정 | `OD-07`, `OD-08` → [12-plugins-and-implementation-search.md](../decisions/12-plugins-and-implementation-search.md) |
| 현재 구현 상태 | 1차 구현 완료(macOS arm64 검증, PoC-1·크로스 OS CI 대기) — `@unfold-lens/runners`, `@unfold-lens/toolchains`, `@unfold-lens/adapters` 1차 범위가 구현되어 [tests/runners.test.mjs](../../tests/runners.test.mjs)·[tests/toolchains.test.mjs](../../tests/toolchains.test.mjs)·[tests/adapters.test.mjs](../../tests/adapters.test.mjs) 통과. 단, 컨테이너 실마운트(PoC-1)·온라인 PyPI `debugpy`/`coverage`·`elk-rs` 실빌드 재현·Linux/Windows CI와 2차 `remote`/`vm` Runner(`UL-RUN-004`, 스텁만 존재)는 미실증·미구현. |

## 1. 목적과 범위

이 문서는 대상 git 저장소에서 정적·동적 근거와 증명을 수집하는 세 실행 계층—① 실행 백엔드(`@unfold-lens/runners`), ② 도구체인 프로바이더 및 분석 도구 캐시(`@unfold-lens/toolchains`), ③ 언어·도구 어댑터(`@unfold-lens/adapters`)—의 인터페이스, npm 동적 플러그인 로딩, 격리 규칙, 단계적 대체 절차, 1차 우선 언어 5종 파이프라인을 정의한다.

## 2. 실행 백엔드(`Runner`) 상세 규약

### (1) 모든 실행 Runner의 공통 생명주기

`local`, `container`, `remote` Runner는 `@unfold-lens/runners`의 공통 실행 래퍼를 통해 다음 6단계를 순서대로 수행한다.

1. **락 획득**: `@unfold-lens/store`의 대상 저장소 단위 쓰기 락(`acquireWriteLock`)을 획득한다.
2. **사전 무결성 검사**: 대상이 git 저장소이며 `HEAD === commit`이고 추적·미추적 변경이 없는지 확인한다. 위반 시 즉시 `IntegrityError`(종료 코드 `2`)로 중단한다.
3. **도구체인 준비**: `ToolchainProvider.prepare()`로 격리 환경 경로, 주입 환경 변수, 도구 버전, lockfile 해시를 확보한다.
4. **명령 실행·스트리밍·타임아웃**: 인자 배열 기반(`shell: false`)으로 실행하고, `stdout`·`stderr`를 `.unfold-lens/runs/<커밋>/<시나리오>/<실행>/process/{stdout,stderr}`로 직접 스트리밍한다. 타임아웃 초과 시 프로세스 트리를 종료하고 `timedOut: true`와 한계 문장을 기록한다.
5. **사후 무결성 검사 및 예외 뒤처리**: 실행 전후 `git status --porcelain --ignored`를 대조한다.
   - [03 문서](../decisions/03-target-constraints.md) 예외 목록에 등록된 경로에서 실행 전에 없던 항목만 정리한다.
   - `.unfold-lens/`와 예외 목록 밖의 변경이 하나라도 감지되면 해당 실행을 무효화하고, **변경된 파일을 자동 되돌리지 않은 채** `IntegrityError`(종료 코드 `2`)로 중단한다.
6. **산출 레코드 발행**: `at.environment`와 허용·주입 `at.env`를 포함한 불변 `index`·`build`·`run` 레코드를 `records/<커밋>/<id>.json`에 기록한다.

### (2) 4종 Runner별 세부 규칙

| `Runner` | 단계 | 핵심 동작 및 격리 규칙 |
| --- | :---: | --- |
| **`local`** | 1차 | 호스트 OS(macOS·Linux·Windows `amd64`/`arm64`)에서 `spawn(cmd, args, { shell: false })`로 직접 실행. OS별 실행 파일 확장자(`.exe`/`.cmd`)와 프로세스 트리 종료를 플랫폼별로 처리한다. |
| **`import`** | 1차 | `unfold-lens export`가 만든 외부 번들의 `manifest.json`(`ImportManifest`, [03 문서](03-data-and-schema.md) 6절)을 읽어 ① 대상 커밋 일치 ② 모든 레코드의 `recordId()` 재계산 및 파일 SHA-256 일치 ③ 참조하는 `runs/` 파일 존재·SHA-256 일치 및 `..` 탈출 부재 ④ `at.environment` 필수 필드 존재를 검증한 뒤 `.unfold-lens/`에 등록한다. 실패 시 `SchemaError`/`CorruptionError`(종료 코드 `3`)로 전체 등록을 거부한다. |
| **`container`** | 1차 | Docker/Podman/OrbStack/WSL2 컨테이너에서 Linux `amd64`/`arm64` 대상을 실행한다.<br>• **마운트 격리:** 대상 저장소 루트를 `readonly`(`/workspace`)로, 사전 생성한 `.unfold-lens/`를 별도 `read-write`(`/workspace/.unfold-lens`)로 마운트한다. 호스트에 아직 없는 예외 목록 디렉터리(`node_modules/`, `.lake/` 등) 쓰기가 필요하면 컨테이너 내부 격리 오버레이/임시 마운트를 사용하며, 실제 엔진별 동작은 M3 착수 전 PoC로 검증한다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)).<br>• **이미지 고정:** 실행에 사용한 이미지의 실제 digest(`repo@sha256:...`)를 `at.environment.containerImage`에 남긴다.<br>• **에뮬레이션 표기:** 컨테이너 아키텍처가 호스트와 다르면 `emulated: true`, `emulator`를 기록하고 `limits`에 에뮬레이션 한계를 적는다.<br>• **네트워크 격리:** 의존성 설치·빌드 시에는 프로필 설정으로 네트워크를 허용할 수 있으나, 시나리오 실행(`run`)은 시나리오가 명시적으로 요구하지 않는 한 `--network none`을 기본값으로 한다. |
| **`remote` / `vm`** | 2차 | Linux→macOS/Windows 대상 또는 커널·GPU·실기 환경을 위한 원격 실행기.<br>• **커밋 전송:** 로컬 대상 저장소에서 `git bundle create`로 대상 커밋 단일 스냅샷을 만들어 원격에 전송하고, 원격 임시 디렉터리에 읽기 전용 체크아웃한다(로컬 무사본 유지, 미푸시 커밋·사내 비공개 환경 지원).<br>• **채널 중계:** DAP·LSP는 SSH 로컬 포트 포워딩 또는 stdio 터널로 중계한다.<br>• **회수·정리:** 원격의 `runs/`·`records/` 아카이브를 회수해 `import` Runner와 동일한 `recordId()`·커밋 무결성 검증을 거쳐 로컬 `.unfold-lens/`에 등록하고, 원격 임시 디렉터리를 정리한다. |

### (3) 대화형 채널 중계(DAP / LSP)

- DAP 어댑터나 언어 서버(LSP)처럼 실행 중 양방향 JSON-RPC 통신이 필요한 도구는 `Runner.openChannel()`을 통해 stdio 파이프 또는 로컬 루프백 포트로 중계한다.
- DAP로 주고받은 원시 요청·응답 메시지는 `.unfold-lens/runs/<커밋>/<시나리오>/<실행>/dap/`에 보관하고, `observation` 레코드가 해당 파일과 메시지 번호를 가리킨다([04 문서](../decisions/04-execution-trace-tools.md) 3절).

## 3. npm 동적 `import()` 플러그인 로딩 규약

[12 문서](../decisions/12-plugins-and-implementation-search.md)와 [15 문서](../decisions/15-pre-implementation-spec-hardening.md)에 따라 1차부터 `Runner`, `ToolchainProvider`, `Adapter`의 외부 확장을 npm 동적 `import()` 플러그인 체계로 제공하며, 공용 인터페이스는 `@unfold-lens/plugin-sdk`에서 정의한다.

1. **명명 및 선언 규약**:
   - 플러그인 패키지는 `unfold-lens-adapter-*`, `unfold-lens-runner-*`, `unfold-lens-toolchain-*`(또는 스코프 패키지 `@<scope>/unfold-lens-*`) 명명을 따르며, `@unfold-lens/plugin-sdk`가 정의한 `register(registry)` 진입점과 `pluginApiVersion: 1` 메타데이터를 제공한다.
   - 로드 시 `pluginApiVersion` 호환성과 필수 인터페이스 메서드를 검사하고, 맞지 않으면 `EnvironmentError`로 거부한다.
2. **신뢰 및 격리 보안 경계**:
   - **대상 저장소의 `node_modules/`에서 플러그인을 자동 탐색·실행하지 않는다.** 분석 대상은 신뢰되지 않은 코드일 수 있으므로 대상 트리 내부 패키지의 암묵적 코드 실행을 원천 차단한다.
   - 플러그인은 ① Unfold Lens 자신의 설치 환경 ② 사용자 전용 전역 플러그인 디렉터리 ③ 사용자가 `.unfold-lens/config/env.json`의 `plugins` 목록에 명시적으로 허용한 패키지에서만 동적 `import()`한다.

## 4. 도구체인 프로바이더(`ToolchainProvider`)와 분석 도구 캐시

### (1) 분석 도구 캐시 분리 (`@unfold-lens/toolchains`)

- `scip-*`, `rust-analyzer`, `lldb-dap`, `js-debug`, `netcoredbg` 같은 분석 도구는 대상 프로젝트가 아니라 **Unfold Lens 전용 전역 도구 캐시**에 OS·아키텍처·버전별로 설치한다.
  - 기본 경로: Linux `$XDG_CACHE_HOME/unfold-lens/tools`, macOS `~/Library/Caches/unfold-lens/tools`, Windows `%LOCALAPPDATA%\unfold-lens\tools`.
  - 환경 변수 `UNFOLD_LENS_TOOLS_DIR`로 재지정할 수 있다.
- 자동 내려받기를 지원하는 분석 도구는 고정 버전과 SHA-256 체크섬 검증을 거친다.
- **비침습적 런타임 주입**: 대상 인터프리터 내부에서 실행돼야 하는 도구도 대상 의존성(`.venv`, `node_modules`, `pyproject.toml`, `package.json`)을 수정하지 않고 실행 시점에만 덧붙인다.
  - Python: `uv run --frozen --with debugpy --with coverage ...` 또는 도구 캐시 경로를 `PYTHONPATH`로 일시 주입.
  - JVM: `-javaagent:<UNFOLD_LENS_TOOLS_DIR>/...`
  - Node.js: `node inspect --probe` 또는 외부 `js-debug` DAP 접속, 필요 시 `NODE_OPTIONS` 임시 주입.

### (2) 대상 환경 해결 순서와 1차 프로바이더

수집기는 다음 우선순위로 대상 프로젝트의 빌드·실행 환경을 결정한다.

1. `.unfold-lens/config/env.json`의 지정 프로필(최우선 오버라이드)
2. 선언적 격리 환경(`.devcontainer/devcontainer.json`, `Dockerfile`, `flake.nix` — `container` 등 격리 Runner 선택 시)
3. 대상 저장소의 버전 선언 파일 자동 감지(`mise.toml`, `.tool-versions`, `rust-toolchain.toml`, `.python-version`, `pyproject.toml`/`uv.lock`, `.nvmrc`/`.node-version`, `package.json#engines|packageManager`, `lean-toolchain`, `.sdkmanrc`, `global.json`)
4. 이미 준비된 로컬 환경 재사용(`ambient`: 현재 `PATH`, 기존 `.venv`, 기존 `node_modules` — 기존 디렉터리는 수정·삭제하지 않음)

| 1차 `ToolchainProvider` | 대상 및 격리 규칙 |
| --- | --- |
| **`ambient`** | 현재 호스트/컨테이너의 `PATH`와 기존 프로젝트 환경(`.venv`, `node_modules`)을 읽기·실행 전용으로 그대로 사용한다. |
| **`uv`** | `UV_PROJECT_ENVIRONMENT=<절대경로>/.unfold-lens/env/<커밋>/<플랫폼>/venv`와 `--frozen`(`UV_FROZEN=1`)으로 대상 루트 `.venv` 생성과 `uv.lock` 수정을 막는다. 또한 `PYTHONDONTWRITEBYTECODE=1`을 기본 주입하고 테스트 캐시(`pytest -o cache_dir=.unfold-lens/...`)를 우회해 대상 소스 트리에 `__pycache__`·`.pytest_cache`가 생기는 것을 차단한다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)). 다운로드 캐시(`UV_CACHE_DIR`)는 전역 캐시를 공유한다. |
| **`mise`** | 절대 경로 `MISE_DATA_DIR`로 데이터 경로를 분리(또는 사용자 `mise` 사용)하고 `mise exec <tool>@<ver> -- <cmd>`로 전역 셸을 오염시키지 않고 자식 프로세스 단위로 런타임을 주입한다. 대상 저장소에 `mise.toml`을 새로 생성하지 않는다. |

- 해결이 완료된 실제 도구 버전(`toolchains`)과 lockfile SHA-256 해시(`lockfileHashes`)는 `at.environment`에 기록한다.

## 5. 언어·도구 어댑터(`Adapter`), 단계적 대체와 구현 탐색 범위

### (1) 어댑터 역할 구분

- **`StaticAdapter`**: 프로젝트 진입점 감지, 동작 후보(`suggested`) 추출, 정적 색인(`index`) 실행, `code`·`doc`·`check` 레코드 생성, 그리고 구현 탐색 시 실제 살핀 디렉터리·색인 범위(`implementationSearches`) 기록.
- **`DynamicAdapter`**: 빌드(`build`), 시나리오 격리 실행(`run`), 실행 범위(LCOV/V8/coverage.py)·호출 사건(AppMap)·값(DAP/파형) `observation` 및 `test`/`parity` `verdict` 생성.
- **`ProofAdapter`**: Lean 정리 목록·`#print axioms`(`proof`)·`#eval`(`observation`) 수집.

### (2) 단계적 대체 사다리 (Fallback Ladder)

도구가 설치되지 않았거나 언어가 색인기·DAP를 지원하지 않는 경우, 전체 분석을 중단하지 않고 아래 순서로 내려가며 어떤 단계에서 얻었는지 `from`과 `limits`에 기록한다.

1. **정적 구현 근거**: `SCIP 색인기` → `LSP 질의` → `구조화 텍스트 검색` → `소스 직접 읽기`
2. **동적 실행 근거**: `AppMap / 구조화 호출 기록` → `DAP 지정 위치 중단·조회` → `언어 내장 추적 / 시뮬레이터 파형` → `프로세스 경계(stdout/stderr/exitCode) 관찰`
   - 프로세스 경계 관찰만 확보된 경우, 내부 호출 경로를 계측하지 않았다는 사실을 `limits`에 남기고 구현 연결은 `inferred`로만 둔다.

### (3) 구현 탐색 범위(`implementationSearches`) 기록 규칙

- 명세에서 출발해 구현을 찾았으나 발견하지 못한 경우, 어댑터 또는 사용자·에이전트는 예정한 코드·색인 탐색 범위(`planned`), 실제로 검사한 범위(`inspected`), 완료 여부(`complete`/`partial`/`failed`)를 `implementationSearches`에 남긴다([12 문서](../decisions/12-plugins-and-implementation-search.md)).
- `planned` 전체를 끝까지 검사한 경우에만 코어가 `implementation: 'not-found-in-scope'`를 계산하며, 범위 밖의 코드나 다른 조건부 컴파일 타겟에 구현이 없다고 단정하지 않는다.

### (4) 시나리오 단위 격리 실행과 테스트별 커버리지 규칙

- 시나리오 하나를 한 번의 독립 실행(`runs/<커밋>/<시나리오>/<실행>/`)으로 격리해 실행한다.
- 테스트별 커버리지 수집 시 여러 시나리오가 같은 커버리지 파일을 덮어쓰지 않도록 출력 경로를 실행 디렉터리 아래로 분리하고, LCOV의 `TN:<시나리오>`처럼 기록 자체에 시나리오 식별자를 남긴다([02 문서](../decisions/02-evidence-source-formats.md) 3절).
- 실행되지 않은 줄의 의미는 계측 범위 안에 한정되며, 범위 밖 코드는 "미실행"이 아니라 "기록 없음"으로 취급한다.

## 6. 1차 우선 언어 5종 수집 파이프라인

지원 언어 22종과 전체 우선순위는 [03 문서](../decisions/03-target-constraints.md)를 따른다. 1차 우선 5개 언어의 구체 수집 매핑은 다음과 같다.

| 순위 | 언어 | 진입점·선언 감지 | 빌드·의존성 격리 및 lockfile 보호 | 정적 색인 (`index`) | 실행 범위 (커버리지) | 값·순서 / 증명 | 알려진 예외·주의점 |
| :---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | **Rust** | `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml` | `CARGO_TARGET_DIR=.unfold-lens/build/<커밋>/<플랫폼>/<구성>`, `--locked`. `rust-toolchain.toml` 존중(`RUSTUP_TOOLCHAIN`은 오버라이드 시만) | `rust-analyzer` SCIP → LSP | `cargo-llvm-cov --lcov` (시나리오별 단일 테스트 실행) | DAP(`lldb-dap`); Linux `container` 시 `uftrace` 선택 | `#[cfg(target_os)]` 조건부 컴파일은 색인 타겟을 `limits`에 기록 |
| 2 | **Lean** | `lakefile.toml`/`lakefile.lean`, `lean-toolchain` | `.unfold-lens/` 안의 임시 Lean 드라이버 모듈에서 대상 모듈 `import` | LSP / 파일 읽기 대체 | 해당 없음(프로세스 경계 관찰) | `#print axioms`(`proof`, `sorryAx` 판별), `#eval`(`observation`), 실행 파일 경계 | `.lake/` 출력 우회 여부는 예외 목록 후보([03 문서](../decisions/03-target-constraints.md)); `implemented_by`/`extern` 시 증명과 실행 분리 기록 |
| 3~4 | **JS / TS** | `package.json`, `tsconfig.json`, `.nvmrc`/`.node-version`, `package-lock.json`/`pnpm-lock.yaml`/`yarn.lock` | `corepack`/`mise` 버전 맞춤, `npm ci`/`--frozen-lockfile`. 기존 일치 `node_modules` 재사용 → `container` 격리 → 로컬 예외 목록 순 | `scip-typescript` → LSP | `NODE_V8_COVERAGE` (실행별 디렉터리 분리) / LCOV | DAP(`js-debug`), `node inspect --probe`, `appmap-node`(예외 관리) | `node_modules/`와 `appmap.yml`/`tmp/appmap`은 예외 목록 후보 |
| 5 | **Python** | `pyproject.toml`, `uv.lock`, `requirements*.txt`, `.python-version` | `UV_PROJECT_ENVIRONMENT=.unfold-lens/env/<커밋>/<플랫폼>/venv` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + 캐시 우회(`pytest -o cache_dir=...`) | `scip-python` → LSP | `coverage.py` (`dynamic_context=test_function`, SQLite/LCOV) via `uv run --with coverage` | DAP(`debugpy` via `uv run --with debugpy`), `viztracer` 선택 | `__pycache__`/`.pytest_cache` 미차단 시 `IntegrityError` 발생; `viztracer` 인자 기록은 고오버헤드이므로 시나리오 범위를 좁혀 사용 |

## 7. 요구사항 목록 (`UL-RUN`, `UL-TOOL`, `UL-COL`)

### 실행 백엔드 (`UL-RUN`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-RUN-001` | 1 | `MUST` | 확정 | 1차 실행 백엔드로 `local`, `import`, `container` Runner를 지원하고, 2차 단계에서 `remote`/`vm` Runner를 추가할 수 있는 공통 `Runner` 계약을 제공해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 3절 |
| `UL-RUN-002` | 1 | `MUST` | 확정 | 모든 실행 Runner는 ① 쓰기 락과 사전·사후 무결성 검사 ② 실행 환경 스냅샷(`environment`) 반환 ③ 표준 출력/오류 스트리밍 및 도구 산출물의 `.unfold-lens/` 회수 ④ DAP·LSP 대화형 채널 중계를 보장해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 3절, 2절 |
| `UL-RUN-003` | 1 | `MUST` | 확정 | `container` Runner는 대상 저장소 루트를 읽기 전용(`readonly`)으로 마운트하고 미리 생성한 `.unfold-lens/`만 쓰기 가능 마운트로 겹쳐 대상 변경을 차단하며, macOS/Windows/Linux 호스트에서 Linux 대상 실행 및 `uftrace` 같은 Linux 전용 도구를 선택적으로 지원해야 한다. | [04 문서](../decisions/04-execution-trace-tools.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-RUN-004` | 1 | `MUST` | 확정 | `remote`/`vm` Runner는 로컬 대상 저장소의 무사본 원칙을 유지하되, `git bundle create`로 대상 커밋을 전송해 원격 임시 디렉터리에 읽기 전용 체크아웃하고, SSH 로컬 포트 포워딩/stdio 터널로 DAP·LSP를 중계하며, `runs/`·`records/`를 `import`와 동일한 `recordId()` 검증으로 회수한 뒤 원격 디렉터리를 정리해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 5, [12 문서](../decisions/12-plugins-and-implementation-search.md) |
| `UL-RUN-005` | 1 | `MUST` | 확정 | `import` Runner는 외부 아티팩트의 `manifest.json` 스키마, 대상 커밋 일치, 모든 레코드의 `recordId()` 무결성, 참조 산출물 존재 및 `..` 탈출 부재, 필수 실행 환경 메타데이터를 검증한 뒤 등록해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md), 2절 |
| `UL-RUN-006` | 1 | `MUST` | 확정 | `container` Runner는 실행 이미지의 실제 digest를 `at.environment.containerImage`에 기록하고, 호스트와 다른 아키텍처로 실행 시 `emulated: true`와 한계 문장을 남기며, 시나리오 `run` 단계에서는 명시적 허용이 없는 한 네트워크를 차단(`--network none`)해야 한다. | 2절 |
| `UL-RUN-007` | 1 | `MUST` | 확정 | 모든 실행 Runner는 설정 가능한 타임아웃을 강제하고, 초과 시 자식 프로세스 트리를 종료한 뒤 `timedOut: true`와 타임아웃 사실을 `run` 레코드의 `limits`에 기록해야 한다. | [01 문서](01-system-architecture.md) 6절, 2절 |

### 도구체인 및 환경 관리 (`UL-TOOL`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-TOOL-001` | 1 | `MUST` | 확정 | 색인기·DAP 어댑터 등 분석 도구는 대상 프로젝트가 아닌 Unfold Lens 전용 전역 도구 캐시에 분리 관리해야 하며, 대상 런타임 내부 주입이 필요한 도구(`debugpy`, `coverage.py`, JVM `-javaagent`, Node inspector 등)도 대상 환경을 수정하지 않고 실행 시점에만 덧붙여야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 5절 |
| `UL-TOOL-002` | 1 | `MUST` | 확정 | 대상 프로젝트 환경은 ① `.unfold-lens/config/env.json` → ② 선언적 격리 환경(`.devcontainer`, `Dockerfile`, `flake.nix`) → ③ 프로젝트 버전 선언 파일 → ④ 기존 로컬 환경 순으로 해결하며, 1차 `ToolchainProvider`로 `ambient`, `uv`, `mise`를 지원해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 5절 |
| `UL-TOOL-003` | 2 | `MUST` | 확정 | 도구별 비수정 격리 규칙(`uv`/Python: `UV_PROJECT_ENVIRONMENT` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + 테스트 캐시 우회, `mise`: `mise exec` + 절대 경로 `MISE_DATA_DIR`, `cargo`: `CARGO_TARGET_DIR` + `--locked` + `rust-toolchain.toml` 존중, `node`: lockfile 변경 차단 + 기존 `node_modules` 재사용/컨테이너 격리/예외 목록)을 적용해야 한다. | [03 문서](../decisions/03-target-constraints.md), [08 문서](../decisions/08-execution-environments-and-runners.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-TOOL-004` | 1 | `SHOULD` | 확정 | 전역 분석 도구 캐시는 `UNFOLD_LENS_TOOLS_DIR` 환경 변수로 재지정할 수 있어야 하며, 자동 설치하는 분석 도구는 버전 고정과 SHA-256 체크섬 검증을 거쳐야 한다. | 4절 |
| `UL-TOOL-005` | 1 | `MUST` | 확정 | `ToolchainProvider`가 최종 해결한 실제 런타임·컴파일러 버전(`toolchains`)과 lockfile SHA-256 해시(`lockfileHashes`)는 산출 레코드의 `at.environment`에 기록해야 한다. | [11 문서](../decisions/11-schemas-and-review-storage.md), 4절 |

### 언어·도구 어댑터 및 플러그인 (`UL-COL`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-COL-001` | 1 | `MUST` | 확정 | 정적 구현 근거 수집은 **SCIP 색인기 → LSP → 텍스트 검색 → 코드 읽기**의 단계적 대체를 지원하고, 어느 수단으로 얻었는지 `code` 레코드의 `from`과 `limits`에 남겨야 한다. | [02 문서](../decisions/02-evidence-source-formats.md) 4절, [05 문서](../decisions/05-record-format.md) |
| `UL-COL-002` | 1 | `MUST` | 확정 | 함수 호출·반환 사건 기록은 AppMap 형식을 우선 쓰고, 파형(VCD/FST/GHW)·커버리지(LCOV)·DAP 메시지 등 변환이 부자연스러운 산출물은 원본 형식으로 `.unfold-lens/runs/`에 보관하며 `observation` 레코드에 주소만 기록해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 6, [04 문서](../decisions/04-execution-trace-tools.md) |
| `UL-COL-003` | 1 | `MUST` | 확정 | 실행 중 값과 순서를 읽는 공통 창구로 **DAP**를 사용하며, DAP 어댑터가 없는 언어는 런타임 내장 추적(`bash -x`, `perl -d`, Lua/Tcl 훅 등) 또는 시뮬레이터 파형(Verilator, GHDL 등)을 사용해야 한다. | [04 문서](../decisions/04-execution-trace-tools.md) |
| `UL-COL-004` | 1 | `MUST` | 확정 | Lean 어댑터는 실행 추적 대신 증명(`#print axioms`, `sorryAx` 미완료 판별), 평가(`#eval`), 프로세스 경계 관찰을 근거로 수집하며, `implemented_by`·`extern` 정의는 "증명됨"과 "그렇게 실행됨"을 분리 기록해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 7, [04 문서](../decisions/04-execution-trace-tools.md) 4절 |
| `UL-COL-005` | 2 | `MUST` | 확정 | 1차부터 `Runner`, `ToolchainProvider`, `Adapter`의 외부 확장을 `@unfold-lens/plugin-sdk`와 `pluginApiVersion` 검증에 기반한 npm 동적 `import()` 플러그인 체계로 제공하며, 대상 저장소의 `node_modules/`에서는 플러그인을 자동 로드하지 않아야 한다. | [12 문서](../decisions/12-plugins-and-implementation-search.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md), 3절 |
| `UL-COL-006` | 1 | `MUST` | 확정 | 구현 탐색 시 예정한 코드·색인 범위(`planned`)와 실제로 살핀 범위(`inspected`), 완료 상태(`state`)를 `implementationSearches`로 기록해 코어가 `implementation: 'not-found-in-scope'`를 계산할 수 있게 해야 한다. | [12 문서](../decisions/12-plugins-and-implementation-search.md), 5절 |
| `UL-COL-007` | 1 | `MUST` | 확정 | 테스트별 커버리지와 시나리오 실행 추적은 시나리오당 1회 격리 실행으로 수집해 기록이 섞이지 않도록 하며, 기록 자체에 시나리오 식별자(예: LCOV `TN:`)를 포함하고 계측 범위 밖 코드는 "기록 없음"으로 취급해야 한다. | [02 문서](../decisions/02-evidence-source-formats.md) 3절, 5절 |

## 8. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-RUN-001` ~ `003`, `005` ~ `007` | 구현됨 | [packages/runners/src/](../../packages/runners/src/index.ts)(`lifecycle.ts`, `local.ts`, `import.ts`, `container.ts`, `channel.ts`, `plugins.ts`, `process-utils.ts`) 구현 및 [tests/runners.test.mjs](../../tests/runners.test.mjs) 통과(macOS arm64; 실제 Docker/Podman 데몬 `:ro`+`:rw` 마운트 PoC-1은 샌드박스 소켓 차단으로 미실증). |
| `UL-RUN-004` | 미구현 | [packages/runners/src/remote.ts](../../packages/runners/src/remote.ts)에 2차(M6) 예정 미가용 스텁(`ToolUnavailableError`)만 존재한다. |
| `UL-TOOL-001` ~ `005` | 구현됨 | [packages/toolchains/src/](../../packages/toolchains/src/index.ts)(`detector.ts`, `provider.ts`, `ambient.ts`, `uv.ts`, `mise.ts`, `tool-cache.ts`) 구현 및 [tests/toolchains.test.mjs](../../tests/toolchains.test.mjs) 통과(macOS arm64에서 실제 `uv`·`mise exec` 격리 및 보안 차단 실증; 온라인 PyPI `debugpy`/`coverage`와 Linux/Windows 호스트는 미확인). |
| `UL-COL-001` ~ `007` | 구현됨 | [packages/adapters/src/](../../packages/adapters/src/index.ts)(7종 포맷 파서, 정적·동적 4단계 대체, `ImplementationSearchTracker`, 1차 5개 언어 어댑터) 및 [packages/runners/src/plugins.ts](../../packages/runners/src/plugins.ts)(npm 동적 `import()` 로더) 구현, [tests/adapters.test.mjs](../../tests/adapters.test.mjs)·[tests/runners.test.mjs](../../tests/runners.test.mjs) 통과(`elk-rs` 실저장소 대상 `unfold-lens collect` 재현은 미실행). |
