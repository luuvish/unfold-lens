# M2. 저장소·무결성 계층과 기본 CLI (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 완료 |
| 선행 마일스톤 | [M1](M1-monorepo-and-core.md) |
| 대상 패키지 / 자산 | `@unfold-lens/store`, `@unfold-lens/app`, `unfold-lens` (`packages/cli`) |
| 포함 명세 ID | `UL-ARCH-004`, `UL-ARCH-010`, `UL-ARCH-012`, `UL-ARCH-013`, `UL-ARCH-015`, `UL-FEAT-002`, `UL-FEAT-005`, `UL-FEAT-008`, `UL-FEAT-009`, `UL-FEAT-010`, `UL-CLI-001`, `UL-CLI-002`, `UL-CLI-003`, `UL-CLI-004`, `UL-CLI-005`, `UL-CLI-006`, `UL-CLI-007`, `UL-CLI-008`, `UL-CLI-009`, `UL-DATA-001`, `UL-DATA-003`, `UL-DATA-004`, `UL-DATA-005`, `UL-DATA-010`, `UL-DATA-011`, `UL-DATA-015`, `UL-DATA-017`, `UL-DATA-019`, `UL-SAFE-001`, `UL-SAFE-002`, `UL-SAFE-004`, `UL-ACC-004` |
| 참고 문서 | [02 기능·CLI](../spec/02-features-and-cli.md), [03 데이터·스키마](../spec/03-data-and-schema.md), [06 안전·검증](../spec/06-incremental-and-safety.md), [10 결정](../decisions/10-cli-and-behavior-identity.md), [11 결정](../decisions/11-schemas-and-review-storage.md), [14 결정](../decisions/14-incremental-diff-and-windows-paths.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

대상 저장소 비수정과 `.unfold-lens/` 격리를 강제하는 `@unfold-lens/store`를 구축하고, 수집기 없이도 초기화·환경 진단·수동/에이전트 연결 등록·완결성 검토·설명 검증·번들 반출을 수행할 수 있는 기본 CLI(`unfold-lens`)를 완성한다.

## 작업 분해

- [x] **`@unfold-lens/store` 구현**
  - `paths.ts`: 호스트 OS 경로 ↔ POSIX(`/`) 정규화, `..` 탈출 차단, OS별 전역 캐시 경로, Windows `\\?\` 긴 경로 처리 및 `config/env.json#cacheRoot` 해석
  - `git.ts`: git 저장소·`HEAD` 전체 커밋 해시 확인, `git show <commit>:<path>` 원문 조회 및 줄 범위 검증, 바이너리 감지(`{ encoding: 'binary', byteLength, sha256 }`)
  - `integrity.ts`: 대상 저장소 단위 파일 락(`acquireWriteLock`), 사전·사후 `git status --porcelain --ignored` 대조, 예외 목록 신규 생성분만 정리, 예외 밖 변경 시 `IntegrityError`(미복원 중단)
  - `lens-store.ts`: `.unfold-lens/` 초기화(`.gitignore`=`*`, `<플랫폼>` 디렉터리), 불변 `records/<커밋>/<id>.json` 저장·로드(`recordId()` 재검증 실패 시 `CorruptionError`), `reviews/<커밋>/{behaviors,suggested-behaviors,links,searches}.json` 저장·로드, `config/env.json`·`scenarios/<시나리오>/scenario.json`·`ImportManifest` 파서, `readArtifactSlice()` 구간 지연 조회
  - 시크릿 필터: `at.env` 허용 목록 + 민감 키 패턴(`*TOKEN*`, `*SECRET*`, `*PASSWORD*` 등) 강제 차단 및 `export`/리포트용 비밀 패턴 탐지 경고
- [x] **`@unfold-lens/app` 및 `packages/cli` 기본 명령 구현**
  - 공통 인자 파서(`--target`, `--commit`, `--profile`, `--json`, `--quiet`, `--non-interactive`), `--json` 시 `stdout`(단일 JSON)·`stderr`(로그·경고) 스트림 분리, 6단계 종료 코드 매핑(`0`~`5`)
  - `init`, `doctor`(git·선언 파일·Windows `LongPathsEnabled`·전역 캐시 점검), `export`(커밋별 `ImportManifest` 번들 생성 + 비밀 경고), `annotate`(`behavior`/`link`/`search`/`verdict`, `--upsert`/`--replace`/`--remove`, 멱등 `--from-file`), `review`(기본 `0`, `--strict` 게이트 `4`), `explain --validate` / `--scaffold`
  - 나머지 명령(`collect`, `import`, `diff`, `report`, `serve`)의 CLI 진입 인터페이스 등록(M3~M5에서 오케스트레이터 연결)

## 완료 기준 (Exit Criteria)

- 임시 git 저장소에서 `init → doctor → annotate → review → explain --validate → export` 전체 흐름이 사람용 출력과 `--json` 모드 모두에서 정상 동작한다.
- **무결성 회귀 테스트(`UL-ACC-004` 중 저장소·시크릿 항목):**
  - 미커밋/미추적 파일 존재 시 수집 전 검사가 종료 코드 `2`로 거부한다.
  - 실행 중 대상 추적 파일을 변조하면 종료 코드 `2`로 즉시 중단하고 변조 파일을 되돌리지 않는다.
  - 예외 목록에 이미 있던 디렉터리는 유지하고, 실행 전 없던 예외 항목만 정리한다.
  - 시크릿 환경 변수(`GITHUB_TOKEN`, `API_SECRET` 등)는 `allowedEnvKeys`에 넣어도 `at.env`에 기록되지 않는다.
- 이미 수집된 과거 커밋에 대해 작업 트리에 미커밋 변경이 있어도 `review`, `explain --validate`, `export`가 정상 동작한다(`UL-CLI-007`).
- 변조된 레코드 파일 로드 시 `CorruptionError`(종료 코드 `3`)로 거부한다(`UL-DATA-015`).

## 위험 요소 및 확인 사항

- Windows `git status --porcelain`의 한글/비ASCII 파일명 인용(`core.quotepath`)과 CRLF 변환 설정이 무결성 검사·줄 수 검증에 영향을 주지 않도록 `-c core.quotepath=false`와 `git show` blob 기준을 강제한다.

## 진행 기록

- **2026-12-20 — `@unfold-lens/store` 구현 완료 (`main` 반영)**
  - **반영 커밋:**
    - `78f7225d71376b20144e9c40d900ae391352d609` — `feat(store): @unfold-lens/store 저장소·무결성·시크릿·번들 계층 구현`
    - `0a820ae68638129eaf48293e0b6fcd91eef26b15` — `fix(store): 번들 scenario 필터 verdict 포함·importBundle 선검사·run.at.directory 경계 검증`
  - **구현 요약:**
    - [packages/store/src/paths.ts](../../packages/store/src/paths.ts), [git.ts](../../packages/store/src/git.ts), [secrets.ts](../../packages/store/src/secrets.ts), [integrity.ts](../../packages/store/src/integrity.ts), [lens-store.ts](../../packages/store/src/lens-store.ts), [index.ts](../../packages/store/src/index.ts), [packages/store/package.json](../../packages/store/package.json) 및 단위·통합 테스트 [tests/store.test.mjs](../../tests/store.test.mjs) 작성.
    - `@unfold-lens/core`와 Node 표준 모듈(`node:fs/promises`, `node:path`, `node:child_process`, `node:crypto`)만 사용하며, POSIX 경로 정규화·Windows `\\?\` 확장 경로, `-c core.quotepath=false` 인자 배열 `git` 호출 및 바이너리 안전 조회(`{ encoding: 'binary', byteLength, sha256 }`), `.unfold-lens/.lock` 락·사전/사후 무결성 검사(신규 예외만 정리·기존 예외 보존·추적 파일 변조 시 미복원 `IntegrityError`), 민감 환경 변수 차단·비밀 패턴 경고, 불변 레코드(`recordId()` 재검증 `CorruptionError`)·`reviews/`·`annotate` 헬퍼·`explanations/`·`config/env.json`·`scenarios/`·`readArtifactSlice()`, `exportBundle`→`verifyImportBundle`→충돌 선검사 기반 `importBundle` 구현.
  - **검증 실행 결과 (`main` 통합 워킹 카피, macOS arm64, Node.js `v26.15.1`, TypeScript `7.1.2`):**
    - `npm run build` (`tsc -b`) → 종료 코드 `0`
    - `npm run typecheck` (`tsc -b --force`) → 종료 코드 `0`
    - `npm run check:deps` → 종료 코드 `0` (`check:deps OK (11 packages, 21 source files verified, 0 cycles).`)
    - `npm test` → 종료 코드 `0` (`tests 42`, `pass 42`, `fail 0`; [tests/store.test.mjs](../../tests/store.test.mjs) 10건 전부 통과)
  - **남은 작업 및 미확인 범위:** `@unfold-lens/app` 및 `unfold-lens`(`packages/cli`) 기본 명령과 종단 간 CLI 흐름(`init → doctor → annotate → review → explain --validate → export`)은 아직 미구현이다. Windows 실제 호스트의 `LongPathsEnabled`·`\\?\` 긴 경로·CRLF 동작과 Linux 호스트 실행은 아직 확인하지 않았다(현재 macOS arm64에서만 실증).
- **2026-12-20 — `@unfold-lens/app` 및 `unfold-lens` CLI 구현 완료 (M2 완료, `main` 반영)**
  - **반영 커밋:**
    - `89d1957e1f8c7a406b50628be1a09a152418e11d` — `feat(cli): @unfold-lens/app 오케스트레이터 및 unfold-lens 11개 CLI 명령 구현`
    - `3271deaf64752c4a7e1cea06d8226ad958ab30d4` — `fix(app,cli): EnvProfile 전파·다언어 implementationSearches 병합·L1 비정적 어댑터 차단 (#49)`
  - **구현 요약:**
    - [packages/app/src/orchestrator.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/orchestrator.ts), [workflows.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/workflows.ts), [index.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/app/src/index.ts), [packages/cli/src/parse.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/parse.ts), [main.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/main.ts), [format.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/format.ts), [bin.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/bin.ts), [index.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/cli/src/index.ts), [packages/cli/package.json](../../packages/cli/package.json)(`bin`: `./dist/bin.js`), [packages/store/src/lens-store.ts](../../packages/store/src/lens-store.ts)(`readExternalJsonFile`), [packages/explorer/src/report-io.ts](../../packages/explorer/src/report-io.ts)(`writeStaticReport`) 및 테스트 [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs), [tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 작성.
    - 11개 최상위 CLI 명령(`init`, `doctor`, `collect`, `export`, `import`, `annotate`, `review`, `explain`, `diff`, `report`, `serve`), 공통 옵션과 `--json` `stdout`/`stderr` 분리(`UL-CLI-006`), 6단계 종료 코드(`0`~`5`), 더티 트리 읽기 전용 명령(`UL-CLI-007`), `annotate` `--upsert`/`--replace`/`--remove`/멱등 `--from-file`(`UL-CLI-009`) 구현 완료.
  - **검증 실행 결과 (`main` 통합 워킹 카피, macOS arm64, Node.js `v26.15.1`, TypeScript `7.1.2`):**
    - `npm run clean && npm run build` (`tsc -b --clean && tsc -b`) → 종료 코드 `0`
    - `npm run typecheck` (`tsc -b --force`) → 종료 코드 `0`
    - `npm run check:deps` → 종료 코드 `0` (`check:deps OK (11 packages, 68 source files verified, 0 cycles).`)
    - `npm test` → 종료 코드 `0` (`tests 109`, `pass 109`, `fail 0`, 루프백 허용 환경; [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs) 및 실제 `packages/cli/dist/bin.js` 스폰 종단 간 테스트 [tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 포함)
  - **미확인 범위:** Windows 실제 호스트의 `LongPathsEnabled`·`\\?\` 긴 경로·CRLF 동작과 Linux 호스트 실행은 아직 확인하지 않았다(현재 macOS arm64에서만 실증).
