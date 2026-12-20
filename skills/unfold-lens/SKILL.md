---
name: unfold-lens
description: Unfold Lens로 Git 저장소의 구조, 구현과 명세의 대응, 개발 진행, 검증 범위와 성능 목표를 분석한다. analysis 결과를 조회·검토·비교하고 기존 동작 수집과 설명도 안내한다.
---

# Unfold Lens 통합 분석 가이드

## 분석 결과 ID로 작업하기

기획·명세·구현·검증 중 사용자가 아는 항목에서 출발한다. 이미 저장한 분석 결과를 묻는다면 **읽기 전용**으로 진행한다. 예시의 `PROJECT`는 대상 저장소, `RESULT`는 선택한 결과 ID다. 여러 결과가 같은 커밋을 가리킬 수 있어 목록 순서만으로 최신 결과를 정하지 않는다.

```sh
unfold-lens analysis list --target "$PROJECT" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

조사를 요청받았을 때만 `REV`에 대상 Git 판본을 지정해 새 결과를 저장한다. 정적 분석은 대상 프로그램을 실행하지 않는다. 시험 실행은 별도 요청으로 구분한다.

```sh
unfold-lens analysis scan --target "$PROJECT" --commit "$REV" --json --non-interactive
```

- `list`의 `results`에서 결과를 고르고 `show` 또는 `scan`이 반환한 `id`·`commit`·`scope`를 기록한다. `scope.excluded`와 `scope.limits`에서 조사 범위를 확인한다. `.unfold-lens/`를 직접 편집하지 않는다.
- 관계와 수행 근거 검토는 `unfold-lens-review`, 설명과 지표 해석은 `unfold-lens-explain`, 두 결과의 차이는 `unfold-lens-compare` 절차를 따른다. 모두 같은 결과 ID와 선택한 항목 ID를 전달한다.
- `analysis apply`는 검토 자료를 반입한다. 1차 `review-input.json` 복사본을 변환하려면 `analysis migrate --input`을 사용한다. 두 명령 모두 별도 쓰기 작업이다. 기존 결과에서 부족한 정보를 요청 없이 자동 보충하지 않는다.

## 1차 동작 자료를 사용하는 경우

아래 1~6절은 1차 수집과 동작별 설명을 요청한 경우에 적용한다. `analysis` 결과를 그대로 `review`나 `explain --validate`의 입력으로 사용하지 않는다.

Unfold Lens는 분석 대상 git 저장소의 **특정 커밋**을 기준으로 소프트웨어 동작을 설명하고, 각 설명에서 검증 기록·구현 코드·명세 원문까지 양방향으로 따라갈 수 있게 하는 도구다. 이 스킬은 End-to-End 분석을 조율하는 통합 진입점이며, 단계별 세부 작업은 아래 3개 전문 스킬로 위임한다.

## 1. 작업 라우팅 (전문 스킬 위임)

사용자의 요청이 전체 분석이 아니라 특정 단계에 집중돼 있다면 해당 전문 스킬 절차로 바로 진입한다.

| 요청 유형 | 위임할 전문 스킬 | 핵심 대상 명령 |
| --- | --- | --- |
| 환경 진단, 수집, 동작 후보 발견·등록, 명세·구현 탐색 범위 기록, 연결 등록·승격·철회, 완결성 검토 | `skills/unfold-lens-review/SKILL.md` (`unfold-lens-review`) | `doctor`, `collect`, `annotate`, `review` |
| 검토 결과를 바탕으로 사람용 하이브리드 설명 JSON 작성 및 문장·비교표·흐름도 근거 기계 검증 | `skills/unfold-lens-explain/SKILL.md` (`unfold-lens-explain`) | `review`, `explain --scaffold`, `explain --validate` |
| 두 시나리오, 두 플랫폼(CI 번들 반출·반입 포함), 또는 두 커밋 간 관찰·판정·노후화 비교 | `skills/unfold-lens-compare/SKILL.md` (`unfold-lens-compare`) | `export`, `import`, `diff`, `review` |
| 최초 분석부터 설명·비교·리포트까지 일괄 수행 | 이 스킬(`unfold-lens`)이 6단계 순서대로 위 세 스킬을 조율 | 전체 11개 명령 |

## 2. 절대 준수 경계 (CLI-Only 및 사실·해석 분리)

### (1) CLI-Only 경계와 대상 비수정 원칙

- **모든 조회·수집·등록·검증·비교는 반드시 `unfold-lens ... --json --non-interactive` CLI를 경유한다.**
- `.unfold-lens/records/`, `.unfold-lens/runs/`, `.unfold-lens/reviews/` 아래 파일을 직접 생성·편집·삭제하지 않는다.
  - 불변 원본(`records/`, `runs/`)은 `collect`·`import`만 생성한다.
  - 누적 검토 입력(`reviews/<commit>/`)은 `annotate`만 갱신한다.
  - 설명 JSON(`explanations/<commit>/<slug>.json`)은 `explain --scaffold`로 초기화해 작성하되, 반드시 `explain --validate --json`으로 검증 통과해야 한다.
- **대상 저장소의 추적 파일과 기존 미추적 파일을 수정하거나 삭제하지 않는다.** 분석 도구를 대상 프로젝트의 `.venv`, `node_modules`, `pyproject.toml`, `package.json` 등에 설치하지 않는다.
- `--json` 출력은 **`stdout`에 단일 유효 JSON 객체만** 나오고 진행 로그·경고·오류는 **`stderr`로 분리**된다. 항상 `stdout`을 JSON으로 파싱하고, `stderr`의 강등·한계·비밀 패턴 경고도 함께 확인한다.

### (2) 사실·해석 경계 6원칙

1. **날조 금지**: 저장된 레코드(`records/<commit>/<id>.json`)와 `unfold-lens ... --json` 출력에 없는 값, 줄 번호, 실행 사건 번호, 심볼, 커밋 해시, 레코드 ID를 지어내지 않는다.
2. **추론 연결(`inferred`)의 무근거 승격 금지**: `inferred` 연결은 후보(`unconfirmed`)로 남고 빈칸을 닫지 않는다. 확인 근거 없이 `inferred`를 `confirmed`로 올리지 않는다.
3. **관찰 vs 검증 구분**: 실행에서 일어난 사실(`code`, `doc`, `observation`, `run`)과 기준 대조 판정(`verdict`, `proof`)을 혼동하지 않는다. 테스트가 함수를 실행했다는 사실은 `observation`이며 명세 검증 완료를 뜻하지 않는다. 테스트 정의 존재(`check`)와 실행 결과(`checks[].state`: `executed` | `not-run` | `unknown`)도 구분한다.
4. **테스트·기준 일치 vs 명세 부합 구분**: `verdict.criterion.kind`가 `test`(테스트 단언)나 `parity`(기준 출력 일치)인 통과 판정은 명세 부합(`conformance`, `criterion.kind === 'specification'`)이 아니다. 명세 부합은 확인된 명세 연결(`confirmed` `specification`)과 그 `specificationId`를 가리키는 확인 판정이 있을 때만 성립하며, 기재된 `condition`(및 `platform`) 범위에만 한정된다.
5. **미확인(`unknown`) vs 범위 내 미발견(`not-found-in-scope`) 구분**: 명세(`specificationSearches`)와 구현(`implementationSearches`) 모두 선언한 `planned` 범위를 `state === 'complete'`로 끝까지 살핀 경우에만 `not-found-in-scope`가 된다. `not-found-in-scope`는 탐색 범위 밖의 부재를 단정하지 않는다.
6. **4축 비병합과 모순 판정(`conformanceConflicts`) 보존**: `specification`, `implementation`, `checks[].state`, `verifications`(`test`/`parity`), `conformance`(`specification` + `platform`), `conformanceConflicts`를 단일 점수나 통과 배지로 합치지 않는다. 동일 `(specificationId, condition, platform ?? '')`에 `pass`와 `fail`이 공존하면 두 판정을 모두 유지하고 `conformanceConflicts`로 명시한다.

## 3. CLI 11개 명령, 작업 트리 전제와 6단계 종료 코드

### 공통 플래그

`--target <path>`(기본 현재 디렉터리), `--commit <sha>`(기본 `HEAD`, 내부에서 전체 소문자 16진수 해시로 정규화), `--profile <name>`, `--json`, `--quiet`, `--non-interactive`.

### 11개 최상위 명령과 작업 트리 무결성 전제

| 명령 | 성격 | 작업 트리 전제 | 핵심 용도 |
| --- | --- | --- | --- |
| `unfold-lens init` | 쓰기(`.unfold-lens/`) | git 저장소·커밋 존재 | `.unfold-lens/` 및 `.gitignore`(`*`) 초기화 (`--force-config`) |
| `unfold-lens doctor` | 읽기 전용 | 미커밋 변경 허용 | git 상태, 언어·선언 파일, `Runner`·`ToolchainProvider`·전역 도구 캐시·Windows `LongPathsEnabled` 점검 (`--profile`) |
| `unfold-lens collect` | 실행·쓰기(락 필수) | **깨끗한 `HEAD` 필수**(미추적 포함 변경 금지) | 정적 색인·동작 후보·빌드·시나리오 실행·관찰·증명·판정 수집 (`--level L1\|L3\|L4`, `--scenario`, `--profile`, `--adapter`, `--timeout`) |
| `unfold-lens export` | 읽기 + 외부 출력 | 미커밋 변경 허용 | 지정 커밋의 `records/`·`runs/`를 `manifest.json`(`ImportManifest`, SHA-256 포함) 번들로 반출 (`--out`, `--platform`, `--scenario`) |
| `unfold-lens import` | 쓰기(락 필수) | git 저장소·커밋 존재 | 외부 번들의 커밋·`recordId()`·SHA-256·경로 무결성 검증 후 등록 (`<bundle-path>`, `--dry-run`) |
| `unfold-lens annotate` | 쓰기(`.unfold-lens/`, 락 필수) | git 저장소·커밋 존재 | `behavior`, `link`, `search` (`--kind spec\|impl`), `verdict` 누적 등록·승격·철회 (`--upsert`/`--replace`, `--remove <id>`, `--from-file <json>`) |
| `unfold-lens review` | 읽기 전용 | 미커밋 변경 허용 | 저장된 레코드·동작·연결·탐색 범위로 완결성 결정적 계산 (`--behavior`, `--spec`, `--status`, `--strict`) |
| `unfold-lens explain` | 읽기/쓰기(`.unfold-lens/`) | 미커밋 변경 허용 | 설명 JSON 스캐폴딩 및 기계 검증 (`--scaffold`, `--validate`, `--name <slug>`, `--behavior`) |
| `unfold-lens diff` | 읽기 전용 | 미커밋 변경 허용 | 두 커밋(`--base`, `--head`) 또는 두 플랫폼(`--platforms <a,b>`) 차이 비교 |
| `unfold-lens report` | 읽기 + 외부 출력 | 미커밋 변경 허용 | 공유 `ExplorerViewModel` 기반 정적 리포트 생성 (`--format html\|md`, `--out <dir>`) |
| `unfold-lens serve` | 읽기 전용 | 미커밋 변경 허용 | 루프백 읽기 전용 HTTP JSON API (`/api/v1`) 서버 실행 (`--host 127.0.0.1`, `--port <n>`) |

> 읽기 전용 명령(`doctor`, `export`, `review`, `explain --validate`, `diff`, `report`, `serve`)은 `.unfold-lens/`와 `git show <commit>:<path>`를 읽으므로, 이미 수집된 과거 커밋은 작업 트리에 미커밋 변경이 있어도 조회할 수 있다.

### 6단계 종료 코드 (`0`~`5`) 대응 규칙

| 코드 | 의미 | 대응 오류 계층 | 에이전트 대응 절차 |
| :---: | --- | --- | --- |
| `0` | 정상 완료 | 없음 | `stdout` JSON 결과를 처리한다. 기본 `review`는 `issues`/`conformance: fail`이 있어도 `0`을 반환하므로 본문 필드를 반드시 확인한다. |
| `1` | 일반 오류 / 잘못된 인자 | 런타임·CLI 옵션 오류 | 명령 플래그·경로·인자를 교정해 재시도하거나 원인을 보고한다. |
| `2` | **대상 무결성 위반** | `IntegrityError` | **즉시 중단한다.** `git checkout`/`git reset`/`git clean` 등으로 **변경된 파일을 절대 자동 복원하지 않는다.** 변경된 파일 목록을 사용자에게 그대로 보고하고 조치를 요청한다. |
| `3` | **데이터·스키마 위반** | `SchemaError` / `CorruptionError` | 중복 ID, `recordId()` 해시 불일치, 커밋 불일치 반입, `..` 경로 탈출 등 위반 위치를 보고한다. 기존 불변 레코드를 손상시키지 않고 입력 오류를 수정한다. |
| `4` | **검토·설명 정합성 게이트 실패** | `review --strict` / `explain --validate` 위반 | `stdout` JSON의 `issues`/`conformance` 실패 또는 `ExplanationViolation[]`을 읽어 원인을 해소할 때까지 루프를 반복한다. |
| `5` | **환경·도구 부재** | `ToolUnavailableError` / `EnvironmentError` | 무결성 훼손이 없으면 분석 수준을 강등(`L4`→`L3` 컨테이너→`L1` 정적 전용, 또는 외부 번들 `import` L2)할지 판단하고, 확보하지 못한 한계를 `limits`·`unknown`에 남긴다. |

- **대상 프로그램 실패(`TargetRuntimeFailure`) 구분**: 대상의 테스트 실패(`exitCode !== 0`), 크래시, 기준 출력 불일치는 Unfold Lens 오류가 아니다. 정상적인 `observation`과 `verdict (outcome: 'fail')` 레코드로 수집된다.

## 4. 분석 수준(L1~L4) 결정 기준

`unfold-lens doctor --target <path> --json` 결과를 보고 실행 가능한 최대 수준을 선택한다.

- **L4 (대상 플랫폼 직접 실행)**: 대상 OS·아키텍처와 호스트가 일치하고 `local` Runner와 도구체인(`ambient`/`uv`/`mise`)이 준비된 경우 `collect --level L4` 실행.
- **L3 (호스트 대리 실행)**: macOS/Windows 호스트에서 Linux 대상 실행 등 `container` Runner(`readonly` 대상 루트 + `.unfold-lens/` `rw`)로 대리 실행할 때 `collect --level L3 --profile <name>` 사용. `at.environment.emulated === true`이면 에뮬레이션 한계를 보고에 포함한다.
- **L2 (외부 산출물 반입)**: CI나 타 OS·특수 장비에서 수집·반출한 번들을 `unfold-lens import <bundle-path> --json`으로 검증·통합.
- **L1 (정적 전용)**: 실행 환경이 없거나 작업 트리 제약으로 실행할 수 없을 때 `collect --level L1` 실행. 정적 단계적 대체(`SCIP` → `LSP` → 텍스트 검색 → 코드 읽기)로 `code`·`doc`·`check` 레코드를 수집하며, 실행이 없으므로 구현 연결은 `inferred`, `checks[].state`는 `unknown`으로 남긴다.

## 5. End-to-End 오케스트레이션 워크플로

### Step 1. 초기화 및 환경 진단
1. 아직 `.unfold-lens/`가 없다면 `unfold-lens init --target <path> --json --non-interactive`를 실행한다.
2. `unfold-lens doctor --target <path> --json --non-interactive`로 git 상태, 감지된 언어·선언 파일, 사용 가능한 `Runner`·`ToolchainProvider`·전역 도구 캐시·Windows `LongPathsEnabled` 상태를 확인한다.

### Step 2. 근거 수집 또는 반입
- 로컬/컨테이너 수집 시 작업 트리가 깨끗한지 확인한 뒤 `unfold-lens collect --target <path> --level <L1|L3|L4> [--scenario <name>] [--profile <name>] --json --non-interactive`를 실행한다.
- 외부 CI·타 플랫폼 산출물이 주어졌다면 `skills/unfold-lens-compare/SKILL.md`의 `import` 절차(`--dry-run` 선검증 포함)로 반입한다.

### Step 3. 완결성 검토 및 빈칸 정밀화 → `unfold-lens-review`
- `skills/unfold-lens-review/SKILL.md` 절차에 따라 `review --json`과 `annotate` (`behavior`, `link`, `search --kind spec|impl`, `verdict`) 루프를 수행한다.
- 동작 후보(`suggested`)를 조건·결과별 안정적 슬러그(`behaviorId`)로 등록하고, `specificationSearches`와 `implementationSearches`를 정확히 남겨 `unknown`, `unconfirmed`, `not-found-in-scope`, `issues`, `conformanceConflicts`를 드러낸다.
- 추가 수집이 필요한 빈칸이 발견되면 Step 2로 돌아가 누적 수집한 뒤 다시 `review --json`을 실행한다.

### Step 4. 하이브리드 설명 작성 및 기계 검증 → `unfold-lens-explain`
- `skills/unfold-lens-explain/SKILL.md` 절차에 따라 `explain --scaffold`로 초안을 만들고, 결과 우선 요약·`ComparisonTable`(`ComparisonCell.unknown` 포함)·`FlowDiagram`·6종 `basis`(`run`, `proof`, `code`, `inference`, `spec`, `verdict`)·`against`/`unknown`을 채운 뒤 `unfold-lens explain --validate --json`이 **종료 코드 `0`, 위반 0건**으로 통과할 때까지 반복 보완한다.

### Step 5. 시나리오·플랫폼·커밋 비교(요청 시) → `unfold-lens-compare`
- 두 시나리오의 분기/내부 경로 비교, 두 플랫폼 간 차이(`diff --platforms`), 또는 두 커밋 간 변화·노후화(`diff --base --head`, `reusable`/`outdated`/`orphaned`, 실행 판정 비승계)가 필요하면 `skills/unfold-lens-compare/SKILL.md` 절차를 수행한다.

### Step 6. 리포트 출력 및 읽기 전용 탐색 API
- 정적 리포트가 필요하면 `unfold-lens report --target <path> --commit <sha> --format html|md --out <dir> --json --non-interactive`를 실행한다. `stderr`에 비밀 토큰 탐지 경고가 출력됐는지 반드시 확인해 사용자에게 알린다.
- 인터랙티브 탐색이 필요하면 `unfold-lens serve --target <path> --host 127.0.0.1 --port <n>`을 안내한다. 이 서버는 루프백 읽기 전용 `GET /api/v1` API(6개 엔드포인트: `/commits`, `/commits/:commit/view-model`, `/commits/:commit/behaviors/:behaviorId`, `/commits/:commit/specifications/:docId`, `/commits/:commit/evidence/:recordId/slice`, `/diff`)만 노출한다.

## 6. 최종 보고 규약

사용자에게 결과를 요약할 때는 항상 다음 구조를 유지한다.

1. **기준 메타데이터**: 대상 경로, 전체 커밋 해시, 수행한 분석 수준(L1~L4)과 `at.environment`, 관측 한계(`limits`).
2. **4축 상태 요약(비병합)**: 동작별로 `specification`, `implementation`, `checks[].state`, `verifications`(`test`/`parity`), `conformance`(`specification` + `platform`), `conformanceConflicts`, `issues`를 각각 분리해 보고한다.
3. **사실·추론·미확인 분리**: 확인된 사실(레코드 ID·원본 주소), 코드 기반 추론(`inferred`/`inference`), 미확인 범위(`unknown` 및 `not-found-in-scope`의 탐색 범위)를 구분한다.
4. **생성·검증된 산출물**: 검증 통과한 설명 파일 경로(`explain --validate` 위반 0건 확인 여부), `diff` 결과 요약, 생성된 리포트 경로를 제시한다.
