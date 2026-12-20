---
name: unfold-lens-compare
description: Unfold Lens의 두 analysis 결과 ID를 비교해 변경된 항목, 근거, 재검토할 관계, 검증·성능 판정과 범위 차이를 설명한다. 기존 시나리오·플랫폼·커밋 비교도 지원한다.
---

# Unfold Lens 시나리오·플랫폼·커밋 비교 가이드 (`unfold-lens-compare`)

## 분석 결과 ID로 비교하기

`BASE`와 `RESULT`에 비교할 **결과 ID 두 개**를 지정한다. 커밋이 같아도 보고서나 계획이 달라질 수 있다. 비교는 읽기 전용으로 수행하며 새 자료를 저장하거나 대상 프로그램을 실행하지 않는다.

```sh
unfold-lens analysis diff --target "$PROJECT" --base "$BASE" --result "$RESULT" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$BASE" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

1. 양쪽 `commit`과 `scope`를 먼저 대조한다. `added`·`removed`·`changed`·`moved`를 구별하고 `relationsToReview`와 `possiblyAffected`는 영향 확인이 필요한 후보로 설명한다.
2. `runsAdded`·`runsAbsent`와 `planChanged`를 확인한다. 한 결과에 없는 기록은 수행하지 않았다는 근거가 되지 않는다. 다른 판본의 통과를 현재 판본의 판정으로 승계하지 않는다.
3. `before.coverage`와 `after.coverage`에서 `members`·`confirmed`·`remaining`을 대조해 분모 변화와 같은 대상의 진행을 나눈다. 성능은 측정 단위·환경·부하·기준 판본을 대조한 뒤 판정 근거를 연결한다.

## 1차 동작 자료를 사용하는 경우

이하 `diff --base --head`와 플랫폼·시나리오 비교 절차는 1차 자료에만 적용한다. `analysis diff`는 분석 결과 두 개를 대상으로 한다.

이 스킬은 Unfold Lens에서 ① **동일 커밋의 두 시나리오 비교**, ② **동일 커밋의 크로스 플랫폼 비교(`export`/`import` + `diff` `mode: 'platform'`)**, ③ **두 커밋 간 변화·노후화 비교(`diff` `mode: 'commit'`)**를 수행하고 근거와 한계를 정직하게 보고하는 절차를 정의한다.

## 1. 절대 준수 경계 (CLI-Only, 불변성, 비승계 안전선)

- **CLI-Only 경계**: 모든 반출·반입·조회·비교·승계 등록은 `unfold-lens export|import|diff|review|annotate|explain ... --json --non-interactive`를 통해서만 수행한다. `.unfold-lens/records/`, `runs/`, `reviews/` 파일을 수동으로 복사·편집·삭제하지 않는다. `--json` 모드에서 `stdout`은 단일 유효 JSON, `stderr`는 진행 로그·경고·오류(비밀 패턴 경고 포함)로 분리된다.
- **읽기 전용 명령의 작업 트리 독립성**: `diff`, `export`, `review`, `explain --validate`는 `.unfold-lens/`와 `git show <commit>:<path>`를 읽으므로, 이미 수집된 커밋 비교는 작업 트리에 미커밋 변경이 있어도 안전하게 실행된다. 반면 새 커밋을 `collect`할 때는 깨끗한 `HEAD`가 필수다.
- **불변 누적 원칙 (`UL-INC-002`)**: 새 커밋이나 새 플랫폼을 분석·반입하더라도 이전 커밋·이전 실행의 `runs/`, `records/`, `reviews/`, `explanations/`를 덮어쓰거나 삭제하지 않는다.
- **실행 관찰·검증 판정 비승계 안전선 (`UL-INC-005`)**: **파일이 바뀌지 않았더라도 이전 커밋(`base`)의 `observation`과 `verdict`를 새 커밋(`head`)의 확인 판정(`confirmed`)으로 절대 자동 승계하지 않는다.**
- **사실 구분과 날조 금지**:
  - 레코드와 `diff --json`/`review --json`에 없는 값, 줄 번호, 사건 번호, 성능 수치를 지어내지 않는다.
  - `inferred`를 근거 없이 `confirmed`로 승격하지 않는다.
  - 관찰(`observation`/`run`) vs 검증(`verdict`/`proof`), 테스트·기준 일치(`test`/`parity`) vs 명세 부합(`specification` `conformance`), `unknown` vs `not-found-in-scope`, 그리고 단일 플랫폼 내부 모순 판정(`conformanceConflicts`)을 항상 구분한다.
- **종료 코드(`0`~`5`) 대응**:
  - `0`: 정상 완료
  - `1`: 일반 오류 / 잘못된 인자
  - `2`: `IntegrityError` — 즉시 중단, **변경 파일 자동 복원 절대 금지**
  - `3`: `SchemaError` / `CorruptionError` — 특히 `import` 시 커밋 불일치·`recordId()` 불일치·SHA-256 불일치·`..` 경로 탈출로 전체 거부됨. 우회 복사 금지
  - `4`: `review --strict` / `explain --validate` 게이트 실패
  - `5`: `ToolUnavailableError` / `EnvironmentError`

## 2. 축 1: 동일 커밋 시나리오 비교 (결과 상이 vs 결과 동일)

1. **시나리오별 격리 실행 근거 확인**:
   ```sh
   unfold-lens review --target <path> --commit <sha> [--behavior <id>] --json --non-interactive
   ```
   - 비교할 두 시나리오가 각각 독립 실행(`runs/<commit>/<scenario>/<run>/`)으로 수집됐는지, `run` 레코드의 `at.environment`와 `limits`(예: 프로세스 경계만 관찰했는지, AppMap/DAP/커버리지가 있는지)를 확인한다.
2. **비교 유형별 핵심 정리**:
   - **결과가 다른 두 시나리오** (예: 존재하는 사용자 조회 200 vs 없는 사용자 조회 404):
     1. 조건·입력 차이(`run`/`observation` 근거)
     2. **결과가 갈린 분기 지점**(실행 사건 번호·분기 코드 위치, `FlowDiagram`의 `diverged: true` 간선)
     3. 최종 반환·출력 차이
     4. 각 결과에 대한 `verifications`(`test`/`parity`) vs `conformance`(`specification`) 상태와 미확인 범위(`unknown` / `not-found-in-scope`)
   - **결과가 같은 두 시나리오** (예: 개별 조회 vs 일괄 미리 조회):
     1. 최종 반환값 동일성 근거(`observation`)
     2. 내부 호출 횟수·호출 경로 차이(예: 호출 사건 번호 목록과 분기 코드)
     3. **측정하지 않은 항목의 명시적 분리**: 호출 횟수 차이는 확인됐으나 실제 DB 지연·메모리·비용은 측정되지 않았다면 이를 `unknown`과 한계로 명시한다.
3. **공통 구현 접기 고려**: 여러 동작·시나리오에서 공통으로 등장하는 공용 구현(`sharedCodeIds`)은 핵심 차이를 가리지 않도록 부수 맥락으로 분리한다.
4. **설명 JSON화**: 동일 커밋 시나리오 비교를 영구 설명으로 남길 때는 `skills/unfold-lens-explain/SKILL.md`로 이동해 `ComparisonTable`(`ComparisonCell.unknown` 포함)과 `FlowDiagram`을 작성하고 `explain --validate --json` 위반 0건을 통과시킨다.

## 3. 축 2: 크로스 플랫폼 비교 (`export` / `import` + `diff` `mode: 'platform'`)

### (1) 원격·CI 환경에서 반출 (`export`)

```sh
unfold-lens export --target <path> --commit <sha> [--platform <p>] [--scenario <name>] --out <dir|archive> --json --non-interactive
```

- 지정 커밋의 `records/`와 `runs/`를 `manifest.json` (`ImportManifest`, `schemaVersion: "unfold-lens/import-manifest/1"`, `commit`, `createdAt`, `platforms`, `records[]` SHA-256, `artifacts[]` SHA-256·`byteLength`)과 함께 번들로 생성한다.
- **비밀 패턴 탐지 경고 확인**: `export` 실행 시 `stderr`에 비밀 토큰(JWT, AWS Access Key, GitHub PAT, PEM 개인키 등) 탐지 경고가 출력됐는지 반드시 확인해 외부 전송 전 사용자에게 보고한다(원본 `runs/` 자체는 변조하지 않음).

### (2) 로컬 저장소로 무결성 검증 반입 (`import`)

```sh
# 1) 사전 드라이런 검증
unfold-lens import <bundle-path> --target <path> --commit <sha> --dry-run --json --non-interactive

