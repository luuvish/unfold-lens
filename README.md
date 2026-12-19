# Unfold Lens

**소프트웨어가 어떻게 동작하는지 설명하고, 각 설명에서 검증 기록·구현 코드·명세 원문까지 따라갈 수 있게 하는 탐색기입니다.**

예를 들어 “왜 이 요청에서만 404가 반환됐을까?”라는 질문에서 시작합니다. 두 요청의 조건과 결과를 표로 비교하고, 흐름도에서 결과가 갈린 지점을 찾습니다. 그 지점에서 실제로 기록된 값, 값을 결정한 코드, 기대 동작을 정한 문서를 확인하는 것이 목표입니다.

## 현재 단계

초기 설계와 첫 코어 구현 단계입니다. **TypeScript** 코어는 정규화된 근거와 연결에서 동작별 검토 결과를 계산합니다. 저장소 수집기, CLI, 화면은 아직 없습니다.

[코어의 입출력과 연결 규칙](doc/design/07-core-input-output-and-link-rules.md)을 따르며, 별도 패키지 없이 Node.js 24에서 다음 명령으로 확인할 수 있습니다. 첫 코어의 입력은 이미 정규화된 근거이며, 실제 Rust 저장소에서 근거를 수집하는 단계는 아직 연결하지 않았습니다.

```sh
node --test tests/review-core.test.mjs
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
