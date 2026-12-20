# 분석 대상과 기록에 대한 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음 |

## 결정

1. **대상 저장소를 수정하지 않는다.** 표식 주석을 포함해 대상 코드에 아무것도 넣지 않는다. 분석 결과와 연결 정보는 별도의 디렉터리에 분리해 기록한다.
2. **널리 쓰이는 주요 언어를 지원한다.** 목록은 아래 표에 있고 닫혀 있지 않다. 지원 순서는 표 아래에 있다.
3. **분석 데이터는 대상 프로젝트 루트 아래 `.unfold-lens/`에 둔다.** 그 안의 `.gitignore`로 대상 저장소의 git 상태에 나타나지 않게 한다.
4. **도구가 실행 중에 만드는 파일도 `.unfold-lens/` 아래에 계층 구조로 둔다.** 빌드 산출물, 커버리지 파일, 추적 파일, 도구의 설정 파일이 해당한다.
5. **소스의 사본을 두지 않는다.** 레코드에 커밋을 적어 연결하고, 소스는 원본 저장소에서 읽는다. 단, `remote`/`vm` Runner에서는 원격 실행 공간에 한해 대상 커밋의 임시 읽기 전용 체크아웃을 실행용으로만 쓰고 `runs/`·`records/`만 회수한 뒤 정리한다([실행 환경, 크로스 플랫폼과 도구체인 관리](08-execution-environments-and-runners.md)).
6. **호출과 반환 사건의 기록은 AppMap 형식을 먼저 쓴다.** AppMap으로 담기 어려운 기록(파형, 커버리지 등)은 변환하지 않고 도구가 낸 형식 그대로 보관한다. 레코드는 파일, 신호 경로, 시각 범위 같은 주소만 갖는다.
7. **Lean은 실행 추적 대신 증명, 평가, 프로세스 경계 관찰을 검증 근거로 삼는다.** 근거 구분에 "증명에서 확인"을 더하고, "증명됨"과 "그렇게 실행됨"을 따로 적는다. 내용은 [실행 추적 도구 조사](04-execution-trace-tools.md) 4절에 있다.
8. **대상은 git 저장소여야 한다.** git을 쓰지 않는 대상은 분석하지 않는다.
9. **분석은 커밋된 상태에서 한다.** 커밋되지 않은 변경이 있으면 커밋한 뒤에 분석한다. 추적되지 않는 파일도 커밋되지 않은 변경으로 본다.
10. **출력 위치를 `.unfold-lens/` 아래로 돌릴 수 없는 도구는 예외로 관리한다.** 예외는 아래 예외 목록에 명시한다. 예외로 `.unfold-lens/` 밖에 생긴 파일은 실행 뒤에 지운다. 지우는 것은 목록에 적힌 경로에서 실행 전에 없던 것뿐이다. 이미 있던 빌드 디렉터리는 그대로 쓰고 지우지 않는다.
11. **추적 중인 파일이 바뀐 실행은 근거로 쓰지 않는다.** 파일을 바꾸지 못하게 하는 도구 옵션을 먼저 쓴다. 그래도 바뀌면 그 실행을 무효로 하고, 파일을 되돌리지 않은 채 멈추고 알린다.
12. **레코드와 설명의 형식은 [레코드와 설명의 형식](05-record-format.md)을 따른다.**

지원 언어는 다음과 같다.

| 분류 | 언어 |
| --- | --- |
| 시스템 | C, C++, Rust |
| JVM | Java, Kotlin, Scala, Clojure |
| .NET | C# |
| 스크립트 | Python, Perl, Lua, Ruby, Tcl, JavaScript, TypeScript |
| 셸 | Bash, Csh |
| 함수형과 증명 | Haskell, Lean |
| 하드웨어 기술 | Verilog, SystemVerilog, VHDL, SystemC |

분석 대상은 특정 프로그램이 아니며, 소스와 문서가 있는 어떤 프로그램이든 분석할 수 있어야 한다는 요구가 이 결정들의 바탕이다.

### 지원 순서

1. Rust
2. Lean
3. JavaScript
4. TypeScript
5. Python
6. Bash
7. Csh
8. Verilog
9. SystemVerilog
10. VHDL
11. Java
12. C, C++
13. C#
14. SystemC
15. Kotlin
16. Scala
17. Ruby
18. Perl
19. Lua
20. Haskell
21. Clojure
22. Tcl

1번부터 13번까지는 사용자가 정했다. 14번부터는 사용자의 위임으로 정했다. 이미 지원한 언어의 수단을 다시 쓰는 언어(SystemC, Kotlin, Scala)를 앞에 두고, 그 뒤는 아래 "지원 언어와 기존 공통 수단의 범위" 표에서 수단이 많이 확인된 순서다.