# 2) 본 반입 등록
unfold-lens import <bundle-path> --target <path> --commit <sha> --json --non-interactive
```

- `import` Runner가 검증하는 항목:
  1. `manifest.json`(`unfold-lens/import-manifest/1`) 스키마 유효성
  2. 번들 `commit`과 대상 `commit` 일치
  3. 모든 레코드의 `recordId()` 재계산 일치 및 파일 SHA-256 일치
  4. 참조하는 `runs/` 파일 존재·SHA-256 일치 및 `..` 경로 탈출 부재
  5. 산출 레코드의 `at.environment` 필수 필드 존재
- 하나라도 실패하면 종료 코드 `3`으로 전체 반입이 거부된다. 절대 수동 복사하지 말고 거부 사유와 위반 파일·레코드 ID를 보고한다.

### (3) 플랫폼 간 차이 대조 (`diff --platforms`)

```sh
unfold-lens diff --target <path> --commit <sha> --platforms <platform-a>,<platform-b> --json --non-interactive
```

- 반환 스키마: `PlatformDiffResult` (`schemaVersion: "unfold-lens/diff/1"`, `mode: "platform"`).
  - `commit`, `platforms`: 비교 기준 커밋과 플랫폼 목록.
  - `behaviors[].byPlatform[p]`: 각 플랫폼의 `verdicts`(기준 종류 `criterionKind`, `condition`, `outcome`)와 `conformance`(`specificationId`, `condition`, `outcome`).
  - `behaviors[].divergent` 및 `divergentBehaviorIds`: 동일 조건에서 플랫폼 간 `outcome`이 갈린 동작.
- **해석 시 필수 교차 확인**:
  1. **환경·에뮬레이션 맥락 대조**: 각 플랫폼 `run` 레코드의 `at.environment`(`os`, `arch`, `runner`, `emulated`, `emulator`, `containerImage`, `toolchains`, `lockfileHashes`)와 `limits`(예: `#[cfg(target_os)]`, QEMU/Rosetta2 에뮬레이션 한계)를 함께 확인해 실제 플랫폼 차이인지 에뮬레이션·도구체인 차이인지 구분한다.
  2. **플랫폼 간 분기(`divergent`) vs 단일 플랫폼 내 모순(`conformanceConflicts`) 구분**: 한 플랫폼 내부에서 비결정적으로 `pass`와 `fail`이 공존하는 경우(`review --json`의 `conformanceConflicts`)를 플랫폼 간 차이로 오인하지 않는다.
  3. **동일 커밋 설명화 가능**: 크로스 플랫폼 비교는 동일 `commit`의 레코드만 인용하므로 필요 시 `skills/unfold-lens-explain/SKILL.md`로 `ComparisonTable`(플랫폼별 열, `basis: "verdict"`/`"run"`, 미수집 플랫폼 셀은 `ComparisonCell.unknown`)을 작성해 `explain --validate --json`으로 검증할 수 있다.

