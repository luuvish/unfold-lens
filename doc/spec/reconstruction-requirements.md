# 재작성 요구사항과 검증 조건

[재작성 계획](../milestones/reconstruction.md) · [인수 시험 정의](../milestones/reconstruction-checks.md) · [기준 실험 결과](../milestones/reconstruction-baseline.md)

2026-12-20 · **구현 대상 제안**. 아래 표는 작업과 검증 책임을 배정한다. 시험의 수행 여부와 결과는 작업별 기록에서 확인한다.

## 새 분석 모델의 독립 요구

기존 1차 명세에서 독립적으로 식별되지 않았던 요구에 `UL2-*` ID를 부여한다. 근거 문서는 각 조건의 상세 정의다.

| ID | 판본 | 작업 | 시험 | 요구와 근거 |
| --- | ---: | --- | --- | --- |
| UL2-ITEM-001 | 1 | RW-02 | AT-02 | 항목·그룹과 소속 이유를 독립적으로 식별한다. 같은 그룹에 속한 것만으로 항목 사이의 관계를 확정하지 않는다. [근거](analysis-records.md#2-자료에서-항목으로) |
| UL2-ITEM-002 | 1 | RW-02 | AT-02 | 이름·위치가 달라져도 동일성이 확인되면 ID를 보존한다. 분리·통합은 전후 항목과 판본을 연결한다. [근거](analysis-data.md#2-식별자와-출처) |
| UL2-ITEM-003 | 1 | RW-02 | AT-03 | 동일한 대상 커밋의 조사 결과를 각각 식별한다. 근거를 추가·정정해도 선행 결과의 인용을 재현할 수 있어야 한다. [근거](analysis-records.md#1-분석-결과를-구성하는-최소-정보) |
| UL2-ITEM-004 | 1 | RW-03 | AT-04 | 등록한 동작이 없어도 문서의 규칙, 코드와 시험 항목을 각각 조회하고 조건별로 확인한 관계와 후보를 구분한다. [근거](walkthrough.md#2-프로그램-분석기가-남길-내용) |
| UL2-ITEM-005 | 1 | RW-04 | AT-05 | 원래 번호와 문서·판본을 보존한다. 번호 없는 문장과 표의 행도 원문 위치를 가진 후보로 추출한다. [근거](analysis-data.md#항목을-나누는-기준) |
| UL2-ITEM-006 | 1 | RW-04 | AT-05 | 인터페이스와 처리 기능을 별도 항목으로 두고 조건별로 제공 선언·사용 코드·실제 노출과 호출을 구분한다. [근거](analysis-data.md#인터페이스와-기능의-구분) |
| UL2-ITEM-007 | 1 | RW-04 | AT-06 | 관계의 적용 조건과 근거가 바뀌면 영향을 받는 항목·판정·집계와 설명을 재검토한다. [근거](analysis-records.md#조건을-합치는-규칙) |
| UL2-CHECK-001 | 1 | RW-05 | AT-07 | 확인할 성질별로 검증 의무와 절차를 나눈다. 미검토·비적용·절차 미연결·수행 미확인·명시적 미실행을 구별한다. [근거](analysis-records.md#4-무엇을-검증해야-하는가) |
| UL2-CHECK-002 | 1 | RW-05 | AT-08 | 근거의 판본·환경과 적용 정책을 검토한다. 이전 판본의 판정은 보존하고 새 판본의 판정에는 적용 여부와 이유를 남긴다. [근거](analysis-records.md#5-무엇을-수행했고-어떤-결론을-내렸는가) |
| UL2-PLAN-001 | 1 | RW-06 | AT-09 | 목표·작업·결정 이력·인수 기준을 연계하고 대상 시점에 유효한 계획과 결정의 범위를 명시한다. [근거](analysis-records.md#7-개발-진행을-설명하는-기록) |
| UL2-PLAN-002 | 1 | RW-06 | AT-09 | 작업 보고와 완료 판단, 검증 단계별 진입 가능·수행·통과 여부를 구분한다. [근거](development-status.md#3-한-작업에서-나란히-볼-상태) |
| UL2-PLAN-003 | 1 | RW-06 | AT-10 | 각 지표의 집계 단위·분자·분모·제외와 미확인 사유를 보존한다. 분모를 모르는 비율은 계산하지 않는다. [근거](development-status.md#4-어떤-커버리지를-보여줄-것인가) |
| UL2-PERF-001 | 1 | RW-07 | AT-11 | 성능 요구와 개선 작업, 측정 계획의 지표·단위·측정 경계·부하·표본·집계 방법을 실제 수행과 대응시킨다. [근거](analysis-records.md#8-성능-요구조건과-측정-기록) |
| UL2-PERF-002 | 1 | RW-07 | AT-11 | 절대 한계와 기준 판본 대비 변화를 별도 판정하며 유효 측정 확보율과 조건 충족률을 구분한다. [근거](performance.md#판정과-후속-작업) |
| UL2-PERF-003 | 1 | RW-07 | AT-12 | 비교 조건 불일치와 표본 누락은 사유를 기록해 해당 판정에서 제외한다. 기준값 누락·0이면 증가율 판단만 보류한다. [근거](performance.md#3-무엇을-어떻게-측정하는가) |
| UL2-VIEW-001 | 1 | RW-08 | AT-13 | 여러 도구를 오가더라도 선택한 분석 결과 ID와 조건을 유지해 같은 근거·판정·미확인 범위를 설명한다. [근거](user-tools.md) |
| UL2-MOVE-001 | 1 | RW-09 | AT-15 | 1차 자료를 원본 보존 상태로 변환한다. 중복 처리 없이 원본 ID마다 변환·보류 사유를 남기고 기존 버전에서 다시 조회할 수 있어야 한다. [근거](../milestones/reconstruction-checks.md#4-기존-자료와-공개-규약의-전환) |

## 1차 명세에서 이어지는 조건

각 ID는 [조항별 검토](../decisions/18-requirements-review.md)에서 처리 근거와 1차 원문을 가리킨다. **적용 판본**은 재작성에서 채택할 때의 제안이다. 유지하는 조항은 같은 판본으로 두고 확장·재설계하는 조항은 판본을 하나 올린다. 보류 항목의 작업·시험 열은 기존 동작을 보호할 위치이며 새 환경 검증은 [후속 계획](../milestones/cross-os-and-ci-plan.md)과 [M6](../milestones/M6-stage2-extensions.md)에 남긴다.

각 행에는 대표 작업과 해당 인수 시험에서 추가로 대조할 조건을 하나씩 배정했다. 전체 조항 충족 여부를 판정할 때는 함께 연결한 원문의 세부 조건과 기존 회귀 시험도 검토한다. 1차 결과 재현에 사용하는 RW-01과 AT-01은 [기준 실험](../milestones/reconstruction-baseline.md)에서 별도 관리한다.

### 프로그램 분석기 — 항목·근거·관계의 표현 (17개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-DATA-002](../decisions/18-requirements-review.md#L22) | 1 | 유지 | 1 | RW-02 | AT-03 | 보존한 내용과 항목의 판본을 각각 대조한다 |
| [UL-DATA-003](../decisions/18-requirements-review.md#L23) | 1 | 유지 | 1 | RW-02 | AT-03 | 루트 이탈을 거부하고 원문 줄 구간을 검증한다 |
| [UL-DATA-005](../decisions/18-requirements-review.md#L24) | 1 | 확장 | 2 | RW-03 | AT-04 | 관계와 판정에서 자료의 위치와 관측 한계를 확인한다 |
| [UL-DATA-006](../decisions/18-requirements-review.md#L25) | 1 | 확장 | 2 | RW-05 | AT-07 | 각 방법의 기준과 전제·표본을 확인한다 |
| [UL-DATA-007](../decisions/18-requirements-review.md#L26) | 3 | 재설계 | 4 | RW-02 | AT-03 | 끊어진 참조와 근거 없는 관계를 거부한다 |
| [UL-DATA-008](../decisions/18-requirements-review.md#L27) | 1 | 재설계 | 2 | RW-03 | AT-04 | 양방향 조회의 관계 ID와 조건을 대조한다 |
| [UL-DATA-010](../decisions/18-requirements-review.md#L28) | 1 | 재설계 | 2 | RW-09 | AT-15 | 판본별 형식을 식별하고 변환 내역을 남긴다 |
| [UL-DATA-013](../decisions/18-requirements-review.md#L29) | 1 | 재설계 | 2 | RW-02 | AT-02 | 이름·그룹을 바꿔도 항목을 추적한다 |
| [UL-DATA-014](../decisions/18-requirements-review.md#L30) | 1 | 유지 | 1 | RW-05 | AT-07 | 미완성 증명과 실제 실행을 구분한다 |
| [UL-DATA-015](../decisions/18-requirements-review.md#L31) | 1 | 유지 | 1 | RW-02 | AT-03 | 손상된 자료를 공개하지 않는다 |
| [UL-DATA-016](../decisions/18-requirements-review.md#L32) | 1 | 확장 | 2 | RW-04 | AT-05 | 미조사와 범위 내 미발견을 분리한다 |
| [UL-DATA-018](../decisions/18-requirements-review.md#L33) | 1 | 재설계 | 2 | RW-09 | AT-15 | 이전 연결 ID와 변환 결과를 대응시킨다 |
| [UL-FEAT-002](../decisions/18-requirements-review.md#L34) | 1 | 확장 | 2 | RW-03 | AT-04 | 명세와 검증 양쪽에서 같은 구현 근거를 찾는다 |
| [UL-FEAT-005](../decisions/18-requirements-review.md#L35) | 1 | 유지 | 1 | RW-05 | AT-07 | 시험 판정과 기준값·요구조건의 충족을 구분한다 |
| [UL-FEAT-008](../decisions/18-requirements-review.md#L36) | 1 | 재설계 | 2 | RW-03 | AT-04 | 등록 동작이 없어도 세 영역에서 후보를 찾는다 |
| [UL-FEAT-009](../decisions/18-requirements-review.md#L37) | 1 | 확장 | 2 | RW-02 | AT-03 | 변경 전후 결과의 검토 이유를 확인한다 |
| [UL-COL-006](../decisions/18-requirements-review.md#L38) | 1 | 확장 | 2 | RW-04 | AT-05 | 예정 경로와 실제 읽은 자료를 대조한다 |

### 프로그램 분석기 — 수집과 실행 (25개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-ARCH-003](../decisions/18-requirements-review.md#L44) | 1 | 유지 | 1 | RW-03 | AT-04 | 정적 조사 중 실행기 호출이 없음을 확인한다 |
| [UL-ARCH-005](../decisions/18-requirements-review.md#L45) | 1 | 확장 | 2 | RW-04 | AT-05 | 수집기와 원본 위치별로 후보를 식별한다 |
| [UL-ARCH-010](../decisions/18-requirements-review.md#L46) | 1 | 유지 | 1 | RW-05 | AT-07 | 도구 실패와 시험 실패를 분리하고 훼손 시 중단한다 |
| [UL-ARCH-011](../decisions/18-requirements-review.md#L47) | 1 | 유지 | 1 | RW-04 | AT-05 | 도구 부재 시 남은 조사 범위를 확인한다 |
| [UL-ARCH-016](../decisions/18-requirements-review.md#L48) | 1 | 재설계 | 2 | RW-04 | AT-05 | 플러그인의 판본·후보 제공 권한을 검증한다 |
| [UL-FEAT-001](../decisions/18-requirements-review.md#L49) | 1 | 유지 | 1 | RW-05 | AT-07 | 수행 출처와 관측 한계를 구분한다 |
| [UL-FEAT-006](../decisions/18-requirements-review.md#L50) | 1 | 유지 | 1 | RW-05 | AT-08 | 다른 대상·판본의 자료를 무조건 적용하지 않는다 |
| [UL-RUN-001](../decisions/18-requirements-review.md#L51) | 1 | 유지 | 1 | RW-05 | AT-07 | 직접 실행과 반입 경로의 시험 판정 규칙을 대조한다 |
| [UL-RUN-002](../decisions/18-requirements-review.md#L52) | 1 | 유지 | 1 | RW-05 | AT-07 | 실행 전후 환경과 통신·산출물 회수를 확인한다 |
| [UL-RUN-003](../decisions/18-requirements-review.md#L53) | 1 | 유지 | 1 | RW-05 | AT-07 | 컨테이너의 대상·산출물 마운트 권한을 대조한다 |
| [UL-RUN-004](../decisions/18-requirements-review.md#L54) | 1 | 보류 | 보류 | RW-05 | AT-07 | M6 원격·VM 실행 재개 시 전송·중계·회수·정리를 실험한다 |
| [UL-RUN-005](../decisions/18-requirements-review.md#L55) | 1 | 유지 | 1 | RW-05 | AT-08 | 손상된 묶음·경로 이탈·환경 누락을 거부한다 |
| [UL-RUN-006](../decisions/18-requirements-review.md#L56) | 1 | 유지 | 1 | RW-05 | AT-07 | 이미지 식별자와 에뮬레이션·망 격리 여부를 확인한다 |
| [UL-RUN-007](../decisions/18-requirements-review.md#L57) | 1 | 유지 | 1 | RW-05 | AT-07 | 시간 초과의 중단 사유를 보존한다 |
| [UL-TOOL-001](../decisions/18-requirements-review.md#L58) | 1 | 유지 | 1 | RW-05 | AT-07 | 분석 도구 설치 전후 대상 의존성을 대조한다 |
| [UL-TOOL-002](../decisions/18-requirements-review.md#L59) | 1 | 유지 | 1 | RW-05 | AT-07 | 선언한 환경 우선순위와 선택 결과를 대조한다 |
| [UL-TOOL-003](../decisions/18-requirements-review.md#L60) | 2 | 유지 | 2 | RW-05 | AT-07 | 언어별 캐시·빌드 산출물과 기존 파일을 구별한다 |
| [UL-TOOL-004](../decisions/18-requirements-review.md#L61) | 1 | 유지 | 1 | RW-05 | AT-07 | 도구 설치 시 캐시 위치와 버전·체크섬을 검증한다 |
| [UL-TOOL-005](../decisions/18-requirements-review.md#L62) | 1 | 유지 | 1 | RW-05 | AT-08 | 실행 환경과 잠금 파일 해시를 대조한다 |
| [UL-COL-001](../decisions/18-requirements-review.md#L63) | 1 | 확장 | 2 | RW-04 | AT-05 | 기호·참조의 탐색 단계와 한계를 확인한다 |
| [UL-COL-002](../decisions/18-requirements-review.md#L64) | 1 | 유지 | 1 | RW-05 | AT-07 | 관찰에서 원래 산출물과 사건 위치로 복귀한다 |
| [UL-COL-003](../decisions/18-requirements-review.md#L65) | 1 | 유지 | 1 | RW-05 | AT-07 | 관찰된 사건 순서와 추론을 분리한다 |
| [UL-COL-004](../decisions/18-requirements-review.md#L66) | 1 | 확장 | 2 | RW-05 | AT-07 | 증명 대상과 전제를 평가·실행 기록과 구별한다 |
| [UL-COL-005](../decisions/18-requirements-review.md#L67) | 2 | 재설계 | 3 | RW-04 | AT-05 | 허용한 플러그인과 API 판본만 사용한다 |
| [UL-COL-007](../decisions/18-requirements-review.md#L68) | 1 | 유지 | 1 | RW-05 | AT-07 | 시나리오 간 계측 기록이 섞이지 않는지 확인한다 |

### 프로그램 분석기 — 데이터 보존과 변경 (15개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-ARCH-004](../decisions/18-requirements-review.md#L74) | 1 | 유지 | 1 | RW-02 | AT-03 | 원본 보호 및 공통 저장소 검사를 적용한다 |
| [UL-ARCH-013](../decisions/18-requirements-review.md#L75) | 1 | 유지 | 1 | RW-02 | AT-03 | 동시 쓰기와 중단 중에 부분 파일을 공개하지 않는다 |
| [UL-ARCH-015](../decisions/18-requirements-review.md#L76) | 1 | 유지 | 1 | RW-02 | AT-03 | 호스트 경로와 기록용 경로를 구분한다 |
| [UL-DATA-001](../decisions/18-requirements-review.md#L77) | 1 | 재설계 | 2 | RW-09 | AT-15 | 새 저장 영역에서 기존 자료를 덮어쓰지 않는다 |
| [UL-DATA-004](../decisions/18-requirements-review.md#L78) | 1 | 유지 | 1 | RW-05 | AT-08 | 기록된 환경의 허용 키와 민감값 누출을 검사한다 |
| [UL-DATA-011](../decisions/18-requirements-review.md#L79) | 1 | 확장 | 2 | RW-05 | AT-07 | 검증 방법별 입력과 실행 환경을 구분한다 |
| [UL-DATA-017](../decisions/18-requirements-review.md#L80) | 1 | 확장 | 2 | RW-09 | AT-15 | 반입할 자료의 전체 목록과 참조를 대조한다 |
| [UL-INC-001](../decisions/18-requirements-review.md#L81) | 1 | 확장 | 2 | RW-04 | AT-06 | 의미·근거 변경의 영향 범위를 확인한다 |
| [UL-INC-002](../decisions/18-requirements-review.md#L82) | 1 | 유지 | 1 | RW-02 | AT-03 | 같은 커밋에 보고서를 추가한 뒤 이전 결과를 다시 연다 |
| [UL-INC-003](../decisions/18-requirements-review.md#L83) | 1 | 재설계 | 2 | RW-04 | AT-06 | 이동·분리·통합과 정적 자료 재사용을 구분한다 |
| [UL-INC-005](../decisions/18-requirements-review.md#L84) | 1 | 유지 | 1 | RW-05 | AT-08 | 과거 관찰을 새 판본의 수행으로 표시하지 않는다 |
| [UL-SAFE-001](../decisions/18-requirements-review.md#L85) | 1 | 유지 | 1 | RW-02 | AT-03 | 중단 후에도 기존 추적·미추적 파일이 보존된다 |
| [UL-SAFE-002](../decisions/18-requirements-review.md#L86) | 1 | 확장 | 2 | RW-05 | AT-08 | 민감값이 설명·로그·내보내기에 남지 않도록 검사한다 |
| [UL-SAFE-003](../decisions/18-requirements-review.md#L87) | 1 | 유지 | 1 | RW-05 | AT-07 | 빌드·시험 전후 잠금 파일이 일치한다 |
| [UL-SAFE-005](../decisions/18-requirements-review.md#L88) | 1 | 유지 | 1 | RW-04 | AT-05 | 대상 프로젝트의 플러그인을 자동 실행하지 않는다 |

### 프로그램 현황판 — 설명과 근거 탐색 (22개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-ARCH-006](../decisions/18-requirements-review.md#L94) | 1 | 유지 | 1 | RW-08 | AT-13 | 설명에서 구조화한 관계와 근거로 복귀한다 |
| [UL-ARCH-009](../decisions/18-requirements-review.md#L95) | 1 | 유지 | 1 | RW-08 | AT-14 | 조회 중 실행과 쓰기가 없는지 확인한다 |
| [UL-ARCH-012](../decisions/18-requirements-review.md#L96) | 1 | 유지 | 1 | RW-08 | AT-14 | 원문 조회가 요청한 구간에 한정된다 |
| [UL-FEAT-003](../decisions/18-requirements-review.md#L97) | 1 | 확장 | 2 | RW-08 | AT-13 | 최초 관측 차이와 원인 가설을 구분한다 |
| [UL-FEAT-004](../decisions/18-requirements-review.md#L98) | 1 | 확장 | 2 | RW-08 | AT-13 | 관찰에서 조건별 요구와 한계를 찾는다 |
| [UL-FEAT-007](../decisions/18-requirements-review.md#L99) | 1 | 확장 | 2 | RW-08 | AT-13 | 항목·그룹·조건별 차이를 대조한다 |
| [UL-DATA-009](../decisions/18-requirements-review.md#L100) | 2 | 확장 | 3 | RW-08 | AT-13 | 문장과 표의 근거 또는 미확인 이유를 확인한다 |
| [UL-DATA-012](../decisions/18-requirements-review.md#L101) | 1 | 확장 | 2 | RW-08 | AT-13 | 그래프의 선을 관계와 원문으로 추적한다 |
| [UL-DATA-019](../decisions/18-requirements-review.md#L102) | 1 | 유지 | 1 | RW-08 | AT-14 | 바이너리 조회 시 요약과 위치만 제공한다 |
| [UL-EXP-001](../decisions/18-requirements-review.md#L103) | 1 | 유지 | 1 | RW-08 | AT-13 | 질문별 설명에서 지지·반박 근거를 함께 찾는다 |
| [UL-EXP-003](../decisions/18-requirements-review.md#L104) | 1 | 확장 | 2 | RW-08 | AT-13 | 근거의 종류와 검증 방법을 구분한다 |
| [UL-EXP-004](../decisions/18-requirements-review.md#L105) | 1 | 유지 | 1 | RW-08 | AT-13 | 비교 조건과 달라진 지점·결과를 확인한다 |
| [UL-EXP-005](../decisions/18-requirements-review.md#L106) | 2 | 확장 | 3 | RW-08 | AT-13 | 판본·방향·대상이 모순되는 설명을 검출한다 |
| [UL-EXP-006](../decisions/18-requirements-review.md#L107) | 1 | 재설계 | 2 | RW-08 | AT-13 | 스킬별 표현을 바꾸어도 같은 근거를 인용한다 |
| [UL-EXP-007](../decisions/18-requirements-review.md#L108) | 1 | 확장 | 2 | RW-08 | AT-13 | 관측하지 않은 사건의 부재를 단정하지 않는다 |
| [UL-UI-001](../decisions/18-requirements-review.md#L109) | 1 | 재설계 | 2 | RW-08 | AT-13 | 정적 리포트와 API의 결과 ID를 대조한다 |
| [UL-UI-002](../decisions/18-requirements-review.md#L110) | 1 | 확장 | 2 | RW-08 | AT-13 | 미연결 항목과 그룹에서 탐색을 시작한다 |
| [UL-UI-003](../decisions/18-requirements-review.md#L111) | 2 | 확장 | 3 | RW-08 | AT-13 | 수행 미확인과 미실행을 구별한다 |
| [UL-UI-004](../decisions/18-requirements-review.md#L112) | 1 | 확장 | 2 | RW-08 | AT-13 | 공유 코드의 소속과 호출자를 찾는다 |
| [UL-UI-005](../decisions/18-requirements-review.md#L113) | 1 | 재설계 | 2 | RW-08 | AT-14 | 서버 없이 설명을 조회하고 HTTP는 읽기 전용으로 제공한다 |
| [UL-UI-006](../decisions/18-requirements-review.md#L114) | 1 | 유지 | 1 | RW-08 | AT-14 | 요청한 근거 구간과 정적 리포트 인용을 대조한다 |
| [UL-UI-007](../decisions/18-requirements-review.md#L115) | 1 | 유지 | 1 | RW-08 | AT-14 | 루프백 기본값과 HTTP 쓰기 거부를 확인한다 |

### 사용자 도구 — 요청과 응답 (13개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-FEAT-010](../decisions/18-requirements-review.md#L121) | 1 | 확장 | 2 | RW-08 | AT-14 | 실행 환경이 없어도 이미 저장한 결과를 읽는다 |
| [UL-CLI-001](../decisions/18-requirements-review.md#L122) | 2 | 재설계 | 3 | RW-08 | AT-14 | 기존 11개 명령의 인수와 새 요청을 구분한다 |
| [UL-CLI-002](../decisions/18-requirements-review.md#L123) | 1 | 유지 | 1 | RW-08 | AT-14 | 종료 코드와 단일 JSON 출력을 확인한다 |
| [UL-CLI-003](../decisions/18-requirements-review.md#L124) | 1 | 유지 | 1 | RW-08 | AT-14 | 실행 수집 전 대상 커밋과 트리 상태를 검사한다 |
| [UL-CLI-004](../decisions/18-requirements-review.md#L125) | 1 | 유지 | 1 | RW-08 | AT-14 | 무결성 위반 시 중단과 변경 경로를 확인한다 |
| [UL-CLI-005](../decisions/18-requirements-review.md#L126) | 1 | 유지 | 1 | RW-08 | AT-14 | 대화 없이 자동화 요청을 재현한다 |
| [UL-CLI-006](../decisions/18-requirements-review.md#L127) | 1 | 유지 | 1 | RW-08 | AT-14 | 표준 출력과 진단 스트림을 분리한다 |
| [UL-CLI-007](../decisions/18-requirements-review.md#L128) | 1 | 유지 | 1 | RW-08 | AT-14 | 작업 트리의 변경과 과거 결과 조회를 분리한다 |
| [UL-CLI-008](../decisions/18-requirements-review.md#L129) | 1 | 유지 | 1 | RW-08 | AT-14 | 검토 성공과 엄격 모드의 불충족 종료를 구별한다 |
| [UL-CLI-009](../decisions/18-requirements-review.md#L130) | 1 | 재설계 | 2 | RW-03 | AT-04 | 사용자가 검토한 관계와 수정 사유를 추적한다 |
| [UL-EXP-002](../decisions/18-requirements-review.md#L131) | 1 | 재설계 | 2 | RW-08 | AT-13 | 분석·조회·설명의 요청과 응답을 구분한다 |
| [UL-INC-004](../decisions/18-requirements-review.md#L132) | 1 | 재설계 | 2 | RW-08 | AT-13 | 판본 및 환경 비교의 차이를 설명한다 |
| [UL-SAFE-004](../decisions/18-requirements-review.md#L133) | 1 | 보류 | 보류 | RW-08 | AT-14 | Windows 실환경 확보 시 긴 경로와 캐시·진단을 재검사한다 |

### 공통 — 구현과 수용 기준 (10개)

| 1차 조항 | 판본 | 제안 | 적용 판본 | 작업 | 시험 | 대조할 조건 |
| --- | ---: | --- | ---: | --- | --- | --- |
| [UL-ARCH-001](../decisions/18-requirements-review.md#L139) | 1 | 유지 | 1 | RW-09 | AT-16 | 호스트별 실제 타입 검사·빌드 환경을 기록한다 |
| [UL-ARCH-002](../decisions/18-requirements-review.md#L140) | 1 | 확장 | 2 | RW-04 | AT-06 | 같은 입력을 다시 조사해 의미상 결과를 대조한다 |
| [UL-ARCH-007](../decisions/18-requirements-review.md#L141) | 1 | 재설계 | 2 | RW-09 | AT-16 | 의존성 검사로 순환과 경계 위반을 찾는다 |
| [UL-ARCH-008](../decisions/18-requirements-review.md#L142) | 2 | 재설계 | 3 | RW-09 | AT-16 | 잠금 파일로 설치 후 각 패키지의 공개 진입점을 확인한다 |
| [UL-ARCH-014](../decisions/18-requirements-review.md#L143) | 1 | 유지 | 1 | RW-09 | AT-16 | 셸 없는 인자 전달과 플랫폼 차이를 확인한다 |
| [UL-ACC-001](../decisions/18-requirements-review.md#L144) | 3 | 확장 | 4 | RW-03 | AT-04 | 연결 확실성과 조사·수행 상태를 구분해 양방향 조회한다 |
| [UL-ACC-002](../decisions/18-requirements-review.md#L145) | 1 | 보류 | 보류 | RW-09 | AT-16 | 추가 OS와 CI 재개 시 호스트별 결정성을 대조한다 |
| [UL-ACC-003](../decisions/18-requirements-review.md#L146) | 1 | 확장 | 2 | RW-09 | AT-16 | 자체 저장소와 공개 예제의 연결·미연결을 대조한다 |
| [UL-ACC-004](../decisions/18-requirements-review.md#L147) | 1 | 유지 | 1 | RW-02 | AT-03 | 파일 변조·예외 경로 보존과 도구 격리를 회귀 시험한다 |
| [UL-ACC-005](../decisions/18-requirements-review.md#L148) | 1 | 확장 | 2 | RW-08 | AT-13 | 설명 검증과 API·리포트의 판정 일치를 확인한다 |
