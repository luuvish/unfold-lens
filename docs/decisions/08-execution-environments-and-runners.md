# 실행 환경, 크로스 플랫폼과 도구체인 관리

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. 현재 [packages/core/src/review-core.ts](../../packages/core/src/review-core.ts)와 [packages/core/src/record.ts](../../packages/core/src/record.ts)는 실행을 직접 수행하지 않는 순수 TypeScript 코어이며(`verdict.platform` 미반영), [elk-rs 예제 수집 스크립트](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/collect.mjs)는 macOS/POSIX 로컬 실행 전용이다. |

## 1. 확정된 전제와 핵심 결정

### 전제

1. **Unfold Lens 본체는 macOS, Linux, Windows의 `amd64`와 `arm64`(6개 조합)를 지원한다.**
2. **분석 대상 프로그램은 Unfold Lens가 실행되는 호스트와 OS, 아키텍처, 런타임 환경이 다를 수 있다.**

### 결정 요약

1. **실행 불가 대상도 부분 분석을 허용한다.** 확보 가능한 근거와 판정 강도를 4단계(L1~L4)로 구분하고, 호스트 대리 실행이나 에뮬레이션의 한계는 레코드의 `limits`와 `environment`에 명시한다(2절).
2. **Unfold Lens 본체와 실행 백엔드(`Runner`)를 분리한다.** 1차 구현 범위는 **`local` + `import` + `container`** Runner와 **`ambient` + `uv` + `mise`** `ToolchainProvider`로 정한다(3절, 5절).
3. **`remote`/`vm` Runner에서는 원격 임시 체크아웃을 예외로 허용한다.** 로컬 대상 저장소의 무사본·비수정 원칙은 유지하되, 원격 실행 시에만 원격 임시 디렉터리에 대상 커밋을 읽기 전용 체크아웃해 실행하고 `runs/`와 `records/`만 회수한 뒤 원격 디렉터리를 정리한다(3절).
4. **`.unfold-lens/`에 `<플랫폼>` 계층과 `env/`를 도입한다.** `build/<커밋>/<플랫폼>/<구성>/`, `env/<커밋>/<플랫폼>/<도구>/`, `index/<커밋>/<플랫폼>/<도구>/`(플랫폼 비의존은 `any`), `config/env.json`을 둔다(4절).
5. **실행 환경 메타데이터와 플랫폼 판정을 구조화한다.** `build`·`run`·`index` 레코드의 `at`에 `environment`를 두고, `verdict` 레코드와 코어 출력 `Conformance`에는 선택 필드 `platform`을 추가한다. 1단계에서 코어는 `platform`을 보존·전달만 하고, 플랫폼 간 비교 집계는 실제 다중 플랫폼 사례를 확보한 뒤 설계한다(4절).
6. **레코드 경로는 POSIX(`/`)로 정규화한다.** macOS, Linux, Windows 어디에서 생성해도 동일한 내용의 레코드가 같은 `recordId()`를 갖도록 한다(4절).
7. **분석 도구 환경과 대상 프로젝트 환경을 분리한다.** 색인기·DAP 어댑터 등은 Unfold Lens 전용 전역 캐시에 관리하고, 대상 런타임 내부 주입이 필요한 도구도 대상 환경을 수정하지 않고 실행 시점에만 덧붙인다(5절).

## 2. 실행 가능 여부와 분석 수준

Unfold Lens는 수집·실행과 검토 코어([packages/core/src/review-core.ts](../../packages/core/src/review-core.ts))를 분리했고, 관찰하지 못한 부분을 미확인(`unknown`, `inferred`, `limits`)으로 남긴다([00 문서](00-analysis-evidence-and-verification.md), [07 문서](07-core-input-output-and-link-rules.md)). 대상 프로그램이 현재 호스트에서 실행 불가능해도 분석은 가능하며, 확보할 수 있는 근거의 종류와 판정 강도를 다음 4단계로 구분한다.

