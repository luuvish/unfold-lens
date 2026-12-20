---
name: unfold-lens-review
description: Unfold Lens의 analysis 결과에서 조건별 명세·구현·검증을 대조하고 관계와 수행 근거, 평가 계획을 검토해 반입한다. 기존 동작별 review·annotate 절차도 지원한다.
---

# Unfold Lens 완결성 검토·탐색·등록 가이드 (`unfold-lens-review`)

## 분석 결과 ID로 검토하기

`RESULT`에 선택한 결과 ID를 지정해 먼저 **읽기 전용**으로 원문 위치와 조사 범위를 확인한다. 검토만 요청받았다면 제안과 근거를 보고하고 종료한다. 누락된 수행을 확인하려고 대상 프로그램을 실행하지 않는다.

```sh
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

1. `items`의 영역·종류·적용 조건을 읽고 `relations`의 양 끝과 `evidenceIds`를 대조한다. 이름이나 그룹만 같은 경우 `candidate`로 유지한다. `confirmed`에는 조건과 대응 이유가 필요하다.
2. `runs`의 `itemId`에는 검증 절차를 지정한다. 시험 정의·단언과 실제 수행을 구별하고 보고서, 사건 번호, 수행 판본과 환경을 확인한다. 자료가 없을 때 `skipped`를 만들어 넣지 않는다.
3. 검토 자료 저장을 요청받은 경우에만 대상과 `.unfold-lens/` 바깥의 `REVIEW_JSON`에 변경 사유 `reason`과 확인한 `relations`·`runs`·`plan`을 넣는다. [평가 입력 규약](../../doc/spec/evaluation-input.md)을 따른다. `plan`은 통째로 교체하므로 변경하지 않을 때는 생략한다.

```sh
unfold-lens analysis apply --target "$PROJECT" --result "$RESULT" --input "$REVIEW_JSON" --json --non-interactive
```

반환한 `id`를 새 조회에 사용한다. 반입 전후 결과 ID가 같으면 기존 내용이 유지됐다. `evaluation.obligations`의 `unlinked`는 절차 미연결이고 `missing-run`은 수행 미확인이다. 출처가 다르거나 판정이 상충하면 양측 근거를 남긴다.

## 1차 동작 자료를 사용하는 경우

이하 절차는 1차 `collect`·`annotate`·`review`를 사용하는 작업에만 적용한다. 결과 ID만 조회할 때는 수집과 등록 단계를 생략한다.

이 스킬은 대상 git 저장소의 **특정 커밋**에서 명세·구현·관찰·검증이 동작별로 어떻게 이어지고 어디가 비었는지를 정밀하게 드러내고 좁히는 절차를 정의한다. 목적은 "좋은 말로 빈칸을 덮는 것"이 아니라, **기계가 결정적으로 재계산할 수 있는 검토 입력(`reviews/<commit>/`)**을 구축해 확인된 연결, 추론 후보, 범위 내 미발견, 미확인, 충돌 판정을 정직하게 분리하는 것이다.

## 1. 절대 준수 규칙 (CLI-Only 및 근거 규율)

- **CLI-Only 경계**: 모든 조회·수집·등록·보완·철회는 `unfold-lens ... --json --non-interactive`를 통해서만 수행한다. `.unfold-lens/records/<commit>/`, `.unfold-lens/runs/<commit>/`, `.unfold-lens/reviews/<commit>/` (`behaviors.json`, `suggested-behaviors.json`, `links.json`, `searches.json`) 파일을 직접 편집하거나 생성·삭제하지 않는다.
- **스트림 분리 (`UL-CLI-006`)**: `--json` 지정 시 `stdout`에는 단일 유효 JSON만 출력되고 진행 로그·경고·오류는 `stderr`로 분리된다. 항상 `stdout`을 파싱하고 `stderr` 경고도 확인한다.
- **대상 저장소 비수정**: 대상 저장소의 추적 파일과 기존 미추적 파일을 수정·삭제하지 않는다. 과거 커밋 소스를 읽어야 하면 작업 트리를 변경하지 않고 `git show <commit>:<path>`(또는 읽기 전용 조회)를 사용한다.
- **불변 기록 보존**: 잘못된 연결을 고칠 때도 불변 `records/`는 절대 수정하지 않고 `annotate --upsert`/`--replace`/`--remove`로 `reviews/<commit>/`만 갱신한다.
- **날조 금지**: 레코드에 없는 줄 번호, 파일 경로, 심볼, 실행 사건 번호, 판정 결과를 지어내지 않는다. 모든 저장소 상대 경로는 POSIX(`/`) 정규화 경로이며 `..` 탈출을 금지한다.
- **종료 코드(`0`~`5`) 준수**:
  - `0`: 정상 완료 (`review` 기본 모드는 `issues`나 `conformance: fail`이 있어도 `0`)
  - `1`: 일반 오류 / 잘못된 인자
  - `2`: `IntegrityError` — **즉시 중단, 변경된 파일 자동 복원 절대 금지**, 변경 목록을 그대로 보고
  - `3`: `SchemaError` / `CorruptionError` — 중복 ID, `recordId()` 불일치, 커밋 불일치, 경로 탈출 등 입력 오류 수정
  - `4`: `review --strict`의 `issues`/`conformance: fail` 게이트 실패
  - `5`: `ToolUnavailableError` / `EnvironmentError` — 요청 수준(L3/L4) 충족 불가 시 무결성 훼손이 없으면 L1 또는 `import`(L2)로 강등 판단

## 2. 1단계: 환경 진단과 근거 수집 (`doctor` / `collect`)

1. **초기화 및 환경 점검**:
   ```sh
   unfold-lens init --target <path> --json --non-interactive
   unfold-lens doctor --target <path> [--profile <name>] --json --non-interactive
   ```
   - `stdout` JSON에서 git 상태, 감지된 언어·선언 파일(`Cargo.toml`, `package.json`, `pyproject.toml`, `lakefile.toml` 등), 사용 가능한 `Runner`(`local`/`container`), `ToolchainProvider`(`ambient`/`uv`/`mise`), 전역 도구 캐시, Windows `LongPathsEnabled` 상태를 확인한다.
2. **수집 실행 (`collect`)**:
   - `collect`는 대상 저장소가 깨끗한 `HEAD` 커밋 상태(미추적 파일 포함 변경 없음)여야 한다.
   ```sh
   unfold-lens collect --target <path> --level <L1|L3|L4> [--scenario <name>] [--profile <name>] [--adapter <name>] [--timeout <ms>] --json --non-interactive
   ```
   - **단계적 대체와 `limits` 확인**:
     - 정적 대체 사다리: `SCIP 색인기` → `LSP 질의` → `구조화 텍스트 검색` → `소스 직접 읽기`
     - 동적 대체 사다리: `AppMap` → `DAP` → `언어 내장 추적 / 파형` → `프로세스 경계(stdout/stderr/exitCode)`
     - 강등이 발생하면 `limits`에 기록된 관측 한계를 확인한다. 프로세스 경계 관찰만 확보된 실행은 내부 호출 경로를 증명하지 못하므로 구현 연결을 `confirmed`로 올리지 않는다.
   - **대상 테스트 실패 구분**: 대상 프로그램의 테스트 실패나 비정상 종료(`TargetRuntimeFailure`)는 Unfold Lens 오류가 아니며 정상적인 `observation`과 `verdict (outcome: 'fail')` 레코드로 수집된다.

## 3. 2단계: 동작 후보 발견과 등록 (`suggested` → `registered`)

1. **현재 검토 상태 조회**:
   ```sh
   unfold-lens review --target <path> --commit <sha> --json --non-interactive
   ```
   - `suggested-behaviors` 후보(프로젝트 진입점 설정 파일과 CLI·공개 API·테스트 모델 등 동작 진입점에서 추출된 후보)와 기존 `behaviors`, `evidence`, `verifications`, `links`, `issues`를 확인한다.
2. **양방향 동작 선정 기준**:
   - **명세→동작 방향**: 대상 커밋의 README, 설계 문서, 스펙, 코드 문서 주석에 조건과 기대 동작이 명시된 요구사항에서 동작을 도출한다.
   - **동작→명세 방향**: 외부에 드러나는 CLI 명령/옵션, 공개 API 경로, 대표 테스트 모델에서 동작을 도출해 명세에 빠진 동작도 검토 대상에 남긴다.
   - 모든 내부 헬퍼 함수를 자동 등록해 동작 수를 폭주시키지 말고, **조건과 결과가 달라지는 사용자 관점의 동작 단위**로 묶거나 분리한다.
3. **`Behavior` 스키마 규약과 등록**:
   - `id`: 안정적 슬러그 `/^[a-z0-9](?:[a-z0-9_/-]*[a-z0-9])?$/` (예: `cli/review-empty-input`, `coffman_graham_layer_bound`). `label`이나 코드 줄 번호가 바뀌어도 유지한다.
   - `label`: 사람이 이해할 동작 이름.
   - `condition` (선택): 같은 기능에서 조건별로 나눌 때 구분 조건.
   - `origin` (선택): `{ kind: 'doc' | 'code' | 'test' | 'manual', recordId?: string, note?: string }`로 발견 출처를 보존한다.
   ```sh
   unfold-lens annotate behavior --target <path> --commit <sha> ... --json --non-interactive
   ```
   - 여러 동작·연결·탐색 범위를 함께 등록할 때는 `--from-file <json>`을 사용한다(동일 내용 재실행 시 멱등).

## 4. 3단계: 연결 등록과 `confidence` 엄격 기준 (`annotate link`)

### (1) `Link` 필드와 대상 레코드 매칭 규칙

- `id`: 고유 슬러그 `/^[a-z0-9](?:[a-z0-9_:/-]*[a-z0-9])?$/` (미지정 시 `<behaviorId>:<kind>:<targetId 접두사>`로 결정적 생성).
- `evidenceIds`: 동일 커밋 근거 레코드 ID **1개 이상** 필수.
- `reason`: 공백 제외 **1자 이상** 필수(왜 연결했는지 구체적 근거 기록).

| `Link.kind` | 유효한 `targetId` 대상 (동일 `commit` 필수) | 의미 |
| --- | --- | --- |
| `specification` | `doc` | 해당 조건과 기대 동작을 규정하는 명세 조항 |
| `implementation` | `code` | 동작을 구현하는 소스 위치 |
| `check` | `code` | 동작을 검사하려는 검증 정의(테스트 함수 등) |
| `observation` | `observation` 또는 `run` | 특정 입력·조건에서 관찰한 실행 기록 |
| `verification` | 유효 `verdict` 또는 `proof` | 기준 대조 판정 또는 형식 증명 |

> 유효 `verdict` 조건: 동일 `commit`, 공백 제외 1자 이상의 `condition`, 동일 커밋 `evidenceIds` 1개 이상, `definitionId`가 있으면 동일 커밋 `code` 레코드.

### (2) `confirmed` vs `inferred` 승격 금지 기준

**추론 연결(`inferred`)을 근거 없이 `confirmed`로 승격하지 않는다.**

| `Link.kind` | `confirmed` 부여 조건 | `inferred`로 남겨야 하는 경우 |
| --- | --- | --- |
| `specification` | 대상 커밋의 `doc` 원문이 이 동작의 조건과 기대 요구를 명시적으로 규정함을 확인한 경우 | 함수명 유사, 우연한 출력 일치, 개념만 언급하고 요구 조건·결과를 적지 않은 문서(예: 모델 소개 주석만 있고 기대 순서가 없는 경우), 코드/테스트로 현재 동작을 재구성한 것(누락 명세 대체 금지) |
| `implementation` | 실행 추적(AppMap/DAP/커버리지 등)이나 확인된 근거로 해당 동작 실행 시 이 코드가 실제 관여함이 입증된 경우 | 정적 검색·SCIP·코드 읽기만으로 찾은 후보, 프로세스 경계(`stdout`/`stderr`)만 관찰해 내부 호출을 계측하지 않은 경우(L1 포함) |
| `check` | 해당 `code` 레코드가 이 동작을 검사하도록 작성된 검증 정의임을 확인한 경우 | 테스트 대상이 다른 기능(예: 비교 도구 자체 테스트를 업무 정책 테스트로 오분류하지 않음) |
| `observation` | 해당 실행(`run`/`observation`)이 이 동작의 조건과 입력으로 수행됐음이 기록된 경우 | 조건이나 입력이 기록되지 않아 어느 동작의 관찰인지 불분명한 경우 |
| `verification` | `verdict`의 `criterion`, `condition`, `evidenceIds`가 이 동작의 기준·조건에 맞음을 확인한 경우(또는 `proof`가 이 동작과 대응함을 확인한 경우) | 테스트가 실행됐을 뿐 기준·조건이 맞는지 확인되지 않은 경우 |

### (3) 관찰·검증·테스트/기준 일치·명세 부합·증명의 구분

- **관찰 vs 검증**: 테스트가 함수를 실행했다는 사실은 `observation`이지 명세 검증이 아니다.
- **검증 정의(`check`) vs 실행 결과(`checks[].state`)**:
  - 확인된 `check` 연결(`definitionId`)에 대해, 확인된 `verdict` 중 `verdict.definitionId === definitionId`인 집합(`ran`)으로 계산:
    - `ran`에 `outcome !== 'not-run'` ≥ 1 → `executed`
    - 그 외 `ran.length > 0` (실행되지 않았다는 명시 기록) → `not-run`
    - 그 외 (실행 기록을 찾지 못함) → `unknown`
- **테스트·기준 일치(`test`/`parity`) vs 명세 부합(`specification`)**:
  - `criterion.kind === 'test'` 또는 `'parity'` 통과는 `verifications[]`에만 나타나며 `conformance[]`를 만들지 않는다.
  - `conformance[]`는 확인된 `verdict` 중 ① `outcome !== 'not-run'` ② `criterion.kind === 'specification'` ③ `criterion.specificationId`가 해당 동작의 확인된 `specification` 대상 집합에 포함될 때만 계산되며, `verdict.platform`이 있으면 그대로 보존한다.
  - 명세 부합은 해당 `condition`(및 `platform`)에 한정되며 다른 조건으로 일반화하지 않는다.
- **형식 증명(`proof`)**:
  - `axioms`에 `sorryAx`가 포함되면 `complete`는 반드시 `false`(미완료 증명)다.
  - `usesImplementedByOrExtern: true`이면 논리 증명과 실제 컴파일 실행을 분리해 `limits`를 확인한다.
  - `proof`는 `proofs[]`로 노출되며 `conformance[]`를 직접 생성하지 않는다. 명세 부합으로 연결하려면 그 `proof`를 `evidenceIds`에 담은 `criterion.kind === 'specification'` `verdict`를 등록한다.

## 5. 4단계: 명세·구현 탐색 범위 등록 (`specificationSearches` & `implementationSearches`)

명세 연결이나 구현 연결을 찾지 못했을 때 "아직 안 찾아봄(`unknown`)"과 "선언한 범위에서 찾지 못함(`not-found-in-scope`)"을 구분하기 위해 `ScopeSearch`를 등록한다.

```ts
// ScopeSearch (specificationSearches / implementationSearches 공통 구조)
{
  "behaviorId": "<behavior-slug>",
  "planned": ["README.md", "doc/spec/02-features-and-cli.md"], // POSIX 상대 경로
  "inspected": ["README.md", "doc/spec/02-features-and-cli.md"],
  "state": "complete" // 'complete' | 'partial' | 'failed'
}
```

```sh
# 명세 탐색 범위 등록
unfold-lens annotate search --kind spec --target <path> --commit <sha> ... --json --non-interactive

