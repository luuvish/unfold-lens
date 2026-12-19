# elk-rs Layered 모델 두 개를 손으로 연결한 예제

대상은 [elk-rs v0.12.7의 소스 커밋](https://github.com/openedges/elk-rs/tree/b2732b3488d41a5e7062c07f593dfb3fd5785b38)이다. 대상 저장소는 수정하지 않았다. `review-input.json`은 손으로 구성한 코어 입력이고, `native-run.json`은 실제 Linux x86-64 Rust N-API 실행과 원본 Rust 테스트 실행 기록이다. 원본의 코드·테스트 기대값은 해당 커밋에 고정된 링크로 가리킨다. 배포 바이너리와 관찰 조건도 실행 기록에 있다.

| 원본 모델 | 실제 관찰 | 검토 결과 |
| --- | --- | --- |
| `coffman_graham_layer_bound` | n2의 x=12, n1·n3의 x=111. 파싱한 결과 전체가 Java 기대 JSON과 일치. | 모델은 Coffman–Graham을 선택하지만 layerBound 값을 명시하지 않는다. 옵션 설명은 연결 후보일 뿐이고, 이 비교는 내부 레이어별 수의 상한을 직접 검증하지 않는다. |
| `edge_section_end_point_source_south` | ab 시작점 (42, 52). 노드 a의 아래쪽 경계이며, 파싱한 결과 전체가 Java 기대 JSON과 일치. | 살펴본 자료에서 이 모델에 직접 적용할 독립적인 동작 명세는 확인하지 못했다. 전수 조사 결과는 아니다. |

같은 태그에서 원본 Rust 테스트도 각 모델별로 한 번씩 통과했다. 그 테스트는 DOM과 `layout_json`의 기하 정보를 검사한다. Java를 새로 실행하지는 않았다.

두 결과가 기준 JSON과 같아도 **명세에 부합했다는 판정은 내리지 않는다.** 끝부분의 구현 위치는 소스에서 찾아 연결한 후보이며, 내부 추적을 실행해 해당 분기의 호출을 확인했다는 뜻이 아니다.

```sh
node --test tests/review-core.test.mjs examples/elk-rs-layered/review.test.mjs
```

이 명령은 저장된 실제 실행 기록을 코어에 입력해 재생한다. Rust를 다시 빌드하거나 네이티브 바이너리를 내려받는 테스트가 아니다.
