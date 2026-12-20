# M3. 실행 백엔드, 도구체인, 플러그인 로더와 1차 수집기

| 항목 | 내용 |
| --- | --- |
| 상태 | 미착수 |
| 선행 마일스톤 | [M2](M2-store-and-cli.md) + 아래 사전 PoC 게이트 통과 |
| 대상 패키지 / 자산 | `@unfold-lens/toolchains`, `@unfold-lens/runners`, `@unfold-lens/adapters`, `unfold-lens collect` / `import` |
| 포함 명세 ID | `UL-ARCH-003`, `UL-ARCH-005`, `UL-ARCH-011`, `UL-FEAT-001`, `UL-FEAT-006`, `UL-RUN-001`, `UL-RUN-002`, `UL-RUN-003`, `UL-RUN-005`, `UL-RUN-006`, `UL-RUN-007`, `UL-TOOL-001`, `UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-004`, `UL-TOOL-005`, `UL-COL-001`, `UL-COL-002`, `UL-COL-003`, `UL-COL-004`, `UL-COL-005`, `UL-COL-006`, `UL-COL-007`, `UL-SAFE-003`, `UL-SAFE-005`, `UL-ACC-002`, `UL-ACC-004` |
| 참고 문서 | [04 수집기·Runner·도구체인](../spec/04-collectors-and-runners.md), [08 결정](../decisions/08-execution-environments-and-runners.md), [12 결정](../decisions/12-plugins-and-implementation-search.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

1차 실행 백엔드(`local`, `import`, `container`), 도구체인 프로바이더(`ambient`, `uv`, `mise`), npm 동적 `import()` 플러그인 로더, 그리고 1차 우선 5개 언어(Rust, Lean, JS, TS, Python) 수집 파이프라인을 구현해 임의의 대상 저장소를 `unfold-lens collect` / `import`로 분석할 수 있게 한다.

## 사전 PoC 게이트 (M3 착수 전 필수 확인)

[08 문서 8절](../decisions/08-execution-environments-and-runners.md#8-확인하지-않은-것)과 [15 문서](../decisions/15-pre-implementation-spec-hardening.md)의 미검증 환경 가정을 소규모 임시 저장소에서 먼저 실증한다.

- [ ] **PoC-1 (Container 마운트·권한·예외 오버레이):** Docker/Podman에서 대상 루트 `readonly` + `.unfold-lens/` `read-write` 중첩 마운트 동작, UID/GID 소유권, 호스트에 없는 `node_modules/`·`.lake/` 처리 전략 확인
- [ ] **PoC-2 (Python `uv` 비수정 격리):** `UV_PROJECT_ENVIRONMENT` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + `uv run --with debugpy --with coverage` 실행 전후 `git status --porcelain --ignored` 0건 확인
- [ ] **PoC-3 (`mise exec` 크로스 OS):** 절대 경로 `MISE_DATA_DIR` + `mise exec`가 macOS/Linux/Windows `spawn`에서 대상 디렉터리를 수정하지 않고 동작하는지 확인

## 작업 분해

- [ ] **`@unfold-lens/toolchains` 구현**
  - 4단계 대상 환경 해결기(`env.json` → 선언적 격리 → 프로젝트 버전 선언 자동 감지 → `ambient`)
  - 1차 프로바이더: `ambient`, `uv`(격리 `env/` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + 캐시 우회), `mise`(`mise exec` + 절대 경로 `MISE_DATA_DIR`)
  - 전역 분석 도구 캐시(`UNFOLD_LENS_TOOLS_DIR`, 버전 고정 + SHA-256 체크섬 검증) 및 비침습 런타임 주입(`uv run --with`, `-javaagent`, `NODE_OPTIONS`)
  - 해결된 `toolchains` 버전과 `lockfileHashes` 스냅샷 반환
- [ ] **`@unfold-lens/runners` 구현**
  - 6단계 공통 생명주기 래퍼(락 → 사전 검사 → 도구체인 → 인자 배열 스트리밍·타임아웃 트리 종료 → 사후 검사·예외 뒤처리 → 산출 레코드 발행)
  - `local` Runner(POSIX/Windows 프로세스 트리 종료), `import` Runner(`ImportManifest`·`recordId()`·SHA-256·`..` 검증), `container` Runner(`:ro`+`:rw` 마운트, 이미지 digest, 에뮬레이션 `limits`, `run` 기본 `--network none`)
  - DAP·LSP 대화형 채널 중계(`openChannel`) 및 원시 DAP 메시지 보관(`runs/.../dap/`)
- [ ] **npm 동적 `import()` 플러그인 로더 구현**
  - `@unfold-lens/plugin-sdk` 기반 `pluginApiVersion` 검증 및 레지스트리 등록
  - 대상 저장소 `node_modules/` 자동 로드 원천 차단, 신뢰 설치 환경·전역 플러그인 디렉터리·`config/env.json#plugins` 명시 목록만 허용(`UL-SAFE-005`)
- [ ] **`@unfold-lens/adapters` 및 `collect`/`import` CLI 연결**
  - 정적 4단계(SCIP→LSP→검색→읽기)·동적 4단계(AppMap→DAP→내장 추적/파형→프로세스 경계) 대체 사다리 및 `implementationSearches` 기록
  - 포맷 파서: SCIP, LSP, DAP, LCOV(`TN:` 시나리오 분리), JUnit XML, AppMap
  - 1차 우선 5개 언어 파이프라인: **1. Rust**(`cargo --locked`, `rust-analyzer`, `cargo-llvm-cov`, `lldb-dap`), **2. Lean**(`#print axioms`/`sorryAx`/`implemented_by`, `#eval`), **3~4. JS/TS**(`scip-typescript`, `NODE_V8_COVERAGE`, `js-debug`), **5. Python**(`scip-python`, `coverage.py`, `debugpy`)
  - `unfold-lens collect` (`--level L1|L3|L4`, `--scenario`, `--profile`, `--timeout`)와 `unfold-lens import` 연결

## 완료 기준 (Exit Criteria)

- **Rust 실대상 검증:** [elk-rs 예제](../../examples/elk-rs-layered/README.md)의 수집 과정을 전용 스크립트 없이 `unfold-lens collect`로 재현하고 `git status --porcelain --ignored`에 `.unfold-lens/` 외 변경이 없다.
- **언어별 표본 검증:** 소규모 표본 저장소(Rust, Lean, TS, Python)에서 L1(정적 전용)과 L3/L4(동적/증명) 수집, 단계적 대체 강등(`limits` 기록), `implementationSearches` 기록이 통과한다.
- **왕복·보안 검증:** `export → import` 왕복 무결성 검증, 변조 번들 거부(종료 코드 `3`), 대상 `node_modules/` 플러그인 로드 차단(`UL-ACC-004`)이 통과한다.
- **크로스 플랫폼 CI 검증(`UL-ACC-002`):** macOS, Linux, Windows CI 매트릭스에서 동일 대상 커밋·동일 입력의 `recordId()`와 `reviewBehaviors()` 결과가 바이트 수준으로 일치한다.

## 진행 기록

- *(아직 착수하지 않음)*
