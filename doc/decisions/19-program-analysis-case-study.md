# 19. 비공개 프로젝트 사례로 검토한 프로그램 분석 모델

2026-12-20 · **사례 조사와 설계 제안** · [기본 개념](16-program-analysis-and-explanation.md) · [문서 목차](../README.md)

> 아래의 문제점은 검토 당시 설계안을 기준으로 한다. 이후 [필수 개념](../spec/analysis-data.md)과 [분석 데이터 명세](../spec/analysis-records.md)에 반영했다. [출고 사례](../spec/walkthrough.md)에서 의무별로 확인한 범위와 판본별 판단의 차이를 볼 수 있다.

**편집기에서 정의 위치를 찾을 수 있으면 MCP에서도 같은 결과를 얻을 수 있는가?** 이 프로젝트는 두 접점을 같은 기능에 연결한다. 하지만 실제로 어떤 서버가 어느 모드에서 요청을 받고 같은 값을 돌려줬는지 알려면 제공 조건과 그 조건을 검사한 기록까지 따라가야 한다.

**결론** — 명세·구현·검증의 세 관점, 항목별 ID와 그룹, 구성 요소·인터페이스·기능의 구분은 이 사례에도 맞는다. 가장 큰 공백은 **어떤 조건에서 무엇을 보장해야 하며, 어떤 근거로 어디까지 확인했는지**를 여러 관계에 걸쳐 일관되게 표현하는 규칙이다. 특히 검증 방법을 정하기 전의 요구와 실행 뒤의 판정이 빠지기 쉽다.

| 우선순위 | 현재 설계에서 생기는 문제 | 제안 |
| --- | --- | --- |
| 1 | 한 시험이 여러 성질을 다루고 한 성질이 여러 검증을 요구한다. 시험의 통과를 기능 전체로 확대하기 쉽다. | 확인할 성질, 범위별 검증 의무, 검증 절차, 수행, 판정을 구분한다. |
| 1 | 같은 이름의 접점이 여러 제공자에게 있고 허용 범위와 구현 범위가 다르다. | 제공자와 계약으로 접점을 식별하고, 조건별로 선언·코드·노출·호출 근거를 대조한다. |
| 1 | 과거 실행의 통과와 현재 판본의 충족 여부가 다를 수 있다. | 수행한 판본과 판정할 판본, 근거를 적용한 규칙과 이유를 남긴다. |
| 2 | 원문·생성물·기준값이 같은 의미를 반복할 수 있고, 여러 주체가 한 동작을 맡을 수 있다. | 자료의 역할과 생성 경로, 한 동작에 참여한 주체와 순서를 명시한다. |

조사 대상은 비공개 프로젝트의 커밋 `eeb70ba487a1fddf105d363d74b454227cdeb95d`이다. 아래의 `toolkit/`과 `suite/` 경로 및 줄 번호는 이 커밋을 기준으로 한다. 명세·소스·시험 정의와 저장소에 남은 실행 요약을 읽고 JSON 목록을 집계했다. 프로그램이나 시험을 새로 실행하지 않았다. 조사한 사례로 [현재 설계안](../spec/README.md)을 평가했으며, 제품 전체의 정확성이나 검증률을 판정하지 않았다.

## 1. 하나의 규칙을 끝까지 추적하면 무엇이 보이는가

### 숫자처럼 보이는 인자 `"001"`은 그대로 전달되는가?

제품 명세에는 실제로 `outstanding_reads_limit`의 기본값 함수에 문자열 `"0"`을 주는 예가 있다. 시험에서는 앞자리 0이나 부호가 사라지는지 구별할 수 있도록 `"001"`과 `"-2"`를 쓴다. 두 자료는 서로 다른 입력을 다룬다.