# 구현 탐색 범위 등록
unfold-lens annotate search --kind impl --target <path> --commit <sha> ... --json --non-interactive
```

### 상태 계산 진리표 (`specification` & `implementation` 대칭)

| 우선순위 | 조건 | 계산 상태 |
| :---: | --- | --- |
| 1 | 유효한 `confirmed` 연결 ≥ 1 | `linked` |
| 2 | 1이 아니고, 입력에 해당 `kind` 연결 후보 ≥ 1 (`inferred` 또는 `issues`로 걸러진 후보 포함) | `unconfirmed` |
| 3 | 1·2가 아니고, 해당 `Searches` ≥ 1이며 모든 항목이 `state === 'complete'`·`planned.length > 0`·`planned` 전체가 `inspected`에 포함 | `not-found-in-scope` |
| 4 | 그 외 (범위 미기록, `partial`/`failed`, 미검사 경로 존재) | `unknown` |

- **엄격 규율**: 실제로 끝까지 읽거나 색인 조회하지 않은 경로를 `inspected`에 적거나 `state: 'complete'`로 기록하지 않는다. 탐색이 중단·실패했다면 `partial` 또는 `failed`로 정직하게 남긴다.
- `not-found-in-scope`를 얻었더라도 **선언한 범위 밖(다른 문서, 외부 명세, 다른 `#[cfg(...)]` 타겟 등)에 부재하다고 단정하지 않는다.**

