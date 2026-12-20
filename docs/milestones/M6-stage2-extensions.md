# M6. 2차 확장: 원격 실행, A2UI, 추가 언어와 단일 바이너리 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 미착수 |
| 선행 마일스톤 | [M5](M5-incremental-diff-and-dogfooding.md) |
| 대상 패키지 / 자산 | `@unfold-lens/runners`(`remote`/`vm`), `@unfold-lens/explorer`(A2UI 어댑터), `@unfold-lens/adapters`(6~22순위 언어), 단일 실행 바이너리 배포 |
| 포함 명세 ID | `UL-RUN-004`, `UL-ARCH-008` *(2차 Node SEA)*, `UL-UI-005` *(2차 A2UI 어댑터)* |
| 참고 문서 | [01 아키텍처](../spec/01-system-architecture.md), [04 수집기·Runner](../spec/04-collectors-and-runners.md), [05 설명·탐색기](../spec/05-explanation-and-explorer.md), [03 결정](../decisions/03-target-constraints.md), [12 결정](../decisions/12-plugins-and-implementation-search.md), [13 결정](../decisions/13-explanation-skills-and-explorer-api.md), [크로스 OS·CI 검증 계획 (보류)](cross-os-and-ci-plan.md) |

## 목표

1차 범위(M1~M5) 완료 이후, 컨테이너로 커버되지 않는 원격 OS·실기 실행(`remote`/`vm`), 에이전트 대화면용 A2UI 출력 어댑터, 6~22순위 언어 어댑터, 단일 실행 바이너리 배포를 순차 확장한다.

## 작업 분해

- [ ] **`remote` / `vm` Runner 구현 (`UL-RUN-004`)**
  - `git bundle create` 단일 커밋 스냅샷 전송 → 원격 임시 디렉터리 읽기 전용 체크아웃
  - SSH 로컬 포트 포워딩 또는 stdio 터널을 통한 DAP·LSP 중계
  - 원격 `runs/`·`records/` 회수 시 `import`와 동일한 `ImportManifest`·`recordId()`·SHA-256 무결성 검증 및 원격 임시 디렉터리 자동 정리
- [ ] **A2UI 선택적 출력 어댑터 구현 (`UL-UI-005` 2차)**
  - `ExplorerViewModel` 또는 `/api/v1` 응답을 A2UI 동적 위젯 트리(비교표, 분기 흐름도, 근거 드로어, 4축 상태 카드)로 변환하는 선택 어댑터 추가
- [ ] **지원 언어 확장 ([03 문서](../decisions/03-target-constraints.md) 6~22순위)**
  - 6~7. Bash(`bash -x` + `BASH_XTRACEFD`), Csh(`csh -x`/`-v`)
  - 8~10. Verilog, SystemVerilog(Verilator `--trace-fst`/`--coverage`/LCOV, Verible/slang), VHDL(GHDL `--fst`/`--wave`/`--coverage`, `vhdl_ls`)
  - 11~14. Java(`scip-java`, Ulyp/AppMap), C/C++(`scip-clang`, `lldb-dap`, `uftrace`), C#(`scip-dotnet`, `coverlet`, `netcoredbg`), SystemC
  - 15~22. Kotlin, Scala, Ruby, Perl, Lua, Haskell, Clojure, Tcl (각 언어는 공식 내장 또는 `@unfold-lens/plugin-sdk` 플러그인으로 제공)
- [ ] **단일 실행 바이너리 배포 (`UL-ARCH-008` 2차)**
  - Node SEA(Single Executable Application) 기반 6개 플랫폼(`darwin`/`linux`/`win32` × `amd64`/`arm64`) 빌드·코드 서명·릴리스 파이프라인 검토 및 구축

## 완료 기준 (Exit Criteria)

- `remote` Runner로 로컬 미푸시 커밋을 다른 OS 호스트에서 실행·회수한 뒤 로컬 대상 저장소의 `git status`가 변경되지 않고, 회수된 레코드의 `recordId()`와 `at.environment`가 원격 플랫폼을 정확히 반영한다.
- A2UI 어댑터가 `ExplorerViewModel`을 수정 없이 소비해 4축 상태와 비교표·근거 참조를 손실 없이 직렬화한다.
- 새로 추가되는 각 언어 어댑터는 [03 문서](../decisions/03-target-constraints.md) 지원 기준(코드 주소 + 검증 근거 1종 이상)을 만족하는 소규모 표본 저장소 테스트를 통과한다.

## 진행 기록

- *(아직 착수하지 않음)*