### 지원 수준

언어의 지원 수준은 단계로 매기지 않고, 얻을 수 있는 근거의 종류별로 적는다.

| 항목 | 뜻 |
| --- | --- |
| 코드 주소 | 코드의 범위를 레코드로 가리킨다. |
| 정적 색인 | 심볼의 정의와 참조를 도구로 얻는다. |
| 실행 범위 | 시나리오별로 실행된 줄을 얻는다. |
| 값과 순서 | 호출, 인자, 반환값이나 신호의 값을 얻는다. |
| 증명 | 정리와 그 정리가 의존하는 공리를 얻는다. |

- 코드 주소와, 검증 근거(실행 범위, 값과 순서, 증명) 가운데 하나 이상을 얻으면 그 언어를 지원한다고 한다.
- 언어별로 무엇이 되는지는 구현 상태다. 구현한 뒤에 실행 결과로 적는다.

### `.unfold-lens/` 배치

최상위 배치는 사용자가 정했고, 그 아래 세부 배치와 이름은 사용자의 위임으로 2026-12-20에 정했다. 같은 날 [실행 환경, 크로스 플랫폼과 도구체인 관리](08-execution-environments-and-runners.md)에서 `<플랫폼>` 계층, `env/`, `config/env.json`을, [스키마 버전, 검토 입력 물리 배치와 설명 확장 결정](11-schemas-and-review-storage.md)에서 `reviews/<커밋>/`을 더했다.

```text
<대상 프로젝트 루트>/
└─ .unfold-lens/
   ├─ .gitignore                                        내용은 `*` 한 줄
   ├─ config/
   │  ├─ env.json                                       Runner·툴체인·환경 변수 오버라이드(선택)
   │  └─ <도구>/                                         도구 설정 파일
   ├─ scenarios/<시나리오>/                              시나리오 정의와 입력 파일
   ├─ env/<커밋>/<플랫폼>/<도구>/                        새로 만든 격리 런타임 환경(예: uv/venv)
   ├─ index/<커밋>/<플랫폼>/<도구>/                      정적 색인(플랫폼 비의존 도구는 `any`)
   ├─ build/<커밋>/<플랫폼>/<구성>/                      빌드 산출물
   ├─ runs/<커밋>/<시나리오>/<실행>/<도구>/              실행 한 번에서 도구가 낸 파일
   ├─ records/<커밋>/                                    불변 레코드
   ├─ reviews/<커밋>/                                    누적 검토 입력(동작·후보·연결·탐색 범위)
   └─ explanations/<커밋>/                               설명
```

| 자리 | 이름을 짓는 규칙 | 예 |
| --- | --- | --- |
| `<커밋>` | 전체 커밋 해시 | |
| `<플랫폼>` | `<os>-<arch>` 소문자 하이픈 조합. 플랫폼에 무관한 정적 색인은 `any`를 쓴다. | `darwin-arm64`, `linux-amd64`, `windows-amd64`, `any` |
| `<도구>` | 도구의 명령 이름. Unfold Lens가 직접 받은 표준 출력과 표준 오류는 `process`에 둔다. | `scip-typescript`, `verilator`, `process` |
| `<구성>` | 빌드 구성의 이름. 계측 옵션이 다르면 구성을 나눈다. | `default`, `coverage` |
| `<시나리오>` | 소문자와 하이픈으로 된 이름 | `login-ok` |
| `<실행>` | 실행을 시작한 UTC 시각 | `20261220T162534Z` |

- 색인, 환경, 빌드, 실행 기록은 어느 커밋의 것인지가 근거의 일부이므로 경로에 커밋을 넣는다.
- `config/`와 `scenarios/`는 여러 커밋에서 다시 쓰므로 커밋 아래에 두지 않는다.
- `env/`, `index/`, `build/`, `runs/` 아래에는 도구가 낸 파일만 둔다. 만든 명령, 도구 판본, 종료 코드, 실행 환경은 `records/`의 레코드에 적는다.
- `.gitignore`에 `*` 한 줄을 두면 대상 저장소의 `.gitignore`를 고치지 않아도 git 상태에 나타나지 않는다. 임시 저장소에서 `git status`로 확인했다.

### 예외 목록

대상 저장소의 `.unfold-lens/` 밖에 파일을 만들 수밖에 없는 도구를 여기에 적는다. 목록에 없는 도구는 `.unfold-lens/` 밖에 파일을 만들지 않는 방식으로만 쓴다.

