# 실행 추적 도구 조사: 값과 순서를 얻는 방법

| 항목 | 내용 |
| --- | --- |
| 상태 | 조사 결과. 3절은 해석이다. 4절과 끝의 "이 조사 뒤에 정해진 것"은 2026-12-20의 결정이다. |
| 조사일 | 2026-12-20 |
| 방법 | 웹 검색으로 후보를 찾고, 각 도구의 문서 원문을 커밋을 고정해 확인했다. 도구를 설치하거나 실행하지 않았다. |

## 질문

[근거를 얻는 기존 형식 조사](02-evidence-source-formats.md)에서 커버리지는 실행된 줄만 알려 준다는 것을 확인했다. "어떤 값으로, 어떤 순서로 실행됐는가"를 얻는 도구가 있는지 찾았다. 조건은 [분석 대상과 기록에 대한 결정](03-target-constraints.md)의 두 가지, 대상 저장소를 수정하지 않는 것과 지원 언어 목록이다.

## 요약

모든 언어를 다루는 도구는 없다. 찾은 수단은 네 부류다.

| 부류 | 동작 | 예 | 범위 |
| --- | --- | --- | --- |
| 언어 런타임의 추적 기능 | 실행 옵션이나 환경 변수로 내장 훅을 켠다. | `bash -x`, `perl -d`, Lua `debug.sethook`, Tcl `trace`, Ruby `TracePoint` | 스크립트 언어와 셸 |
| 디버거 프로토콜(DAP) | 중단점을 걸고 값을 읽는 언어 중립 프로토콜이다. | lldb-dap, JavaScript Debugger, rdbg, Haskell Debugger | 어댑터가 있는 언어 |
| 기록기 | 호출, 인자, 반환값을 파일로 남긴다. | AppMap, uftrace, Ulyp, VizTracer, rr, CodeTracer | 도구마다 언어가 정해져 있다. |
| 시뮬레이터 파형 | 신호 값의 변화를 시간순으로 남긴다. | Verilator, GHDL, Icarus Verilog | 하드웨어 기술 언어 |

## 1. 언어별 확인 결과

"켜는 방법"은 대상 소스를 고치지 않고 쓸 수 있는 것만 적었다.

