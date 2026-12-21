# Unfold Lens 문서 안내

Unfold Lens는 **현재 개발된 프로그램의 상태**를 진단합니다. [제품 역할과 진단 요구](spec/README.md#프로그램-상태-진단)에서 조사할 내용을, [구현 점검과 개발 순서](milestones/program-diagnosis.md)에서 현재 확인한 기능과 남은 작업을 구분해 볼 수 있습니다. 사용 방법은 [분석 CLI와 웹 조회](spec/analysis-cli.md)를 참고합니다.

| 순서 | 문서 | 다루는 질문 |
| --- | --- | --- |
| 1 | [프로그램 분석의 필수 개념](spec/analysis-data.md) | 명세·구현·검증에서 무엇을 구별해 식별하고 연결하는가? |
| 2 | [분석 데이터 명세](spec/analysis-records.md) | 결과에 항상 필요한 정보는 무엇이며 근거가 있을 때만 남길 기록은 무엇인가? |
| 3 | [출고 규칙 사례](spec/walkthrough.md) | 한 규칙을 항목부터 의무·절차·관찰·판정까지 어떻게 추적하는가? |
| 4 | [개발 진행과 검증 커버리지](spec/development-status.md) | 계획한 범위 중 무엇을 구현했고 어떤 검증이 남았는가? 수치의 분모는 무엇인가? |
| 5 | [출고 사례의 개발 현황 비교](spec/walkthrough.md#6-계획과-대조한-개발-현황) | 프로그램은 그대로인데 시험 보고서 한 건이 추가되면 어떤 판정과 수치가 바뀌는가? |
| 6 | [성능 요구조건과 측정에 따른 검증](spec/performance.md) | 응답 시간의 한계를 지켜도 이전 판본보다 느려진 경우에는 어떻게 판단하는가? |

개발 진행에 필요한 여섯 개념은 [정의와 구분](spec/analysis-data.md#기획과-개발-진행은-어디에-속하는가), [기록할 정보](spec/analysis-records.md#7-개발-진행을-설명하는-기록), [완료 판단과 검증 단계](spec/development-status.md#3-한-작업에서-나란히-볼-상태) 순서로 확인할 수 있습니다.

성능 분석은 [지표와 요구조건의 의미](spec/analysis-data.md#6-성능-요구조건과-측정), [측정 계획과 수행에 남길 정보](spec/analysis-records.md#8-성능-요구조건과-측정-기록), [측정값과 판정 사례](spec/performance.md#측정-기록과-계산)를 함께 읽습니다.

## 1. 세 부분으로 읽기

[전체 구조](spec/README.md)는 세 부분이 분석 요청, 분석 결과, 설명을 어떻게 주고받는지 보여줍니다.

[인터페이스와 기능의 구분](spec/analysis-data.md#인터페이스와-기능의-구분)에서는 구성 요소가 제공하거나 사용하는 접점과 LSP·MCP 같은 통신 규약을 구분합니다.

| 관심 있는 질문 | 먼저 읽을 문서 | 살펴볼 내용 |
| --- | --- | --- |
| 프로그램에서 무엇을 찾아 어떻게 연결하는가? | [프로그램 분석기](spec/analyzer.md) | 분석 스킬, 도구, 문서별 항목 추출, ID와 그룹, 근거와 판정 |
| 복잡한 관계를 어떻게 이해하는가? | [프로그램 현황판](spec/dashboard.md) | 구성과 역할, 질문별 설명, 그래프, 테이블 뷰, 원본 탐색 |
| 분석을 요청하고 결과를 어떻게 이용하는가? | [사용자 도구](spec/user-tools.md) | CLI, 웹 서버, 스킬의 사용 흐름과 조회·실행 경계 |

## 2. 재구성의 근거와 진행 순서

| 상태 | 문서 | 쓰임 |
| --- | --- | --- |
| 기본 방향 확정 | [16. 기본 개념과 용어](decisions/16-program-analysis-and-explanation.md) | 대상 프로그램을 보는 세 관점과 Unfold Lens의 세 부분을 구분합니다. |
| 상세 설계 제안 | [전체 구조](spec/README.md) · [분석 데이터 명세](spec/analysis-records.md) | 세 부분의 책임과 분석 결과에 담을 정보를 검토합니다. |
| 기존 구현 검토 | [17. 코드와 실행 사례](decisions/17-implementation-review.md) | 코드에서 읽은 책임, 실제 관찰한 결과, 설계 판단을 구분합니다. |
| 변경 방향 제안 | [18. 기존 명세 102개 조항](decisions/18-requirements-review.md) | 원문과 판본별로 유지·확장·재설계·보류 이유를 확인합니다. |
| 사례 검토 | [19. 비공개 프로젝트 사례로 검토한 분석 모델](decisions/19-program-analysis-case-study.md) | 접점의 제공 조건, 검증 의무, 과거 시험 결과를 현재 판본에 적용하는 기준을 검토합니다. |
| 기능 평가 | [20. 두 프로젝트로 검토한 개발 현황과 검증 커버리지](decisions/20-development-status-review.md) | 실제 기획·코드·검증 자료를 대조하고 1차 구현의 문서 수집과 현황판 조회 결과를 확인합니다. |
| 보강 제안 | [21. 기존 검증 실태와 공백 분석](decisions/21-verification-practice-review.md) | 검증 방식·정의·실제 수행·확인 조건을 나누고, 근거가 부족한 범위를 보고합니다. |
| 비교 조사 | [22. 경쟁 도구 레퍼런스와 비교 계획](decisions/22-competitive-references-and-comparison.md) | 기존 저장소와 실행 기록을 다루는 도구·서비스를 비교하고 동일 자료 평가 기준을 정리합니다. |
| 구현 점검과 계획 | [프로그램 상태 진단](milestones/program-diagnosis.md) | 18~22번 문서의 적용 범위, 두 커밋의 관찰 결과, 개발 순서와 [구현 및 시험 결과](milestones/program-diagnosis.md#5-개발-결과)를 정리합니다. |
| 세부 요구안 | [검증 현황과 커밋별 변경 추적 요구사항](spec/verification-practice.md) | 검증 방식별·요구조건별로 공백을 판단하는 기준을 정리합니다. |
| 세부 구현안 | [검증 현황과 커밋별 변경 추적 구현 계획](milestones/verification-practice.md) | 직접 실행 경로 제거부터 검증 현황 조회와 브랜치 자동 갱신까지 VP-00~07의 작업과 VT-00~14의 인수 기준을 확인합니다. |
| 구현 계획 | [재작성 구현 계획](milestones/reconstruction.md) | 기존 패키지별 변경 범위와 재사용 후보, RW-01~09의 선행 조건과 산출물을 확인합니다. |
| 검증 계획 | [인수 시험과 전환 계획](milestones/reconstruction-checks.md) | 첫 구현 작업, 인수 시험 16개의 입력과 기대 결과, 분석 결과 형식과 조회 범위을 확인합니다. |
| 요구사항 대응 | [기존 102개 조항과 신규 17개 요구](spec/reconstruction-requirements.md) | 작업과 인수 시험을 원래 조항까지 추적합니다. |
| 사용 가능 | [분석 CLI와 웹](spec/analysis-cli.md) · [평가 입력 규약](spec/evaluation-input.md) | 저장한 결과를 조회하고 검토와 실측을 반입합니다. |
| 실행 기록 | [조사 기준](milestones/reconstruction-baseline.md) · [구현과 검증](milestones/reconstruction-progress.md) | 출고 사례와 자체 분석에서 확인한 근거와 남은 일을 살펴봅니다. |
| 언어별 검증 | [언어 지원과 실행 경로](milestones/language-transition.md) | JavaScript·TypeScript·Rust·Lean·Python의 정적 분석과 명시적 수행의 범위를 구분합니다. |

## 3. 설계와 검증 이력

[작업별 진행 기록](milestones/README.md)과 [요구사항 추적표](spec/reconstruction-requirements.md)에서 각 작업의 근거를 확인합니다. 초기 명세와 M1~M6은 당시 설계와 검증 범위를 기록한 자료입니다. 현재 지원하는 명령과 입력 형식은 [분석 CLI](spec/analysis-cli.md)와 [평가 입력](spec/evaluation-input.md)을 따릅니다.

## 4. 배경과 결정 이력

[시작 동기](origins/01-project-motivation.md)와 [선행 사례 분석](origins/02-prior-art-review.md)은 프로젝트 초기의 기록입니다. 아래 결정은 당시의 선택과 제약을 설명합니다.

| 주제 | 기록 |
| --- | --- |
| 분석과 근거 | [00 분석·근거·검증](decisions/00-analysis-evidence-and-verification.md) · [01 REA](decisions/01-rea-result-format.md) · [02 근거 형식](decisions/02-evidence-source-formats.md) · [03 대상과 기록](decisions/03-target-constraints.md) |
| 추적과 검토 | [04 실행 추적](decisions/04-execution-trace-tools.md) · [05 레코드](decisions/05-record-format.md) · [06 동작 연결](decisions/06-behavior-review-core.md) · [07 코어 규칙](decisions/07-core-input-output-and-link-rules.md) |
| 실행과 저장 | [08 실행 환경](decisions/08-execution-environments-and-runners.md) · [09 패키징](decisions/09-monorepo-and-packaging.md) · [10 CLI와 동작 식별](decisions/10-cli-and-behavior-identity.md) · [11 스키마와 저장](decisions/11-schemas-and-review-storage.md) |
| 확장과 설명 | [12 플러그인과 탐색](decisions/12-plugins-and-implementation-search.md) · [13 설명과 탐색 API](decisions/13-explanation-skills-and-explorer-api.md) · [14 증분 비교와 경로](decisions/14-incremental-diff-and-windows-paths.md) · [15 구현 전 보강](decisions/15-pre-implementation-spec-hardening.md) |

새 결정과 검토 근거는 [decisions/](decisions/)에, 제품 구조와 명세는 [spec/](spec/)에, 계획과 실제 수행 기록은 [milestones/](milestones/)에 둡니다. [origins/](origins/)는 초기 기록으로 보존합니다.
