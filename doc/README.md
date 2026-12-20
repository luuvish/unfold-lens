# Unfold Lens 문서 목차

Unfold Lens의 문서는 목적에 따라 세 디렉터리로 나눈다.

| 디렉터리 | 역할 |
| --- | --- |
| [spec/](spec/README.md) | **프로그램 공식 명세.** Unfold Lens 전체의 구조, 기능, 스키마, 실행 백엔드, 설명·탐색기, 안전성의 현행 기준선. 항목마다 `UL-*` 식별자를 둔다. |
| [milestones/](milestones/README.md) | **구현 마일스톤과 진척 관리.** 공식 명세를 구현하기 위한 단계별 계획(M1~M6), 사전 PoC 게이트, 완료 기준과 진행 기록. |
| [decisions/](decisions/) | **설계 결정과 조사 기록.** 왜 이런 구조를 택했는지 시간순으로 남긴 의사결정 및 도구 조사 이력(구 `doc/design/`). |
| [origins/](origins/) | **프로젝트 시작 원문.** 프로젝트 이름을 정하기 전에 작성한 초기 동기와 선행 사례 분석. |

## 프로그램 공식 명세 (`spec/`)

0. [명세 총람, 규약, 용어집과 미결 결정 목록](spec/README.md)에서 `UL-*` 식별자 규칙, 공통 용어, 6개 명세의 관계, 아직 남아 있는 결정 항목(`OD-*`)을 확인합니다.
1. [전체 시스템 아키텍처](spec/01-system-architecture.md) (`UL-ARCH-*`): 컴포넌트 경계, 의존 방향, 데이터 흐름, 크로스 플랫폼 배포 구조.
2. [기능, 사용자 워크플로와 CLI 명세](spec/02-features-and-cli.md) (`UL-FEAT-*`, `UL-CLI-*`): 사용자 기능, End-to-End 워크플로, CLI 명령 체계와 종료 코드.
3. [데이터 모델, 저장소 배치와 JSON 스키마 명세](spec/03-data-and-schema.md) (`UL-DATA-*`): `.unfold-lens/` 배치, 레코드 8종, 검토 입출력, 설정·시나리오·설명 스키마.
4. [수집기, 실행 백엔드와 도구체인 명세](spec/04-collectors-and-runners.md) (`UL-RUN-*`, `UL-TOOL-*`, `UL-COL-*`): `Runner` 계약, `ToolchainProvider`와 도구 격리, 언어 어댑터 공통 인터페이스와 1차 우선 언어 파이프라인.
5. [설명 생성, 에이전트 스킬과 탐색기 명세](spec/05-explanation-and-explorer.md) (`UL-EXP-*`, `UL-UI-*`): `skills/` 역할 경계, 문장-근거 검증 규칙, 비교표·다이어그램, 정적 리포트와 탐색 화면의 공유 뷰 모델.
6. [변경 감지, 증분 분석, 안전성과 수용 검증 기준](spec/06-incremental-and-safety.md) (`UL-INC-*`, `UL-SAFE-*`, `UL-ACC-*`): 커밋 간 변경 감지·재사용, 버전 비교, 무결성·시크릿 보호, 자기 검증용 수용 기준.

## 구현 마일스톤 (`milestones/`)

0. [마일스톤 총람과 의존 흐름](milestones/README.md)에서 M1~M6 단계별 순서, 사전 PoC 게이트, 진척 관리 규칙을 확인합니다.
1. [M1. 모노레포 전환, 코어 완성 및 플러그인 SDK](milestones/M1-monorepo-and-core.md)
2. [M2. 저장소·무결성 계층과 기본 CLI](milestones/M2-store-and-cli.md)
3. [M3. 실행 백엔드, 도구체인, 플러그인 로더와 1차 수집기](milestones/M3-runners-toolchains-and-adapters.md)
4. [M4. 설명 생성기, 탐색 HTTP API, 정적 리포트와 스킬](milestones/M4-explorer-api-and-skills.md)
5. [M5. 증분 분석, 통합 diff와 자기 적용(Dogfooding)](milestones/M5-incremental-diff-and-dogfooding.md)
6. [M6. 2차 확장: 원격 실행, A2UI, 추가 언어와 단일 바이너리](milestones/M6-stage2-extensions.md)
7. [Linux · Windows · 크로스 OS · CI 검증 계획 (보류)](milestones/cross-os-and-ci-plan.md)

## 설계 결정과 조사 기록 (`decisions/`)

