# Rust·Lean·Python 분석과 명령 전환

2026-12-21 · [실행 방법](../spec/analysis-cli.md) · [분석 데이터](../spec/analysis-records.md) · [인수 조건](reconstruction-checks.md) · [이전 구현 기록](reconstruction-progress.md)

## 개발자가 확인할 수 있는 것

예를 들어 `test_sum`이라는 시험을 찾으면 어느 파일의 어느 클래스에 정의됐는지, 시험이 어떤 구현을 호출할 수 있는지, 그 판본에서 해당 시험을 실행한 기록이 있는지 차례로 확인한다. 실행 기록이 있어도 명세에 적힌 입력과 기대값을 확인했는지는 [검증 의무와 판정 기준](../spec/evaluation-input.md)을 대조해야 한다.

| 원본 | 정적 분석에서 식별하는 항목과 관계 | 확인이 필요한 부분 |
| --- | --- | --- |
| [Rust](../../packages/adapters/src/analysis-rust.ts) `.rs` | 모듈, 타입, trait·impl, 공개 선언과 본문, 조건부 처리, 호출 후보, 시험·단언, 주석에 명시한 요구·제약 | 실제 빌드의 `cfg` 선택, 매크로 확장, 타입에 따른 메서드 선택 |
| [Lean](../../packages/adapters/src/analysis-lean.ts) `.lean` | 이름공간과 선언, 명제와 증명 항, 둘 사이의 대상 관계, 직접 참조 후보, `#check`와 `#eval` | 전이 import, 매크로 전개, 타입 추론, 런타임 외부 구현, 실제 공리 의존성 |
| [Python](../../packages/adapters/src/analysis-python.ts) `.py`, `.pyi` | 모듈과 클래스, 인터페이스와 구현, 조건·산술식·호출 후보, 시험·단언. 스텁의 함수는 접점으로 기록한다. | 동적 import, 실행 중 재바인딩, 배포 환경에서 실제로 노출되는 이름 |

[공통 추출기](../../packages/adapters/src/analysis.ts)는 소스 경로를 정렬하고 언어별로 참조 후보를 찾는다. Rust와 Python은 Lezer 구문 트리를 사용한다. Lean은 주석과 문자열을 구별하는 토큰 분석기로 선언 범위를 찾는다. 이름이 같은 다른 언어의 함수는 자동으로 연결하지 않는다. 언어 사이 계약이나 명세와 구현의 관계는 원문을 확인하고 `analysis apply`로 검토 사유를 기록한다.

## 실행 근거를 연결하는 기준

