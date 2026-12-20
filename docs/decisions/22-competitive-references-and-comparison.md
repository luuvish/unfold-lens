# 22. 경쟁 도구 레퍼런스와 비교 계획

**상태: 공개 문서와 제공 예제 기준의 조사 기록. 동일 저장소에서 직접 돌린 비교 결과는 아직 없다.** [21. 기존 검증 실태와 공백 분석](21-verification-practice-review.md)의 범위와 함께 읽는다.

## 비교 질문

기존 Git 저장소에 남은 계획·명세·구현·검증 자료를 읽고, 현재 판본에서 무엇을 확인했다고 말할 수 있는가? 분석 대상에 새 테스트를 작성하거나 실행기를 구현하는 능력은 이번 비교에 넣지 않는다. 제품이 자체 검증을 실행하더라도, 평가할 부분은 이미 존재하는 근거의 반입·연결·판정이다.

## 직접 비교: 기존 저장소와 실행 근거

| 도구 | 공개 자료에서 확인한 기능 | Unfold Lens와 대조할 지점 |
| --- | --- | --- |
| [reqcov](https://github.com/marketplace/actions/reqcov-requirements-coverage) · [공개 보고서](https://antoine005.github.io/reqcov/) | Markdown·YAML·Doorstop·ReqIF에서 요구사항을 읽고 코드·시험의 ID 표시와 JUnit 결과를 연결한다. PR과 HTML 보고서를 제공하며, 변경 후 재확인되지 않은 요구사항과 Spec Kit의 기능별 ID 범위를 다룬다. | 가장 먼저 실행 비교할 대상. ID가 명시된 저장소에 붙이기 쉽다. 링크된 시험의 통과와 명세의 개별 조건을 실제로 확인했다는 판단을 어떻게 구별하는지 비교한다. |
| [reqthread](https://github.com/eggheadengineer/reqthread) · [패키지와 예제 안내](https://pypi.org/project/reqthread/) | 임베디드 소프트웨어용으로 요구사항 파일, `@satisfies`·`@verifies` 표시, JUnit·커버리지·SARIF를 읽어 해시가 있는 근거 묶음, 검사 결과, 독립 HTML 보고서를 만든다. 공개 C 예제가 있다. | 감사용 근거 반입·보존·내보내기의 비교 기준. 렌즈는 정해진 표시나 감사 양식을 적용하지 않은 저장소에서 어디까지 분석 가능한지도 비교한다. 해시는 자료의 동일성을 확인하는 수단이지, 테스트가 해당 조건을 검사했다는 증거는 아니다. |
| [OpenFastTrace](https://openfasttrace.itsallcode.org/user_guide/user_guide.html) · [에이전트 스킬](https://github.com/itsallcode/openfasttrace-ai-skills) | 명시적 요구사항 ID와 추적 관계를 점검한다. Reverse Specs 스킬은 기존 코드·문서·테스트에서 빠진 명세를 재구성하고 미결 질문을 남긴다. | 명시적 링크 검증과 미결 질문 목록을 참고한다. 렌즈에서는 코드에서 역으로 얻은 해석이 원래 명세로 바뀌지 않아야 한다. |

## 직접 비교: 관계 발견과 판본 변화

| 도구 | 공개 자료에서 확인한 기능 | Unfold Lens와 대조할 지점 |
| --- | --- | --- |
| [TraceRAG](https://github.com/SharminNusrat/TraceRAG) | 요구사항·설계 자료·UML·소스에서 임베딩으로 후보를 찾고, 모델이 연결 여부와 이유를 제시한다. GitHub 커밋으로 입력을 갱신하고 판본 사이의 유지·추가·미발견·끊어진 연결을 보고한다. | 태그 없는 자료의 후보 품질과 변경 설명에서 직접 비교할 연구 도구. 확인한 공개 설명에서는 CI 실행과 인수 조건 충족을 연결하는 흐름까지는 확인하지 못했다. |
| [SpecGuard](https://github.com/nandeshkanagaraju/specguard) | Markdown 규칙과 Python 코드를 연결해 원문 줄을 인용하고, 모델 재검토가 어긋나면 사람의 판단으로 넘긴다. 기본 오프라인 데모는 기록된 모델 응답을 사용한다. | ‘근거 있는 불일치’와 ‘판단 보류’의 비교 대상. 기본 데모와 실제 저장소에 모델을 연결한 결과를 구분한다. |
| [Traceboard](https://github.com/ghopgaurav/traceboard) · [공개 데모](https://ghopgaurav.github.io/traceboard/) | 통과한 시험이 이전 요구사항 판본에 연결됐으면 별도 상태로 표시한다. 바뀐 요구사항의 관련 시험과 감사용 자료를 제공한다. 예제 데이터 기반이며 저장소 수집기는 없다. | 오래된 근거를 초록불과 분리하는 표현을 참고한다. 판본 변경을 감지하는 것과 특정 조건에 기존 근거를 더 이상 적용할 수 없다고 판정하는 것은 따로 비교한다. |

## 상용 서비스와 인접 흐름

- [Jama Connect](https://www.jamasoftware.com/solutions/requirements-traceability/)와 [Polarion QA](https://www.siemens.com/en-us/products/polarion/qa/)는 요구사항 변경 영향과 검증 기록 추적, 감사 대응의 비교 기준이다. 기존 저장소를 별도 관리 체계로 옮기지 않고 읽는 경우와 비교한다.
- [Testmo](https://support.testmo.com/hc/en-us/articles/38037860810125-Requirements-Coverage-Traceability)는 Jira 요구사항, 테스트 케이스, 자동 실행 결과에서 검증 현황을 보고한다. 렌즈가 이미 있는 CI·테스트 관리 결과를 가져올 때 참고할 서비스다.
- [Spec Kit](https://github.github.com/spec-kit/reference/agentic-sdd.html)은 명세·계획·작업을 정리하고 구현 후 누락도 확인한다. 그대로 함께 사용할 수 있는 입력 흐름이다. 작업 체크 표시와 현재 판본의 인수 기준 확인은 별개다.
- [CodeRabbit](https://docs.coderabbit.ai/issues/pr-validation)은 연결된 이슈의 요구사항이 PR에서 빠졌는지 확인한다. [CodeScene](https://codescene.com/product/behavioral-code-analysis)은 변경 이력과 코드 건전성으로 유지보수 우선순위를 제시한다. 둘 다 릴리스의 조건별 확인 상태를 평가하는 도구와는 비교 질문이 다르다.

## 다음에 같은 자료로 비교하는 방법

먼저 **reqcov와 Unfold Lens에 같은 커밋과 기존 CI 결과**를 준다. 다음으로 조건별 판정은 SpecGuard, 태그 없는 관계 발견과 판본 비교는 TraceRAG, 보고서 반입과 근거 보존은 reqthread를 별도로 대조한다. 지원하지 않는 입력은 오답 대신 ‘미지원’으로 기록하고, 설정·태깅·수작업 연결에 걸린 시간을 함께 남긴다.

1. **태그 없는 동작:** 기존 문서와 코드가 있을 때 대응 후보를 찾는가? 명세가 없으면 구현에서 읽은 동작을 명세로 둔갑시키지 않는가?
2. **태그는 있고 시험은 통과하지만 조건은 빠짐:** 하나의 요구사항에 조건 둘을 고정한다. 기존 단언이 한 조건만 검사할 때, 두 조건 모두 확인했다고 잘못 표시하지 않는가?
3. **예전 판본만 초록:** 현재 기준이 달라졌다면 어느 판정을 왜 다시 봐야 하는가? 단순 문서 이동이나 오타 수정은 의미가 바뀐 경우와 구별되는가?
4. **실행 미확인:** 정의와 설정은 있지만 해당 커밋·환경의 실행 자료가 없을 때, 실행하지 않았다고 단정하지 않는가?
5. **독립 재검토:** 제3자 또는 다른 에이전트가 같은 결과 ID에서 기대 조건, 원문 단언, 수행 판본과 판단 이유를 찾을 수 있는가?

정확도는 검토자가 미리 표시한 조건별 답과 대조한다. 특히 **근거가 부족한데 ‘확인 완료’로 표시한 건수**, 놓친 공백, 처음 믿을 만한 판단까지 걸린 시간, 사람이 링크를 손본 시간을 따로 기록한다. 도구 목록은 시장 전체의 목록이나 기능 우위의 실증이 아니다. 핵심 가설은 **별도 작업 방식을 강제하지 않고 기존 자료에서 시작해, 확인한 조건과 남은 조건을 같은 근거로 재검토할 수 있다**는 것이다.
