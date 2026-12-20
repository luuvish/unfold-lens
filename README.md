# Unfold Lens

**소프트웨어가 어떻게 동작하는지 설명하고, 각 설명에서 검증 기록·구현 코드·명세 원문까지 따라갈 수 있게 하는 탐색기입니다.**

예를 들어 “왜 이 요청에서만 404가 반환됐을까?”라는 질문에서 시작합니다. 두 요청의 조건과 결과를 표로 비교하고, 흐름도에서 결과가 갈린 지점을 찾습니다. 그 지점에서 실제로 기록된 값, 값을 결정한 코드, 기대 동작을 정한 문서를 확인하는 것이 목표입니다.

## 현재 단계

[프로그램 공식 명세](doc/spec/README.md) 6편(`01`~`06`), 설계 결정 기록([doc/decisions/](doc/decisions/) `00`~`15`), [구현 마일스톤](doc/milestones/README.md)(M1~M6)의 기준선에 따라 **1차 범위(M1~M5)의 11개 패키지 전체와 `skills/` 에이전트 스킬 4종**을 구현하고 macOS arm64에서 빌드·정적 의존성 검사·109개 자동 테스트 및 자체 저장소 L1 스모크 실행을 검증했다.

- **구현 완료 (M1~M5 1차 구현):** `npm` workspaces 기반 11개 패키지([packages/](packages/): `@unfold-lens/core`, `plugin-sdk`, `store`, `toolchains`, `runners`, `adapters`, `explainer`, `incremental`, `app`, `explorer`, `unfold-lens` CLI), 정적 의존성 허용 행렬 검사([scripts/check-deps.mjs](scripts/check-deps.mjs)), CLI 전용 에이전트 스킬 4종([skills/](skills/))을 구현했다.
- **실제 예제:** [elk-rs v0.12.7 Layered 모델 세 개](examples/elk-rs-layered/README.md)를 맥에서 대상 커밋으로 빌드해 실행했다. [수집 스크립트](examples/elk-rs-layered/collect.mjs)가 실행 결과에서 [레코드](doc/decisions/05-record-format.md)를 만들고, 동작과 근거의 연결은 손으로 적었다. 세 모델 모두 Rust 원본 테스트가 통과했고 N-API 출력이 Java 기대 JSON과 일치했다. Java 자체는 재실행하지 않았다.
- **확인한 경계:** 코어는 기준값 일치와 명세 부합을 구분한다. 세 모델에서 명세 상태가 각각 연결됨, 연결 미확인, 선언한 범위에서 찾지 못함으로 나왔다. 명세 부합 판정은 아래쪽 간선 모델의 입력 하나에서만 나왔다. 구현 연결은 세 모델 모두 확인하지 못했다.
- **미확인·잔여 범위:** 실제 Docker/Podman 데몬 `:ro`+`:rw` 마운트(M3 PoC-1), 온라인 PyPI `debugpy`/`coverage`·`elk-rs` 실저장소 `collect` 재현, Linux·Windows CI 매트릭스(`UL-ACC-002`), `doc/spec/` `UL-*` 102개 전체 수동 자기 적용 연결 리포트, 그리고 2차 확장(M6: `remote`/`vm` Runner, A2UI 어댑터, 6~22순위 언어, Node SEA 단일 바이너리)은 남아 있다.

빌드, 타입 검사, 정적 의존성 행렬 검사, 테스트와 CLI 실행은 Node.js 24 이상과 `npm` 워크스페이스에서 수행한다(`npm test`에는 `127.0.0.1` 루프백 HTTP 서버 테스트가 포함된다).

```sh
npm ci
npm run build
npm run typecheck
npm run check:deps
npm test
node packages/cli/dist/bin.js --help
```

## 프로젝트 구성

| 경로 | 용도 |
| --- | --- |
| [doc/](doc/README.md) | 문서 목차와 읽는 순서 |
| [doc/spec/](doc/spec/README.md) | 프로그램 전체 구조·기능·스키마 공식 명세 |
| [doc/milestones/](doc/milestones/README.md) | 단계별 구현 마일스톤(M1~M6)과 진척 관리 |
| [doc/decisions/](doc/decisions/) | 시간순 설계 결정과 도구 조사 기록 |
| [doc/origins/](doc/origins/) | 시작 동기와 선행 사례를 담은 원문 |
| [packages/](packages/) | `npm` workspaces 기반 TypeScript 멀티 패키지 모노레포 (1차 11개 패키지 구현) |
| [scripts/](scripts/) | 정적 의존성 허용 행렬 검사(`check-deps.mjs`) 등 빌드·검증 스크립트 |
| [skills/](skills/) | 분석 결과를 검토·설명·비교하는 에이전트 스킬 4종 |
| [examples/](examples/) | 기능별 입력 자료와 설명 예시 |
| [tests/](tests/) | 코어·저장소·실행 계층·탐색기·증분 분석·CLI 종단 간 검증 테스트 |
| [AGENTS.md](AGENTS.md) | 이 저장소에서 작업하는 에이전트용 지침 |

처음 읽는다면 [프로젝트 시작 동기](doc/origins/01-project-motivation.md)와 [실제 실행 기록을 비교한 선행 사례 분석](doc/origins/02-prior-art-review.md)부터 살펴보세요.