| 단계 | 확인한 내용 | 근거 |
| --- | --- | --- |
| 제품의 사용 사례 | `expr/function/set_si_outstanding_reads`에 `defaultFnArgs: ["0"]`을 지정한다. | `suite/spec/element/node/oic/c_node_axi.md:678–684` |
| 명세 | 문자열의 순서와 값을 보존한다. 개수가 다르면 본문을 실행하지 않고 `diagnostic/param/default_failed`로 실패한다. 인자 생략과 빈 배열을 원본에서 구분한다. | `toolkit/contract/entity/expr-function.md:386–388` |
| 구현에서 읽은 경로 | TypeScript의 기본값 처리에서 문자열 배열인지 검사하고 `runBody`에 넘긴다. `runBody`는 인자 수를 검사한 뒤 `evaluateProgram`에 `args`를 넘긴다. | `toolkit/tools/engine/compiler/typescript/src/runtime/engine.ts:4109–4143`, `toolkit/tools/engine/compiler/typescript/src/semantics/expression/executor.ts:512–545` |
| 시험 정의 | 입력의 종류와 개수를 바꾼다. 정상 경로에서는 원래 문자열을 이어 붙인 값과 결과를 대조하고, 오류 경로에서는 상태와 진단을 검사한다. 이 단언만으로 본문에 한 번도 진입하지 않았다고 단정할 수 없다. | `toolkit/tools/engine/compiler/typescript/tests/session_binding.test.ts:2411–2472` |
| 등록 관계 | `toolkit.engine.conformance.compiler_api`의 TypeScript 실행 대상에 이 시험 파일이 포함된다. | `toolkit/tools/engine/testing/conformance/test-manifest.json:31616–31618,31841–31855,31961–31976` |

