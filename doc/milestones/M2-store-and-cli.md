# M2. 저장소·무결성 계층과 기본 CLI

| 항목 | 내용 |
| --- | --- |
| 상태 | 미착수 |
| 선행 마일스톤 | [M1](M1-monorepo-and-core.md) |
| 대상 패키지 / 자산 | `@unfold-lens/store`, `@unfold-lens/app`, `unfold-lens` (`packages/cli`) |
| 포함 명세 ID | `UL-ARCH-004`, `UL-ARCH-010`, `UL-ARCH-012`, `UL-ARCH-013`, `UL-ARCH-015`, `UL-FEAT-002`, `UL-FEAT-005`, `UL-FEAT-008`, `UL-FEAT-009`, `UL-FEAT-010`, `UL-CLI-001`, `UL-CLI-002`, `UL-CLI-003`, `UL-CLI-004`, `UL-CLI-005`, `UL-CLI-006`, `UL-CLI-007`, `UL-CLI-008`, `UL-CLI-009`, `UL-DATA-001`, `UL-DATA-003`, `UL-DATA-004`, `UL-DATA-005`, `UL-DATA-010`, `UL-DATA-011`, `UL-DATA-015`, `UL-DATA-017`, `UL-DATA-019`, `UL-SAFE-001`, `UL-SAFE-002`, `UL-SAFE-004`, `UL-ACC-004` |
| 참고 문서 | [02 기능·CLI](../spec/02-features-and-cli.md), [03 데이터·스키마](../spec/03-data-and-schema.md), [06 안전·검증](../spec/06-incremental-and-safety.md), [10 결정](../decisions/10-cli-and-behavior-identity.md), [11 결정](../decisions/11-schemas-and-review-storage.md), [14 결정](../decisions/14-incremental-diff-and-windows-paths.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

대상 저장소 비수정과 `.unfold-lens/` 격리를 강제하는 `@unfold-lens/store`를 구축하고, 수집기 없이도 초기화·환경 진단·수동/에이전트 연결 등록·완결성 검토·설명 검증·번들 반출을 수행할 수 있는 기본 CLI(`unfold-lens`)를 완성한다.

## 작업 분해

- [ ] **`@unfold-lens/store` 구현**
  - `paths.ts`: 호스트 OS 경로 ↔ POSIX(`/`) 정규화, `..` 탈출 차단, OS별 전역 캐시 경로, Windows `\\?\` 긴 경로 처리 및 `config/env.json#cacheRoot` 해석
  - `git.ts`: git 저장소·`HEAD` 전체 커밋 해시 확인, `git show <commit>:<path>` 원문 조회 및 줄 범위 검증, 바이너리 감지(`{ encoding: 'binary', byteLength, sha256 }`)
  - `integrity.ts`: 대상 저장소 단위 파일 락(`acquireWriteLock`), 사전·사후 `git status --porcelain --ignored` 대조, 예외 목록 신규 생성분만 정리, 예외 밖 변경 시 `IntegrityError`(미복원 중단)
  - `lens-store.ts`: `.unfold-lens/` 초기화(`.gitignore`=`*`, `<플랫폼>` 디렉터리), 불변 `records/<커밋>/<id>.json` 저장·로드(`recordId()` 재검증 실패 시 `CorruptionError`), `reviews/<커밋>/{behaviors,suggested-behaviors,links,searches}.json` 저장·로드, `config/env.json`·`scenarios/<시나리오>/scenario.json`·`ImportManifest` 파서, `readArtifactSlice()` 구간 지연 조회
  - 시크릿 필터: `at.env` 허용 목록 + 민감 키 패턴(`*TOKEN*`, `*SECRET*`, `*PASSWORD*` 등) 강제 차단 및 `export`/리포트용 비밀 패턴 탐지 경고
- [ ] **`@unfold-lens/app` 및 `packages/cli` 기본 명령 구현**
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

- *(아직 착수하지 않음)*
