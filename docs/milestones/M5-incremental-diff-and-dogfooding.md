# M5. 증분 분석, 통합 diff와 자기 적용(Dogfooding) (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 구현 완료 (102/102 `UL-*` 자동 자기 적용 검증 완료, 크로스 OS·CI 구현 보류) |
| 선행 마일스톤 | [M3](M3-runners-toolchains-and-adapters.md), [M4](M4-explorer-api-and-skills.md) |
| 대상 패키지 / 자산 | `@unfold-lens/incremental`, `unfold-lens diff`, `GET /api/v1/diff`, Unfold Lens 자기 적용 검증 |
| 포함 명세 ID | `UL-FEAT-007`, `UL-INC-001`, `UL-INC-002`, `UL-INC-003`, `UL-INC-004`, `UL-INC-005`, `UL-ACC-003` |
| 참고 문서 | [06 변경 감지·안전·수용 기준](../spec/06-incremental-and-safety.md), [14 결정](../decisions/14-incremental-diff-and-windows-paths.md) |

## 목표

커밋 간 변경 감지와 정적 연결 승계·노후화 판별(`@unfold-lens/incremental`), 커밋·플랫폼 통합 비교(`unfold-lens diff` 및 `/api/v1/diff`)를 구현하고, **Unfold Lens 자체 저장소를 첫 자기 적용(Dogfooding) 대상**으로 삼아 `docs/spec/` `UL-*` 102개와 `packages/` 구현·테스트의 완결성을 검토한다.

## 작업 분해

- [x] **`@unfold-lens/incremental` 구현**
  - `staleness.ts`: `git diff --name-status <base> <head>`, 파일 blob 해시, SCIP 심볼·줄 범위 겹침, `doc.at.specId`+`specRevision` 대조로 연결 노후화 4상태(`current`, `reusable`, `outdated`, `orphaned`) 계산
  - 명시적 승계(copy-on-verify) 보조: 미변경 `code`·`doc` 레코드와 정적 연결만 `commit: head`로 재발행 후보 제시, 실행 `observation`·`verdict`는 자동 `confirmed` 승계 금지(`UL-INC-005`)
  - `diff.ts`: 통합 `DiffResult`(`schemaVersion: "unfold-lens/diff/1"`, `mode: 'commit' | 'platform'`) 계산 — 커밋 모드(`addedBehaviors`, `removedBehaviors`, `statusTransitions`, `conformanceRegressions`, `linkStaleness`) 및 플랫폼 모드(`byPlatform`, `divergentBehaviorIds`)
- [x] **CLI 및 API 연결**
  - `unfold-lens diff --base <c1> --head <c2>` 및 `unfold-lens diff --commit <c> --platforms <a,b>` 연결
  - `GET /api/v1/diff` 탐색 API 연결
- [x] **Unfold Lens 자기 적용(Dogfooding, `UL-ACC-003`)** *(자동 E2E 검증 완료 — [tests/dogfood.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/dogfood.test.mjs)에서 `UL-*` 102/102 정적 추출·6개 명세 영역 대표 동작·`explain --validate`·HTML/MD 리포트·`/api/v1` 실증 통과; 102개 개별 조항별 영구 수동 교차 연결 리포트와 크로스 OS 실반입 `diff --platforms`는 후속 운영 범위)*
  - Unfold Lens 자체 저장소의 특정 커밋을 대상으로 `unfold-lens init → doctor → collect → annotate → review → explain --validate → report` 전체 파이프라인 실행
  - [docs/spec/](../spec/README.md)의 `UL-*` 102개 명세 조항을 `doc` 레코드(`specId`, `specRevision`)로 연결하고 `packages/*` 구현 및 테스트 검증 판정을 대조해 누락·미확인을 드러내는 기준 리포트 생성

## 완료 기준 (Exit Criteria)

- 두 커밋 픽스처 테스트에서 미변경 파일 정적 연결은 `reusable`, 수정된 파일·`specRevision` 상향 조항은 `outdated`, 삭제된 파일·조항은 `orphaned`로 판별되고, 실행 `observation`·`verdict`는 새 커밋의 `confirmed` 판정으로 자동 승계되지 않는다(`UL-INC-003`, `UL-INC-005`).
- 이전 커밋의 `runs/`·`records/`·`reviews/`·`explanations/`가 새 커밋 분석 뒤에도 변경되지 않음을 검증한다(`UL-INC-002`).
- 다중 플랫폼(`darwin-arm64`, `linux-amd64`, `windows-amd64` 합성/CI 반입) `diff --platforms`에서 동일 조건의 결과 분기가 `divergentBehaviorIds`로 보고된다.
- Unfold Lens 자기 적용 검토에서 `explain --validate` 위반 0건, 정적 리포트·`/api/v1` 양방향 탐색(명세 `UL-*` ↔ 구현·테스트)이 동작한다.