뒤처리는 여기 적힌 경로에만 한다. 실행 전에 없던 것만 지우고, 실행 전에 있던 것은 그대로 둔다. 목록에 없는 경로에 변화가 생기면 지우지 않고 멈추고 알린다.

| 도구 | `.unfold-lens/` 밖에 만드는 것 | 상태 | 근거 |
| --- | --- | --- | --- |
| appmap-node | 설정 파일이 없을 때 만드는 기본 `appmap.yml`, 기본 출력 디렉터리 `tmp/appmap` | 후보. 위치를 돌릴 방법이 있는지 확인하지 않았다. | [README](https://github.com/getappmap/appmap-node/blob/4c20127acd695cc13f9480c670e1af685f24a035/README.md#L35-L41) |
| 소스 트리 안에 산출물을 만드는 빌드 | 빌드 산출물 | 후보. Cargo는 출력 위치를 돌릴 수 있어 해당하지 않는다(아래 "실행해서 확인한 것"). 다른 빌드 도구는 확인하지 않았다. | 없음 |
| 프로젝트 루트에 의존성을 설치하는 도구 | 의존성 디렉터리(`node_modules` 등) | 후보. 확인하지 않았다. | 없음 |
| Lake (Lean) | `.lake/`의 의존성과 빌드 결과 | 후보. README에는 `packagesDir`와 `buildDir`가 패키지 설정 항목으로 나온다. 명령줄에서 바꾸는 방법은 README에서 찾지 못했다. | [README](https://github.com/leanprover/lean4/blob/3f84302a74a7ec717fe0abdb1ca7a5f2941fe666/src/lake/README.md#L186-L190) |

## 결정이 뜻하는 것

이 절은 결정에 대한 해석이다.

- **명세 연결** · 소스에 표식을 적는 방식은 쓸 수 없다. 코드 밖에서 코드를 가리키는 방식만 남는다. StrictDoc의 "요구사항에서 코드로" 방향 연결이 그 선례다. [근거를 얻는 기존 형식 조사](02-evidence-source-formats.md) 1절 참고.
- **주소** · 코드를 밖에서 가리키므로 주소가 코드 변경에 견뎌야 한다. 커밋, 경로, 범위, 심볼 식별자를 함께 적는다.
- **실행** · 추적문을 넣거나 설정 파일을 추가하는 계측은 쓸 수 없다. 실행 옵션, 환경 변수, 에이전트, 디버거 접속으로 켜는 방식만 쓴다. [실행 추적 도구 조사](04-execution-trace-tools.md) 참고.
- **사본 없음** · 빌드와 실행은 원본 작업 트리에서 한다. 도구의 출력 위치는 실행 옵션이나 환경 변수로 `.unfold-lens/` 아래를 가리키게 한다. 그렇게 할 수 없는 도구는 예외 목록에 올린다.
- **커밋 연결** · 레코드의 주소는 커밋, 경로, 범위다. 과거 커밋의 소스는 체크아웃하지 않고 git 객체에서 읽을 수 있다(`git show <커밋>:<경로>`).
- **커밋 규칙** · 기록은 항상 하나의 커밋에 대응한다. 커밋은 대상의 소유자가 하는 것으로 읽었다. Unfold Lens가 대신 커밋하면 대상 저장소를 수정하게 된다.
- **예외의 뒤처리** · 지우는 범위를 예외 목록에 적힌 경로로 좁힌 이유는 다음과 같다. 실행 전후를 비교해 새로 생긴 것을 모두 지우면, 분석이 도는 동안 사용자가 만든 파일도 지워진다. 같은 이유로 추적 중인 파일을 스스로 되돌리지 않는다.
- **이미 있는 빌드 디렉터리** · 대상에 `.lake/`나 `node_modules/`가 이미 있으면 그대로 쓰므로, 그 안에 새 산출물이 남을 수 있다. 실행마다 지우면 매번 다시 받고 빌드해야 한다.
- **첫 언어 Rust** · 정적 색인은 rust-analyzer, 커버리지는 cargo-llvm-cov로 얻는다. 값은 DAP 어댑터로 읽는다. 호출을 기록하는 `uftrace`는 이후 [실행 환경, 크로스 플랫폼과 도구체인 관리](08-execution-environments-and-runners.md)에서 `container` Runner를 도입하기로 하면서 Linux 컨테이너에서 선택적으로 쓸 수 있게 됐다. 하드웨어 성능 카운터에 의존하는 `rr`은 계속 보류한다. [실행 추적 도구 조사](04-execution-trace-tools.md) 1절 참고.
- **둘째 언어 Lean** · SCIP 색인기 목록과 DAP 어댑터 목록에 없다. 검증 근거는 결정 7을 따른다. 정적 색인을 무엇으로 얻을지는 확인하지 않았다. Lake의 출력 디렉터리는 예외 목록에 후보로 올렸다.
- **실행 기록의 범위(추론)** · 실행 기록은 작업 트리에 체크아웃된 커밋에 대해서만 새로 만들 수 있다. 다른 커밋을 실행하려면 체크아웃을 바꾸거나 작업 트리를 따로 만들어야 하고, 뒤쪽은 사본에 해당한다.

### 지원 언어와 기존 공통 수단의 범위

두 공식 목록에 각 언어가 있는지 확인했다. 목록에 없다는 것이 도구가 없다는 뜻은 아니다.

| 언어 | [SCIP README의 색인기 목록](https://github.com/sourcegraph/scip/blob/17d1ad2e451ec09b174541171a8871dfd35a4ad1/README.md#L33-L46) | [DAP 공식 어댑터 목록](https://github.com/microsoft/debug-adapter-protocol/blob/221bcb97ed3202abae2056dbc241e08ed02cb5c4/_implementors/adapters.md) |
| --- | --- | --- |
| C, C++ | 있음 (scip-clang) | 있음 |
| Rust | 있음 (rust-analyzer) | 있음 |
| Java, Kotlin, Scala | 있음 (scip-java) | 있음 |
| Python | 있음 (scip-python) | 있음 |
| Ruby | 있음 (scip-ruby) | 있음 |
| JavaScript, TypeScript | 있음 (scip-typescript) | 있음 (JavaScript Debugger) |
| C# | 있음 (scip-dotnet) | 있음 |
| Perl | 없음 | 있음 |
| Lua | 없음 | 있음 |
| Haskell | 없음 | 있음 |
| Bash, Csh | 없음 | 없음 |
| Tcl | 없음 | 없음 |
| Lean | 없음 | 없음 |
| Clojure | 없음 | 없음 |
| Verilog, SystemVerilog, VHDL | 없음 | 없음 |
| SystemC | C++ 라이브러리이므로 C++ 수단을 쓴다고 추론한다. | 같음 |

하드웨어 기술 언어에는 언어 서버와 파서가 따로 있다.

- Verible은 SystemVerilog(IEEE 1800-2017) 파서와 언어 서버 `verible-verilog-ls`를 제공하고 구문 트리를 JSON으로 내보낸다. [Verible README](https://github.com/chipsalliance/verible/blob/18044dc8bb8f2cdfdabc10f288a39b3ffd11bd01/README.md#L13-L16) 같은 README에 Kythe 색인 추출기도 언급된다.
- slang은 SystemVerilog의 어휘 분석, 구문 분석, 타입 검사, 정교화를 하는 라이브러리다. [slang README](https://github.com/MikePopoloski/slang/blob/d958dd0adf282967f659087f36bae5eb5686d585/README.md#L8)
- rust_hdl의 `vhdl_ls`는 VHDL 언어 서버이고 심볼 이동과 참조 찾기를 지원한다. [rust_hdl README](https://github.com/VHDL-LS/rust_hdl/blob/4146be55aa3c68cec240de0a14fbe853449dac62/README.md#L31)

두 목록 어디에도 없는 언어가 많으므로, 색인기에서 언어 서버, 텍스트 검색, 코드 읽기로 내려가는 단계적 대체가 필요하다는 [02 문서](02-evidence-source-formats.md) 4절의 제안이 더 중요해진다.

## 아직 정하지 않은 것

이 문서에서 나온 질문은 모두 정했다. 남은 질문은 [레코드와 설명의 형식](05-record-format.md)의 같은 절에 있다.

## 실행해서 확인한 것

- Cargo 1.97.1(macOS arm64)에서 `CARGO_TARGET_DIR`를 `.unfold-lens/build/<커밋>/default`(`<플랫폼>` 계층 도입 전 배치)로 주고 `--locked`를 붙여 `cargo build`와 `cargo test`를 실행했다. 실행 뒤 대상에서 `git status --porcelain --ignored`에 `.unfold-lens/` 말고는 나오지 않았다. 대상은 [elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/README.md)의 커밋 하나다.

## 확인하지 않은 것

- 예외 목록의 후보가 실제로 출력 위치를 돌릴 수 없는지. 그 도구들을 실행해 보지 않았다.
- Cargo 문서의 원문. 위 확인은 실행 결과이고, `CARGO_TARGET_DIR`와 `--locked`가 모든 경우에 대상을 바꾸지 않는다고 문서에서 확인한 것은 아니다.