## 4. 축 3: 크로스 커밋 비교와 증분 승계 (`diff` `mode: 'commit'`)

### (1) 커밋 간 차이 조회 (`diff --base --head`)

```sh
unfold-lens diff --target <path> --base <base-commit> --head <head-commit> --json --non-interactive
```

- 반환 스키마: `CommitDiffResult` (`schemaVersion: "unfold-lens/diff/1"`, `mode: "commit"`).
  - `baseCommit`, `headCommit`: 비교 두 커밋의 전체 해시.
  - `addedBehaviors`, `removedBehaviors`: 추가·제거된 동작 슬러그 목록.
  - `statusTransitions[]`: `{ behaviorId, axis: 'specification' | 'implementation' | 'check' | 'conformance', before, after }` — 4개 축의 변화를 단일 점수로 합치지 않고 각각 추적.
  - `conformanceRegressions[]`: `{ behaviorId, specificationId, condition, platform?, before: 'pass'|'fail'|'none', after: 'pass'|'fail'|'none' }`.
  - `linkStaleness[]`: `{ linkId, behaviorId, state: 'reusable' | 'outdated' | 'orphaned', reason }`.

### (2) 연결 노후화 상태별 처리 규칙

| 상태 | 의미 (`@unfold-lens/incremental` 판별 기준) | 처리·승계 규칙 |
| --- | --- | --- |
| **`current`** | `head` 커밋에서 직접 수집·검증된 레코드와 연결 | 그대로 유지한다. |
| **`reusable`** | 가리키는 `code`·`doc` 원본 파일의 git blob 해시가 `base`와 `head`에서 동일함 | 이전 커밋(`base`) 디렉터리를 직접 참조하지 않고, **`commit: head` 레코드로 재발행·승계(copy-on-verify)**한 뒤 `unfold-lens annotate --commit <head>`로 등록을 검토한다. |
| **`outdated`** | 가리키던 파일의 줄 범위, SCIP `symbol`, 또는 명세 `specRevision`이 `head`에서 변경됨 | **자동 승계 금지.** 변경된 원문(`git show <head>:<path>`)을 확인하고 `skills/unfold-lens-review/SKILL.md` 절차로 재검토·재연결한다. |
| **`orphaned`** | 가리키던 파일, 심볼, 또는 `specId`가 `head`에서 삭제됨 | **자동 승계 금지.** 고아 연결로 보고하고 동작 제거·대체 여부를 검토한다. |

