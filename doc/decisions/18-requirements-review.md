# 1차 명세 102개 조항의 재검토

2026-12-20 · [1차 명세](../spec/README.md#기존-구현의-명세) 6편을 커밋 `362d738` 기준으로 검토했다. 아래는 [구현 검토](17-implementation-review.md)와 [새 구조](../spec/README.md)에 따른 **설계 제안**이다. 각 행의 링크는 기존 원문, 판본은 당시의 의미를 가리킨다. 조항의 구현 여부나 시험 통과를 집계한 표가 아니다.

## 검토 기준

각 조항을 주로 다룰 곳에 한 번씩 배치했다. 여러 부분이 함께 지킬 규칙은 아래에 명시한 취지와 [전환 계획](../milestones/reconstruction.md)을 함께 적용한다.

| 제안 | 조항 수 | 판단 기준 |
| --- | ---: | --- |
| 유지 | 51 | 책임을 다시 나누어도 보호할 의미와 검증 기준이 같다. |
| 확장 | 29 | 기존 의미는 유효하지만 항목, 적용 범위 또는 검증 사례를 더해야 한다. |
| 재설계 | 19 | 동작 중심 모델이나 특정 인터페이스에 결합된 부분을 다시 정의해야 한다. |
| 보류 | 3 | 원래의 확장·실환경 검증 계획에 남긴다. 기존 보호 규칙은 계속 적용한다. |

기존 조항만 분류하면 새 구조에서 빠지는 일이 있다. **문서별 항목 추출, 항목과 그룹의 독립적인 식별, 그룹 소속과 관계의 분리, 여러 검증 방법, 동작 등록 전의 탐색, 분석 시점별 재현**은 [분석 데이터](../spec/analysis-data.md)와 [출고 사례](../spec/walkthrough.md)에서 별도로 다룬다. 의미 변경이 확정되면 판본을 올리고, 독립된 새 요구는 별도 ID를 부여한다.

## 프로그램 분석기 — 항목·근거·관계의 표현 (17개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-DATA-002](../spec/03-data-and-schema.md#L345) | 1 | 유지 | 내용으로 식별한 불변 근거는 보존한다. 내용이 바뀌어도 같은 항목인지 추적할 별도 항목 ID가 필요하다. |
| [UL-DATA-003](../spec/03-data-and-schema.md#L346) | 1 | 유지 | 경로가 대상 밖으로 벗어나지 않도록 검사하고 원문 줄 범위를 일관되게 해석한다. |
| [UL-DATA-005](../spec/03-data-and-schema.md#L348) | 1 | 확장 | 출처와 관측 한계를 항목·관계·판정에서도 같은 근거 ID로 참조한다. |
| [UL-DATA-006](../spec/03-data-and-schema.md#L349) | 1 | 확장 | 시험 판정의 조건과 기준에 검사 결과, 증명 전제, 감사 표본을 더한다. |
| [UL-DATA-007](../spec/03-data-and-schema.md#L350) | 3 | 재설계 | 동작에 붙는 연결의 유효성 검사에서 항목 간 관계의 양 끝, 종류와 근거 검사로 넓힌다. |
| [UL-DATA-008](../spec/03-data-and-schema.md#L351) | 1 | 재설계 | 명세 역색인을 모든 항목에 적용하고, 양쪽 조회에서 동일한 관계 ID와 환경을 보여준다. |
| [UL-DATA-010](../spec/03-data-and-schema.md#L353) | 1 | 재설계 | 버전 표시는 유지하되 기존 파일 분리와 새 항목·그룹·수행 이력 간 변환을 정의한다. |
| [UL-DATA-013](../spec/03-data-and-schema.md#L356) | 1 | 재설계 | 동작 슬러그는 이전 결과를 찾는 별칭으로 보존한다. 항목 ID는 이름·소속 그룹과 독립시킨다. |
| [UL-DATA-014](../spec/03-data-and-schema.md#L357) | 1 | 유지 | 증명 전제와 미완료 상태를 보존하고 실행 결과의 근거와 구분한다. |
| [UL-DATA-015](../spec/03-data-and-schema.md#L358) | 1 | 유지 | 저장된 근거 ID를 재검사하고 손상 자료는 관계 확정에 사용하지 않는다. |
| [UL-DATA-016](../spec/03-data-and-schema.md#L359) | 1 | 확장 | 구현 탐색 범위에 적용한 미조사·미발견 구분을 명세·검증과 관계 조사에도 적용한다. |
| [UL-DATA-018](../spec/03-data-and-schema.md#L361) | 1 | 재설계 | 출발점이 동작으로 고정된 연결 ID를 대신할 안정적인 관계 ID를 설계하고 기존 ID를 추적한다. |
| [UL-FEAT-002](../spec/02-features-and-cli.md#L25) | 1 | 확장 | 명세와 동작의 양방향 탐색을 임의의 항목에서 시작하도록 넓힌다. 미확인 상태는 따로 유지한다. |
| [UL-FEAT-005](../spec/02-features-and-cli.md#L28) | 1 | 유지 | 시험 통과·기준값 일치·요구사항 충족은 각각 비교 기준을 보존한다. |
| [UL-FEAT-008](../spec/02-features-and-cli.md#L31) | 1 | 재설계 | 진입점에서 찾은 동작 후보 외에 문서별 항목·구성 요소·검증 항목을 서로 독립적으로 등록한다. |
| [UL-FEAT-009](../spec/02-features-and-cli.md#L32) | 1 | 확장 | 추가·정정 이력과 각 시점의 판단을 항목·그룹·관계에 대해서도 보존한다. |
| [UL-COL-006](../spec/04-collectors-and-runners.md#L156) | 1 | 확장 | 탐색 계획과 실제 조사 범위를 동작이 없는 항목에도 연결한다. |

## 프로그램 분석기 — 수집과 실행 (25개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-ARCH-003](../spec/01-system-architecture.md#L283) | 1 | 유지 | 외부 도구 실행과 분석 판단을 분리해 정적 조사만으로도 결과를 만들 수 있게 한다. |
| [UL-ARCH-005](../spec/01-system-architecture.md#L285) | 1 | 확장 | 공통 근거 형식을 유지하고 원본 ID와 항목 후보를 제공하는 수집 경로를 추가한다. |
| [UL-ARCH-010](../spec/01-system-architecture.md#L290) | 1 | 유지 | 도구 실패, 대상 시험 실패, 원본 훼손을 구분한다. 결과의 사용 가능 여부도 구분한다. |
| [UL-ARCH-011](../spec/01-system-architecture.md#L291) | 1 | 유지 | 실행 수단이 없어도 가능한 분석을 하고 대체 수단과 남은 한계를 기록한다. |
| [UL-ARCH-016](../spec/01-system-architecture.md#L296) | 1 | 재설계 | 기존 플러그인의 호환 여부를 확인할 수 있도록 근거·후보 생성과 최종 관계 확정 권한을 구분한다. |
| [UL-FEAT-001](../spec/02-features-and-cli.md#L24) | 1 | 유지 | 정적 조사·반입·대리 실행·대상 실행의 출처와 한계를 보존한다. |
| [UL-FEAT-006](../spec/02-features-and-cli.md#L29) | 1 | 유지 | 외부 증거의 버전과 무결성을 검사한 뒤 해당 분석 결과에만 더한다. |
| [UL-RUN-001](../spec/04-collectors-and-runners.md#L129) | 1 | 유지 | 로컬·반입·컨테이너 실행 방식을 분석 도구의 선택으로 둔다. |
| [UL-RUN-002](../spec/04-collectors-and-runners.md#L130) | 1 | 유지 | 실행 수명, 환경, 채널, 산출물 회수 규약을 여러 검증 방법에서 재사용한다. |
| [UL-RUN-003](../spec/04-collectors-and-runners.md#L131) | 1 | 유지 | 읽기 전용 대상과 쓰기 가능한 산출물의 격리를 유지하고 호스트별 검증 범위를 밝힌다. |
| [UL-RUN-004](../spec/04-collectors-and-runners.md#L132) | 1 | 보류 | 원격·VM 전송 및 중계는 기존 확장 계획에 남긴다. 로컬 분석에 선행시키지 않는다. |
| [UL-RUN-005](../spec/04-collectors-and-runners.md#L133) | 1 | 유지 | 가져오는 산출물의 경로, 무결성, 환경, 대상 버전을 검사한다. |
| [UL-RUN-006](../spec/04-collectors-and-runners.md#L134) | 1 | 유지 | 이미지 식별자와 에뮬레이션 여부를 수행 기록에서 추적한다. |
| [UL-RUN-007](../spec/04-collectors-and-runners.md#L135) | 1 | 유지 | 시간 초과와 중단된 수행을 시험 실패와 구분한다. |
| [UL-TOOL-001](../spec/04-collectors-and-runners.md#L141) | 1 | 유지 | 분석 도구, 대상 런타임과 프로젝트 의존성을 격리한다. |
| [UL-TOOL-002](../spec/04-collectors-and-runners.md#L142) | 1 | 유지 | 환경 선택 근거와 실제 사용한 설정을 남긴다. |
| [UL-TOOL-003](../spec/04-collectors-and-runners.md#L143) | 2 | 유지 | 언어별 캐시와 생성물을 대상 밖 또는 허용한 위치로 격리한다. |
| [UL-TOOL-004](../spec/04-collectors-and-runners.md#L144) | 1 | 유지 | 도구 캐시를 분리하고 도구 설치 시 버전·무결성 규약을 유지한다. |
| [UL-TOOL-005](../spec/04-collectors-and-runners.md#L145) | 1 | 유지 | 실제 해석한 도구 버전과 잠금 파일 정보를 수행 조건으로 보존한다. |
| [UL-COL-001](../spec/04-collectors-and-runners.md#L151) | 1 | 확장 | 단계별 색인·검색의 출처를 남기고 기호 외에 모듈 경계와 참조도 추출한다. |
| [UL-COL-002](../spec/04-collectors-and-runners.md#L152) | 1 | 유지 | 사건을 정규화하되 원본 자료의 고유 형식과 위치를 보존한다. |
| [UL-COL-003](../spec/04-collectors-and-runners.md#L153) | 1 | 유지 | 실행에서 관찰한 순서와 값은 추적 도구의 범위 내에서만 인용한다. |
| [UL-COL-004](../spec/04-collectors-and-runners.md#L154) | 1 | 확장 | Lean의 증명·평가 구분을 활용해 언어와 무관하게 증명 대상과 전제를 표현한다. |
| [UL-COL-005](../spec/04-collectors-and-runners.md#L155) | 2 | 재설계 | 확장 도구는 원본 근거와 후보를 제공한다. 기존 플러그인 호환과 버전 변경을 나누어 검토한다. |
| [UL-COL-007](../spec/04-collectors-and-runners.md#L157) | 1 | 유지 | 시험별·시나리오별로 관측을 격리하고 계측하지 않은 코드는 미확인으로 둔다. |

## 프로그램 분석기 — 데이터 보존과 변경 (15개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-ARCH-004](../spec/01-system-architecture.md#L284) | 1 | 유지 | 모든 분석 데이터의 저장과 원본 접근에 공통 무결성 검사를 적용한다. |
| [UL-ARCH-013](../spec/01-system-architecture.md#L293) | 1 | 유지 | 변경 작업을 직렬화하고 불완전한 결과가 공개되지 않도록 한다. |
| [UL-ARCH-015](../spec/01-system-architecture.md#L295) | 1 | 유지 | 저장 경로의 공통 표기와 운영체제별 실제 접근 방식을 구분한다. |
| [UL-DATA-001](../spec/03-data-and-schema.md#L344) | 1 | 재설계 | 기존 저장 위치는 읽을 수 있게 두고 항목 판본과 분석 결과별 저장 경계를 설계한다. |
| [UL-DATA-004](../spec/03-data-and-schema.md#L347) | 1 | 유지 | 환경과 허용된 값만 기록해 실행 조건을 설명한다. |
| [UL-DATA-011](../spec/03-data-and-schema.md#L354) | 1 | 확장 | 환경·시나리오의 의미를 유지하고 시험 이외의 검증이 요구하는 조건도 기록한다. |
| [UL-DATA-017](../spec/03-data-and-schema.md#L360) | 1 | 확장 | 기존 반입 목록의 무결성 검사를 유지하고 항목·관계와 수행 기록의 포함 범위를 명시한다. |
| [UL-INC-001](../spec/06-incremental-and-safety.md#L125) | 1 | 확장 | 항목 의미나 그룹 근거의 변경이 관련 연결과 설명에 주는 영향을 따진다. |
| [UL-INC-002](../spec/06-incremental-and-safety.md#L126) | 1 | 유지 | 같은 버전의 추가 자료와 이전 버전 원본을 덮어쓰지 않는다. |
| [UL-INC-003](../spec/06-incremental-and-safety.md#L127) | 1 | 재설계 | 정적 자료 재사용과 항목 동일성 판단을 분리하고 분리·통합을 기록한다. |
| [UL-INC-005](../spec/06-incremental-and-safety.md#L129) | 1 | 유지 | 이전 실행의 관찰·판정을 새 버전의 수행 기록으로 승계하지 않는다. |
| [UL-SAFE-001](../spec/06-incremental-and-safety.md#L135) | 1 | 유지 | 원본 변경을 막고 예외 경로의 사전 존재 여부를 검사한다. |
| [UL-SAFE-002](../spec/06-incremental-and-safety.md#L136) | 1 | 확장 | 민감값 보호를 분석 데이터, 설명, 조회 응답과 내보내기에도 일관되게 적용한다. |
| [UL-SAFE-003](../spec/06-incremental-and-safety.md#L137) | 1 | 유지 | 대상 빌드·시험에 잠금 파일 변경 방지 옵션을 사용한다. |
| [UL-SAFE-005](../spec/06-incremental-and-safety.md#L139) | 1 | 유지 | 분석할 저장소의 코드를 플러그인으로 자동 실행하지 않는다. |

## 프로그램 현황판 — 설명과 근거 탐색 (22개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-ARCH-006](../spec/01-system-architecture.md#L286) | 1 | 유지 | 구조화된 관계를 먼저 조회하고 각 설명은 이를 인용한다. |
| [UL-ARCH-009](../spec/01-system-architecture.md#L289) | 1 | 유지 | 조회 경로는 분석 실행과 쓰기를 유발하지 않는다. |
| [UL-ARCH-012](../spec/01-system-architecture.md#L292) | 1 | 유지 | 대용량 원문은 근거 주소에서 필요한 구간만 읽는다. |
| [UL-FEAT-003](../spec/02-features-and-cli.md#L26) | 1 | 확장 | 시나리오 비교에서 최초 관찰 차이와 원인으로 추정한 코드 위치를 구분한다. |
| [UL-FEAT-004](../spec/02-features-and-cli.md#L27) | 1 | 확장 | 관찰 결과에서 요구·검증·구성 요소를 역으로 찾고 관측 범위 밖의 부재를 단정하지 않는다. |
| [UL-FEAT-007](../spec/02-features-and-cli.md#L30) | 1 | 확장 | 비교 대상을 개별 동작에서 항목·관계·그룹과 수행 조건으로 넓힌다. |
| [UL-DATA-009](../spec/03-data-and-schema.md#L352) | 2 | 확장 | 설명 문장과 셀에서 근거나 미확인 사유를 요구하고 관계 ID도 추적한다. |
| [UL-DATA-012](../spec/03-data-and-schema.md#L355) | 1 | 확장 | 표와 흐름도의 근거 연결을 구성도와 항목 관계 그래프에도 적용한다. |
| [UL-DATA-019](../spec/03-data-and-schema.md#L362) | 1 | 유지 | 바이너리 원본을 텍스트로 오인하지 않도록 요약과 위치를 제공한다. |
| [UL-EXP-001](../spec/05-explanation-and-explorer.md#L144) | 1 | 유지 | 사용자의 질문과 익숙한 기능에서 시작해 근거와 반대 근거를 함께 제시한다. |
| [UL-EXP-003](../spec/05-explanation-and-explorer.md#L146) | 1 | 확장 | 증거 유형, 해석 여부, 검증 방법을 서로 다른 정보로 보여준다. |
| [UL-EXP-004](../spec/05-explanation-and-explorer.md#L147) | 1 | 유지 | 조건·갈림 지점·결과를 나란히 비교하고 직접 본 범위를 표시한다. |
| [UL-EXP-005](../spec/05-explanation-and-explorer.md#L148) | 2 | 확장 | 문장·셀·그래프의 참조 검사에 판본, 관계 방향, 대상 일치 여부를 포함한다. |
| [UL-EXP-006](../spec/05-explanation-and-explorer.md#L149) | 1 | 재설계 | 고정된 동작 중심 설명 구조와 스킬 수를 분리하고 질문에 맞는 표현을 조합한다. |
| [UL-EXP-007](../spec/05-explanation-and-explorer.md#L150) | 1 | 확장 | 미확인 표현이 항목과 관계별 조사·관측 범위를 넘지 않는지 검토한다. |
| [UL-UI-001](../spec/05-explanation-and-explorer.md#L156) | 1 | 재설계 | 정적 리포트와 API가 같은 분석 결과를 읽도록 하되 화면 배치와 사실 조회는 분리한다. |
| [UL-UI-002](../spec/05-explanation-and-explorer.md#L157) | 1 | 확장 | 기능·시나리오·명세·질문 외에 구성 요소, 검증, 그룹과 미연결 항목에서도 시작한다. |
| [UL-UI-003](../spec/05-explanation-and-explorer.md#L158) | 2 | 확장 | 검증 방법·수행·판정을 분리하고 시나리오 부재를 미실행으로 표시하지 않는다. |
| [UL-UI-004](../spec/05-explanation-and-explorer.md#L159) | 1 | 확장 | 공유 코드가 어떤 구성 요소에 속하고 누가 사용하는지 확인할 수 있게 한다. |
| [UL-UI-005](../spec/05-explanation-and-explorer.md#L160) | 1 | 재설계 | 설명을 제공하는 역할과 서버를 실행하는 역할을 분리한다. A2UI는 선택 사항으로 둔다. |
| [UL-UI-006](../spec/05-explanation-and-explorer.md#L161) | 1 | 유지 | 근거 구간을 지연 조회하고 정적 리포트에서는 인용 범위를 명확히 한다. |
| [UL-UI-007](../spec/05-explanation-and-explorer.md#L162) | 1 | 유지 | 로컬 웹 서버의 읽기 전용 경계와 기본 루프백 바인딩을 보존한다. |

## 사용자 도구 — 요청과 응답 (13개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-FEAT-010](../spec/02-features-and-cli.md#L33) | 1 | 확장 | 실행 환경 진단과 기존 분석 결과를 열 수 있는지를 구분해 안내한다. |
| [UL-CLI-001](../spec/02-features-and-cli.md#L125) | 2 | 재설계 | 11개 명령을 호환성 검토 대상으로 두고 사용자의 분석·조회·비교 목적에서 명령을 설계한다. |
| [UL-CLI-002](../spec/02-features-and-cli.md#L126) | 1 | 유지 | 기계용 출력과 종료 상태의 의미를 유지한다. |
| [UL-CLI-003](../spec/02-features-and-cli.md#L127) | 1 | 유지 | 실행을 수반하는 수집 전 대상 버전과 작업 트리 조건을 검증한다. |
| [UL-CLI-004](../spec/02-features-and-cli.md#L128) | 1 | 유지 | 무결성 위반 시 중단하고 사용자가 확인할 변경 내역을 알린다. |
| [UL-CLI-005](../spec/02-features-and-cli.md#L129) | 1 | 유지 | 자동화에서 대화형 입력 없이 요청할 수 있도록 한다. |
| [UL-CLI-006](../spec/02-features-and-cli.md#L130) | 1 | 유지 | 데이터 출력과 진단 메시지를 분리한다. |
| [UL-CLI-007](../spec/02-features-and-cli.md#L131) | 1 | 유지 | 저장된 결과의 조회를 새 수집의 작업 트리 조건과 분리한다. |
| [UL-CLI-008](../spec/02-features-and-cli.md#L132) | 1 | 유지 | 검토 성공과 검증 실패에 따른 정책상 실패를 구분한다. |
| [UL-CLI-009](../spec/02-features-and-cli.md#L133) | 1 | 재설계 | 동작 중심 등록을 항목·그룹·관계 단위의 변경 이력과 정정 절차로 확장한다. |
| [UL-EXP-002](../spec/05-explanation-and-explorer.md#L145) | 1 | 재설계 | 사용자 질문 접수, 분석 스킬의 조사, 현황판 스킬의 서술 책임을 분리한다. |
| [UL-INC-004](../spec/06-incremental-and-safety.md#L128) | 1 | 재설계 | 기존 비교 명령의 호환과 새 항목별 변화의 의미를 따로 설계한다. |
| [UL-SAFE-004](../spec/06-incremental-and-safety.md#L138) | 1 | 보류 | Windows 실환경 검증은 기존 보류 범위다. 현재 긴 경로 처리와 진단은 보존한다. |

## 공통 — 구현과 수용 기준 (10개)

| 기존 조항 | 판본 | 제안 | 이유와 적용 방향 |
| --- | ---: | --- | --- |
| [UL-ARCH-001](../spec/01-system-architecture.md#L281) | 1 | 유지 | TypeScript와 지원 플랫폼 목표를 유지하되 실제 검증 환경을 따로 기록한다. |
| [UL-ARCH-002](../spec/01-system-architecture.md#L282) | 1 | 확장 | 동일한 입력에서 같은 판단을 얻는 원칙을 관계와 항목별 조사 상태에도 적용한다. |
| [UL-ARCH-007](../spec/01-system-architecture.md#L287) | 1 | 재설계 | 순환 의존 방지는 유지한다. 정적 의존 규칙은 새 책임과 읽기·쓰기 방향에 맞춰 검토한다. |
| [UL-ARCH-008](../spec/01-system-architecture.md#L288) | 2 | 재설계 | npm workspaces와 Node.js 기준은 유지하고 패키지 수와 공개 경계를 다시 정한다. |
| [UL-ARCH-014](../spec/01-system-architecture.md#L294) | 1 | 유지 | 운영체제에 종속되는 구현을 격리하고 외부 도구 실행 규약을 유지한다. |
| [UL-ACC-001](../spec/06-incremental-and-safety.md#L145) | 3 | 확장 | 기존의 상태 구분과 양방향 참조 검사에 항목 고립·그룹 변경·검증 방법을 더한다. |
| [UL-ACC-002](../spec/06-incremental-and-safety.md#L146) | 1 | 보류 | 결정성 검사는 유지한다. Linux·Windows 실기와 CI 검증은 보류 계획을 따른다. |
| [UL-ACC-003](../spec/06-incremental-and-safety.md#L147) | 1 | 확장 | 자체 명세 추출에서 일반 프로그램의 규칙·구현·검증 추적까지 평가한다. |
| [UL-ACC-004](../spec/06-incremental-and-safety.md#L148) | 1 | 유지 | 무결성·민감값·플러그인 경계의 회귀 테스트를 보존한다. |
| [UL-ACC-005](../spec/06-incremental-and-safety.md#L149) | 1 | 확장 | 근거 검증과 API 보호를 유지하고 세 도구에서 조회한 답의 의미가 일치하는지 검사한다. |