| 수준 | 호스트·대상 OS가 달라도 가능한가? | 얻을 수 있는 근거 | 남기는 한계와 주의점 |
| --- | --- | --- | --- |
| **L1. 정적 분석 전용** | 가능 | `doc`, `code`, `index`, `specificationSearches`, `check`(검증 정의 위치) | 실행 계측이 없으므로 구현 연결은 `inferred`, 검증 실행 상태(`checks[].state`)는 `unknown`으로 남는다. `#[cfg(target_os)]`, `#ifdef` 등 조건부 컴파일 심볼은 색인 시 지정한 타겟에 따라 달라지므로 `limits`에 적는다. |
| **L2. 외부 실행 산출물 반입(`import`)** | 가능 | CI, 대상 장비, 타 OS 머신에서 만든 JUnit XML, LCOV, AppMap, 로그, 파형과 이에 기반한 `observation`, `verdict` | 대상 커밋 해시가 일치해야 하며, 실제 실행 환경 메타데이터가 함께 들어와야 한다. |
| **L3. 호스트 대리 실행** | 조건부 가능 (순수 JS/TS, 순수 Python, JVM, 순수 Rust 알고리즘, HDL 시뮬레이션 등 OS 추상화 코드) | 호스트에서 얻은 `run`, `observation`, `verdict` | 레코드의 `environment`와 `limits`에 **"배포 대상 OS/아키텍처가 아닌 호스트에서 실행함"**을 명시한다. 이 결과로 대상 플랫폼의 동작을 일반화하지 않는다. |
| **L4. 대상 플랫폼 직접 실행(또는 동등 환경)** | 대상 OS/아키텍처 환경 필요 | 커널·OS API(Win32/COM, Metal/CoreFoundation, `epoll`/`io_uring`), 아키텍처 의존 코드(SIMD, ABI, 엔디안), 네이티브 FFI에 대한 `run`, `observation`, `verdict` | 에뮬레이션(QEMU, Rosetta 2 등)을 쓴 경우 타이밍·동시성·하드웨어 예외가 실기와 다를 수 있으므로 `emulated`와 `limits`에 기록한다. |

- [03 문서](03-target-constraints.md)의 "코드 주소와 검증 근거 가운데 하나 이상을 얻으면 그 언어를 지원한다"는 기준은 **언어 어댑터의 지원 완료 기준**이다. 개별 분석 세션에서는 환경 제약으로 실행이 불가능하더라도 L1·L2 수준의 부분 분석 결과를 산출한다.
- Lean의 형식 증명(`proof`)은 호스트에 Lean/Lake 툴체인이 있으면 대상 배포 OS와 무관하게 논리 명제를 검증할 수 있다. 다만 컴파일된 바이너리의 실행 동작(`implemented_by`, `extern`)은 L3·L4의 영역이다([04 문서](04-execution-trace-tools.md) 4절).

## 3. 실행 백엔드(`Runner`) 아키텍처

Unfold Lens 본체(제어·검토·설명)는 6개 호스트 OS/아키텍처에서 동일한 Node.js/TypeScript 로직으로 레코드를 읽고 검토하며, 실제 도구 실행(`index`, `build`, `run`, DAP 세션)만 `Runner` 인터페이스 뒤에 둔다.

### `Runner` 유형과 도입 단계

| `Runner` | 도입 단계 | 역할 | 주로 커버하는 조합 | 비수정 원칙과의 관계 |
| --- | --- | --- | --- | --- |
| `local` | **1차** | 호스트 OS에서 프로세스 직접 실행 | 호스트 = 대상 OS/arch, 또는 L1·L3 | `.unfold-lens/` 아래로 출력 경로 우회, 예외 목록 규칙 적용([03 문서](03-target-constraints.md)) |
| `import` | **1차** | 실행 없이 외부 산출물과 레코드를 검증·등록 | 폐쇄망, 사내 CI 매트릭스, 임베디드 보드, 1차 단계의 타 OS 결과 | 대상을 실행하지 않으므로 대상 변경 위험 없음 |
| `container` | **1차** | Docker, Podman, OrbStack, WSL2 컨테이너에서 실행 | macOS/Windows/Linux 호스트 → **Linux `amd64`/`arm64`** 대상, 복잡한 툴체인(C/C++, HDL, `uftrace`) 격리 | 대상 저장소 루트를 읽기 전용(`readonly`)으로 마운트하고, 미리 만든 `.unfold-lens/`를 별도 쓰기 가능 마운트로 겹쳐 대상 소스 변경을 차단(구체 동작은 8절의 확인 대상) |
| `remote` / `vm` | **2차** | SSH, 원격 워커, macOS/Windows VM에서 실행 | Linux 호스트 → macOS/Windows 대상, 커널 기능·하드웨어 성능 카운터(`rr`)·GPU·특수 장비 | 로컬 저장소에는 사본을 두지 않고, 원격 실행 시에만 원격 임시 디렉터리에 해당 커밋을 읽기 전용 체크아웃해 실행한 뒤 `runs/`·`records/`만 회수하고 원격 디렉터리를 정리([03 문서](03-target-constraints.md) 결정 5의 원격 예외) |