[기존 관계 표](../spec/analysis-data.md#4-무엇이-연결을-뒷받침하는가)로 계약, 코드, 시험의 연결을 설명할 수 있다. 다만 **문자열 보존**, **개수 불일치 시 진단**, **본문 진입 금지**는 서로 다른 근거로 확인한다. 특히 원본에서 생략과 빈 배열을 구별하라는 요구까지 이 실행 경로와 시험으로 확인했다고 할 수 없다.

### 무엇을 확인해야 하고, 어떤 방법이 필요한가?

`toolkit/tools/engine/verification/coverage.json`은 내부 기능 `internal:engine/default_fn_args` 아래에서 `argument_order`와 `argument_count`를 구별한다. 두 성질은 같은 시험 의무 `engine.semantics.expr_default_fn_args.arguments_passed_verbatim`을 참조한다. 반대로 `argument_order`의 Lean 범위는 시험 외에 세 가지 증명 의무도 참조한다.

| `argument_order`의 대상 | 검사 | 시험 | 증명 | 감사 |
| --- | --- | --- | --- | --- |
| Lean | 미검토 | 필수 | 필수 | 비적용 |
| Python·Rust·TypeScript 각각 | 미검토 | 필수 | 비적용 | 비적용 |

근거는 같은 파일의 `4–6`, `406–553`, `555–585`, `659–680`행과 `toolkit/tools/engine/verification/obligation/transform_content/semantics.json:1935–1976`이다. 위 표는 **방법을 선택한 기록**이다. 시험과 증명의 성공 여부는 여기서 알 수 없다.

검토 당시 검증 항목은 대상·조건·기준·절차를 함께 정한 단위였다. 이 정의만 적용하면 절차가 정해지지 않은 요구를 담기 어렵고 같은 절차를 참조한 성질들의 차이가 사라진다. 다음처럼 나누기를 제안한다.

- **성질**은 독립적으로 참·거짓을 따져 볼 내용이다. 이미 명세 항목 하나로 정확히 표현된다면 그 ID를 참조한다. 여러 조항을 종합하거나 일부 조건만 떼어낼 때는 원문과의 관계를 남긴다.
- **검증 의무**는 그 성질을 어느 대상과 조건에서 어떤 방식으로 확인해야 하는지를 정한다. 검증 방법의 미검토·필수·보강·비적용과 그 이유를 보존한다. 의무나 절차가 연결되지 않은 경우도 표시한다.
- **검증 항목**은 실제 검사·시험·증명·감사 절차를 가리킨다. 하나의 절차가 여러 의무를 뒷받침할 때는 각 연결에 확인한 조건과 한계를 적는다. 수행과 판정은 지금처럼 별도 기록으로 둔다.

이 구분을 모든 프로젝트의 필수 입력으로 삼을 필요는 없다. 의무를 명시한 자료가 없으면 ‘의무 미확인’으로 두고, 분석기가 제안하는 확인 사항은 프로젝트가 요구하는 사항과 구분한다.

### 과거에 통과한 시험을 지금도 근거로 쓸 수 있는가?

1. **저장된 관찰** — `toolkit/tools/engine/verification/record/macos-arm64-development/run.json:1–6,23–26,39–59,170–174`에 실행 판본 `784c02cc3fa59325a154e994b3ca7cb60409f891`과 `clean: true`가 기록돼 있다. `toolkit.engine.conformance.compiler_api` 네 언어와 `toolkit.engine.unit.lean_compiler`의 Lean, 총 다섯 조합이 `pass`다. 기록의 단위는 시험 ID와 언어다. 개별 단언의 실행 로그는 담지 않는다.
2. **판정 기준** — `toolkit/spec/verification/obligation.md:206–223,240–266`에 따르면 일반 의무는 환경별로 평가한다. 모두 통과했어도 실행 판본부터 보고 판본까지 해당 검증 범위에 변경이 있으면 `run`으로 구분한다. 유효한 기록으로 모두 통과한 경우가 `pass`다.
3. **판본 대조** — `toolkit/tools/engine/verification/scope.json:30–79`에 `tools/engine`이 포함된다. 위 두 커밋을 대조하면 `toolkit/tools/engine/lang_server/typescript/src/server.ts:8818`에 `entitySelection: true`가 추가됐다. 이 변경이 인자 전달을 바꿨다고 추론할 근거는 없다. 그러나 해당 프로젝트가 정한 검증 범위 안의 변경이다.
4. **이 검토의 판단** — 위 시험 의무에 이 기록과 규칙을 적용하면 `macos-arm64-development`에서 `run`에 해당한다. 과거 다섯 조합의 통과는 보존한다. 이번 조사에서 공식 충족 보고를 실행해 얻은 값은 아니며, 현재 판본에서 시험이 실패했다는 뜻도 아니다.

[분석기의 이력 원칙](../spec/analyzer.md#4-데이터의-보존과-갱신)은 이전 실행을 새 판본의 실행으로 취급하지 않는다. 이 원칙은 유지한다. **기존 수행을 현재 판단의 근거로 쓸 수 있는가**는 따로 평가한다. 대상 프로젝트에 적용 규칙이 있으면 사용한 규칙과 판본 차이를 기록하고, 없으면 유효성을 미확인으로 남긴다.

## 2. 한 기능이 여러 인터페이스에 걸칠 때

### 정의 위치 조회를 누가 제공하며 무엇이 같은가?

[인터페이스와 기능의 구분](../spec/analysis-data.md#인터페이스와-기능의-구분)은 유효하다. LSP와 MCP는 **규약**, OAD language server와 MCP 서버는 **구성 요소**, `textDocument/definition`과 `oad_definition`은 각 규약을 통해 요청하는 **인터페이스**, 심볼의 정의 위치 조회는 **기능**이다.

| 관점 | 확인 가능한 설명 | 근거 |
| --- | --- | --- |
| 기대 동작 | `authoring` 모드에서는 전처리 플러그인의 해석 결과에 따라 이동 대상이 달라진다. | `toolkit/tools/engine/interface/lsp/doc/definition.md:3–18` |
| 접점 대응 | LSP 요청과 `OadRequestApi.definition`이 각각 같은 MCP 도구에 `direct`로 대응한다. | `toolkit/tools/engine/interface/mcp/surface_bindings.json:12012–12031,17944–17959` |
| 구현 선언 | `oad_definition`은 TypeScript·Rust·Lean을 열거한다. | `toolkit/tools/engine/interface/mcp/registry.json:1571–1602`, `toolkit/tools/engine/interface/mcp/implementation.json:941–960` |
| 코드에서 확인 | TypeScript 어댑터가 표준 요청 이름을 선택하고, 사용 가능 여부를 확인하는 함수와 요청 실행 함수를 등록한다. 정의 요청 처리부는 `structure.navigate`에 `definition`을 전달한다. | `toolkit/tools/engine/mcp_server/typescript/src/bindings.ts:13–38`, `toolkit/tools/engine/mcp_server/typescript/src/direct_document_requests.ts:77–82` |
| 시험 범위 | 선언에서 참조한 시험 중 `engine_document_queries.test.mjs`는 Rust·Lean을 대상으로 하며 표준 요청은 LSP 결과와 비교한다. 이 시험에서 TypeScript에 대한 판정은 얻을 수 없다. | `toolkit/tests/mcp/tests/lsp_equivalence_cases.mjs:36`, `toolkit/tests/mcp/conformance/engine_document_queries.test.mjs:13–18,28–38,84–108` |

여기서 `direct`는 두 접점이 같은 입출력 의미를 가진다는 **대응 선언**이다. MCP 서버가 LSP 서버를 호출한다는 실행 경로나, 모든 입력에서 결과가 일치했다는 관찰로 바꾸면 안 된다. 특정 세션의 노출과 두 응답의 실제 일치 여부는 이번 조사에서 확인하지 않았다.

### 이름, 선언, 실행 가능성을 구분해야 하는 규모

`toolkit/tools/{entity,engine,workbench}/interface/mcp/` 아래 세 파일을 집계했다. 등록과 구현 선언은 각각 `registry.json`과 `implementation.json`의 `bindings` 행 수다. 모드 조합은 각 목록을 **소유 단위·도구 이름·`modes`의 값**으로 펼친 고유 조합 수다. 입력 형식과 구현 언어는 이 수에 곱하지 않았다.

| 소유 단위 | 등록 | 구현 선언 | 허용 모드 조합 | 선언 모드 조합 | 차이 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `entity` | 131 | 131 | 167 | 167 | 0 |
| `engine` | 207 | 196 | 273 | 246 | 27 |
| `workbench` | 161 | 161 | 199 | 199 | 0 |
| 합계 | 499 | 488 | 639 | 612 | 27 |

- **이름의 범위** — 499행의 이름은 464종이다. 7개 이름이 두 곳, 14개가 세 곳에서 쓰인다. 예를 들어 `mcp_capabilities`의 제공자는 `spec`, `oad`, `workbench`다. 이름으로 합치면 35개 등록의 구분을 잃는다.
- **제공 모드** — `engine`의 11개는 구현 선언이 없고 5개는 일부 모드만 선언한다. 예컨대 `mcp_callback_read`는 `implemented`로 표시되고 `editor`와 `standalone` 모두 허용되지만 구현 선언은 `standalone`뿐이다. `oad_entity_usages`는 `not-implemented`로 등록되어 있다. 근거는 `toolkit/tools/engine/interface/mcp/registry.json:5–34,1772–1802`와 `toolkit/tools/engine/interface/mcp/implementation.json:6–22`이다.
- **입력 조건** — `oad_transform_result`는 두 제공 모드 모두에서 입력 모드를 `authoring`으로 한정한다. TypeScript는 변환 결과의 존재를 확인한다. Rust·Lean 대상 시험은 `canonical`에서 목록에 안 보이는지와 직접 호출이 `unsupported-capability`로 거절되는지를 따로 검사한다. 근거는 `toolkit/tools/engine/interface/mcp/implementation.json:3765–3784`, `toolkit/tools/engine/mcp_server/typescript/src/direct_document_requests.ts:125–136,290–294`, `toolkit/tests/mcp/tests/lsp_equivalence_cases.mjs:484–495`와 앞의 시험 `87–102`행이다.

`toolkit/spec/mcp/binding.md:53–77`에 따르면 실제 노출에는 호스트 등록, 준비 상태, 저장소와 호출자 권한 등도 관여한다. 따라서 27개 차이는 선언 범위의 차이다. 사용자에게 발생한 호출 실패 횟수나 결함 수를 뜻하지 않는다.

**정의가 충돌하는 지점** — [분석 데이터](../spec/analysis-data.md#1-분석-항목과-분류-기준)는 인터페이스를 ‘구현된 접점’으로 설명하면서 선언으로도 식별한다. [분석 절차](../spec/analyzer.md#3-관계를-확인하는-순서)는 제공자와 사용자 중 한쪽만 확인해도 기록한다. 계약에만 등록된 `oad_entity_usages`를 구현 개수에 넣는지에 따라 통계가 달라진다. 기능과 동작도 구현 항목이면서 공통 주제로 쓰여 같은 문제가 생긴다.

**제안** — 계약에만 있는 연산은 명세 ID로 찾게 한다. 구현 측에서는 제공 또는 사용을 보여 주는 선언·코드가 있을 때 그 역할을 구별해 기록한다. 사용 코드만 발견됐으면 제공자는 미확인으로 둔다. 같은 기능을 찾는 공통 주제는 그룹으로 묶고 구현 수에는 확인된 구현만 센다. 접점 ID의 동일성을 판단할 때는 소속 서비스, 규약, 연산과 계약의 의미를 대조한다. 구현 언어와 모드가 달라져도 계약이 같다면 같은 접점의 **조건부 관계**로 기록한다.

| 물음 | 관계를 뒷받침할 최소 자료 |
| --- | --- |
| 계약이 허용하는가? | 계약 조항, 적용 범위와 예외 |
| 제공한다고 명시하는가? | 제공자별 구현 선언과 조건 |
| 처리 코드가 있는가? | 등록부터 처리부까지의 코드와 적용 조건 |
| 그 세션에서 노출됐는가? | 호스트·권한·시점이 특정된 목록 응답 |
| 요청이 처리됐는가? | 해당 요청·응답과 선행 상태, 필요하면 상태 변화 |
| 기대를 충족했는가? | 비교 기준, 관찰, 적용 범위와 판정 |

이 물음은 각각 독립적이다. 목록에 없을 때 직접 호출도 막아야 한다면, **거절이 확인된 경우**가 해당 조건의 정상 동작일 수 있다.

**관계를 이어 읽는 규칙** — 여러 관계를 거쳐 결론을 낼 때는 모든 단계에서 공통으로 확인된 조건만 남긴다. 예를 들어 `oad_definition`의 구현 선언은 세 언어를 열거하지만 위 비교 시험이 대상으로 삼는 언어는 두 개다. TypeScript로 한정해 이 경로를 조회하면 ‘처리 코드 확인, 이 비교 시험의 대상 밖’까지 답할 수 있다. 다른 시험의 존재 여부는 별도 조사 대상이다. 조건이 기록되지 않은 경우도 모든 조건에서 성립한다고 해석하지 않는다.

## 3. 관계를 따라갈 때 잃기 쉬운 정보

### 같은 규칙이 여러 자료에 나오면 어느 쪽을 기준으로 삼는가?

이 사례의 제품 명세는 사람이 읽는 규칙이자 `entity compiler`의 입력이다. [분석 데이터의 출처](../spec/analysis-data.md#2-식별자와-출처)로 원문은 찾을 수 있지만, 그 원문이 어떤 판단의 기준이 되고 이후 어느 자료로 바뀌었는지는 별도로 남겨야 한다.

| 자료 | 맡는 역할 |
| --- | --- |
| `reference` | 사람이 제품 명세를 작성할 때 참고한 원안 |
| `entity-spec` | 제품이 따르는 규칙을 정하는 원문이자 컴파일 입력 |
| `toolkit suite` | `entity compiler`가 생성하고 `toolkit engine`이 소비하는 패키지. `live suite`·`json-suite`·`byte-suite`로 표현할 수 있다. |
| `authoring OAD`와 `canonical OAD` | 작성된 입력과 전처리를 거친 입력. `toolkit engine`은 `canonical OAD`와 `toolkit suite`를 함께 받는다. |
| `OID` | 기본값·제약·진단을 평가한 결과 |

`toolkit/doc/structure.md:3–4,10–35,47–52`는 설명 문서와 계약이 충돌할 때의 우선순위, 제품 규칙을 바꿀 원본, 생성물의 역할을 정한다. 위 표는 문서로 확인한 구조다. 특정 파일이 특정 실행에서 어떤 OID를 만들었는지까지 확인한 것은 아니다.

**제안** — 입력·생성물·출력 중 독립적으로 추적할 대상에 ID와 판본을 부여하고, 같은 자료를 사용하는 관계마다 역할을 적는다. ‘생성하도록 설계됐다’와 ‘이 실행에서 생성됐다’를 구별한다. 서로 다른 파일도 같은 원문에서 파생됐다면 별개의 독립 근거로 중복 계산하지 않는다. 우선순위를 정한 근거가 없을 때에는 불일치를 그대로 보여준다.

### 두 항목씩 연결하면 한 동작을 설명할 수 있는가?

- **대응과 순서** — 세 `surface_bindings.json`의 `entries` 876행 중 142행에 `bindings`가 둘 이상 있다. `toolkit/spec/mcp/binding.md:79–87`은 같은 의미의 대응, 결과 일부의 투영, 순서가 있는 절차, 지원 역할 등을 구별한다. `toolkit/tools/engine/interface/mcp/surface_bindings.json:2087–2093`의 `registerSuiteActions`는 목록에 `dispose`가 `register`보다 먼저 나오지만 설명에서는 등록해 받은 핸들로 해제한다. 목록 순번을 호출 순서로 해석할 수 없다.
- **참여자와 단계** — `toolkit/tools/engine/interface/definition/atomic-document.md:42–54`는 요청을 받아들이기 전 거절 시 기록을 만들지 않는 경우와, 실행 직전 재검사에서 실패 기록을 남기는 경우를 구분한다. `toolkit/tools/engine/verification/obligation/entry_point/mcp_equivalence.json:12–55`의 `oad_atomic_owner_admission`은 `engine`을 서버, `workbench`를 클라이언트로 지정한 연결 시험이며 비중은 `supporting`이다. 이 근거를 양쪽 구성 요소 각각의 전체 검증 결과로 확대할 수 없다.

**제안** — 한 절차나 상호작용이 자체 조건을 가지면 기존 **동작 항목**에 ID를 주고 참여자의 역할, 전제, 단계, 결과를 그 ID로 연결한다. ‘먼저 수행해야 한다’는 계약과 ‘먼저 수행했다’는 실행 사건을 구분한다. 실제 순서의 근거가 없으면 모르는 상태로 둔다. 단순 제공이나 호출은 두 항목 간 관계로 충분하다.

## 4. 조사한 범위와 전체 프로그램을 구분하는가

`toolkit/` 아래 경로가 `/verification/coverage.json`으로 끝나는 12개 파일을 집계했다. 원본 규칙은 `toolkit/spec/verification/coverage.md:10–48`이다.

| 집계 단위 | 확인한 값 | 해석할 때 주의할 점 |
| --- | ---: | --- |
| `features`에 적힌 내부 기능 | 850행 | 12곳 모두 `internalInventory: partial`이다. 전체 내부 기능 수는 미정이며 공개 기능은 별도 목록에 있다. |
| `properties`에 적힌 성질 | 104개 | 23개는 적용 범위가 둘 이상이다. |
| 성질별 `scopes` | 185개 | 50개는 기능을 거치지 않고 규칙 자체를 대상으로 한다. |
| 범위별 검사·시험·증명·감사 선택 | 740건 | 필수 193건, 미검토 354건, 비적용 193건이다. 실행 건수나 성공률로 해석할 수 없다. |

예컨대 `toolkit/tools/engine/verification/coverage.json:2973–3002`의 `static_check_all_python_checks`는 `subject: "rule"`이다. 같은 파일 `6418–6425`행에는 기능과 독립 규칙 중 무엇을 대상으로 하는지 더 조사해야 하는 의무도 있다. **기능을 거치지 않기로 한 결정**과 **기능을 아직 찾지 못한 상태**는 다르다.

[분석기](../spec/analyzer.md#1-무엇을-찾는가)가 관계없이 항목을 등록할 수 있다는 원칙은 적절하다. 현황판에서도 기능을 거치지 않고 규칙에서 검증으로 바로 이동할 수 있어야 한다. 전체 분모를 모르면 ‘목록에서 확인한 수’와 범위만 표시한다. ‘방법 미검토’, ‘비적용’, ‘의무 미연결’, ‘수행 미확인’, ‘실패’가 같은 빈칸에 들어가서는 안 된다.

## 5. 세 부분에 반영할 제안과 확인 기준

| 책임 | 보강할 내용 | 이 사례에서 확인할 질문 |
| --- | --- | --- |
| [프로그램 분석기](../spec/analyzer.md) | 원본 ID의 소속, 성질별 적용 조건, 검증 의무와 절차, 자료의 역할과 판본을 보존한다. | `argument_order`와 `argument_count`에서 같은 시험 의무로 갈 수 있는가? 두 성질을 따로 찾을 수 있는가? |
| [프로그램 현황판](../spec/dashboard.md) | 조건별로 계약·구현·검증을 나란히 보여주고, 자료가 답하지 못하는 질문을 표시한다. | `mcp_callback_read`의 `editor` 허용과 구현 선언 차이, 과거 `pass`와 현재 `run`의 이유를 각각 설명하는가? |
| [사용자 도구](../spec/user-tools.md) | CLI·웹·스킬에서 같은 항목 ID와 범위로 질의하고, 결과에서 원문과 조사 판본으로 돌아간다. | `oad_definition`을 TypeScript로 좁히면 Rust·Lean 시험의 결과가 TypeScript에 귀속되지 않는가? |

공통 모델에는 대상과 범위, 근거가 뒷받침하는 관계, 확인의 한계를 남긴다. 파일명, 모드 목록, 상태 계산 순서는 이 프로젝트에 한해 적용한다. 다음 설계 단계에서는 **한 성질을 선택하고 각 조건별로 어떤 의무와 수행 근거가 있는지 끝까지 추적하는 사례**를 [출고 예시](../spec/walkthrough.md)와 함께 대조하는 것이 우선이다.
