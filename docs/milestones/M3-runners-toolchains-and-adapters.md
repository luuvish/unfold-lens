# M3. 실행 백엔드, 도구체인, 플러그인 로더와 1차 수집기 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 구현 완료 (macOS·Docker/Colima PoC-1·실환경 E2E 검증 완료, 크로스 OS·CI 구현 보류) |
| 선행 마일스톤 | [M2](M2-store-and-cli.md) + 아래 사전 PoC 게이트 통과 |
| 대상 패키지 / 자산 | `@unfold-lens/toolchains`, `@unfold-lens/runners`, `@unfold-lens/adapters`, `unfold-lens collect` / `import` |
| 포함 명세 ID | `UL-ARCH-003`, `UL-ARCH-005`, `UL-ARCH-011`, `UL-FEAT-001`, `UL-FEAT-006`, `UL-RUN-001`, `UL-RUN-002`, `UL-RUN-003`, `UL-RUN-005`, `UL-RUN-006`, `UL-RUN-007`, `UL-TOOL-001`, `UL-TOOL-002`, `UL-TOOL-003`, `UL-TOOL-004`, `UL-TOOL-005`, `UL-COL-001`, `UL-COL-002`, `UL-COL-003`, `UL-COL-004`, `UL-COL-005`, `UL-COL-006`, `UL-COL-007`, `UL-SAFE-003`, `UL-SAFE-005`, `UL-ACC-002`, `UL-ACC-004` |
| 참고 문서 | [04 수집기·Runner·도구체인](../spec/04-collectors-and-runners.md), [08 결정](../decisions/08-execution-environments-and-runners.md), [12 결정](../decisions/12-plugins-and-implementation-search.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

1차 실행 백엔드(`local`, `import`, `container`), 도구체인 프로바이더(`ambient`, `uv`, `mise`), npm 동적 `import()` 플러그인 로더, 그리고 1차 우선 5개 언어(Rust, Lean, JS, TS, Python) 수집 파이프라인을 구현해 임의의 대상 저장소를 `unfold-lens collect` / `import`로 분석할 수 있게 한다.

## 사전 PoC 게이트 (M3 착수 전 필수 확인)

[08 문서 8절](../decisions/08-execution-environments-and-runners.md#8-확인하지-않은-것)과 [15 문서](../decisions/15-pre-implementation-spec-hardening.md)의 미검증 환경 가정을 소규모 임시 저장소에서 먼저 실증한다.

- [ ] **PoC-1 (Container 마운트·권한·예외 오버레이):** *(부분 실증 — macOS Colima 실컨테이너 통과; 네이티브 Linux·Podman 검증 보류)* Docker/Colima(`linux/arm64`, `alpine:3.22`)에서 대상 루트 `:ro` + `.unfold-lens/` `:rw` 중첩 마운트, `--network none`, virtiofs 소유권, 부재 `exceptionMounts`(`node_modules`) 생략·`limits` 기록 및 대상 무오염을 실증 완료; 네이티브 Linux 호스트 `--user uid:gid` 및 Podman 실실행은 [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)에 보류 항목으로 정리
- [ ] **PoC-2 (Python `uv` 비수정 격리):** *(부분 실증 — 오프라인 핵심 및 실 CLI L4 통과; 온라인 PyPI 도구 대기)* `UV_PROJECT_ENVIRONMENT` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + `uv run --with` 격리 동작을 오프라인 더미 휠 및 실 CLI L4 실행으로 실증 완료; 실제 PyPI `debugpy`/`coverage`·`pytest -o cache_dir`는 온라인 환경에서 최종 확인 남음
- [ ] **PoC-3 (`mise exec` 크로스 OS):** *(부분 실증 — macOS arm64 통과; Linux·Windows 실실행 보류)* macOS arm64 `spawn` 실증 완료; Linux·Windows `spawn` 및 CI 매트릭스 실행은 [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)으로 보류

## 작업 분해

- [x] **`@unfold-lens/toolchains` 구현**
  - 4단계 대상 환경 해결기(`env.json` → 선언적 격리 → 프로젝트 버전 선언 자동 감지 → `ambient`)
  - 1차 프로바이더: `ambient`, `uv`(격리 `env/` + `--frozen` + `PYTHONDONTWRITEBYTECODE=1` + 캐시 우회), `mise`(`mise exec` + 절대 경로 `MISE_DATA_DIR`)
  - 전역 분석 도구 캐시(`UNFOLD_LENS_TOOLS_DIR`, 버전 고정 + SHA-256 체크섬 검증) 및 비침습 런타임 주입(`uv run --with`, `-javaagent`, `NODE_OPTIONS`)
  - 해결된 `toolchains` 버전과 `lockfileHashes` 스냅샷 반환
- [x] **`@unfold-lens/runners` 구현**
  - 6단계 공통 생명주기 래퍼(락 → 사전 검사 → 도구체인 → 인자 배열 스트리밍·타임아웃 트리 종료 → 사후 검사·예외 뒤처리 → 산출 레코드 발행)
  - `local` Runner(POSIX/Windows 프로세스 트리 종료), `import` Runner(`ImportManifest`·`recordId()`·SHA-256·`..` 검증), `container` Runner(`:ro`+`:rw` 마운트, 이미지 digest, 에뮬레이션 `limits`, `run` 기본 `--network none`)
  - DAP·LSP 대화형 채널 중계(`openChannel`) 및 원시 DAP 메시지 보관(`runs/.../dap/`)
- [x] **npm 동적 `import()` 플러그인 로더 구현**
  - `@unfold-lens/plugin-sdk` 기반 `pluginApiVersion` 검증 및 레지스트리 등록
  - 대상 저장소 `node_modules/` 자동 로드 원천 차단, 신뢰 설치 환경·전역 플러그인 디렉터리·`config/env.json#plugins` 명시 목록만 허용(`UL-SAFE-005`)
- [x] **`@unfold-lens/adapters` 및 `collect`/`import` CLI 연결**
  - 정적 4단계(SCIP→LSP→검색→읽기)·동적 4단계(AppMap→DAP→내장 추적/파형→프로세스 경계) 대체 사다리 및 `implementationSearches` 기록
  - 포맷 파서: SCIP, LSP, DAP, LCOV(`TN:` 시나리오 분리), JUnit XML, AppMap
  - 1차 우선 5개 언어 파이프라인: **1. Rust**(`cargo --locked`, `rust-analyzer`, `cargo-llvm-cov`, `lldb-dap`), **2. Lean**(`#print axioms`/`sorryAx`/`implemented_by`, `#eval`), **3~4. JS/TS**(`scip-typescript`, `NODE_V8_COVERAGE`, `js-debug`), **5. Python**(`scip-python`, `coverage.py`, `debugpy`)
  - `unfold-lens collect` (`--level L1|L3|L4`, `--scenario`, `--profile`, `--timeout`)와 `unfold-lens import` 연결

## 완료 기준 (Exit Criteria)

- **Rust 실대상 검증:** [elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/README.md)의 수집 과정을 전용 스크립트 없이 `unfold-lens collect`로 재현하고 `git status --porcelain --ignored`에 `.unfold-lens/` 외 변경이 없다.
- **언어별 표본 검증:** 소규모 표본 저장소(Rust, Lean, TS, Python)에서 L1(정적 전용)과 L3/L4(동적/증명) 수집, 단계적 대체 강등(`limits` 기록), `implementationSearches` 기록이 통과한다.
- **왕복·보안 검증:** `export → import` 왕복 무결성 검증, 변조 번들 거부(종료 코드 `3`), 대상 `node_modules/` 플러그인 로드 차단(`UL-ACC-004`)이 통과한다.
- **크로스 플랫폼 CI 검증(`UL-ACC-002`):** macOS, Linux, Windows CI 매트릭스에서 동일 대상 커밋·동일 입력의 `recordId()`와 `reviewBehaviors()` 결과가 바이트 수준으로 일치한다.

## 진행 기록

- **2026-12-20 — 사전 PoC 게이트 3건 1차 실증 조사 수행**
  - **테스트 환경 (확인된 사실):** `Darwin 27.3.0 arm64` (`uid=501(luuvish) gid=20(staff)`), `git 2.56.1`, `node v26.15.1`, `docker 29.10.2`(`/opt/homebrew/bin/docker`), `colima 0.10.3`(`/opt/homebrew/bin/colima`), `uv 0.14.0`, `python3 3.9.6`(`/usr/bin/python3`)·`3.13.18`(`/opt/homebrew/bin/python3.13`), `mise 2026.12.12 macos-arm64`. 무네트워크 샌드박스에서 `/tmp/unfold-lens-poc-*` 임시 디렉터리 전용으로 수행 후 삭제했으며, `podman`·`orb`·`pytest`는 미설치 상태였다(저장소 변경 0건).
  - **PoC-1 (Container) — 차단됨(미실증):**
    - `docker 29.10.2`·`colima 0.10.3` CLI 설치는 확인했으나, 샌드박스 소켓/홈 접근 제한으로 데몬 연결이 차단됐다(`docker info`·`docker context ls`·`DOCKER_HOST=unix:///Users/luuvish/.colima/default/docker.sock docker info`·`colima status` 모두 종료 코드 `1`: `~/.docker/config.json`·`~/.docker/contexts/meta`·`~/.colima/default/docker.sock`에 대해 `operation not permitted`/`permission denied`, `/var/run/docker.sock` 및 `~/.docker/run/docker.sock` 미존재).
    - **미확인:** 호스트 Colima VM 가동 여부, `:ro` `/workspace` + `:rw` `/workspace/.unfold-lens` 중첩 마운트, `--user uid:gid` 소유권, `:ro` 마운트 아래 호스트에 없는 `node_modules/`·`.lake/`에 sub-mount(`tmpfs`/volume) 시 데몬이 호스트에 빈 마운트포인트 디렉터리를 생성해 `git status`를 오염시키는지 여부는 비샌드박스/CI 환경에서 M3 착수 전 반드시 별도 실증해야 한다.
  - **PoC-2 (Python `uv`) — 오프라인 핵심 통과 + `setuptools`/lockfile 함정 실증 (온라인 도구 미실증):**
    - **기본 격리:** `[build-system]` 없는 `pyproject.toml`+`uv.lock` 프로젝트에서 `UV_PROJECT_ENVIRONMENT=<abs>/.unfold-lens/env/<commit>/darwin-arm64/venv` + `UV_FROZEN=1` + `PYTHONDONTWRITEBYTECODE=1` + 쓰기 가능 `UV_CACHE_DIR`로 `uv run --offline --python /opt/homebrew/bin/python3.13 ... unittest` 실행 시 종료 코드 `0`, `.venv` 미생성, `uv.lock` SHA-256 불변, `git status --porcelain --ignored` 전/후 모두 `!! .unfold-lens/`만 출력. 대조군(`PYTHONDONTWRITEBYTECODE` 미설정)에서는 `?? __pycache__/`(`.pyc` 2건) 즉시 발생을 확인해 [15 결정](../decisions/15-pre-implementation-spec-hardening.md)의 필수성을 실증했다.
    - **`--with` 주입 및 `venv` 폴백:** 오프라인 로컬 PEP 427 더미 휠(`poc-debugpy`, `poc-coverage`, `poc-dep`)로 `uv run --offline --no-index --find-links <wheels> --with poc-debugpy --with poc-coverage` 실행 시 종료 코드 `0`, 프로젝트 venv(`.unfold-lens/env/...`)와 `--with` 임시 오버레이(`UV_CACHE_DIR/archive-v0/...`)가 공존하며 대상 무오염 확인(단, `UV_CACHE_DIR` 쓰기 가능 필수). `python3 -m venv` 폴백도 무오염 확인.
    - **`setuptools` `[build-system]` 함정 발견:** `setuptools.build_meta` 프로젝트에 `uv run --no-editable` 실행 시(종료 코드 `0`) `setuptools`가 대상 트리에 `?? build/`와 `?? src/my_pkg.egg-info/`를 직접 생성했다. 반면 **`uv sync --offline --frozen --no-install-project` + `PYTHONPATH=<src>` + `uv run --offline --no-sync --with ...`** 조합은 종료 코드 `0`과 대상 오염 0건을 유지했다. 네이티브 확장 빌드가 필요한 경우에는 `container` 격리 또는 예외 목록(`build/`, `*.egg-info/`) 뒤처리가 필요하다.
    - **lockfile 보호 경계:** `pyproject.toml`/`uv.lock` 불일치 시 `UV_FROZEN=1`은 불일치를 무시하고 통과(`0`), `UV_LOCKED=1`은 검증 실패(`1`)하며 둘 다 파일을 수정하지 않았다. `uv.lock` 부재 시 `UV_FROZEN=1`은 실패(`1`)·미생성이나 `UV_FROZEN` 미설정 `uv run`은 대상에 `?? uv.lock`을 자동 생성했다(`--no-project` 또는 `venv` 폴백은 무오염).
    - **미확인:** 무네트워크 및 `pytest`/`coverage` 미설치 제약으로 실제 PyPI `debugpy`/`coverage` 휠과 `pytest -o cache_dir`는 온라인 환경에서 최종 확인이 필요하다.
  - **PoC-3 (`mise exec`) — macOS arm64 `spawn` 통과 + 격리·보안 함정 2건 실증 (Linux/Windows 미실증):**
    - **4종 `MISE_*_DIR` 절대 경로 격리 필수:** `mise 2026.12.12` + Node `spawnSync(..., { shell: false })`에서 `MISE_DATA_DIR`만 지정하면 `~/.local/state/mise/incomplete-installs/.migrated` 쓰기 경고가 발생하고, 상대 경로(`MISE_STATE_DIR=rel-mise-state`)를 주면 대상 루트에 해당 디렉터리가 생성됐다. **`MISE_DATA_DIR`·`MISE_STATE_DIR`·`MISE_CACHE_DIR`·`MISE_CONFIG_DIR` 4종을 모두 절대 경로로 격리**하고 호스트 `__MISE_*`·`MISE_SHELL`을 제거하면 경고 0건·종료 코드 `0`·대상 변경 0건으로 지정 버전(`MISE_DATA_DIR/installs/...`)이 `PATH` 선두로 해석됐다(`@system`은 deprecation 경고 출력하므로 미사용, `ambient`로 폴백).
    - **치명적 보안 함정(`mise exec` 자동 신뢰) 발견:** `mise 2026.12.12`는 비대화형 `spawn`에서도 대상 저장소의 `mise.toml`을 자동 신뢰해 `[env]`의 Tera `{{ exec(command='...') }}`를 즉시 실행했다(`POC_EXEC=PWNED` 실증). `MISE_PARANOID=1`은 비-TTY에서 종료 코드 `1`로 차단하고 TTY에서는 프롬프트로 정지한다. 반면 **`MISE_IGNORED_CONFIG_PATHS=<targetRepo>` + Unfold Lens가 정적 파싱한 명시적 `<tool>@<ver>` CLI 전달** 조합은 종료 코드 `0`, `POC_EXEC=NONE`, 대상 변경 0건으로 안전 동작을 확인했다(`UL-SAFE-005` 준수).
    - **오프라인 제어:** 미설치 버전 요청 시 기본 `auto_install=true`/`exec_auto_install=true`로 네트워크를 시도한 뒤 종료 코드 `1`(대상 변경 0건)로 실패하므로, 오프라인/결정적 실행 시 `MISE_AUTO_INSTALL=0`/`MISE_OFFLINE=1` 제어가 필요하다.
    - **미확인:** Linux 및 Windows에서의 `spawn` 동작은 단일 macOS arm64 호스트 제약으로 미실증이며 CI 매트릭스에서 별도 검증한다.
- **2026-12-20 — M3 1차 구현 완료 (`main` 반영, PoC-1·크로스 OS CI·`elk-rs` 실재현 대기)**
  - **반영 커밋:**
    - `4313a697f3b6a9780a1076c6dbb857474617687d` — `feat(runners): @unfold-lens/runners 실행 백엔드·무결성 래퍼·npm 플러그인 로더 구현`
    - `abccc7604198659f15b60a69cb65465e8a319e1c` — `feat(toolchains): @unfold-lens/toolchains 환경 감지·uv/mise 격리·도구 캐시 구현`
    - `a543015e9d305de98df12dd41f899f80f2e35692` — `feat(adapters): @unfold-lens/adapters 포맷 파서·단계적 대체·1차 5개 언어 어댑터 구현`
    - `ab1a0f3133768a31bfd976cd09f87352539ab57a` — `fix(adapters): getRunsDir 경계 검증·동적 대체 limits 레코드 영속화·DAP inbound/outbound 호환`
    - `89d1957e1f8c7a406b50628be1a09a152418e11d` + `3271deaf64752c4a7e1cea06d8226ad958ab30d4` — `unfold-lens collect` / `import` CLI 연결, `EnvProfile` 전파, 다언어 `implementationSearches` 병합 및 `--level L1` 비정적 어댑터 차단
  - **구현 요약:**
    - [packages/toolchains/src/](../../packages/toolchains/src/index.ts): 사전 PoC-2·PoC-3 발견 사항을 직접 반영해 4종 `MISE_*_DIR` 절대 경로 강제·`MISE_IGNORED_CONFIG_PATHS` 정적 파싱 기반 Tera `exec()` 차단·`uv` `setuptools` 안전 모드(`--no-install-project` + `PYTHONPATH` + `--no-sync`)·`uv.lock` 보호·`UNFOLD_LENS_TOOLS_DIR` SHA-256 캐시를 구현.
    - [packages/runners/src/](../../packages/runners/src/index.ts): 6단계 무결성 래퍼(`lifecycle.ts`), `LocalRunner`, `ImportRunner`, `ContainerRunner`, `RemoteRunner`(M6 스텁), stdio DAP/LSP `openChannel`(`channel.ts`), npm 동적 `import()` 플러그인 로더(`plugins.ts`, 대상 `node_modules/` 직접·심볼릭 링크 차단) 구현.
    - [packages/adapters/src/](../../packages/adapters/src/index.ts): 7종 포맷 파서(`lcov`, `junit`, `appmap`, `scip`, `lsp`, `dap`, `v8-coverage`), 정적·동적 4단계 대체 사다리, `ImplementationSearchTracker`, 1차 5개 언어(Rust, Lean, JS/TS, Python) 어댑터 구현.
  - **검증 실행 결과 (`main` 통합 워킹 카피, macOS arm64, Node.js `v26.15.1`):**
    - `npm run check:deps` → 종료 코드 `0` (`check:deps OK (11 packages, 68 source files verified, 0 cycles).`)
    - `npm test` → 종료 코드 `0` (`tests 109`, `pass 109`, `fail 0`; [tests/runners.test.mjs](../../tests/runners.test.mjs), [tests/toolchains.test.mjs](../../tests/toolchains.test.mjs), [tests/adapters.test.mjs](../../tests/adapters.test.mjs), [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs), [tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 전부 통과 — macOS arm64에서 실제 `uv`·`mise exec`·`NODE_V8_COVERAGE`·`export → import` 왕복·변조 번들 거부·대상 `node_modules/` 플러그인 차단 검증 포함)
  - **미완료·미확인 게이트 항목:** ① PoC-1 실제 Docker/Podman 데몬 `:ro`+`:rw` 중첩 마운트·UID/GID·오버레이 실증(샌드박스 소켓 차단), ② 온라인 환경의 실제 PyPI `debugpy`/`coverage`·`pytest -o cache_dir` 실증, ③ `elk-rs` 실저장소 대상 `unfold-lens collect` 재현, ④ Linux·Windows CI 매트릭스(`UL-ACC-002`) 및 크로스 OS `mise`/`uv` 실행은 아직 확인하지 않았다.
- **2026-12-20 — 실환경 E2E(Rust/Python/JS), Docker/Colima PoC-1 실증, 실결함 3건 수정 및 CI·결정성 파이프라인 구축 (`main` 반영)**
  - **반영 커밋 (`main`):**
    - `db46642c91ac872617a209808bba2baf3d9fa9c5` — `fix(runners,app): resolve POSIX PATH EPERM, guard missing container exceptionMounts, and isolate non-local toolchains (#59, #62)`
    - `3746d9674d48547ceb2e7c82c775f6bbbba60352` — `ci: 크로스 플랫폼 결정성 검증, 문서 검사 및 Docker PoC GitHub Actions 워크플로 추가`
  - **실환경 E2E·Docker/Colima PoC-1 실증(기준 `c70e3402951c2832d7b6b726b404c5f8c61617f4`, macOS arm64, `node v26.15.1`, `git 2.56.1`, `cargo 1.97.1`, `rustc 1.97.1`, `uv 0.14.0`, `python3 3.9.6`, `docker 29.10.2` / 서버 `29.5.2`, `colima 0.10.3`):**
    - **Rust (`cargo 1.97.1`):** `Cargo.lock` 커밋 포함 표본 저장소에서 `init → doctor → collect --level L4 → annotate → review → explain --scaffold/--validate → export` 전체 통과(`CARGO_TARGET_DIR` `.unfold-lens/build/...` 격리, `pass`/`#[ignore]`→`not-run` 판정 파싱, `git status --porcelain --ignored` = `!! .unfold-lens/`). `Cargo.lock` 미커밋 대조군에서는 `cargo test`의 `Cargo.lock` 생성이 종료 코드 `2`(`IntegrityError`, 미복원)로 정상 차단됨을 확인(`UL-CLI-003`).
    - **Python (`uv 0.14.0`) & JS (`node v26.15.1`):** `collect --level L4`에서 Python `uv --no-project`+`PYTHONDONTWRITEBYTECODE=1`(`unittest` `pass`/`not-run`, `__pycache__`/`.venv`/`uv.lock` 미생성) 및 JS `NODE_V8_COVERAGE`+TAP·`export → import`·`report`(HTML/MD)·`serve`(`/api/v1` `200`/`405`)·추적 파일 변조 `IntegrityError`(종료 코드 `2`, 미복원)를 확인했으며, 기본 셸 `PATH`의 `EPERM` 실행 실패(아래 결함 #1)를 노출·수정했다.
    - **Docker/Colima PoC-1 (`linux/aarch64`, `alpine:3.22`, `virtiofs`):** macOS Colima virtiofs가 `/Users/luuvish`만 공유(`/tmp` 미공유)함을 확인한 뒤 공유 임시 저장소에서 `/workspace:ro` 쓰기 차단, `/workspace/.unfold-lens:rw` 쓰기 및 virtiofs 호스트 소유권(`uid=501:gid=20`), `--network none`(`lo` 단독), 불변 digest(`alpine@sha256:49340b34...`) 해석을 실증하고 결함 #2·#3을 노출·수정했다.
  - **실결함 3건 수정 (`db46642c91ac872617a209808bba2baf3d9fa9c5`):**
    1. **POSIX `PATH` `EPERM` 해소([packages/runners/src/process-utils.ts](../../packages/runners/src/process-utils.ts)):** `resolveCommandForPlatform`이 POSIX 베어 명령어를 `PATH`에서 `statSync().isFile()`+`accessSync(..., X_OK)`로 해석해 접근 불가(`EPERM`/`EACCES`) shims를 건너뛰도록 수정([tests/runners.test.mjs](../../tests/runners.test.mjs) 회귀 테스트 추가).
    2. **부재 `exceptionMounts` `:ro` 마운트 실패(exit `125`) 방지([packages/runners/src/container.ts](../../packages/runners/src/container.ts)):** `buildContainerRunArgs`가 `lstatSync`로 호스트 마운트 지점을 사전 점검해 부재·비디렉터리 경로는 대상 저장소에 디렉터리를 생성하지 않고(`UL-SAFE-001`) 기본 `'skip'`+`limits` 기록(opt-in `onMissingMountpoint: 'error'` → `EnvironmentError`)으로 처리.
    3. **비로컬 Runner 호스트 도구체인 누수 차단([packages/app/src/workflows.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/workflows.ts), [packages/runners/src/container.ts](../../packages/runners/src/container.ts)):** `container`/`remote` 실행 시 호스트 `toolchainManager.resolve()` 프로빙을 생략하고 저장소 고유 `lockfileHashes`만 보존(`UL-TOOL-005`), 호스트 `commandPrefix`·경로 `env`·`toolchains` 버전 누수를 차단([tests/runners.test.mjs](../../tests/runners.test.mjs), [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs) 회귀 테스트 추가).
  - **수정 후 통합·실환경·Docker PoC-1 재검증 (`main` 커밋 `7c68e04c76d49dc4cb2f1917686f24e8dfa8356e`, macOS arm64, Node.js `v26.15.1`):**
    - **정적·결정성·단위 스위트:** `npm run clean && npm run build`, `npm run typecheck`, `npm run check:deps`(11개 패키지·68개 소스·순환 0건), `npm run check:docs`(40개 마크다운·747개 상대 링크·`UL-*` 102/102 확정·마일스톤 102/102 매핑·위반 0건), `npm run verify:determinism`(골든 SHA-256 4종 일치, `elk=36`, `synthetic=5`), `npm test`(루프백 허용, `UNFOLD_LENS_LIVE_DOCKER` 미설정: `tests 130`, `pass 128`, `fail 0`, `skipped 2`) 모두 종료 코드 `0`.
    - **수정 후 기본 `PATH` 실 CLI 검증:** 기본 셸 `PATH` 그대로(정리 우회 없음) `packages/cli/dist/bin.js collect --level L4 --json` 실행 시 Python(`uv`, `python-dynamic`+`python-static`, `run: 1`, `observation: 2`, `verdict: 2`)과 JS(`node`, `js-ts-dynamic`+`js-ts-static`, `run: 1`, `observation: 3`, `verdict: 1`) 모두 종료 코드 `0`, `targetRuntimeFailures: 0`, `git status --porcelain --ignored` = `!! .unfold-lens/`.
    - **수정 후 실 Docker/Colima PoC-1 검증 (`alpine:3.22`, Colima virtiofs 공유 경로):**
      - `UNFOLD_LENS_LIVE_DOCKER=1 UNFOLD_LENS_DOCKER_IMAGE=alpine:3.22 node --test tests/container-live.test.mjs` → 종료 코드 `0` (`tests 2`, `pass 2`, `fail 0`).
      - 부재 `exceptionMounts`(`node_modules`, `tmpfs`) 포함 실 CLI `collect --level L4 --profile docker-arm64 --json` → 종료 코드 `0`(기존 `125` 해소), `alpine@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f` 해석, `run.limits`에 `node_modules` 마운트 생략 및 호스트 도구체인 프로빙 생략 기록, 호스트 `node_modules` 미생성(`git status --porcelain --ignored` = `!! .unfold-lens/`), `run.at.environment.toolchains`에 호스트 macOS `node`/`cargo`/`rustc`/`python3` 누수 0건 확인.
    - **로컬 검증 스크립트·보류 계획:** [scripts/check-docs.mjs](../../scripts/check-docs.mjs), [scripts/verify-cross-platform.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/scripts/verify-cross-platform.mjs), [tests/cross-platform.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cross-platform.test.mjs), [tests/container-live.test.mjs](../../tests/container-live.test.mjs)를 유지하고, Linux·Windows·크로스 OS·CI 구현(`.github/workflows/ci.yml`)은 사용자 지시에 따라 제거·보류하여 [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)으로 정리했다.
  - **미확인·보류 경계:** ① Linux·Windows 실기 검증 및 원격 CI 실행(네이티브 Linux 호스트 `--user uid:gid` 소유권 포함 — [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)으로 보류), ② Podman 데몬 실실행, ③ 온라인 PyPI `pytest`/`coverage`/`debugpy`·`cargo-llvm-cov`·`scip-*`/LSP/DAP 실연동, ④ `elk-rs` 실저장소 대상 `unfold-lens collect` 재현은 아직 수행하지 않았다.