[실행 처리](https://github.com/luuvish/unfold-lens/blob/6f492ff/packages/app/src/analysis-run.ts)는 사용자가 지정한 명령과 인자만 로컬에서 실행한다. 셸을 덧붙이지 않으며 격리된 가상 환경을 제공하지 않는다. [저장 처리](../../packages/store/src/analysis-store.ts)는 분석한 커밋과 현재 HEAD를 비교하고 실행 전후의 작업 트리를 검사한다. 대상이 변경되면 저장을 중단하고 변경된 파일을 사용자에게 남긴다.

- TAP 시험명, Rust 모듈을 포함한 시험명, Python 파일·클래스와 메서드, Lean의 한정된 정리 이름을 대조한다. 고유하게 대응하는 사건이 하나도 없으면 새 결과를 생성하지 않는다.
- 표준 출력과 표준 오류는 각각 8 MiB까지 읽는다. 원본 스트림은 임시 경로에서 삭제한다. 결과에는 커밋·플랫폼, 시작 시각과 종료 코드, 실행 식별자, 스트림과 행 번호, 사건 출력 또는 공리 목록을 남긴다. 식별자는 명령 배열과 실행 시각·종료 코드·양쪽 출력·커밋을 포함해 계산한다.
- `output`은 보고서에 적힌 사건이다. `observed`는 명세의 기대값과 비교할 관측값이다. 자동으로 시험을 연결할 때 `observed`는 비워 둔다. 명령이 실패한 경우 통과로 표시된 사건은 `error`로 남기고 실패와 건너뜀은 구별한다.
- `#print axioms`의 `sorryAx`, 닫히지 않은 공리 목록, 비정상 종료를 성공으로 기록하지 않는다. 명제의 충족 판정에는 증명 전제와 남은 과제를 검토한 별도 근거가 필요하다. `#eval`의 텍스트를 시험 성공으로 연결하지 않는다.

## 전환한 명령과 저장 경로

[공개 CLI](../../packages/cli/src/parse.ts)는 `analysis` 아래의 `scan`, `list`, `show`, `apply`, `run`, `diff`, `serve`를 제공한다. [웹과 API](../../packages/explorer/src/server.ts)는 `/results`와 `/api/v1/results`에서 저장한 결과를 읽는다. 정의를 추출하는 `scan`, 검증을 실시하는 `run`, 검토 자료를 반영하는 `apply`가 각각 독립된 결과를 만든다.

동작 등록 중심의 최상위 명령 11개, 기존 레코드 연결과 변환 경로, 종전 조회 API와 저장소 안의 1차 예제 입력·실행 기록을 제거했다. 현재 결과는 `.unfold-lens/analysis/`에 둔다. 다른 저장소에 남아 있는 파일은 자동 수집·이전·삭제하지 않는다. 과거 설계와 검토 당시의 소스 링크는 해당 시점의 기록으로 남겼다.

## 확인한 실행

macOS arm64의 임시 Git 저장소에 정수 덧셈 예제를 커밋하고 한 번 조사한 뒤 각 실행 결과를 다음 실행의 기준으로 삼았다. 입력은 Rust의 `#[test]` 함수, Python의 `unittest.TestCase` 메서드, Lean의 `theorem exactSum : 1 + 2 = 3 := by rfl`과 `#print axioms exactSum`이다.

| 환경과 실행 | 연결한 사건 | 확인한 범위 |
| --- | --- | --- |
| rustc 1.99.1로 `rustc --test lib.rs` 빌드 후 저장소 밖의 실행 파일 지정 | `stdout:3`, `test tests::adds ... ok` | 시험 하나 통과 |
| Python 3.14.6, `python3 -B -m unittest -v` | `stderr:1`, `test_sum (test_sum.TestSum.test_sum) ... ok` | 클래스와 시험 하나 대응 |
| Lean 4.35.0, `lean A.lean` | `stdout:1`, `Check.exactSum`의 공리 목록 `[]` | 해당 정리의 공리 의존성 보고 확인 |

별도의 의존성 없는 Cargo 1.99.1 프로젝트에서도 같은 시험을 `cargo test --locked --offline`으로 실행해 `stdout:3`에서 같은 판정을 확인했다. 각 저장소에서 세 번 실행한 뒤 `git status --short` 출력은 비어 있었고 `.unfold-lens/`에는 `analysis/`만 남았다. 위 기록은 작은 예제의 직접 실행에 한정한다. [언어 통합 시험](../../tests/analysis-languages.test.mjs)은 정적 분석과 CLI·API 조회를, [실행 경계 시험](../../tests/analysis-run.test.mjs)은 합성 출력의 오연결 방지와 실패 처리를, [CLI 시험](../../tests/reconstruction-cli.test.mjs)은 실제 Node.js 시험의 TAP 연결을 검증한다.

## 저장소 검사

Node.js 26.15.1, npm 11.21.3 환경에서 `npm ci --offline`으로 설치한 뒤 정리·빌드·타입 검사, 패키지 의존성, 문서 링크와 요구사항 매핑, 추출 순서와 경로 구분자를 바꾼 결정성 검사를 통과했다. `npm test`는 160건 중 158건 통과, 실패 0건이다. Docker 데몬에 연결할 수 없어 실제 컨테이너 시험 두 건을 건너뛰었다. 다른 운영체제에서의 실행은 확인하지 않았다.
