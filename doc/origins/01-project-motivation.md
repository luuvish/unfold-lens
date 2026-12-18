# 소프트웨어 동작 탐색기

제가 이해한 목표는 **소프트웨어가 어떻게 동작하는지 사람이 이해하고, 그 설명이 사실인지 직접 확인할 수 있는 도구**를 만드는 것입니다.

기존 소프트웨어를 인수하거나, 유지보수하거나, 처음 접하는 사람이 전체 동작을 이해하는 데 상당히 유용할 것 같습니다.

네 가지 선행 사례의 공식 문서와 논문, 공개 소스, 실제 예제 실행 데이터를 조사했습니다. 상세 내용은 [선행 사례 분석 문서](./02-prior-art-review.md)에 정리했습니다.

## 1. 선행 사례 분석

| 도구 | 출발점 | 답할 수 있는 질문 | 가져올 아이디어 |
|---|---|---|---|
| [AppMap](https://appmap.io/docs/reference/guides/using-appmap-diagrams) | 실행 기록 | 두 실행은 어디에서 달라졌는가? | 시나리오 비교와 실행 경로 탐색 |
| [Featureous](https://featureous.org/features) | 사용자 기능 | 이 기능은 어디에 구현되어 있는가? | 기능 중심 탐색과 양방향 연결 |
| [Whyline](https://github.com/amyjko/whyline) | 관찰된 결과 | 왜 이런 결과가 발생했는가? | 결과에서 원인으로 거슬러 가는 탐색 |
| [EXTRAVIS](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf) | 전체 실행 흐름 | 프로그램이 어떻게 협력하여 동작하는가? | 전체 흐름과 상세 동작의 단계적 탐색 |

### AppMap — 실행의 차이를 설명하는 방법

공개 저장소에는 실제로 사용자 조회 결과를 비교하는 예제가 있습니다. 실행 JSON을 직접 읽어 비교해 봤습니다.

| 동작 | 존재하는 사용자 | 존재하지 않는 사용자 |
|---|---|---|
| 사용자 조회 | ID 1 | ID −1 |
| 조회 결과 | 사용자 객체 반환 | 예외 발생 |
| 게시물 조회 | 두 건 반환 | 조회 기록 없음 |
| 최종 반환 | 사용자 정보와 200 | 오류 메시지와 404 |

[성공 실행 데이터](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/show_user.appmap.json) · [실패 실행 데이터](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json) · [해당 구현](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/controllers/users_controller.rb#L14-L20)

여기서 흥미로운 점이 있습니다.

구현을 확인해 보니 사용자 조회 과정에서 발생하는 다른 예외도 404로 처리될 가능성이 있습니다. 따라서 **404가 반환됐다는 사실만으로 사용자가 존재하지 않는다고 일반화하면 안 됩니다.**

이런 차이까지 설명할 수 있어야 신뢰할 만한 도구가 될 것입니다.

### Featureous — 사람이 알고 있는 기능에서 시작하기

개인적으로는 만들고자 하는 도구의 **기본 탐색 구조**에 가장 참고할 만합니다.

공개된 [FreeMind 예제](https://featureous.org/demo)에는 12개의 기능별 실행 기록이 있습니다. 그 안에서 메서드 서명을 비교했습니다.

| 기능 | 관련 구현 | 서명이 발견된 기능 기록 |
|---|---|---:|
| 지도 저장 | `MapModel.saveXML()` | 1개 |
| 확대·축소 | `MapView.setZoom()` | 1개 |
| 화면 그리기 | `MapView.paint()` | 6개 |

이 정보를 활용하면 특정 기능의 핵심 구현과 여러 기능에서 공유하는 구현을 구분해서 보여줄 수 있습니다.

다만 Featureous는 개발자가 기능과 진입점을 먼저 지정합니다. 기존 소프트웨어를 자동으로 이해하려는 목표에서는 기능을 발견하고 이름 붙이는 과정도 중요한 연구 대상입니다.

### Whyline — 결과에서 원인을 찾아가기

가장 적극적으로 차용하고 싶은 상호작용입니다.

[원 논문의 그림판 사례](https://faculty.washington.edu/ajko/papers/Ko2009JavaWhylineUI.pdf#page=2)에서는 사용자가 잘못 그려진 선을 선택하고 색상이 결정된 과정을 거슬러 올라갑니다. 결국 파란색 성분을 계산할 때 녹색 슬라이더 값을 사용한 코드를 발견합니다.

이 방식은 일반적인 소프트웨어에도 적용할 수 있습니다.

- 왜 이 버튼이 비활성화됐는가?
- 왜 결제가 거절됐는가?
- 왜 저장한 데이터가 사라졌는가?
- 왜 이 요청에서는 알림이 발송되지 않았는가?

특히 **발생하지 않은 동작에 대한 질문**을 지원한다는 점이 중요합니다.

### EXTRAVIS — 시각화의 효과를 평가하는 방법

[비교 실험](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=21)은 34명을 대상으로 진행됐습니다. 미완료 데이터가 있는 두 과제를 제외한 여섯 과제의 결과입니다.

| 평가 항목 | Eclipse | Eclipse + EXTRAVIS |
|---|---:|---:|
| 평균 소요 시간 | 77분 | 59.94분 |
| 평균 정답 점수 | 12.47 / 24 | 17.88 / 24 |

세부 호출 관계를 파악하는 과제에서는 도움이 컸지만, 전체 처리 단계를 요약하는 과제에서는 두 집단이 비슷했습니다.

이 결과를 보면 시각화 자체를 목표로 삼기보다 **사용자의 질문에 맞는 표현 방식을 선택하는 것**이 중요합니다.

## 2. 추가로 살펴볼 만한 도구

조사하면서 오히려 아래 세 가지도 목표에 상당히 가깝다고 생각했습니다.

| 도구 | 참고할 가치 |
|---|---|
| [Serenity BDD](https://serenity-bdd.github.io/docs/reporting/living_documentation) | 기능과 시나리오를 사람이 읽는 설명서로 만들고 검증 결과에 연결합니다. |
| [StrictDoc](https://strictdoc.readthedocs.io/en/latest/latest/docs/strictdoc_21_l2_high_level_requirements.sdoc-TRACE.html#SDOC-SRS-143) | 요구사항, 구현 코드, 테스트와 검증 결과의 추적 관계를 관리합니다. |
| [DeepWiki](https://docs.devin.ai/work-with-devin/deepwiki) | 기존 저장소를 분석하여 설명, 구조도, 소스 링크와 질의응답을 제공합니다. |

특히 **Serenity BDD와 StrictDoc**을 추가로 깊게 살펴볼 가치가 있습니다.

StrictDoc은 자체 요구사항인 [SDOC-SRS-143](https://strictdoc.readthedocs.io/en/latest/latest/docs/strictdoc_21_l2_high_level_requirements.sdoc-TRACE.html#SDOC-SRS-143)에서도 실제 [구현 코드](https://strictdoc.readthedocs.io/en/latest/_source_files/strictdoc/formats/sdoc_source_code/test_reports/junit_xml_reader.py.html)와 [테스트 코드](https://strictdoc.readthedocs.io/en/latest/_source_files/tests/unit/strictdoc/formats/sdoc_source_code/test_reports/test_junit_xml_reader_ctest.py.html)를 따라갈 수 있습니다.

## 3. 제가 생각하는 도구의 형태

이름을 붙인다면 **Software Behavior Explorer — 소프트웨어 동작 탐색기**가 적절해 보입니다.

전체적인 탐색 구조는 다음과 같습니다.

```text
소프트웨어
 ├─ 기능별 탐색
 ├─ 시나리오별 탐색
 ├─ 상태 변화별 탐색
 ├─ 입력과 출력별 탐색
 └─ 질문을 통한 탐색
          │
          ▼
    사람이 읽는 동작 설명
          │
          ├─ 어떤 조건에서?
          ├─ 어떤 과정을 거쳐?
          ├─ 어떤 결과가 발생했는가?
          └─ 왜 그렇게 되었는가?
          │
          ▼
       근거 탐색
          │
          ├─ 검증 ─ 테스트, 실행 기록, 로그, 실제 값
          ├─ 구현 ─ 코드, 함수, 조건문, 데이터 흐름
          └─ 명세 ─ 요구사항, 설계 문서, 정책, 규칙
```

이때 가장 중요한 설계 결정은 **설명 하나하나에 근거를 연결하는 것**이라고 생각합니다.

## 4. 실제로 이런 설명이 제공되면 좋겠습니다

앞에서 조사한 AppMap 예제를 적용해 보겠습니다.

---

### 사용자 정보 조회

사용자 ID를 입력하면 해당 사용자의 기본 정보와 작성한 게시물을 함께 반환합니다. 사용자를 찾지 못한 사례에서는 오류 메시지와 404를 반환했습니다.

#### 왜 404가 반환되었나요?

사용자 ID가 −1이었고, 해당 사용자를 찾을 수 없어 조회 과정에서 예외가 발생했습니다. 컨트롤러가 이 예외를 처리하면서 404를 반환했습니다.

| 구분 | 확인한 내용 | 근거 |
|---|---|---|
| 실행에서 확인 | 사용자 조회 중 예외 발생 | [실행 사건 5](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L88-L104) |
| 실행에서 확인 | 오류 메시지와 404 반환 | [실행 사건 6](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L105-L118) |
| 구현에서 확인 | 사용자가 없으면 예외 발생 | [user.rb 23–30행](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/user.rb#L23-L30) |
| 구현에서 추론 | 다른 예외도 404로 처리될 가능성 | [users_controller.rb 14–20행](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/controllers/users_controller.rb#L14-L20) |
| 명세 | 해당 정책을 정의한 독립 명세 미확인 | — |
| 검증 | 404 정책 자체를 검증하는 테스트 미확인 | — |

---

이 정도의 설명이라면 비개발자도 동작을 이해할 수 있고, 개발자는 그 근거를 확인할 수 있습니다.

또한 명세가 부족하거나 검증되지 않은 부분도 자연스럽게 드러납니다.

## 5. 무엇부터 만드는 것이 좋을까?

저는 다음 순서를 추천합니다.

| 단계 | 만들 것 | 목적 |
|---|---|---|
| 1 | 동작 설명을 생성하는 스킬 | 사람이 이해하기 좋은 설명 방식 연구 |
| 2 | 분석 결과의 공통 데이터 모델 | 서로 다른 분석 도구의 결과 통합 |
| 3 | 검증·구현·명세 연결 | 설명의 신뢰성과 추적 가능성 확보 |
| 4 | 인터랙티브 탐색기 | 기능 탐색, 시나리오 비교, 원인 추적 |
| 5 | 변경 감지와 재분석 | 버전별 동작 차이와 근거 갱신 |

AI는 기능을 발견하고, 관련 정보를 묶고, 쉬운 언어로 설명하는 역할을 맡으면 좋겠습니다. 실행 사실과 원본 위치는 가능한 한 분석 도구가 제공하는 데이터를 사용하고요.

**이 프로젝트의 핵심 연구 대상은 소프트웨어의 동작을 어떤 단위로 분해하고, 어떻게 설명하며, 그 설명의 근거를 어떻게 보존할 것인가라고 생각합니다.**

우선 실제 오픈소스 소프트웨어 하나를 선정해, 동일한 동작을 기능 중심·시나리오 중심·결과 중심으로 각각 설명해 보고 어떤 표현이 이해하기 좋은지 비교하는 것을 추천합니다.

이번에는 선행 사례 분석에 집중했으며, 도구 자체를 설치하거나 실행하지는 않았습니다. 공개된 AppMap 실행 기록 네 개와 Featureous 예제 기록 열두 개는 직접 조사했습니다.