0. [분석·근거·검증의 경계](decisions/00-analysis-evidence-and-verification.md)에서 초기 설계 메모가 정리한 개념(대상, 시나리오, 실행·관찰, 근거, 설명, 검증 판정)과 관찰과 검증의 구분을 확인합니다.
1. [REA의 결과 저장 형식을 참고하기로 한 결정](decisions/01-rea-result-format.md)에서 REA를 결과 저장 형식의 참고 자료로 쓰기로 한 이유와 참고할 부분을 확인합니다.
2. [근거를 얻는 기존 형식 조사](decisions/02-evidence-source-formats.md)에서 명세 표식, SCIP, 테스트별 커버리지가 무엇을 주고 무엇이 빠지는지, 새 분석기를 만든다는 결정과 그 구성을 확인합니다.
3. [분석 대상과 기록에 대한 결정](decisions/03-target-constraints.md)에서 대상 저장소를 수정하지 않는다는 결정, 지원 언어와 순서, 기록 위치(`.unfold-lens/`)와 배치, 대상의 전제 조건(git, 커밋), 예외 목록, 사건 기록 형식, Lean의 검증 근거를 확인합니다.
4. [실행 추적 도구 조사](decisions/04-execution-trace-tools.md)에서 실행의 값과 순서를 얻는 언어별 수단과 언어를 가로지르는 수단, DAP를 공통 창구로 쓰는 결정을 확인합니다.
5. [레코드와 설명의 형식](decisions/05-record-format.md)에서 근거 레코드의 필드와 종류, 검증 판정의 필드, 설명 파일의 구조, 근거 구분을 확인합니다.
6. [저장소 완결성 검토와 동작 연결 코어](decisions/06-behavior-review-core.md)에서 명세와 실제 동작 양쪽에서 탐색하는 방법, 근거가 있는 연결, 첫 코어의 완료 기준을 확인합니다.
7. [코어의 입출력과 연결 규칙](decisions/07-core-input-output-and-link-rules.md)에서 코어 입력, 연결 종류, 검토 결과를 계산하는 규칙, 구현된 범위를 확인합니다.
8. [실행 환경, 크로스 플랫폼과 도구체인 관리](decisions/08-execution-environments-and-runners.md)에서 호스트와 대상의 OS/플랫폼 차이를 다루는 분석 수준, 실행 백엔드(`Runner`), `.unfold-lens/`의 `<플랫폼>` 배치, 레코드의 `environment`·`verdict.platform`, `node`/`venv`/`uv`/`mise` 등 도구체인 격리 결정을 확인합니다.
9. [멀티 패키지 모노레포, npm 워크스페이스와 배포 형태 결정](decisions/09-monorepo-and-packaging.md)에서 `packages/*` 모노레포 구조, `npm` + `package-lock.json` 정책, 1차 Node.js 24+ 순수 ESM/TS 패키지 배포 결정을 확인합니다.
10. [CLI 명령 체계, 종료 코드와 동작 식별자 결정](decisions/10-cli-and-behavior-identity.md)에서 10개 최상위 CLI 명령(`annotate` 포함), 6단계 종료 코드, 안정적 슬러그 `behaviorId`와 2단계 동작 발견 결정을 확인합니다.
11. [스키마 버전, 검토 입력 물리 배치와 설명 확장 결정](decisions/11-schemas-and-review-storage.md)에서 `schemaVersion` 정책, `.unfold-lens/reviews/<커밋>/` 역할별 분리, `environment`/`env.json`/`scenario.json` 표준 스키마, 설명 파일의 `basis: 'verdict'`·비교표·흐름도 확장을 확인합니다.
12. [npm 플러그인 로딩, 원격 실행 전송 규약과 구현 탐색 범위 결정](decisions/12-plugins-and-implementation-search.md)에서 1차 npm 동적 `import()` 플러그인 로딩(대상 `node_modules` 자동 로드 차단), 2차 `remote`/`vm` `git bundle`+SSH 중계+`import` 검증 규약, `implementationSearches` 도입을 확인합니다.
13. [설명 구성, 에이전트 스킬 체계와 CLI·탐색 API 분리 결정](decisions/13-explanation-skills-and-explorer-api.md)에서 하이브리드 설명 파일, 역할별 3종+통합 1종 `skills/`, CLI 코어+읽기 전용 탐색 HTTP API(`/api/v1`) 분리, A2UI 2차 선택 어댑터 결정을 확인합니다.
14. [증분 승계, 통합 diff 스키마와 Windows 경로 제한 대응 결정](decisions/14-incremental-diff-and-windows-paths.md)에서 미변경 정적 레코드의 명시적 승계·실행 판정 비승계 안전선, `@unfold-lens/incremental` 분리, Windows 260자 경로 3단계 대응, 통합 `DiffResult` 스키마를 확인합니다.
15. [구현 전 명세 보강](decisions/15-pre-implementation-spec-hardening.md)에서 모노레포 `tsc -b`/`dist/` 빌드, `@unfold-lens/plugin-sdk` 분리, `export` 명령·`ImportManifest`, `Link.id`·`annotate` 갱신·모순 판정(`conflict`), `ComparisonCell.unknown`·바이너리 안전 조회, Python `__pycache__` 차단 결정을 확인합니다.

## 프로젝트의 시작 (`origins/`)

1. [프로젝트 시작 동기와 초기 구상](origins/01-project-motivation.md)에서 어떤 문제를 풀고 싶은지, 사람이 동작 설명을 어떻게 읽게 될지 살펴봅니다.
2. [선행 사례 분석](origins/02-prior-art-review.md)에서 AppMap, Featureous, Whyline, EXTRAVIS의 접근 방식과 실제 실행 기록을 확인합니다.

두 문서는 프로젝트 이름을 정하기 전에 작성한 원문입니다. 현재 상태는 [프로젝트 소개](../README.md)에 정리합니다.
