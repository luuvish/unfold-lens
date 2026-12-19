# Unfold Lens

**소프트웨어가 어떻게 동작하는지 설명하고, 각 설명에서 검증 기록·구현 코드·명세 원문까지 따라갈 수 있게 하는 탐색기입니다.**

예를 들어 “왜 이 요청에서만 404가 반환됐을까?”라는 질문에서 시작합니다. 두 요청의 조건과 결과를 표로 비교하고, 흐름도에서 결과가 갈린 지점을 찾습니다. 그 지점에서 실제로 기록된 값, 값을 결정한 코드, 기대 동작을 정한 문서를 확인하는 것이 목표입니다.

## 현재 단계

[저장소 완결성 검토 설계](doc/design/06-behavior-review-core.md)와 [코어의 입출력·연결 규칙](doc/design/07-core-input-output-and-link-rules.md)에 따라, 첫 [TypeScript 코어](src/review-core.ts)를 구현했다. 근거·연결·탐색 범위를 받아 동작별로 결과를 계산하고, 명세와 동작 양쪽에서 같은 연결을 따라 원본을 찾을 수 있다.

- **실제 예제:** [elk-rs v0.12.7 Layered 모델 두 개](examples/elk-rs-layered/README.md)의 원본 위치, 기대 출력, 실행 기록을 손으로 연결했다. Rust 원본 테스트 2개가 통과했고, 공개 네이티브 빌드의 출력도 각 모델의 Java 기대 JSON과 일치했다. Java 자체는 재실행하지 않았다.
- **확인한 경계:** 코어는 기준값 일치와 명세 부합을 구분한다. Coffman–Graham 모델은 상한 값을 명시하지 않아 레이어 상한의 검증 완료로 기록하지 않았다. 아래쪽 간선 모델도 별도 명세를 확인하지 못한 채로 남겼다.
- **다음 작업:** 이 두 예제에서 반복한 근거 수집부터 자동화한다. 저장소 수집기, CLI, 화면은 아직 없다.

별도 패키지 없이 Node.js 24에서 코어 테스트 3개와 실제 실행 기록 재생 테스트 1개를 확인할 수 있다. 이 명령은 Rust를 다시 실행하지 않는다.

```sh
node --test tests/review-core.test.mjs examples/elk-rs-layered/review.test.mjs
```

## 프로젝트 구성

| 경로 | 용도 |
| --- | --- |
| [doc/](doc/README.md) | 문서 목차와 읽는 순서 |
| [doc/origins/](doc/origins/) | 시작 동기와 선행 사례를 담은 원문 |
| [doc/design/](doc/design/) | 설계 문서와 결정 기록 |
| [src/](src/) | TypeScript 소스 |
| [skills/](skills/) | 분석 결과를 설명으로 정리하는 에이전트 스킬 |
| [examples/](examples/) | 기능별 입력 자료와 설명 예시 |
| [tests/](tests/) | 동작 및 근거 연결을 검증하는 테스트 |
| [AGENTS.md](AGENTS.md) | 이 저장소에서 작업하는 에이전트용 지침 |

처음 읽는다면 [프로젝트 시작 동기](doc/origins/01-project-motivation.md)와 [실제 실행 기록을 비교한 선행 사례 분석](doc/origins/02-prior-art-review.md)부터 살펴보세요.