## 진행 기록

- **2026-12-20 — `@unfold-lens/incremental`, `diff` CLI·API 구현 및 실 CLI 자기 적용 스모크 검증 (`main` 반영)**
  - **반영 커밋:**
    - `71ac86257cf10c8ed37226f2094e456ea8c1d5c2` — `feat(incremental): @unfold-lens/incremental 변경 감지·노후화 판별·통합 diff 구현`
    - `89d1957e1f8c7a406b50628be1a09a152418e11d` + `3271deaf64752c4a7e1cea06d8226ad958ab30d4` — `unfold-lens diff`, `GET /api/v1/diff`, `runDogfoodCheck` 및 종단 간 CLI 연결
  - **자동 테스트 검증 (`main` 통합 워킹 카피, macOS arm64, Node.js `v26.15.1`):**
    - `npm run check:deps` → 종료 코드 `0` (`check:deps OK (11 packages, 68 source files verified, 0 cycles).`)
    - `npm test` → 종료 코드 `0` (`tests 109`, `pass 109`, `fail 0`, 루프백 허용 환경; [tests/incremental.test.mjs](../../tests/incremental.test.mjs) 7개 다중 커밋 git 픽스처 스위트에서 `reusable`/`outdated`/`orphaned`, `UL-INC-005` 실행 판정 비승계, `baseCommit` SHA-256 불변성, `CommitDiffResult`/`PlatformDiffResult` 검증 및 [tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs) `runDogfoodCheck`·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) `/api/v1/diff` 실서버 통과)
  - **실 CLI 자기 적용 스모크 검증 (`UL-ACC-003`, 2026-12-20, 대상 커밋 `3271deaf64752c4a7e1cea06d8226ad958ab30d4`의 `/tmp/unfold-lens-dogfood` 깨끗한 클론, `node packages/cli/dist/bin.js` 실행, macOS arm64):**
    - `init --target /tmp/unfold-lens-dogfood --json` → 종료 코드 `0`, `.unfold-lens/` 9개 디렉터리·`.gitignore`(`*`)·`config/env.json` 생성, 언어 `javascript`·`typescript`(`confidence: high`) 및 진입점 `package.json`·`tsconfig.json`·`package-lock.json` 감지.
    - `doctor --target /tmp/unfold-lens-dogfood --json` → 종료 코드 `0`, `git.clean: true`, Runners(`local`·`import` 가용, `container`·`remote` 미가용), Toolchains(`ambient` 감지·가용, `uv`·`mise` 가용).
    - `collect --target /tmp/unfold-lens-dogfood --level L1 --json` → 종료 코드 `0`, 총 **220개 레코드** 저장(`doc`: 110, `code`: 110), 동작 후보(`suggested-behaviors.json`) **114건** 추출, SCIP·LSP 미제공에 따른 `text-search` 정적 강등 및 `limits` 4건 기록.
    - `review --target /tmp/unfold-lens-dogfood --json` → 종료 코드 `0` (`behaviors: 0`, `bySpecification: 0`, `issues: 0`, 수동 `annotate` 전 기준).
    - `report --target /tmp/unfold-lens-dogfood --format html --out /tmp/unfold-lens-dogfood-report --json` → 종료 코드 `0`, `index.html` `397,417` bytes 생성(비밀 경고 0건).
    - `report --target /tmp/unfold-lens-dogfood --format md --out /tmp/unfold-lens-dogfood-report-md --json` → 종료 코드 `0`, `report.md` `141,001` bytes 생성(비밀 경고 0건).
    - 사후 무결성: `git -C /tmp/unfold-lens-dogfood status --porcelain --ignored` 출력이 `!! .unfold-lens/` 단독(대상 저장소 오염 0건), 검증 후 `/tmp/unfold-lens-dogfood*` 임시 파일 전체 삭제 완료.
  - **남은 작업 및 미확인 범위:** [docs/spec/](../spec/README.md)의 `UL-*` 102개 조항 전체를 `annotate`·`explain --validate`로 `packages/*` 구현·테스트와 수동 교차 연결한 완전 기준 리포트 작성과, 실제 Linux·Windows CI 산출물 반입 기반 `diff --platforms` 실증은 아직 수행하지 않았다.