## 6. 5단계: `annotate` 누적 보완·승격·철회·수동 판정

`unfold-lens annotate`는 `behavior`, `link`, `search`, `verdict` 하위 명령과 다음 제어 옵션을 제공한다.

| 옵션 | 용도 | 주의사항 |
| --- | --- | --- |
| *(기본)* | 신규 항목 추가 | 동일 ID가 이미 존재하면 거부(종료 코드 `3` `SchemaError`). |
| `--upsert` / `--replace` | 기존 항목 갱신·보완 또는 `inferred` → `confirmed` 승격 | 새 확인 근거 레코드(`evidenceIds`)와 구체적 `reason`을 반드시 함께 갱신한다. 근거 없이 `confidence`만 바꾸지 않는다. |
| `--remove <id>` | 잘못 등록한 연결·항목 철회 | `reviews/<commit>/`에서만 제거하며 불변 `records/<commit>/`은 절대 건드리지 않는다. |
| `--from-file <json>` | 다수 항목 일괄 등록 | 동일 내용 재실행 시 멱등(idempotent). 에이전트 반복 루프에서 가장 안전하다. |

- **수동 판정(`annotate verdict`)**: 관찰 레코드와 명세 조항을 대조해 새 `verdict`를 등록할 때 사용한다. 반드시 `criterion` (`test`|`parity`의 `label` 또는 `specification`의 `specificationId`), 비공백 `condition`, 동일 커밋 `evidenceIds` ≥ 1, 선택 `definitionId`, 선택 `platform`(`<os>-<arch>`), `outcome`(`pass`|`fail`|`not-run`)을 정확히 지정한다.