- `container` Runner를 1차 범위에 포함하면서, 로컬 호스트에 Linux를 강제하지 않되 Linux 대상 실행과 `uftrace` 같은 Linux 전용 도구를 선택적으로 지원할 수 있게 됐다([04 문서](04-execution-trace-tools.md) 갱신).

### `Runner` 공통 계약

어떤 `Runner`를 쓰든 수집기는 다음 네 가지를 보장한다.

1. **사전·사후 무결성 검사**: 대상 커밋이 고정돼 있고 커밋되지 않은 변경이 없는지 확인한다. 실행 뒤 `.unfold-lens/`와 예외 목록 밖의 변경이 감지되면 실행을 무효로 하고 파일을 되돌리지 않은 채 멈춘다([03 문서](03-target-constraints.md) 결정 9~11).
2. **환경 스냅샷 반환**: 실제 실행이 일어난 OS, 아키텍처, 에뮬레이션 여부, 컨테이너 이미지 digest, 도구 버전을 구조화해 레코드에 넘긴다.
3. **산출물 회수**: 표준 출력(`process/stdout`), 표준 오류(`process/stderr`)와 도구 출력 파일을 로컬 대상의 `.unfold-lens/` 정규 경로에 저장한다.
4. **대화형 채널 중계**: DAP·LSP처럼 장시간 통신하는 도구는 `Runner`가 stdio 또는 로컬 포트로 중계한다.

## 4. 플랫폼 축을 반영한 배치와 레코드 규칙

### `.unfold-lens/` 배치

서로 다른 OS/아키텍처에서 만든 빌드 산출물(`.dylib`, `.so`, `.dll`)이나 격리 환경(`.venv`)이 덮어쓰이지 않도록 [03 문서](03-target-constraints.md)의 배치에 `<플랫폼>` 계층과 `env/`, `config/env.json`을 둔다.

```text
<대상 프로젝트 루트>/
└─ .unfold-lens/
   ├─ .gitignore                                        내용은 `*` 한 줄
   ├─ config/
   │  ├─ env.json                                       Runner·툴체인·환경 변수 오버라이드(선택)
   │  └─ <도구>/                                         도구별 설정 파일
   ├─ scenarios/<시나리오>/                              시나리오 정의와 입력 파일
   ├─ env/<커밋>/<플랫폼>/<도구>/                        새로 만든 격리 런타임 환경(예: uv/venv)
   ├─ index/<커밋>/<플랫폼>/<도구>/                      정적 색인(플랫폼 비의존 도구는 `any`)
   ├─ build/<커밋>/<플랫폼>/<구성>/                      빌드 산출물
   ├─ runs/<커밋>/<시나리오>/<실행>/<도구>/              실행 한 번에서 도구가 낸 파일
   ├─ records/<커밋>/                                    레코드
   └─ explanations/<커밋>/                               설명
```

- `<플랫폼>`은 `<os>-<arch>` 소문자 하이픈 조합(예: `darwin-arm64`, `linux-amd64`, `windows-amd64`)을 사용한다. 플랫폼에 무관한 정적 색인은 `any`를 사용한다.
- `env/`는 `index/`, `build/`와 마찬가지로 재생성 가능한 영역이며, 실행 근거의 원본은 여전히 `runs/`와 `records/`에 남는다.
- 경로 깊이가 한 단계 늘어나므로, Windows 기본 경로 길이 제한(260자)에 걸리지 않도록 구현 시 긴 경로 처리나 주의 안내를 함께 검토한다.

### 레코드의 환경 메타데이터와 `verdict.platform`

1. **산출 레코드(`build`, `run`, `index`)의 `at.environment`**: 실제 실행 환경의 상세 정보(OS, 아키텍처, OS 버전, Runner 종류, 에뮬레이션 여부, 컨테이너 이미지 digest, 투입된 도구 버전, lockfile 해시)를 기록한다. 아래 JSON의 세부 키 이름은 초안이며 구현 시 확정한다.

```json
{
  "environment": {
    "os": "linux",
    "arch": "amd64",
    "osVersion": "Ubuntu 24.04 (kernel 6.8)",
    "runner": "container",
    "emulated": true,
    "emulator": "qemu-x86_64",
    "containerImage": "docker.io/library/rust@sha256:...",
    "toolchains": {
      "cargo": "1.97.1",
      "rustc": "1.97.1"
    },
    "lockfileHashes": {
      "Cargo.lock": "sha256:..."
    }
  }
}
```

