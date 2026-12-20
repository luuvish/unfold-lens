# 소프트웨어 동작 탐색기 선행 사례 분석

**사용자가 본 결과를 쉬운 한 문장으로 설명하고, 그 문장에서 근거가 있는 곳까지 따라가게 한다.** 기능 이름은 입구이고, 시나리오는 설명의 범위를 정한다. 하나의 시나리오에도 여러 주장이 들어가므로 근거는 문장별로 연결하는 편이 좋다.

예를 들어 “사용자 조회가 404를 반환했다”, “사용자가 없어 그랬다”, “그 경우 404를 반환해야 한다”는 서로 다른 주장이다. 각각 반환 기록, 분기와 입력을 보여 주는 기록 및 코드, 요구사항이 필요하다.

## 1. AppMap에서 두 가지 종류의 차이 읽기

[공식 다이어그램 안내](https://appmap.io/docs/reference/guides/using-appmap-diagrams)는 같은 사건을 시퀀스, 호출 상세, 소스 코드에서 따라가는 방법을 보여 준다. [비교 기능 문서](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/docs/reference/integrations/plantuml.md#L36-L57)는 서로 다른 요청의 비교와 버전 변경 전후의 비교를 모두 다룬다. [구현](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/src/diff.ts#L7-L36)은 호출의 추가·삭제·변경·이동을 구분한다. 여기서 참고할 부분은 공통 흐름을 접고 의미 있는 차이를 고르는 방식이다.

### 왜 한쪽 요청에만 게시물이 돌아왔나?

두 기록 모두 예제 컨트롤러의 사용자 조회에서 시작한다. **ID가 1인 경우에는 사용자를 찾아 게시물 두 건을 돌려줬고, −1인 경우에는 사용자 조회 단계에서 예외가 나서 오류를 돌려줬다.**

| 확인할 내용 | ID가 1인 실행 | ID가 −1인 실행 |
|---|---|---|
| 요청한 값 | [1, 조회 필수](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/show_user.appmap.json#L19-L49) | [−1, 조회 필수](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L19-L49) |
| 결과가 갈린 지점 | [사건 5에서 사용자 객체 반환](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/show_user.appmap.json#L88-L100) | [사건 5에서 사용자를 찾지 못했다는 예외](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L88-L104) |
| 사용자 정보와 게시물 | [게시물 조회 후 두 건 반환](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/show_user.appmap.json#L117-L199) | [예외 다음 사건이 오류 반환](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L105-L118) |
| 최종 결과 | [사건 18에서 alice, 게시물 두 건, 200](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/show_user.appmap.json#L285-L298) | [사건 6에서 오류 메시지와 404](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L105-L118) |

**404의 근거와 설명할 수 있는 범위**

- **실행에서 확인** · 사건 5는 호출 2가 예외로 끝난 기록이다. 예외 위치는 `user.rb` 26행이다. 최종 반환은 컨트롤러의 배열이다. 이 자료로 실제 HTTP 전송이나 브라우저 표시까지 확인할 수는 없다.
- **구현에서 해석** · [사용자 조회 조건](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/user.rb#L23-L30)과 [예제 사용자 목록](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/user.rb#L45-L51)이 예외의 원인을 설명한다. [컨트롤러의 예외 처리](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/controllers/users_controller.rb#L14-L20)는 예외 종류를 사용자 부재로 한정하지 않는다. 다른 오류가 404로 바뀔 가능성도 있다. 그 경우는 두 기록에서 관찰되지 않았다.
- **검증 범위** · [통합 테스트](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/integration/sequenceDiagramDiff.spec.ts#L19-L49)는 두 기록을 비교한 다이어그램이 [저장된 기대 결과](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/sequenceDiagrams/userFoundVsNotFound.sequence.txt) 등과 맞는지 [대조한다](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/util.ts#L72-L93). 이 테스트의 대상은 **AppMap의 비교 기능**이다. 사용자 조회 정책을 검증하는 테스트로 분류하면 잘못이다. 테스트 정의와 기대 결과만으로 최근 실행의 통과 여부도 알 수 없다.
- **명세와 미확인 사항** · 확인한 예제 자료에서 사용자 부재 시 404를 요구하는 독립 명세는 찾지 못했다. 따라서 이 동작이 의도된 정책인지, 다른 예외에도 404가 적절한지는 열어 둔다.

[기록 자체를 보관하는 커밋](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/user_not_found.appmap.json#L132-L139)과 [기록을 만들 당시의 커밋](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/user.rb#L23-L30)이 다르다. 코드 링크는 각 기록의 `metadata.git.commit` 값인 `5beffbe0`에 맞췄다. 같은 사건 번호는 각 파일 안에서만 유효하다.

### 결과가 같은데 내부에서 달라진 것은 무엇인가?

[개별 조회 기록](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/list_users.appmap.json)과 [일괄 조회 기록](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/list_users_prefetch.appmap.json)을 비교했다. 두 기록에서 최상위 반환값의 문자열은 [개별 조회](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/list_users.appmap.json#L936-L948)와 [일괄 조회](https://github.com/getappmap/appmap-js/blob/4c8654b417cf1a4aad1890f740bfac7059cfc729/packages/sequence-diagram/tests/fixtures/app/tmp/appmap/list_users_prefetch.appmap.json#L657-L669)가 같았다. 사용자 다섯 명과 각자의 게시물, 상태값 200이 들어 있다.

| 게시물 조회 방식 | 사용자 목록 조회 | 게시물 조회 | 전체 `Database.query` 호출 사건 번호 |
|---|---:|---:|---|
| 사용자별로 필요할 때 조회 | 1회 | 5회 | 3, 9, 19, 29, 41, 51 |
| 한 번에 미리 조회 | 1회 | 1회 | 3, 6 |

[미리 가져오기 옵션](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/user.rb#L32-L40)에 따라 [게시물 조회 방식](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/models/post.rb#L16-L29)이 달라진다. 다만 [예제의 조회 함수](https://github.com/getappmap/appmap-js/blob/5beffbe0fd925765d056d09471558a835fa34f61/packages/sequence-diagram/tests/fixtures/app/lib/database/db.rb#L1-L7)는 본문이 비어 있다. **호출 횟수 차이는 확인됐고, 실데이터베이스의 지연이나 비용 차이는 측정되지 않았다.** 같은 결과를 보이는 두 실행에서도 내부 차이를 확인할 수 있도록 하되, 사용자용 요약과 구현 상세의 깊이를 구분할 이유다.

## 2. Featureous에서 기능 이름으로 들어가기

[동작 설명](https://featureous.org/faq)에서 개발자는 문서나 화면을 보고 기능을 정한 뒤 진입점을 표시한다. [Feature Explorer와 Inspector](https://featureous.org/features)는 기능별 기록을 열고 구현으로 이동하게 해 준다. 코드에서 그 코드와 연관된 기능을 역으로 보거나, 관심 밖의 코드를 접을 수도 있다.

[FreeMind 0.0.2 데모](https://featureous.org/demo)의 [공개 기록 묶음](https://featureous.org/freemind0.0.2features.zip)에는 기능별 파일이 12개 있다. 직렬화된 파일에서 메서드 서명 문자열이 어느 파일에 들어 있는지 확인했다.

| 사람이 찾을 말 | 기록에서 확인한 서명 | 이 표본에서 서명이 들어 있는 파일 |
|---|---|---|
| 지도 저장 | `MapModel.saveXML(java.io.File)` | `save_map.ftf` 한 개 |
| 확대·축소 | `MapView.setZoom(float)` | `zoom.ftf` 한 개 |
| 화면 다시 그리기 | `MapView.paint(java.awt.Graphics)` | 저장, 열기, 표시, 노드 수정, 연결선 수정, 종료 등 여섯 개 |

이 결과는 파일 간 서명 출현을 비교한 것이다. 호출 순서나 횟수, 다른 조건에서의 실행 가능성까지 뜻하지 않는다. 저장을 설명할 때는 저장과 밀접한 구현을 먼저 보여 주고, 여러 기능에서 공통으로 등장하는 그리기 코드는 필요할 때 펼치도록 권한다. 기능 이름의 출처도 문서, 화면 문구, 테스트 이름, 자동 추정 중 무엇인지 남겨야 한다.

[배포 안내](https://featureous.org/download)는 4.0, JVM 1.8, NetBeans 8.1, GPLv3를 명시한다. 우선 참고할 대상은 기능과 코드의 양방향 탐색 방식이다.

## 3. Whyline에서 결과를 먼저 선택하기

[논문의 그림판 사례](https://faculty.washington.edu/ajko/papers/Ko2009JavaWhylineUI.pdf#page=2)에서는 선 색이 예상과 다르다. 사용자가 잘못 보이는 선을 선택하고 색 값이 어디서 왔는지 따라가면 파란색 성분에 녹색 슬라이더 값을 사용한 부분에 도달한다. 사용자는 시작할 때 관련 클래스 이름을 몰라도 된다.

[질문을 만드는 코드](https://github.com/amyjko/whyline/blob/0d9d4ba97da52143737cb5f2e60f4f8647a3e736/edu/cmu/hcii/whyline/qa/GraphicsMenuFactory.java#L408-L448)는 선택한 그래픽의 색·폰트·선 속성 등을 값의 출처와 연결한다. [실행되지 않은 메서드에 대한 질문](https://github.com/amyjko/whyline/blob/0d9d4ba97da52143737cb5f2e60f4f8647a3e736/edu/cmu/hcii/whyline/qa/WhyDidntMethodExecute.java#L31-L40)은 범위와 대상 객체를 고려해 별도 분석을 요청한다. [프로젝트 설명](https://github.com/amyjko/whyline#architecture)도 실행 이력과 코드 분석을 함께 사용한다고 밝힌다.

적용하면 “왜 404인가?”는 반환값에서 예외와 분기로 거슬러 간다. “왜 게시물을 조회하지 않았나?”에는 어느 요청의 어느 구간인지, 어떤 조건에서 조회해야 하는지, 그 구간을 실제로 기록했는지가 추가로 필요하다. 관측 범위가 불분명하면 “이 기록에서 게시물 조회를 찾지 못함”까지만 답한다.

## 4. EXTRAVIS에서 효과를 평가하는 법 배우기

[논문 그림 1](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=13)은 구조 관계를 보여 주는 원형 화면과 시간순 실행 화면을 함께 제공한다. Checkstyle을 대상으로 34명이 Eclipse 단독 또는 Eclipse와 EXTRAVIS를 사용했다. [여덟 과제](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=18) 중 마지막 두 과제는 미완료 데이터 때문에 전체 정량 비교에서 제외됐다.

| 앞 여섯 과제의 평균 | Eclipse | Eclipse와 EXTRAVIS |
|---|---:|---:|
| 소요 시간 | 77.00분 | 59.94분 |
| 답변 점수 | 12.47 / 24 | 17.88 / 24 |

[표 IV](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=21)와 [분석 범위](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=23)를 함께 읽어야 한다. [과제별 분석](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=27)에서 전체 처리 단계 요약은 두 집단이 비슷했고, 세부 호출 순서와 차이 조사에는 시각화가 유용했다. 반대로 [경고 전달 과제](https://pure.tudelft.nl/ws/portalfiles/portal/100853777/A_Controlled_Experiment_for_Program_Comprehension_.pdf#page=29)는 Eclipse 단독 집단이 더 나았다. 이 과제는 전체 정량 비교에서 빠졌으므로 저자들이 제시한 탐색적 해석으로 읽어야 한다. 이 수치만으로 일반 사용자의 이해도 향상을 예측할 수는 없다.

## 함께 볼 만한 세 도구

| 도구 | 실제로 참고할 부분 | 적용할 때 확인할 점 |
|---|---|---|
| [Serenity BDD](https://serenity-bdd.github.io/docs/reporting/living_documentation) | 기능 설명과 대표 예시를 읽다가 해당 시나리오의 검증 결과를 연다. | 테스트에 업무 맥락이 얼마나 담겨 있는가? |
| [StrictDoc](https://strictdoc.readthedocs.io/en/latest/latest/docs/strictdoc_21_l2_high_level_requirements.sdoc-TRACE.html#SDOC-SRS-143) | 실제 요구사항 SDOC-SRS-143에서 [구현](https://strictdoc.readthedocs.io/en/latest/_source_files/strictdoc/formats/sdoc_source_code/test_reports/junit_xml_reader.py.html)과 [테스트 정의](https://strictdoc.readthedocs.io/en/latest/_source_files/tests/unit/strictdoc/formats/sdoc_source_code/test_reports/test_junit_xml_reader_ctest.py.html)를 따라갈 수 있다. [테스트 결과 가져오기](https://strictdoc.readthedocs.io/en/stable/stable/docs/strictdoc_01_user_guide.sdoc-TRACE.html#23.7-Test-report-integration)도 지원한다. | 연결된 파일 안에서 정확히 어떤 조건을 검증했는가? 어느 버전의 결과인가? |
| [DeepWiki](https://docs.devin.ai/work-with-devin/deepwiki) | 기존 저장소에서 문서, 구조도, 소스 링크와 질의응답을 제공한다. | 코드로 설명 가능한 경로와 실제 실행이 확인된 경로를 구별할 수 있는가? |

## 제안하는 첫 검증

한 기능에 대해 결과가 다른 두 사례와 결과가 같은 두 사례를 골라 사람이 먼저 설명을 써 본다. 기존 분석 도구에서 수집한 자료를 그대로 쓰고, **설명 한 문장에 필요한 근거와 빈칸**을 기록한다.

- **먼저 읽을 내용**은 사용자의 목표, 주어진 조건, 행동, 달라진 결과다. 필요에 따라 상태 변화, 시간순 단계, 두 사례 비교 중 가장 짧은 표현을 고른다.
- **결과를 선택하면** 검증에서 확인한 값과 실제 실행 기록, 그 값을 결정한 구현, 기대 동작을 정한 명세 조항을 각각 연다. 원본 위치는 실행 ID와 사건 번호, 커밋과 코드 범위, 문서 버전과 절까지 남긴다.
- **반대 방향으로도** 요구사항이나 구현 하나를 선택해 연결된 동작 설명과 검증 사례를 찾는다. 명세와 관찰이 다르면 양쪽을 함께 보여 준다. 증거가 없는 연결은 미확인으로 표시한다.

처음 보는 사람을 두 그룹으로 나눠 한쪽에는 기존 자료를, 다른 쪽에는 같은 자료와 설명을 준다. 다음 세 과제의 **정답률, 근거를 찾기까지 걸린 시간, 근거 없이 단정한 횟수**를 비교한다.

1. ID가 −1일 때 어떤 결과가 나왔고 어느 단계에서 달라졌는가?
2. 사용자 부재 시 404가 정책상 필수라는 근거가 있는가?
3. 게시물을 미리 가져오면 실제 데이터베이스 응답이 빨라진다고 말할 수 있는가?

두 번째와 세 번째 질문에 “주어진 자료로 판단할 수 없다”고 근거와 함께 답할 수 있으면, 설명이 지식의 한계까지 전달한 것이다.

---

조사 범위는 공개 문서와 논문, AppMap과 Whyline 소스, AppMap의 예제 실행 JSON 네 개, Featureous의 FreeMind 기록 12개다. AppMap은 최상위 반환값과 호출 사건을 직접 대조했다. 네 도구를 설치하거나 예제 프로그램과 테스트를 다시 실행하지는 않았다.