| 언어 | 켜는 방법 | 얻는 것 | 확인한 곳 |
| --- | --- | --- | --- |
| C, C++, Rust | uftrace. 계측 옵션으로 컴파일하거나 `-P.`로 동적 패치한다. | 함수 진입과 종료, 인자, 반환값 | [대상 언어](https://github.com/namhyung/uftrace/blob/6cddfe8c0d7b3bac07bf55d4f2c0cd2bd3257ff0/README.md#L11-L14), [계측 방식](https://github.com/namhyung/uftrace/blob/6cddfe8c0d7b3bac07bf55d4f2c0cd2bd3257ff0/README.md#L33-L38), [인자와 반환값](https://github.com/namhyung/uftrace/blob/6cddfe8c0d7b3bac07bf55d4f2c0cd2bd3257ff0/README.md#L80-L91) |
| C, C++, Rust | rr. 실행을 기록하고 gdb로 거꾸로 재생한다. | 실행 전체의 재생 | [시스템 요구](https://github.com/rr-debugger/rr/blob/4d578ef46fcaf0abb96aa2352ba052ed9e327a54/README.md#L16-L23) |
| Python | `viztracer --log_func_args --log_func_retval script.py` | 함수 호출, 인자, 반환값 | [소스 변경 없음](https://github.com/gaogaotiantian/viztracer/blob/84e02cf25b3371296a1011af54780c2530ad2914/docs/source/extra_log.rst#L4), [옵션](https://github.com/gaogaotiantian/viztracer/blob/84e02cf25b3371296a1011af54780c2530ad2914/docs/source/extra_log.rst#L121-L142) |
| Perl | `PERLDB_OPTS="NonStop frame=N AutoTrace LineInfo=파일" perl -d script` | 문장 단위 추적, 서브루틴 진입과 종료. `frame`의 비트 4는 인자, 비트 16은 반환값을 찍는다. | [AutoTrace와 LineInfo](https://github.com/Perl/perl5/blob/af3c60d68501d307c26041ea202a49851402fc0f/pod/perldebug.pod#L742-L756), [frame](https://github.com/Perl/perl5/blob/af3c60d68501d307c26041ea202a49851402fc0f/pod/perldebug.pod#L775-L791), [무인 실행](https://github.com/Perl/perl5/blob/af3c60d68501d307c26041ea202a49851402fc0f/pod/perldebug.pod#L884-L888) |
| Perl | `perl -d:MOD script`로 `Devel::MOD` 추적 모듈을 건다. | 모듈에 따라 다르다. | [perlrun](https://github.com/Perl/perl5/blob/af3c60d68501d307c26041ea202a49851402fc0f/pod/perlrun.pod#L384-L392) |
| Lua | `debug.sethook`의 call, return, line 사건과 `debug.getlocal` | 호출, 반환, 줄, 지역 변수와 매개변수의 값 | [sethook](https://github.com/lua/lua/blob/febad3d2559631411aaa9916597617ed5a76a185/manual/manual.of#L9323-L9353), [getlocal](https://github.com/lua/lua/blob/febad3d2559631411aaa9916597617ed5a76a185/manual/manual.of#L9248), [-l 옵션](https://github.com/lua/lua/blob/febad3d2559631411aaa9916597617ed5a76a185/manual/manual.of#L9461) |
| Bash | `bash -x script`와 `BASH_XTRACEFD` | 확장을 마친 명령과 인자, 실행 순서. 추적을 표준 오류와 다른 파일 기술자로 보낼 수 있다. | [Bash 5.3 설명서](https://www.gnu.org/software/bash/manual/bash.txt)의 Bash Variables와 The Set Builtin 절 |
| Csh | `csh -x`, `csh -v` | `-x`는 실행 직전의 명령, `-v`는 이력 치환 뒤의 입력 줄 | [tcsh 설명서](https://github.com/tcsh-org/tcsh/blob/deb2ee64d601c20fc4b9c902820223097a3f3e9b/tcsh.man.in#L218-L230) |
| Ruby | `rdbg -c -- 명령`으로 실행하고 `trace call`, `record on`을 쓴다. | 메서드 호출 추적, 기록과 재생 | [추적](https://github.com/ruby/debug/blob/fe602f0c10788bde199140507be3202897832e1d/README.md#L61), [rdbg -c](https://github.com/ruby/debug/blob/fe602f0c10788bde199140507be3202897832e1d/README.md#L251-L260), [record](https://github.com/ruby/debug/blob/fe602f0c10788bde199140507be3202897832e1d/README.md#L862) |
| Ruby | `TracePoint`의 `parameters`, `return_value`, `binding` | 메서드 매개변수, 반환값, 실행 문맥 | [trace_point.rb](https://github.com/ruby/ruby/blob/0a1ba84187c458fff101d8f9c1599ecc9bd1a074/trace_point.rb#L329) |
| Tcl | `trace add execution 프로시저 {enter leave enterstep leavestep} 콜백` | 완전히 확장된 명령 문자열, 결과 코드, 결과 값 | [trace 설명서](https://github.com/tcltk/tcl/blob/f885b71f9fbf7fd9b2041f475df1fc8b323989c3/doc/trace.n#L80-L124) |
| Java, Kotlin | `-javaagent:ulyp-agent.jar -Dulyp.methods=... -Dulyp.file=파일` | 메서드 호출, 인자, 반환값 | [Ulyp](https://github.com/0xaa4eb/ulyp/blob/47608ab6ffa4b892e991bca74f993f8d90e6223f/README.md#L57-L59) |
| Java | `-javaagent:appmap.jar -Dappmap.config.file=파일` | AppMap 형식의 호출과 반환 | [appmap-java](https://github.com/getappmap/appmap-java/blob/568ae9c1e64705f07fc496240e9a968103c3ced9/README.md#L37) |
| C# | `dotnet-trace collect --process-id PID --output 파일`, DAP 서버 netcoredbg | 실행 중인 프로세스의 런타임 추적 파일. 메서드 인자와 반환값을 담는지는 확인하지 못했다. | [dotnet-trace](https://github.com/dotnet/diagnostics/blob/5e7c131a6f7106a8e7af756a620db7b58f83267c/documentation/dotnet-trace-instructions.md#L7-L9), [netcoredbg](https://github.com/Samsung/netcoredbg/blob/9744e1f051866215611b8440c638042aa2aa2f72/README.md#L4) |
| Clojure | FlowStorm. 개발용 별칭이나 프로필로 컴파일러를 ClojureStorm으로 바꾸면 코드가 자동으로 계측된다. | 실행 전체를 기록해 앞뒤로 살펴보는 디버거의 기록 | [FlowStorm](https://github.com/flow-storm/flow-storm-debugger/blob/6e8217ee3c5d8c7910edf2f457747784a193e12c/Readme.md#L5-L16) |
| Clojure | `(trace-ns 이름공간)`으로 이름공간의 모든 함수를 실행 중에 추적한다. | 호출 인자와 반환값 | [tools.trace](https://github.com/clojure/tools.trace/blob/27760d3f5c5baad0c457bf0343218d71e69ea9b4/README.md#L55-L70) |
| JavaScript, TypeScript | `node inspect --probe 파일:줄 --expr 식 --json` | 지정한 위치에 도달할 때마다 식의 값. 조건과 횟수 제한을 줄 수 있다. | [probe 모드](https://github.com/nodejs/node/blob/75791d9e9d481f66d8fd92759a266e6597a831c3/doc/api/debugger.md#L275-L288) |
| JavaScript, TypeScript | `npx appmap-node 명령` | AppMap 형식의 호출과 반환 | [appmap-node](https://github.com/getappmap/appmap-node/blob/4c20127acd695cc13f9480c670e1af685f24a035/README.md#L7-L15) |
| Haskell | GHCi의 `:trace`와 `:history`, DAP 서버 `hdb` | 평가 단계의 기록 | [추적과 이력](https://github.com/ghc/ghc/blob/59058fbf270c059176a610362dcf6a3159699bcd/docs/users_guide/ghci.rst#L1739-L1751), [:trace](https://github.com/ghc/ghc/blob/59058fbf270c059176a610362dcf6a3159699bcd/docs/users_guide/ghci.rst#L3085-L3089), [hdb](https://github.com/well-typed/haskell-debugger/blob/2bb5d99a39109bf022b7bada896ab90732015278/README.md#L23-L26) |
| Lean | 소스를 고치지 않는 방법을 찾지 못했다. | gdb와 lldb는 스택은 보여 주지만 Lean 값은 읽지 못한다. | [디버거](https://github.com/leanprover/lean4/blob/3f84302a74a7ec717fe0abdb1ca7a5f2941fe666/doc/dev/debugging.md#L29-L31), [dbg_trace](https://github.com/leanprover/lean4/blob/3f84302a74a7ec717fe0abdb1ca7a5f2941fe666/doc/dev/debugging.md#L23-L24) |
| Verilog, SystemVerilog | Verilator의 `--trace-vcd`, `--trace-fst`, `--coverage` | 신호 값의 시간순 변화. 줄, 분기, 토글 커버리지. `verilator_coverage --write-info`는 LCOV로 내보낸다. | [--trace-vcd](https://github.com/verilator/verilator/blob/82c52b78e51a0b9dc16536bfc00e9ef1e1db5f83/docs/guide/exe_verilator.rst#L2339-L2346), [--coverage](https://github.com/verilator/verilator/blob/82c52b78e51a0b9dc16536bfc00e9ef1e1db5f83/docs/guide/exe_verilator.rst#L306-L310), [--write-info](https://github.com/verilator/verilator/blob/82c52b78e51a0b9dc16536bfc00e9ef1e1db5f83/docs/guide/exe_verilator_coverage.rst#L212-L218) |
| Verilog | Icarus Verilog의 `vvp -fst`, `-dumpfile=이름` | 신호 값 변화. 소스의 `$dumpvars` 호출을 전제로 한다. | [vvp 옵션](https://github.com/steveicarus/iverilog/blob/eace79c57b4f3f2979a42ce643eca8a6421519c3/Documentation/usage/vvp_flags.rst#L92-L116) |
| VHDL | GHDL의 `--vcd=파일`, `--fst=파일`, `--wave=파일`, `--coverage` | 신호 값 변화. GHW는 모든 VHDL 타입을 담는다. 커버리지는 JSON으로 나온다. | [파형 옵션](https://github.com/ghdl/ghdl/blob/8ebcf5a3c6e625128d32474d6f96cdf6a50fda03/doc/using/Simulation.rst#L244-L304), [--coverage](https://github.com/ghdl/ghdl/blob/8ebcf5a3c6e625128d32474d6f96cdf6a50fda03/doc/using/Simulation.rst#L183-L188) |
| SystemC | C++ 수단을 쓴다. 파형용 `sc_trace`는 소스에서 호출하는 API다. | | [sc_trace.h](https://github.com/accellera-official/systemc/blob/f43db02fb59b2fae122dcb94f6378c043fcd7122/src/sysc/tracing/sc_trace.h#L185-L188) |

확인한 한계는 다음과 같다.

- rr은 Linux 커널 4.7 이상과 특정 CPU가 필요하다.
- uftrace가 문서에 적은 인자와 반환값 예시는 C 계열이다. Python에서도 인자와 반환값을 기록하는지는 확인하지 못했다.
- VizTracer는 인자 기록이 매우 큰 오버헤드를 만든다고 경고한다.
- Haskell은 필요할 때 평가하므로 실행 스택이 소스의 호출 순서와 다르다. `hdb`는 GHC 9.14부터 지원한다. [GHC 판본](https://github.com/well-typed/haskell-debugger/blob/2bb5d99a39109bf022b7bada896ab90732015278/README.md#L17-L18)
- Lean의 `dbg_trace`는 소스에 적어야 하고, 인터프리터 전체 추적은 디버그 빌드에서만 된다. [interpreter 추적](https://github.com/leanprover/lean4/blob/3f84302a74a7ec717fe0abdb1ca7a5f2941fe666/doc/dev/debugging.md#L21)
- **추론** · Lua와 Tcl의 훅은 그 언어의 코드로 건다. 대상 밖에 둔 훅 스크립트를 먼저 적재하고 대상을 실행하는 방식이어야 대상을 고치지 않는다.
- **추론** · Bash와 Csh의 추적은 명령 단위다. 함수의 반환값은 따로 나오지 않는다.

## 2. 언어를 가로지르는 수단

### 디버거 프로토콜(DAP)

[DAP 공식 어댑터 목록](https://github.com/microsoft/debug-adapter-protocol/blob/221bcb97ed3202abae2056dbc241e08ed02cb5c4/_implementors/adapters.md)에 어댑터가 있는 언어는 C, C++, Rust, Python, Perl, Lua, Ruby, Java, Kotlin, Scala, C#, Haskell, JavaScript다. Bash, Csh, Tcl, Lean, Clojure, Verilog, SystemVerilog, VHDL, SystemC는 목록에서 찾지 못했다.

Node.js의 probe 모드는 "위치, 식, 조건, 횟수 제한을 주면 값을 JSON으로 돌려준다"는 사용 방식을 보여 준다. 문서는 애플리케이션 코드를 고치지 않는 출력문 디버깅이라고 설명하고, 도구가 쓰도록 구조화된 출력을 낸다고 적는다.

### 기록 형식

- **AppMap** · 사건은 함수 호출이거나 반환이다. 반환은 `parent_id`로 짝이 되는 호출을 가리키고, 인자와 반환값과 예외를 담는다. HTTP 요청과 응답, SQL 질의도 사건으로 남긴다. [events](https://github.com/getappmap/appmap/blob/79c78d3112bcfdae86cb812c238ef40a36c1fe99/README.md#L313-L333), [반환 속성](https://github.com/getappmap/appmap/blob/79c78d3112bcfdae86cb812c238ef40a36c1fe99/README.md#L387-L392)
- **CodeTracer의 runtime_tracing** · call, step, return 사건을 하나의 스트림으로 남긴다. 기록에 프로그램 메타데이터와 소스 파일의 사본을 함께 넣어, 다른 커밋에서도 열 수 있게 한다. [형식](https://github.com/metacraft-labs/runtime_tracing/blob/1f322ca8764a32788226707fb6218d2fc4c5f095/README.md#L13-L25)
- CodeTracer의 첫 릴리스는 Noir를 지원한다. Ruby와 Python 기록기는 커뮤니티 프로젝트이고, C, C++, Rust 등을 위한 rr 기반 백엔드는 개발 중이라고 적혀 있다. [현재 상태](https://github.com/metacraft-labs/codetracer/blob/d29c0743b755bef5452f9dc4233f0e4a3deac50e/README.md#L37-L48)
- **파형(VCD, FST, GHW)** · 신호마다 값이 바뀐 시각을 남긴다. 형식 명세는 읽지 않았다.

### 커버리지의 LCOV 출력

[02 문서](02-evidence-source-formats.md) 3절에서 LCOV를 공통 형식 후보로 봤다. 이번 조사에서 LCOV 출력을 확인한 도구는 다음과 같다.

- Verilator의 `verilator_coverage --write-info` (위 표의 링크)
- C#의 coverlet. 출력 형식이 json, lcov, opencover, cobertura다. [coverlet](https://github.com/coverlet-coverage/coverlet/blob/b16eec8ebb861b1356a25ef7547ed40bdbbd2254/README.md#L78)
- Clojure의 cloverage. `--lcov` 옵션이 있다. [cloverage](https://github.com/cloverage/cloverage/blob/e427762f75d3e1fe461554c08ad247a7365580d2/README.md#L61)

## 3. Unfold Lens에 주는 점

이 절은 조사 내용에 대한 해석이다.

- **가져올 것** · 사건 레코드의 공통형은 AppMap의 호출과 반환 쌍이 가깝다. 여기에 CodeTracer의 줄 단위 사건을 더할 수 있다. 기록에 소스 사본을 넣는 방식은 따르지 않는다. 소스는 커밋으로 연결해 원본에서 읽기로 했다.
- **가져올 것** · LSP가 정적 질의의 공통 창구라면 DAP는 실행 중 값을 읽는 공통 창구가 될 수 있다. 값을 읽을 위치는 정적 색인에서 고르고 값은 DAP나 언어의 추적 기능으로 읽는 조합이다. 이렇게 쓰기로 정했다.
- **해석** · DAP로 읽은 값은 호출과 반환 사건이 아니므로, 어댑터와 주고받은 DAP 메시지를 그대로 실행 디렉터리에 보관한다.
- **가져올 것** · 전체를 기록하지 않고 시나리오와 위치를 좁혀 기록한다. 전체 기록은 오버헤드가 크다.
- **모델 차이** · 하드웨어 기술 언어의 실행 기록은 호출과 반환이 아니라 시각, 신호, 값이다. 레코드 형식이 두 모델을 모두 담아야 한다.
- **대상 저장소 비수정과 부딪히는 곳**
  - appmap-node는 설정 파일이 없으면 기본 `appmap.yml`을 만들고, 기본 출력 위치가 `tmp/appmap`이다. [설정](https://github.com/getappmap/appmap-node/blob/4c20127acd695cc13f9480c670e1af685f24a035/README.md#L35-L41)
  - Icarus Verilog는 소스의 `$dumpvars`를, SystemC는 소스의 `sc_trace` 호출을, Lean은 소스의 `dbg_trace`를 전제로 한다.
  - 소스의 사본을 두지 않기로 했으므로, 위 도구들은 출력과 설정 위치를 돌릴 방법을 확인해야 한다. 돌릴 수 없으면 [분석 대상과 기록에 대한 결정](03-target-constraints.md)의 예외 목록에 올려 관리한다.
  - 출력 위치를 대상 밖으로 지정할 수 있다고 문서에 적힌 것은 `-Dulyp.file`, `-Dappmap.config.file`, `BASH_XTRACEFD`, Perl의 `LineInfo`, GHDL의 `--vcd=`다.
- **가장 약한 곳** · Lean은 값을 읽을 수단이 없고, Csh는 명령 반향이 전부다.
- **결정됨** · AppMap에 담기 어려운 기록은 변환하지 않고 원본 형식(VCD, FST, LCOV)으로 보관한다. 레코드는 파일, 신호 경로, 시각 범위 같은 주소만 갖는다. 코드 근거를 경로와 범위로 가리키는 것과 같은 방식이다. [분석 대상과 기록에 대한 결정](03-target-constraints.md)

## 4. Lean의 검증 근거

이 절은 제안으로 작성됐고 2026-12-20에 결정으로 채택됐다. [분석 대상과 기록에 대한 결정](03-target-constraints.md) Lean에 관한 사실은 검색 결과와 공식 문서 주소로 확인했고, 원문을 줄 단위로 읽지는 않았다.

Lean은 실행 추적 대신 다음 세 가지를 검증 근거로 삼는다.

| 근거 | 내용 | 보장 범위 | 얻는 방법 |
| --- | --- | --- | --- |
| 증명 | 정리의 명제와 그 정리가 의존하는 공리 목록 | 모든 입력 | 프로젝트를 빌드하고, `.unfold-lens/` 안에 둔 Lean 파일에서 대상 모듈을 불러와 `#print axioms`를 실행한다. |
| 평가 | 특정 입력에 대한 함수의 결과 | 그 입력 | 같은 방식으로 불러와 `#eval`한다. |
| 프로세스 경계 관찰 | 실행 파일의 입력, 출력, 종료 코드 | 그 실행 | 실행 파일을 돌려 기록한다. |

- **중간 값(추론)** · 순수 함수는 같은 인자에 같은 결과를 낸다. 함수 안에서 호출된 하위 함수의 값은 그 하위 함수를 따로 평가해서 얻을 수 있으므로 계측이 필요 없다. 입출력이 섞인 코드에는 맞지 않는다.
- **끝나지 않은 증명** · 공리 목록에 `sorryAx`가 있으면 증명이 끝나지 않은 것이다. [Lean 참조 문서의 Axioms 장](https://lean-lang.org/doc/reference/latest/Axioms/)
- **증명과 실행의 차이** · `implemented_by`나 `extern`이 붙은 정의는 컴파일된 코드가 논리적 정의와 다를 수 있고, 둘이 같은지는 검사되지 않는다. 증명은 논리적 정의에 대한 것이므로 "증명됨"과 "그렇게 실행됨"을 따로 적는다. [ImplementedByAttr 문서](https://lean-lang.org/doc/api/Lean/Compiler/ImplementedByAttr.html)
- **명제의 한계** · 정리는 적힌 명제만 보장한다. 그 명제가 의도한 동작을 옳게 적었는지는 명세의 문제로 남는다.
- **근거 구분** · [초기 구상](../origins/01-project-motivation.md)의 구분은 "실행에서 확인", "구현에서 확인", "구현에서 추론"이었다. 여기에 "증명에서 확인"을 더한다. 하드웨어 기술 언어의 형식 검증 결과도 같은 구분에 들어갈 수 있다(추론).

## 아직 정하지 않은 것

없음.

## 이 조사 뒤에 정해진 것

- **실행 중 값을 읽는 공통 창구로 DAP를 쓴다.** DAP 어댑터가 없는 언어는 1절의 언어별 수단을 쓴다.
- **Linux 실행 환경은 지금 두지 않는다.** DAP로 부족한 사례가 나오면 그때 더한다. 그때까지 Linux의 기능에 의존하는 uftrace와 rr은 쓰지 않는다.
  - **2026-12-20 갱신:** [실행 환경, 크로스 플랫폼과 도구체인 관리](08-execution-environments-and-runners.md)에서 1차 실행 백엔드에 `container` Runner를 포함하기로 정했다. 로컬 호스트에 Linux를 강제하지는 않되, `container` Runner를 통해 Linux 대상 실행과 `uftrace` 같은 Linux 전용 도구를 선택적으로 지원한다. 하드웨어 성능 카운터에 의존하는 `rr`은 계속 보류한다.
- 호출과 반환 사건의 기록은 AppMap 형식을 먼저 쓰고, 담기 어려운 기록은 원본 형식으로 보관한다.
- Lean의 검증 근거는 4절의 내용으로 정했다.

뒤의 두 결정은 [분석 대상과 기록에 대한 결정](03-target-constraints.md)에 기록했다.

## 확인하지 않은 것

- 어느 도구도 실행하지 않았다. 문서에 적힌 동작이 실제와 같은지 모른다.
- Ulyp가 Scala와 Clojure에서, AppMap 에이전트가 Kotlin과 Scala에서 동작하는지.
- dotnet-trace가 메서드 인자와 반환값을 담는지.
- ClojureStorm을 대상 저장소 밖의 설정만으로 켤 수 있는지.
- Node.js probe 모드가 TypeScript 원본의 줄 번호를 받는지, 어느 릴리스부터 들어갔는지. 개발 브랜치 문서에서 확인했다.
- OpenTelemetry 무코드 계측의 범위. 검색 결과에는 Go, .NET, PHP, Python, Java, JavaScript가 나왔고 원문은 확인하지 못했다.
- 공식 목록 밖에 있는 Bash, Tcl, 하드웨어 기술 언어용 DAP 어댑터.
- 상용 시뮬레이터와 그 커버리지 형식.
- `.unfold-lens/` 안의 Lean 파일에서 대상 모듈을 불러와 `#print axioms`와 `#eval`을 실행하는 절차가 실제로 되는지.