2. **검증 판정(`verdict`)과 코어 출력(`Conformance`)의 선택 필드 `platform`**:
   - `verdict` 레코드에 선택 필드 `platform?: string`(예: `"linux-amd64"`, `"darwin-arm64"`)을 둔다([05 문서](05-record-format.md) 반영).
   - Lean 증명처럼 플랫폼과 무관한 판정은 `platform`을 생략할 수 있다.
   - 상세 실행 환경(이미지 digest, 에뮬레이션 여부, 도구 버전 등)은 `verdict`에 중복 적지 않고 `from`이 가리키는 `run` 레코드의 `at.environment`에 둔다.
   - 코어([packages/core/src/review-core.ts](../../packages/core/src/review-core.ts))는 1단계에서 `verdict.platform`을 `verifications`와 `conformance` 출력에 그대로 보존·전달한다. 플랫폼 간 비교 집계(`byPlatform` 등)는 실제 다중 플랫폼 수집 사례를 확보한 뒤 설계한다([07 문서](07-core-input-output-and-link-rules.md) 반영).
3. **환경 변수 기록 제한**: `at.env`에는 호스트 전체 환경 변수를 덤프하지 않고, Unfold Lens가 명시적으로 주입한 변수와 도구 동작에 직접 영향을 주는 허용 목록 변수만 기록한다(민감 정보 유출 방지 및 불필요한 `recordId()` 변동 방지).

### Unfold Lens 본체의 크로스 플랫폼 결정성 규칙

macOS, Linux, Windows 어디에서 레코드를 만들거나 읽어도 [packages/core/src/record.ts](../../packages/core/src/record.ts)의 `recordId()`가 같은 식별자를 내도록 다음 규칙을 따른다.

