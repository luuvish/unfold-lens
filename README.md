# Unfold Lens

**소프트웨어가 어떻게 동작하는지 설명하고, 각 설명에서 검증 기록·구현 코드·명세 원문까지 따라갈 수 있게 하는 탐색기입니다.**

예를 들어 “왜 이 요청에서만 404가 반환됐을까?”라는 질문에서 시작합니다. 두 요청의 조건과 결과를 표로 비교하고, 흐름도에서 결과가 갈린 지점을 찾습니다. 그 지점에서 실제로 기록된 값, 값을 결정한 코드, 기대 동작을 정한 문서를 확인하는 것이 목표입니다.

## 현재 단계

[저장소 완결성 검토 설계](doc/decisions/06-behavior-review-core.md)와 [코어의 입출력·연결 규칙](doc/decisions/07-core-input-output-and-link-rules.md)에 따라, 첫 [TypeScript 코어](src/review-core.ts)를 구현했다. 근거·연결·탐색 범위를 받아 동작별로 결과를 계산하고, 명세와 동작 양쪽에서 같은 연결을 따라 원본을 찾을 수 있다.

- **실제 예제:** [elk-rs v0.12.7 Layered 모델 세 개](examples/elk-rs-layered/README.md)를 맥에서 대상 커밋으로 빌드해 실행했다. [수집 스크립트](examples/elk-rs-layered/collect.mjs)가 실행 결과에서 [레코드](doc/decisions/05-record-format.md)를 만들고, 동작과 근거의 연결은 손으로 적었다. 세 모델 모두 Rust 원본 테스트가 통과했고 N-API 출력이 Java 기대 JSON과 일치했다. Java 자체는 재실행하지 않았다.
- **확인한 경계:** 코어는 기준값 일치와 명세 부합을 구분한다. 세 모델에서 명세 상태가 각각 연결됨, 연결 미확인, 선언한 범위에서 찾지 못함으로 나왔다. 명세 부합 판정은 아래쪽 간선 모델의 입력 하나에서만 나왔다. 구현 연결은 세 모델 모두 확인하지 못했다.
- **현재 진행:** [프로그램 공식 명세](doc/spec/README.md) 6편(`01`~`06`), 설계 결정 기록([doc/decisions/](doc/decisions/) `00`~`15`), [구현 마일스톤](doc/milestones/README.md)(M1~M6)의 1차 기준선을 확정했다. 멀티 패키지 모노레포 전환, 범용 수집기, CLI, 탐색 HTTP API는 아직 구현하지 않았다.

테스트는 설치 없이 Node.js 24에서 실행한다. 저장된 실행 기록을 코어에 다시 넣을 뿐이고 Rust를 다시 실행하지 않는다.

```sh
node --test "tests/*.test.mjs" "examples/*/*.test.mjs"
```

타입 검사는 TypeScript를 설치한 뒤 실행한다. 구현 시 `npm` 워크스페이스와 `package-lock.json`을 쓰기로 [결정](doc/decisions/09-monorepo-and-packaging.md)했으나 아직 모노레포 전환 전이라 현재 저장소에는 잠금 파일이 없다. 아래는 npm으로 확인한 명령이다.

```sh
npm install --no-package-lock
npm run typecheck
```

## 프로젝트 구성

| 경로 | 용도 |
| --- | --- |
| [doc/](doc/README.md) | 문서 목차와 읽는 순서 |
| [doc/spec/](doc/spec/README.md) | 프로그램 전체 구조·기능·스키마 공식 명세 |
| [doc/milestones/](doc/milestones/README.md) | 단계별 구현 마일스톤(M1~M6)과 진척 관리 |
| [doc/decisions/](doc/decisions/) | 시간순 설계 결정과 도구 조사 기록 |
| [doc/origins/](doc/origins/) | 시작 동기와 선행 사례를 담은 원문 |
| [src/](src/) | TypeScript 소스 |
| [skills/](skills/) | 분석 결과를 설명으로 정리하는 에이전트 스킬 |
| [examples/](examples/) | 기능별 입력 자료와 설명 예시 |
| [tests/](tests/) | 동작 및 근거 연결을 검증하는 테스트 |
| [AGENTS.md](AGENTS.md) | 이 저장소에서 작업하는 에이전트용 지침 |

처음 읽는다면 [프로젝트 시작 동기](doc/origins/01-project-motivation.md)와 [실제 실행 기록을 비교한 선행 사례 분석](doc/origins/02-prior-art-review.md)부터 살펴보세요.
