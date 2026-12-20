# Linux · Windows · 크로스 OS · CI 검증 계획 (보류)

| 항목 | 내용 |
| --- | --- |
| 상태 | **구현 보류 (계획 수립 완료)** |
| 현재 검증 기준 | macOS arm64 로컬 환경(및 macOS Colima Docker PoC-1) 완료; Linux·Windows 실기 및 CI 자동화는 보류 |
| 관련 명세 ID | `UL-ARCH-008`, `UL-ARCH-015`, `UL-RUN-003`, `UL-RUN-006`, `UL-TOOL-003`, `UL-SAFE-004`, `UL-ACC-002` |
| 관련 마일스톤 | [M3](M3-runners-toolchains-and-adapters.md), [M5](M5-incremental-diff-and-dogfooding.md), [M6](M6-stage2-extensions.md) |
| 참고 결정 | [08 실행 환경·Runner](../decisions/08-execution-environments-and-runners.md), [09 모노레포·패키징](../decisions/09-monorepo-and-packaging.md), [14 증분 diff·Windows 경로](../decisions/14-incremental-diff-and-windows-paths.md) |

## 보류 범위와 현재 완료 범위의 경계

명세에 정의된 크로스 플랫폼 요구사항과 현재 실제 실행으로 확인한 사실, 그리고 이번에 구현을 보류한 범위를 구분한다.

### 현재 로컬(macOS arm64)에서 확인한 사실