1. **POSIX 경로 정규화**: `code`, `doc`, `observation`, `build`, `run`, `index` 레코드 안의 모든 저장소 상대 경로(`at.path`, `at.file`, `at.directory`)는 Windows에서도 `/` 구분자를 사용한다.
2. **커밋 원문 기준 줄 번호**: 소스를 읽고 줄 범위를 검사할 때는 작업 트리 파일이 아니라 `git show <커밋>:<경로>`를 기준 삼아 Windows `core.autocrlf` 설정에 따른 개행 차이를 배제한다.
3. **POSIX 전용 외부 명령 배제**: 범용 수집기에서는 [examples/elk-rs-layered/collect.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/collect.mjs)의 `sleep` 호출([59줄](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/collect.mjs#L59))이나 `.dylib`/`.so` 한정 분기([83줄](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/collect.mjs#L83)) 같은 POSIX 의존 코드를 쓰지 않고, Node 표준 API와 Windows(`.dll`, `.exe`) 분기를 사용한다.

## 5. 빌드·디버깅 환경(`node`, `venv`, `uv`, `mise` 등) 설정과 관리

**핵심 원칙: ① Unfold Lens의 분석 도구 환경과 ② 대상 프로젝트의 빌드·실행 환경을 분리한다.**

### (A) 분석 도구 환경(색인기·DAP 어댑터·커버리지 도구)

`scip-*`, `rust-analyzer`, `lldb-dap`, `js-debug`, `netcoredbg` 같은 분석 도구는 대상 프로젝트의 의존성이 아니다.

- 대상의 `.venv`, `node_modules` 등에 설치하지 않고, **Unfold Lens 전용 전역 도구 캐시**에 OS·아키텍처·버전별로 분리 관리한다(예: Linux `$XDG_CACHE_HOME/unfold-lens/tools`, macOS `~/Library/Caches/unfold-lens/tools`, Windows `%LOCALAPPDATA%\unfold-lens\tools`).
- **대상 프로세스 내부에 주입해야 하는 도구**(`debugpy`, `coverage.py`, JVM `-javaagent`, Node inspector 등)는 대상 의존성 파일을 고치지 않고 실행 시점에만 덧붙인다.
  - Python: `uv run --frozen --with debugpy --with coverage ...` 또는 도구 캐시 경로를 `PYTHONPATH`로 일시 주입.
  - JVM: `-javaagent:<도구 캐시 경로>/...`
  - Node.js: `node inspect` 또는 외부 DAP 어댑터 접속, 필요 시 `NODE_OPTIONS` 임시 주입.

### (B) 대상 프로젝트 환경 해결 순서

수집기는 다음 우선순위로 대상의 빌드·실행 환경을 결정한다.

1. **사용자 명시 설정**: `.unfold-lens/config/env.json` (자동 감지가 틀리거나 특수 Runner/버전이 필요할 때 오버라이드)
2. **선언적 격리 환경(컨테이너/Nix Runner 사용 시)**: `.devcontainer/devcontainer.json`, `Dockerfile`, `flake.nix`
3. **대상 저장소의 버전 선언 파일 감지**: `mise.toml`, `.tool-versions`, `rust-toolchain.toml`, `.python-version`, `pyproject.toml`/`uv.lock`, `.nvmrc`/`.node-version`, `package.json`(`engines`, `packageManager`), `lean-toolchain`, `.sdkmanrc`, `global.json`
4. **이미 준비된 로컬 환경 재사용**: 현재 `PATH`와 기존 `.venv`, `node_modules` 등. 기존에 있던 디렉터리는 수정하거나 지우지 않는다([03 문서](03-target-constraints.md) 결정 10).

### (C) `ToolchainProvider`와 도구별 격리 정책

특정 버전 매니저를 사용자에게 강제하지 않고, `ToolchainProvider` 인터페이스 뒤에 1차로 **`ambient`(기존 환경)** · **`uv`** · **`mise`**를 지원하며, 언어별 전용 도구(`rustup`, `corepack`) 및 `container`와 조합한다.

| 도구/생태계 | 설정 및 격리 방식 | 대상 비수정 원칙과의 관계 |
| --- | --- | --- |
| **`mise`** | 다언어 런타임 프로비저너로 활용한다(macOS/Linux/Windows 지원). `MISE_DATA_DIR`(절대 경로 필수)로 데이터 경로를 분리하거나 사용자 `mise`를 쓰고, **`mise exec <tool>@<ver> -- <cmd>`**로 전역 셸을 건드리지 않고 자식 프로세스 단위로 툴체인을 주입한다. | 대상 저장소에 `mise.toml`을 새로 쓰지 않고 기존 파일만 읽거나 CLI 인자로 버전을 전달한다. |
| **Python (`uv`, `venv`)** | `uv` 사용 시 **`UV_PROJECT_ENVIRONMENT=<절대경로>/.unfold-lens/env/<커밋>/<플랫폼>/venv`**와 **`--frozen`**(`UV_FROZEN=1`)으로 `uv.lock` 변경을 막고 격리 생성한다. 일반 `venv`도 동일 경로에 만든다. 다운로드 캐시(`UV_CACHE_DIR`, `PIP_CACHE_DIR`)는 전역 캐시를 공유한다. | 대상 루트에 `.venv`를 만들지 않아 비수정 원칙과 맞는다. |
| **Node.js (`node`, `npm`, `pnpm`, `yarn`)** | `packageManager` 선언에 따라 `corepack` 또는 `mise`로 버전을 맞추고 `npm ci` / `--frozen-lockfile`로 lockfile 변경을 막는다. | 루트 `node_modules/`는 [03 문서](03-target-constraints.md) 예외 목록 후보다. ① lockfile이 일치하는 기존 `node_modules` 재사용 → ② `container` Runner 내부의 격리 마운트 설치 → ③ 로컬 예외 목록 규칙(실행 전 없던 `node_modules`만 실행 후 삭제) 순으로 다룬다. |
| **Rust (`cargo`, `rustup`)** | `CARGO_TARGET_DIR=.unfold-lens/build/<커밋>/<플랫폼>/<구성>`과 `--locked`를 쓴다. 대상에 `rust-toolchain.toml`이 있으면 그대로 따르고, `RUSTUP_TOOLCHAIN`은 사용자가 오버라이드할 때만 설정한다(`RUSTUP_TOOLCHAIN`이 `rust-toolchain.toml`보다 우선순위가 높기 때문). | 비수정 원칙과 맞는다. |
| **기타(JVM, .NET, Lean, HDL)** | `GRADLE_USER_HOME`, Maven `-Dmaven.repo.local`, `dotnet --output` 등은 `.unfold-lens/` 아래로 우회한다. 출력 우회가 확인되지 않은 도구(예: Lean `.lake/`)는 예외 목록 또는 `container` Runner로 격리한다. | 도구 어댑터를 구현할 때 실제 실행과 `git status --porcelain --ignored` 전후 대조로 비수정 여부를 확인한다. |

### (D) `.unfold-lens/config/env.json` 초안 예시

대상 저장소를 수정하지 않고 Runner와 툴체인을 고정하거나 오버라이드할 때 쓰는 설정 파일의 초안이다. 세부 키 이름은 구현 시 확정한다.

```json
{
  "defaultProfile": "linux-amd64",
  "profiles": {
    "local-default": {
      "runner": "local",
      "toolchainProvider": "auto"
    },
    "linux-amd64": {
      "runner": "container",
      "platform": "linux-amd64",
      "image": "docker.io/library/python:3.12-slim",
      "toolchainProvider": "uv",
      "env": {
        "UV_FROZEN": "1"
      }
    }
  }
}
```

## 6. 기존 설계 문서에 반영한 정합 사항

이 결정에 맞춰 다음 기존 설계 문서를 갱신했다.

| 문서 | 반영한 내용 |
| --- | --- |
| [03-target-constraints.md](03-target-constraints.md) | 결정 5에 `remote`/`vm` Runner의 원격 임시 체크아웃 예외를 명시하고, `.unfold-lens/` 배치에 `<플랫폼>` 계층(`build/`, `index/`, `env/`)과 `config/env.json`을 추가했다. |
| [04-execution-trace-tools.md](04-execution-trace-tools.md) | 기존 "Linux 실행 환경 보류" 결정 아래에 `container` Runner를 통한 선택적 Linux 실행·추적 허용 갱신 사항을 기록했다. |
| [05-record-format.md](05-record-format.md) | 산출 레코드의 `at.environment`, 저장소 상대 경로의 POSIX(`/`) 정규화 규칙, `verdict`의 선택 필드 `platform`을 반영했다. |
| [07-core-input-output-and-link-rules.md](07-core-input-output-and-link-rules.md) | 코어의 `verdict.platform` → `conformance[].platform` 보존·전달 규칙과 1단계 범위(비교 집계 보류) 및 현재 미구현 상태를 기록했다. |

## 7. 아직 정하지 않은 것

- `.unfold-lens/config/env.json`과 `at.environment`의 최종 세부 JSON 키 스키마(1차 수집기 구현 시 확정).
- Windows 경로 길이 제한(260자)에 대한 구체적 완화 전략(짧은 구성 이름 규칙, 긴 경로 활성화 검사 등).
- 2차 단계 `remote`/`vm` Runner의 커밋 전송 방식(`git bundle` vs 원격 저장소 fetch)과 DAP 포트 포워딩 규약.
- 다중 플랫폼 실행 결과를 비교·요약하는 코어 출력 또는 리포트 스키마(실제 크로스 플랫폼 수집 사례 확보 뒤 결정).

## 8. 확인하지 않은 것

이 문서의 도구 동작 설명(`UV_PROJECT_ENVIRONMENT`, `uv run --with`, `--frozen`, `mise exec`, `MISE_DATA_DIR`, `RUSTUP_TOOLCHAIN`, Docker `readonly` 바인드 마운트)은 공식 문서 검색 결과에 근거하며, 이 저장소에서 직접 실행해 검증하지 않았다.

- Docker·Podman(Linux, macOS Docker Desktop/OrbStack, Windows WSL2)에서 대상 루트를 `readonly`로 마운트하고 그 아래 `.unfold-lens/`를 별도 `read-write` 마운트로 겹칠 때의 마운트 가능 여부와 파일 소유권(UID/GID) 동작.
- `UV_PROJECT_ENVIRONMENT` + `--frozen` + `uv run --with debugpy --with coverage` 조합이 macOS, Linux, Windows에서 대상 저장소에 아무 파일도 남기지 않는지.
- `mise exec`와 절대 경로 `MISE_DATA_DIR`가 Windows PowerShell·CMD·Node `spawn` 환경에서 대상 디렉터리를 바꾸지 않고 정상 동작하는지.
- `node_modules`를 컨테이너 내부 격리 마운트에서 설치할 때 호스트와 컨테이너의 OS/arch 차이로 인한 네이티브 애드온(`*.node`) 충돌 처리 방식.
- [packages/core/src/record.ts](../../packages/core/src/record.ts)와 [packages/core/src/review-core.ts](../../packages/core/src/review-core.ts)가 Windows Node.js 24+ 환경에서 실제로 테스트를 통과하는지(현재 확인한 실행은 macOS arm64뿐이다).