## 7. 6단계: `review --json` 재계산과 빈칸·이슈·충돌 점검 루프

등록·보완 후 매번 `review --json`을 실행해 코어 계산 결과를 검증한다.

```sh
unfold-lens review --target <path> --commit <sha> [--behavior <id>] [--spec <docId>] [--status <filter>] [--strict] --json --non-interactive
```

### 점검 체크리스트

1. **`issues[]` 우선 해소**:
   - 코어 검사 순서: `unknown-behavior` → `invalid-target` → `invalid-evidence` → `missing-reason`.
   - `issues`에 걸린 연결은 유효 `links`에서 제외되지만 후보 존재 판정(`unconfirmed`)에는 남아 빈칸을 닫지 못한다. `annotate --upsert` 또는 `--remove`로 수정한 뒤 `review --json`을 재실행한다.
2. **`conformanceConflicts[]` 보존 확인**:
   - 동일 동작 안에서 `(specificationId, condition, platform ?? '')`가 같은 `conformance` 항목들에 `pass`와 `fail`이 공존하면 코어가 `conformanceConflicts[]` (`passVerificationIds`, `failVerificationIds`)를 출력한다.
   - **비결정적(flaky) 충돌을 없애려고 이전 실행 판정을 지우거나 최신 실행으로 덮어쓰지 않는다.** 충돌 원인을 조사하고 양쪽 `verdict` ID를 그대로 보존·보고한다.
