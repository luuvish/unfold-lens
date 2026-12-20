# elk-rs Layered 모델 세 개를 맥에서 실행해 연결한 예제

대상은 [elk-rs v0.12.7의 소스 커밋](https://github.com/openedges/elk-rs/tree/b2732b3488d41a5e7062c07f593dfb3fd5785b38)이다. 대상 저장소는 수정하지 않았다. 빌드 산출물, 실행 산출물, 레코드는 대상의 `.unfold-lens/` 아래에 만들었고, 이 디렉터리에는 그중 코어 입력과 실행 산출물만 옮겼다.

| 파일 | 내용 |
| --- | --- |
| [collect.mjs](collect.mjs) | 대상을 빌드해 실행하고 레코드와 코어 입력을 만드는 스크립트. 이 대상 전용이다. |
| [review-input.json](review-input.json) | 코어 입력. `evidence`와 `verifications`는 스크립트가 실행 결과에서 만든 [05번 형식](../../doc/decisions/05-record-format.md)의 레코드다. `behaviors`, `links`, `specificationSearches`는 사람이 대상을 읽고 스크립트 안에 적은 것이다. |
| `runs/` | 대상의 `.unfold-lens/runs/`에서 옮긴 표준 출력과 표준 오류. 관찰 레코드가 가리킨다. |
| [review.test.mjs](review.test.mjs) | 위 입력을 코어에 넣어 결과를 확인하는 테스트 |

## 실행한 것

2026-12-20에 macOS arm64, cargo 1.97.1, Node.js v24.22.1에서 실행했다.

- N-API 애드온은 배포 바이너리를 받지 않고 대상 커밋에서 `cargo build --locked -p org-eclipse-elk-napi`로 빌드했다(dev 프로필). 모델마다 `layout_json(입력, "{}")`의 출력을 저장하고, 같은 커밋의 Java 기대 JSON과 파싱한 뒤 전체를 비교했다.
- 원본 Rust 테스트를 모델마다 하나씩 실행했다. 그 테스트는 DOM과 `layout_json`의 기하 정보를 Java 기대값과 비교한다.
- Java는 다시 실행하지 않았다. 기대값은 대상 커밋에 저장된 파일이다.
- 빌드 산출물은 `CARGO_TARGET_DIR`로 `.unfold-lens/build/<커밋>/default`에 두었다. 실행 뒤 대상의 `git status --porcelain --ignored`에 `.unfold-lens/` 말고는 나오지 않았다.

## 결과

세 모델 모두 Rust 테스트가 통과했고 N-API 출력이 Java 기대 JSON과 일치했다. 이것은 기준값 일치이고 명세 부합이 아니다.

| 원본 모델 | 실제 관찰 | 명세 | 구현 |
| --- | --- | --- | --- |
| `coffman_graham_layer_bound` | n2의 x=12, n1·n3의 x=111 | **연결 미확인.** 후보는 Layer Bound 옵션 설명이다. 모델이 상한을 명시하지 않고, 비교가 레이어별 노드 수를 직접 검사하지 않는다. | 연결 미확인. 후보는 소스에서 찾았고 내부 호출을 계측하지 않았다. |
| `edge_section_end_point_source_south` | ab의 시작점 (42, 52). 노드 a는 (12, 12)에서 60×40이므로 아래쪽 경계다. | **연결됨, 이 입력에서 명세 부합.** 명세는 테스트 모듈 문서 주석의 12번 항목([24~25줄](https://github.com/openedges/elk-rs/blob/b2732b3488d41a5e7062c07f593dfb3fd5785b38/plugins/org.eclipse.elk.graph.json/tests/all/layered_java_parity_fixtures_test.rs#L24-L25))이다. | 연결 미확인. 위와 같다. |
| `coffman_graham_in_layer_order` | n1=(62, 12), n12=(62, 62), n2=(12, 17) | **선언한 범위에서 찾지 못함.** 범위는 아래 다섯 곳이다. | 미확인. 후보를 찾지 않았다. |

읽을 때 주의할 점:

- 두 번째 모델의 명세는 설계 문서가 아니라 테스트 파일의 문서 주석이다. 조건(포트 없는 간선, 포트 면이 고정된 노드)과 요구(입력의 첫 section 끝점이 새 포트의 면을 정한다)를 적고 있어 명세로 연결했다. 이 판단은 사람이 내린 것이다.
- 명세 부합 판정은 입력의 시작점이 놓인 면과 출력의 시작점이 놓인 면을 같은 규칙으로 읽어 비교한 결과다. 이 입력 하나에 한정된다. 출력에는 새 포트가 나오지 않으므로 간선 시작점이 놓인 노드 경계로 판단했다.
- 세 번째 모델의 탐색 범위는 `README.md`, `crates/elk-layout/README.md`, 테스트 모듈의 문서 주석(1~132줄), Layer Bound 옵션 등록(537~547줄), 모델의 입력 파일이다. 이 다섯 곳은 끝까지 읽었다. 문서 주석의 39번 항목은 이 모델이 무엇을 다루는지만 적고 요구되는 순서를 적지 않는다. 범위 밖(`TESTING.md`, `tests/PARITY.md`, `CHANGELOG.md` 등)에 명세가 없다는 뜻은 아니다.
- 구현 위치는 세 모델 모두 실행으로 확인하지 않았다.

## 다시 확인하기

저장된 입력과 실행 산출물을 코어에 다시 넣는다. Rust를 빌드하거나 실행하지 않는다.

```sh
node --test tests/review-core.test.mjs tests/record.test.mjs examples/elk-rs-layered/review.test.mjs
```

대상을 다시 실행해 레코드를 새로 만들려면 대상 커밋을 체크아웃한 경로를 준다. 실행 시각이 레코드에 들어가므로 식별자와 `runs/`의 경로가 바뀐다.

```sh
node examples/elk-rs-layered/collect.mjs <elk-rs 체크아웃 경로>
```
