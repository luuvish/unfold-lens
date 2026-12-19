# 근거를 얻는 기존 형식 조사: 명세 표식, SCIP, 테스트별 커버리지

| 항목 | 내용 |
| --- | --- |
| 상태 | 조사 결과. 4절의 구성은 2026-12-20에 결정으로 채택됐다. |
| 조사일 | 2026-12-20 |
| 방법 | 각 저장소의 문서와 스키마 원문을 커밋을 고정해 읽었다. 도구를 설치하거나 실행하지 않았다. |

## 전제

- **확정된 요구** · 분석 대상은 특정 프로그램이 아니다. 소스와 문서가 있는 어떤 프로그램이든 분석할 수 있어야 한다.
- **조사할 때 검토 중이던 생각** · 여러 언어의 도구와 MCP, LSP, 스킬을 묶은 새 분석기가 필요할 수 있다. 이 문서는 그 판단에 쓸 자료를 모았고, 조사 뒤에 새 분석기를 만들기로 정했다.

## 요약

| 근거 | 살펴본 형식 | 가져올 것 | 어떤 프로그램에나 쓰기에 부족한 점 |
| --- | --- | --- | --- |
| 명세 | StrictDoc, OpenFastTrace의 표식 | 판본이 붙은 명세 식별자, 연결 상태 분류, 파일·함수·줄 단위 연결 | 대상 코드에 표식이 이미 있어야 한다. |
| 구현 | SCIP | 문자열 심볼 식별자, 정의와 참조의 위치, 역할 구분 | 색인기가 있는 언어만 된다. 조건 분기와 값의 흐름은 담지 않는다. |
| 검증 | 테스트별 커버리지 | 어느 시험이 어느 줄을 실행했는지 기록하는 네 가지 방법 | 언어마다 방법이 다르다. 실행된 줄만 알고 값과 순서는 모른다. |

각 절의 "Unfold Lens에 주는 점"은 조사 내용에 대한 해석이다.

## 1. 명세 표식

### StrictDoc