3. **역방향 `bySpecification[]` 교차 점검**:
   - `unfold-lens review --spec <docId> --json` 또는 `bySpecification[]`을 확인해 명세 조항에서 출발했을 때 구현·검증이 비어 있는 요구사항이 누락되지 않았는지 확인한다. 정방향 `behaviors[].links`와 역방향 `bySpecification[].links`가 같은 연결을 참조한다.
4. **반복 루프 종료 판단**:
   - 추가 탐색(코드/문서 읽기 + `annotate search`/`link`)이나 추가 수집(`collect --scenario ...`)으로 줄일 수 있는 `unknown`·`unconfirmed`가 남아 있으면 반복한다.
   - 더 이상 현재 환경·범위에서 닫을 수 없는 빈칸은 억지로 닫지 않고 `unknown` / `unconfirmed` / `not-found-in-scope` / `limits`로 남긴 채 종료한다.
   - CI/게이트 검증이 목적이면 `unfold-lens review --strict --json`으로 종료 코드 `0` vs `4`를 확인한다.

## 8. 출력 보고 및 다음 단계

- 보고 시 동작별 4축 상태(`specification`, `implementation`, `checks[].state`, `verifications` vs `conformance` + `platform`, `conformanceConflicts`, `issues`, `searches` 범위, `limits`)를 단일 점수로 합치지 않고 표 또는 구조화 목록으로 제시한다.
- 검토 결과를 사람용 설명 JSON으로 정리할 준비가 되면 `skills/unfold-lens-explain/SKILL.md`로 이어간다.
- 시나리오·플랫폼·커밋 간 비교가 필요하면 `skills/unfold-lens-compare/SKILL.md`로 이어간다.