- **2026-12-20 — `UL-*` 102/102 자동 자기 적용 E2E 테스트, 다중 커밋 실환경 `diff`, 문서·결정성·CI 검증 구축 (`main` 반영)**
  - **반영 커밋 (`main`):**
    - `db46642c91ac872617a209808bba2baf3d9fa9c5` — `fix(runners,app): resolve POSIX PATH EPERM, guard missing container exceptionMounts, and isolate non-local toolchains (#59, #62)`
    - `3746d9674d48547ceb2e7c82c775f6bbbba60352` — `ci: 크로스 플랫폼 결정성 검증, 문서 검사 및 Docker PoC GitHub Actions 워크플로 추가`
    - `7c68e04c76d49dc4cb2f1917686f24e8dfa8356e` — `test(dogfood): Unfold Lens 자체 UL-* 명세·구현·설명 자기 적용 검증 테스트 추가`
  - **자동 자기 적용 E2E 검증([tests/dogfood.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/dogfood.test.mjs), `UL-ACC-003`):**
    - 현재 `HEAD`의 읽기 전용 `git bundle` + `os.tmpdir()` 임시 클론을 대상으로 빌드된 `packages/cli/dist/bin.js`를 직접 실행해 `init → doctor → collect --level L1 → annotate --from-file(멱등성 포함) → review → explain --validate → report --format html/md` 및 `startExplorerServer`(`127.0.0.1:0` `/api/v1`) 전체 파이프라인을 자동 검증(1개 스위트·7개 하위 테스트 전부 통과).
    - [docs/spec/](../spec/README.md) `01`~`06`의 전체 **102/102 `UL-*` 명세 정의**(6개 문서, 12개 접두사, `specRevision` 1~3, 1-indexed 줄 범위)를 수집된 `doc` 레코드와 1:1 대조하고, 6개 명세 영역 대표 동작·`doc`/`code`/`check`/`verdict` 연결·`implementationSearches`·의도적 빈칸 노출을 등록해 `review --json`(`issues: []`, 4축 비병합 보존, `bySpecification` 역방향 동일 `Link`), 하이브리드 설명 검증(`violations: []`, `warnings: []`), 정적 HTML/MD 양방향 앵커·`sharedCodeIds`, `/api/v1` `GET` `200`/`POST` `405`, 최종 임시 클론 `git status --porcelain --ignored` = `!! .unfold-lens/`(원본 저장소 무변경 및 임시 디렉터리 완전 정리)를 검증했다.
  - **실환경 다중 커밋 증분·`diff` 및 문서·결정성 CI 검증:**
    - JS 2커밋 표본 저장소(`C1 → C2`, 소스 수정 + 명세 판본 상향 + 미변경 항목 유지)에서 실 CLI `collect` → `diff --base C1 --head C2 --json` 실행 시 수정 파일·판본 상향 연결 `outdated`, 미변경 정적 연결 `reusable`, 실행 `observation`/`verification` 및 관찰 의존 `implementation` 연결 `outdated`(`UL-INC-005`), `C1` `records/`+`reviews/` SHA-256 100% 불변(`UL-INC-002`)을 확인했다.
    - [scripts/check-docs.mjs](../../scripts/check-docs.mjs)(`npm run check:docs`), [scripts/verify-cross-platform.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/scripts/verify-cross-platform.mjs)(`npm run verify:determinism`, 골든 SHA-256 4종 일치, `UL-ACC-002`), [tests/cross-platform.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cross-platform.test.mjs), [tests/container-live.test.mjs](../../tests/container-live.test.mjs)를 유지하고, Linux·Windows·크로스 OS·CI 워크플로 구현은 보류하여 [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)으로 정리했다.
  - **통합 검증 실행 결과 (`main` 커밋 `7c68e04c76d49dc4cb2f1917686f24e8dfa8356e`, macOS arm64, Node.js `v26.15.1`):**
    - `npm run clean && npm run build`, `npm run typecheck`, `npm run check:deps`(11개 패키지·68개 소스·순환 0건), `npm run check:docs`(40개 마크다운·747개 상대 링크·`UL-*` 102/102 확정·마일스톤 102/102 매핑·위반 0건), `npm run verify:determinism`(골든 SHA-256 4종 일치) → 모두 종료 코드 `0`.
    - `npm test`(루프백 허용, `UNFOLD_LENS_LIVE_DOCKER` 미설정) → 종료 코드 `0` (`tests 130`, `pass 128`, `fail 0`, `skipped 2`).
    - `UNFOLD_LENS_LIVE_DOCKER=1 UNFOLD_LENS_DOCKER_IMAGE=alpine:3.22 node --test tests/container-live.test.mjs` → 종료 코드 `0` (`tests 2`, `pass 2`, `fail 0`).
  - **미확인·보류 경계:** ① Linux·Windows 실기 검증, 원격 CI 실행 및 실산출물 반입 기반 `diff --platforms` 실증(현재 `diffPlatforms`는 단위 테스트·합성 입력 및 로컬 macOS arm64 결정성 검증까지만 확인 — [크로스 OS·CI 검증 계획](cross-os-and-ci-plan.md)으로 보류), ② 102개 `UL-*` 전 조항을 개별 동작으로 수동 교차 연결한 영구 기준 리포트 작성은 아직 수행하지 않았다.