- 소스 주석에 `@relation(REQ-1, scope=function)`을 적어 요구사항과 연결한다. 범위는 `file`, `class`, `function`, `line`, 그리고 `range_start`와 `range_end` 쌍이다. [표식 예시](https://github.com/strictdoc-project/strictdoc/blob/8a8bf7150c26bca471e1abee80e623cc61c85b91/docs/strictdoc_01_user_guide.sdoc#L3518-L3681)
- 반대 방향도 된다. 요구사항 쪽에서 `TYPE: File`과 `VALUE: file.py`에 `LINE_RANGE: 2, 4`나 `FUNCTION: hello_world`를 붙여 코드를 가리킨다. [요구사항에서 코드로](https://github.com/strictdoc-project/strictdoc/blob/8a8bf7150c26bca471e1abee80e623cc61c85b91/docs/strictdoc_01_user_guide.sdoc#L3710-L3746)
- 지원하는 언어에서는 구문을 해석해 함수, 클래스, 시험을 요구사항에 잇는다. 그 밖의 파일은 언어를 모르는 일반 파서로 처리한다. [언어 인식 파싱](https://github.com/strictdoc-project/strictdoc/blob/8a8bf7150c26bca471e1abee80e623cc61c85b91/docs/strictdoc_01_user_guide.sdoc#L3454-L3468)
- 시험 결과(JUnit XML, Robot Framework XML)를 문서로 읽어 요구사항, 시험, 결과를 잇는다. JUnit XML 연결은 실험 단계라고 적혀 있다. [시험 리포트 연동](https://github.com/strictdoc-project/strictdoc/blob/8a8bf7150c26bca471e1abee80e623cc61c85b91/docs/strictdoc_01_user_guide.sdoc#L6271-L6338)
- C와 C++의 gcovr JSON 커버리지를 읽어 실행된 함수와 실행되지 않은 함수를 소스의 함수에 잇는다. [gcovr 리포트](https://github.com/strictdoc-project/strictdoc/blob/8a8bf7150c26bca471e1abee80e623cc61c85b91/docs/strictdoc_01_user_guide.sdoc#L6450)

### OpenFastTrace

- 명세 항목 식별자는 종류, 이름, 판본 세 부분이다. 예: `req~example~1`. 종류는 `feat`, `req`, `dsn`, `impl`, `utest`처럼 관례로 쓰는 이름이고 도구에 고정돼 있지 않다. [항목 종류](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/user_guide/introduction/concepts_and_terms.md#L15-L41)
- 판본을 올리면 그 항목을 가리키던 기존 연결이 모두 무효가 된다. 뜻이 바뀌었을 때 올리고 오탈자 수정에는 올리지 않는다. [항목 판본](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/user_guide/introduction/concepts_and_terms.md#L54-L61)
- 소스에는 주석 한 줄로 적는다. 예: `// [impl->dsn~validate-authentication-request~1]`. 파일 확장자로 주석 형식을 고른다. [태그 문법](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/user_guide/reference/input_format_support.md#L28-L48), [지원 확장자](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/user_guide/reference/input_format_support.md#L79)
- 항목은 어떤 종류의 근거를 요구하는지 선언할 수 있다. [용어집의 Coverage Requester](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/terminology.md#L27)
- 연결 상태를 여섯 가지로 나눈다. [상태 표](https://github.com/itsallcode/openfasttrace/blob/6534a03736f4643436cc849fd70ee9e24b1e82a9/doc/user_guide/use_cases/understanding_and_fixing_broken_requirement_branches.md#L44-L49)

| 상태 | 뜻 |
| --- | --- |
| Covers | 정상이다. |
| Outdated | 옛 판본을 가리킨다. |
| Predated | 더 새 판본을 가리킨다. |
| Ambiguous | 같은 식별자가 둘 있다. |
| Unwanted | 요구하지 않은 근거다. |
| Orphaned | 없는 항목을 가리킨다. |

OpenFastTrace는 기존 프로젝트에서 명세를 거꾸로 만드는 에이전트 스킬 `openfasttrace-reverse-specs`도 공개한다.

- 사용자 안내서를 의도의 1차 자료로, 소스 코드를 구현된 동작의 증거로 본다. [증거 순서](https://github.com/itsallcode/openfasttrace-ai-skills/blob/ee6699784da551c878ec5eebf43ce8843bf06176/skills/openfasttrace-reverse-specs/SKILL.md#L33-L47)
- 추론한 항목마다 출처(안내서, README, 시험, 코드, 실행 동작 등)를 기록한다. 안내서와 코드가 어긋나면 어느 쪽도 조용히 택하지 않고 `OPEN_ISSUES.md`에 적는다. [운영 규칙](https://github.com/itsallcode/openfasttrace-ai-skills/blob/ee6699784da551c878ec5eebf43ce8843bf06176/skills/openfasttrace-reverse-specs/SKILL.md#L21-L33)
- 코드는 고치지 않되 표식 주석은 넣는다.

### Unfold Lens에 주는 점

- **가져올 것** · 명세를 가리키는 연결에 판본을 넣는다. 명세가 바뀌면 설명이 낡았다는 것을 기계적으로 알 수 있다. [초기 구상](../origins/01-project-motivation.md) 5단계의 변경 감지에 해당한다.
- **가져올 것** · 연결의 범위를 파일, 함수, 줄 범위로 구분한다.
- **가져올 것** · 요구한 근거 종류를 선언하고 없는 것을 드러낸다. 초기 구상의 예시 표에서 "명세 미확인", "검증 미확인"으로 적은 행과 같은 역할이다.
- **한계** · 두 도구 모두 대상 저장소에 표식이 있어야 동작한다. 표식이 없는 프로그램에서는 연결을 추론해야 하고, 그 연결은 추론으로 표시해야 한다.
- **차이** · `openfasttrace-reverse-specs`는 명세 문서를 새로 쓰고 대상 코드에 표식 주석을 넣는다. Unfold Lens는 대상 저장소를 수정하지 않기로 했으므로 이 부분은 따르지 않는다. [분석 대상과 기록에 대한 결정](03-target-constraints.md) 참고.

## 2. SCIP

SCIP는 소스 코드 색인을 담는 언어 중립 형식이고 Protobuf 스키마로 정의된다.

### 심볼 식별자

```text
<symbol>  ::= <scheme> ' ' <package> ' ' (<descriptor>)+ | 'local ' <local-id>
<package> ::= <manager> ' ' <package-name> ' ' <version>
```

- 기술자(descriptor)는 접미사로 종류를 나타낸다. 이름공간은 `/`, 타입은 `#`, 항은 `.`, 메서드는 `().`, 매크로는 `!`이다. [심볼 문법](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L148-L190)
- 기술자 목록은 패키지 안에서 유일한 정규화된 이름을 이룬다. 문서 밖에서 접근할 수 없는 것은 `local` 심볼로 둔다.
- 식별자에 패키지 관리자, 패키지 이름, 패키지 판본이 들어간다.
- 식별자를 정수가 아닌 문자열로 둔 것은 명시된 설계 결정이다. [설계 근거](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/docs/DESIGN.md#L89-L124)

### 위치와 역할

- 문서(`Document`)는 `relative_path`와 출현(`Occurrence`) 목록을 갖는다. 경로는 `Metadata.project_root` 기준의 상대 경로다. [Document](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L76-L119)
- 출현은 반열린 범위, 심볼, 역할 비트를 갖는다. 역할은 `Definition`, `Import`, `WriteAccess`, `ReadAccess`, `Generated`, `Test`, `ForwardDefinition`이다. [SymbolRole](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L524-L546)
- `enclosing_range`는 정의 전체의 범위다. 스키마 주석은 함수 본문에서 참조하는 심볼을 찾아 호출 계층을 만드는 데 쓴다고 적는다. [Occurrence](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L692-L800)
- 심볼 사이 관계는 `is_reference`, `is_implementation`, `is_type_definition`, `is_definition`이다. [Relationship](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L465-L515)
- `Metadata`에는 스키마 판본, 색인 도구 정보, `project_root`, 텍스트 인코딩이 있다. [Metadata](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/scip.proto#L41-L54)

### 색인기

README가 나열하는 색인기는 scip-java(Java, Scala, Kotlin), scip-typescript(TypeScript, JavaScript), rust-analyzer(Rust), scip-clang(C, C++), scip-ruby, scip-python, scip-dotnet(C#, Visual Basic), scip-dart, scip-php다. [색인기 목록](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/README.md#L33-L46)

### Unfold Lens에 주는 점

- **가져올 것** · 구현 근거의 주소를 심볼 식별자, 파일 경로, 범위로 적는다. 줄 번호는 코드가 조금만 움직여도 어긋나지만 심볼 식별자는 이름이 바뀌기 전까지 유지된다.
- **가져올 것** · 역할 비트. 값을 쓰는 곳과 읽는 곳을 구분하고, 시험 코드와 생성된 코드를 가려낼 수 있다.
- **빠진 것** · `Metadata`에 커밋 필드가 없다. 색인이 어느 커밋의 것인지는 Unfold Lens가 따로 기록해야 한다.
- **빠진 것** · 호출 관계는 출현과 `enclosing_range`에서 계산해야 한다. 조건 분기, 값의 흐름, 실행 정보는 스키마에 없다. "이 값을 결정한 조건문"을 가리키려면 다른 수단이 필요하다.
- **한계** · 색인기가 없는 언어에서는 쓸 수 없다. 그런 언어는 언어 서버(LSP)에 위치를 주고 질의하거나 텍스트 검색으로 내려가야 한다.

## 3. 테스트별 커버리지

어느 시험이 어느 줄을 실행했는지 얻는 방법은 도구마다 다르다. 네 가지를 확인했다.

| 방법 | 예 | 동작 | 확인한 곳 |
| --- | --- | --- | --- |
| 실행 중 맥락 전환 | coverage.py | `dynamic_context = test_function`으로 시험 함수마다 맥락을 바꿔 따로 기록한다. 자료 파일은 SQLite다. | [contexts.rst](https://github.com/nedbat/coveragepy/blob/7653ed5c50e366f4a7c8a551ba6292602aca8d80/doc/contexts.rst#L50-L130) |
| 형식에 시험 이름 기록 | LCOV | 파일 구역 앞의 `TN:` 줄이 그 자료를 만든 시험의 이름이다. 추적 파일을 이어 붙여도 이름으로 구분된다. | [geninfo](https://github.com/linux-test-project/lcov/blob/50e8639d67f573dd0081f2292e6d3b49909d5a57/docs/man/geninfo.rst#L1561-L1642) |
| 실행마다 파일 분리 | LLVM(Rust), V8(Node.js) | `LLVM_PROFILE_FILE`의 `%p`가 프로세스 번호로 바뀐다. `NODE_V8_COVERAGE`는 지정한 디렉터리에 JSON을 쓰고 하위 프로세스에 전달된다. | [rustc](https://github.com/rust-lang/rust/blob/3798032db0bbbe41d60f74878866d1d2724fe138/src/doc/rustc/src/instrument-coverage.md#L100-L194), [Node.js](https://github.com/nodejs/node/blob/75791d9e9d481f66d8fd92759a266e6597a831c3/doc/api/cli.md#L4770) |
| 시험 실행기가 계측 | Stryker | `coverageAnalysis`의 기본값이 `perTest`다. 공식 실행기 플러그인에서만 되고 임의 명령 실행기에서는 안 된다. | [configuration.md](https://github.com/stryker-mutator/stryker-js/blob/1e0289ad6735bfdcc353e1ab4e89077b178eec0d/docs/configuration.md#L147-L161) |

- cargo-llvm-cov는 `--lcov`로 LCOV를 내보내고 `cargo nextest` 실행을 지원한다. [--lcov](https://github.com/taiki-e/cargo-llvm-cov/blob/027058d3841b48e040d8a97020bf75aaff149ea1/README.md#L73), [nextest](https://github.com/taiki-e/cargo-llvm-cov/blob/027058d3841b48e040d8a97020bf75aaff149ea1/README.md#L397)
- coverage.py에서 시험 실행기가 시험 앞과 사이에 실행한 코드는 빈 맥락에 기록된다.
- **추론** · 세 번째 방법으로 시험별 자료를 얻으려면 시험 하나를 한 번의 실행으로 돌려야 한다. 두 문서는 이 용법을 직접 설명하지 않는다.
- **미확인** · Stryker가 시험별 커버리지를 다른 도구가 읽을 형식으로 내보내는지 모른다. Jest와 Vitest에 내장된 시험별 커버리지가 있는지도 모른다.

### Unfold Lens에 주는 점

- **가져올 것** · 공통 분모는 시나리오 하나를 따로 실행하고 그 실행의 커버리지에 이름을 붙이는 것이다. 커버리지 도구가 있는 언어라면 쓸 수 있고, 시나리오 수만큼 실행해야 한다.
- **가져올 것** · LCOV의 `TN:`처럼 기록 자체에 시나리오 이름을 넣는다.
- **한계** · 커버리지는 실행된 줄만 알려 준다. 값과 순서를 모르므로 "사건 5에서 예외가 났다" 같은 설명의 근거가 되지 못한다. 그런 근거에는 실행 추적이 필요하다.
- **주의** · 실행되지 않았다는 기록은 계측 범위 안에서만 뜻이 있다. 범위 밖의 코드는 "기록 없음"으로 적어야 한다.

## 4. 새 분석기 구성에 주는 점

이 절은 제안으로 작성됐고 2026-12-20에 결정으로 채택됐다. 새 분석기를 만들고 아래 구성을 따른다.

**조사에서 확인한 것** · 세 근거를 모두 다루는 도구는 없고, 각 도구는 언어나 표식의 존재에 묶여 있다. 임의의 프로그램을 다루려면 이들을 묶는 층이 필요하다.

새로 만들 부분은 다음 네 가지다.

1. 공통 레코드 형식. [REA의 결과 저장 형식을 참고하기로 한 결정](01-rea-result-format.md)을 따른다. 형식은 [레코드와 설명의 형식](05-record-format.md)에 정했다.
2. 기존 도구의 출력(SCIP 색인, LCOV, JUnit XML, 명세 표식, LSP 응답)을 레코드로 바꾸는 어댑터.
3. 도구가 없는 언어를 위한 단계적 대체. 색인기, 언어 서버, 텍스트 검색, 코드 읽기 순으로 내려가고 어느 단계에서 얻었는지 레코드에 남긴다.
4. 빈 연결을 추론으로 채우고 설명을 쓰는 스킬.

파서, 색인기, 커버리지 계측기는 새로 만들지 않고 이미 있는 것을 호출한다.

## 아직 정하지 않은 것

없음.

이 조사 뒤에 정해지거나 이어진 것은 다음과 같다.

- 새 분석기를 만들고 4절의 구성을 따르기로 했다.
- 대상 저장소는 수정하지 않고, 지원 언어 목록을 정했다. [분석 대상과 기록에 대한 결정](03-target-constraints.md)
- 값과 순서를 담는 실행 추적은 따로 조사했다. [실행 추적 도구 조사](04-execution-trace-tools.md)

## 확인하지 않은 것

- 어느 도구도 실행하지 않았다. 문서에 적힌 동작이 실제와 같은지 모른다.
- SCIP 색인기 각각의 완성도와 README 목록 밖의 색인기.
- LCOV를 내보내는 도구의 전체 범위. 이 문서에서는 cargo-llvm-cov만 확인했고, Verilator, coverlet, cloverage는 [실행 추적 도구 조사](04-execution-trace-tools.md) 2절에서 확인했다.
- cargo-nextest가 시험을 프로세스 단위로 나눠 실행하는지.