### (3) 실행 관찰·검증 판정 비승계 안전선 (`UL-INC-005`)

- **절대 원칙**: 대상 코드 파일의 git blob 해시가 `base`와 `head`에서 동일하더라도, `base` 커밋의 `observation`과 `verdict`를 `head` 커밋의 `confirmed` 판정이나 `conformance`로 **자동 승계하지 않는다.**
  - 의존 라이브러리, 공용 유틸리티, 빌드 설정, lockfile, 런타임 환경 변화만으로 미변경 파일의 실행 결과가 달라질 수 있기 때문이다.
- **올바른 처리**:
  - `base`의 `observation`·`verdict`는 오직 `diff` 결과의 기준(`before`) 비교용으로만 제시한다.
  - `head` 커밋의 `conformance`와 `checks[].state: 'executed'`를 얻으려면 반드시 `head` 커밋에서 직접 `unfold-lens collect`를 실행하거나, 외부에서 `head` 커밋으로 수집한 번들을 `unfold-lens import`해야 한다.
  - `head`에서 실행하지 않았다면 "미실행/미확인(`unknown` 또는 `none`)"으로 정직하게 보고한다.

### (4) 단일 커밋 설명 파일과의 경계 주의

- `explanations/<commit>/<slug>.json`은 단일 `commit`에 귀속되며 `explain --validate`는 모든 `EvidenceRef`의 `commit` 일치를 강제한다.
- 따라서 **서로 다른 두 커밋(`base`, `head`)의 레코드 ID를 하나의 `ExplanationFile`에 섞어 넣지 않는다.** 커밋 간 변화는 `unfold-lens diff --base <c1> --head <c2> --json` (및 탐색 API `GET /api/v1/diff?base=<c1>&head=<c2>`)으로 보고하고, 각 커밋의 영구 설명 파일은 해당 커밋의 레코드만 인용한다.

## 5. 비교 결과 보고 체크리스트

사용자에게 비교 결과를 보고할 때는 아래 항목을 빠짐없이 구분해 제시한다.

1. **비교 범위와 기준**: 비교 모드(시나리오 / `mode: 'platform'` / `mode: 'commit'`), 정확한 커밋 해시(`commit` 또는 `baseCommit`→`headCommit`), 비교 대상 시나리오·플랫폼, 각 실행의 `at.environment`와 `limits`.
2. **확인된 차이(근거 ID 포함)**:
   - 시나리오 비교: 조건 차이, 분기 지점(사건 번호·코드 위치), 결과·내부 호출 차이.
   - 플랫폼 비교: `divergentBehaviorIds`, 플랫폼별 `verdicts`(`test`/`parity`) vs `conformance`(`specification`), 환경/에뮬레이션 차이.
   - 커밋 비교: `addedBehaviors`/`removedBehaviors`, 4축별 `statusTransitions`, `conformanceRegressions`.
3. **노후화 및 재검증 필요 항목** (커밋 비교 시): `reusable`(정적 copy-on-verify 후보), `outdated`(재검토 필요), `orphaned`(고아 연결), 그리고 비승계 안전선에 따라 `head`에서 재실행이 필요한 `observation`/`verdict`.
4. **충돌·미확인·한계**: 단일 플랫폼·조건 내 `conformanceConflicts`, `unknown` vs `not-found-in-scope`, 미측정 항목(예: 호출 수와 별개인 실제 성능 지연), `export` 시 탐지된 비밀 경고 여부.