- **결정성·경로 정규화 단위 검증:** [scripts/verify-cross-platform.mjs](../../scripts/verify-cross-platform.mjs) (`npm run verify:determinism`)와 [tests/cross-platform.test.mjs](../../tests/cross-platform.test.mjs)에서 `recordId()`, `reviewBehaviors()`, `canonicalJson()`, Windows 구분자→POSIX 변환(`a\b\c.ts` → `a/b/c.ts`), `toExtendedWindowsPath`/`toFsPath`/`toHostPath`(`\\?\` 240자 임계치), `filterRecordedEnv` 민감 키 차단의 4종 골든 SHA-256 일치를 확인했다.
- **macOS Colima Docker PoC-1:** [tests/container-live.test.mjs](../../tests/container-live.test.mjs) (`UNFOLD_LENS_LIVE_DOCKER=1`)와 실 CLI `collect --level L4 --profile docker-arm64`로 `:ro /workspace` 보호, `:rw .unfold-lens` 쓰기, `--network none`, 부재 `exceptionMounts` 생략·`limits` 기록, 비로컬 호스트 도구체인 미유출을 확인했다.
- **문서·자기 적용 로컬 검증:** [scripts/check-docs.mjs](../../scripts/check-docs.mjs) (`npm run check:docs`)와 [tests/dogfood.test.mjs](../../tests/dogfood.test.mjs) (`UL-ACC-003`)가 macOS arm64에서 통과했다.

### 구현을 보류한 범위 (본 계획 대상)

1. **CI 워크플로 구현 및 자동 실행:** GitHub Actions(`.github/workflows/ci.yml`) 등 원격 CI 파이프라인 구성 및 실행은 보류한다.
2. **Linux 실기 검증:** `ubuntu-latest` 또는 Linux(`amd64`/`arm64`) 호스트에서의 직접 빌드·테스트·네이티브 Docker(`--user uid:gid`)·Podman·`mise`/`uv` 실실행은 보류한다.
3. **Windows 실기 검증:** `windows-latest` 또는 Windows(`amd64`/`arm64`) 호스트에서의 직접 빌드·테스트·`taskkill /T /F` 프로세스 트리 종료·`\\?\` 실제 긴 경로 파일시스템 입출력·CRLF/`mise`/`uv` 실실행은 보류한다.
4. **크로스 OS 실산출물 교차 반입:** macOS·Linux·Windows 3개 OS에서 각각 수집한 `export` 번들을 한 저장소로 `import`해 `diff --platforms`와 바이트 일치를 검증하는 종단 간 실증은 보류한다.

## 향후 착수 시 단계별 실행 계획

### 1단계 — Linux 실기 및 네이티브 Container 검증

- **대상 환경:** Linux `amd64` / `arm64` (예: Ubuntu LTS, Node.js `24+`, Docker Engine 또는 Podman)
- **실행 항목:**
  1. 클린 체크아웃에서 `npm ci`, `npm run build`, `npm run typecheck`, `npm run check:deps`, `npm run check:docs`, `npm run verify:determinism`, `npm test` 전체 통과 확인
  2. [scripts/verify-cross-platform.mjs](../../scripts/verify-cross-platform.mjs)의 4종 골든 SHA-256이 macOS arm64 기준값과 바이트 단위로 일치하는지 확인(`UL-ACC-002`)
  3. **PoC-1 네이티브 Linux 완료:** `UNFOLD_LENS_LIVE_DOCKER=1 node --test tests/container-live.test.mjs`를 실행해 호스트 `:ro /workspace` + `:rw .unfold-lens` 마운트, `--user <uid>:<gid>` 적용 시 호스트에 `root` 소유 파일이 남지 않음, 부재 `exceptionMounts` 생략·`limits` 기록, `--network none` 동작을 확인
  4. **Podman 검증:** 루트리스 Podman(`--userns=keep-id`)에서 동일 PoC-1 시나리오 통과 여부와 제약 기록
  5. **PoC-3 Linux 분기:** `mise exec`(4종 `MISE_*_DIR` 절대 경로 + `MISE_IGNORED_CONFIG_PATHS`) 및 `uv`(`PYTHONDONTWRITEBYTECODE=1`) 비수정 격리 확인

### 2단계 — Windows 실기 검증

- **대상 환경:** Windows `amd64` / `arm64` (Node.js `24+`, Git for Windows)
- **실행 항목:**
  1. `core.autocrlf` / CRLF 체크아웃 환경에서 `npm ci`, `npm run build`, `npm run typecheck`, `npm run check:deps`, `npm run check:docs`, `npm run verify:determinism`, `npm test` 통과 확인
  2. 4종 골든 SHA-256이 macOS·Linux와 바이트 단위로 일치하는지 확인(`UL-ACC-002`)
  3. **프로세스·경로 실증:**
     - `shell: false` 기반 `.exe`/`.cmd` 실행 해결과 타임아웃 시 `taskkill /PID <pid> /T /F` 프로세스 트리 종료 확인
     - 260자 초과 실제 Windows 파일시스템 경로에서 `\\?\` 확장 경로 읽기/쓰기 확인(`UL-SAFE-004`)
     - `git status --porcelain --ignored` 기준 대상 무오염(`!! .unfold-lens/`) 확인
  4. **PoC-3 Windows 분기:** Windows 환경 `mise exec` / `uv` `spawn` 동작 및 경로 정규화 확인

### 3단계 — 크로스 OS 산출물 왕복(`export` → `import`) 및 `diff --platforms` 실증

- **실행 항목:**
  1. 동일 대상 커밋에 대해 `darwin-arm64`, `linux-amd64`, `windows-amd64` 각각에서 `unfold-lens collect` → `unfold-lens export` 번들 생성
  2. 단일 호스트의 클린 클론에 3개 플랫폼 번들을 `unfold-lens import`로 반입(`ImportManifest`, `recordId()`, SHA-256 무결성 검증 통과)
  3. `unfold-lens diff --commit <commit> --platforms darwin-arm64,linux-amd64,windows-amd64` 실행 결과와 정적 리포트·`/api/v1/diff` 응답에서 동일 조건 분기(`divergentBehaviorIds`) 및 정적 레코드 `recordId()` 100% 일치 확인

### 4단계 — CI 워크플로 구현 (보류 해제 시)

CI 구현 보류를 해제할 때 아래 구성을 `.github/workflows/ci.yml`(또는 선택된 CI 플랫폼)로 도입한다.

| 잡(Job) | 러너 | 핵심 검증 명령 | 목적 |
| --- | --- | --- | --- |
| `verify` | `ubuntu-latest`, `macos-latest`, `windows-latest` (Node `24`) | `npm ci`, `npm run build`, `npm run typecheck`, `npm run check:deps`, `npm run check:docs`, `npm run verify:determinism`, `npm test` | 3-OS 빌드·타입·의존성·문서·결정성·전체 테스트 회귀 차단 |
| `container-poc` | `ubuntu-latest` (Docker) | `npm ci`, `npm run build`, `UNFOLD_LENS_LIVE_DOCKER=1 node --test tests/container-live.test.mjs` | 네이티브 Linux Docker `:ro`/`:rw`·`--user uid:gid`·`--network none` 실증 |
| `cross-os-diff` *(선택)* | `ubuntu-latest` (3-OS `export` 아티팩트 수집 후) | `unfold-lens import` + `unfold-lens diff --platforms` | 다중 OS 실제 반입·플랫폼 비교 종단 간 검증 |

## 재개 조건 및 완료 기준

- **재개 조건:** 사용자가 Linux·Windows 실기 검증 또는 원격 CI 도입을 명시적으로 요청할 때 본 계획의 1단계부터 순차 착수한다.
- **완료 기준:**
  - macOS·Linux·Windows 3개 OS에서 [scripts/verify-cross-platform.mjs](../../scripts/verify-cross-platform.mjs) 골든 SHA-256 4종과 `npm test`가 전부 통과한다.
  - 네이티브 Linux Docker에서 [tests/container-live.test.mjs](../../tests/container-live.test.mjs)가 통과하고 `root` 소유 잔여 파일이 0건이다.
  - [M3](M3-runners-toolchains-and-adapters.md)의 PoC-1·PoC-3 체크박스와 [M5](M5-incremental-diff-and-dogfooding.md)의 크로스 OS 완료 기준에 실제 실행 로그·커밋 해시를 기록한다.
