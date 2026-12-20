---
name: unfold-lens-explain
description: Unfold Lens의 analysis 결과 ID와 근거로 프로그램 구조, 구현 범위, 검증 미확인 사유, 개발 진행률과 성능 판정을 설명한다. 1차 설명 JSON 작성과 검증도 안내한다.
---

# Unfold Lens 하이브리드 설명 작성·검증 가이드 (`unfold-lens-explain`)

## 분석 결과 ID로 설명하기

**읽기 전용**으로 `RESULT`를 고정하고 설명할 항목의 ID를 `ITEM`에 넣는다. 새 자료를 저장하거나 대상 프로그램을 실행하지 않는다.

```sh
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --item "$ITEM" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --format markdown --json --non-interactive
```

- 첫 명령은 선택한 항목과 그 이웃을 보여준다. `evaluation.coverage`의 분모는 전체 계획을 기준으로 한다. 집계의 다른 항목을 설명하려면 같은 결과 ID로 항목 필터를 풀고 조회한다. 두 번째 명령의 보고서는 `content`에 있다.
- 사용자의 질문에 먼저 답하고 `commit`, `items`의 경로·줄 범위·근거 ID, `relations`의 조건·상태와 `runs`의 보고서·사건 번호를 연결한다. `candidate`는 추론으로 표시한다. 정적 호출을 실행 순서로 설명하지 않는다.
- `evaluation.tasks`의 보고 상태와 완료 판정, `stages`의 진입과 통과를 구분한다. 시험의 통과를 전체 의무 충족으로 확대하지 않는다. `denominator`가 `null`이면 비율을 계산하지 않고 누락된 자료를 설명한다.
- 성능은 `measurements`에서 비교 가능한 조건과 제외 사유를 읽고 `performance`의 절대 시간과 변화율을 따로 보고한다. 비교 기준이 없으면 회귀를 단정하지 않는다.

## 1차 동작 자료를 사용하는 경우

이하 설명 JSON 규약과 `explain --validate`는 1차 동작별 설명에만 적용한다. `analysis show`의 설명을 1차 검증에 통과한 산출물로 표시하지 않는다.

이 스킬은 코어가 계산한 검토 데이터(`review --json`)와 불변 근거 레코드를 바탕으로, 처음 보는 사람도 쉽게 이해하면서 문장·비교표 셀·흐름도 노드/간선에서 실행 사건·구현 코드·명세 원문까지 바로 따라갈 수 있는 하이브리드 설명 JSON(`.unfold-lens/explanations/<commit>/<slug>.json`)을 작성하고 기계 검증을 통과시키는 절차를 정의한다.

## 1. 절대 준수 경계와 설명 품질 목표

### (1) CLI-Only 경계

- 근거 레코드와 검토 결과 조회는 반드시 `unfold-lens review --json --non-interactive`(필요 시 `unfold-lens diff --json`)를 경유한다. `--json` 모드에서 `stdout`은 단일 유효 JSON이고 진행 로그·경고·오류는 `stderr`로 분리된다.
- 초안 생성은 `unfold-lens explain --scaffold`, 최종 완료 판정은 오직 `unfold-lens explain --validate --json`의 **종료 코드 `0` 및 위반 0건**으로 내린다.
- `.unfold-lens/records/`, `.unfold-lens/runs/`, `.unfold-lens/reviews/` 파일과 대상 저장소 소스는 절대 직접 수정하지 않는다. 필요한 연결·탐색 범위·레코드가 빠져 있으면 `skills/unfold-lens-review/SKILL.md`로 돌아가 CLI(`collect`/`annotate`)로 확보한다.

### (2) 사실 날조 금지와 3대 품질 기준

1. **동작 이해 정답률**: 사용자가 아는 기능이나 관찰한 결과에서 출발해 조건·결과·갈린 지점을 쉬운 문장으로 먼저 답한다.
2. **근거 탐색 소요 시간**: 한 문장에 서로 다른 주장(관찰 vs 코드 원인 vs 명세 기대 vs 판정)을 섞지 않고 분리해 각 주장에 정확한 레코드 ID와 `basis`를 연결한다.
3. **근거 없이 단정한 횟수(목표 0회)**:
   - 저장된 레코드에 없는 값, 줄 번호, 실행 사건 번호, 심볼, 커밋 해시, 레코드 ID를 지어내지 않는다.
   - `inferred` 연결을 확인된 사실처럼 단정하거나 근거 없이 `confirmed`로 승격하지 않는다.
   - 일어나지 않은 동작에 대한 질문("왜 X를 호출하지 않았나?")에는 관측 범위 안에서 확인된 사실("이 기록의 계측 범위에서 찾지 못함")까지만 답한다.
   - 근거가 없는 질문에는 "주어진 자료로 판단할 수 없다"고 `unknown`에 탐색 범위·관측 한계와 함께 명시한다.

## 2. 1단계: 검토 데이터 조회와 스캐폴드 생성

1. **검토 결과와 레코드 목록 확보**:
   ```sh
   unfold-lens review --target <path> --commit <sha> [--behavior <id>] --json --non-interactive
   ```
   - `commit`(전체 소문자 16진수 해시), `behaviors[]`(4축 상태, `links`, `verifications`, `proofs`, `checks`, `conformance`, `conformanceConflicts`, `specificationSearches`, `implementationSearches`), `evidence[]`(주소·`limits`), `bySpecification[]`, `issues[]`를 확인한다.
   - `issues[]`가 남아 있다면 먼저 `skills/unfold-lens-review/SKILL.md`에서 해소하거나, 미해소 후보(`unconfirmed`)임을 설명에 그대로 드러낸다.
2. **설명 초안 스캐폴딩**:
   - 설명 파일 이름 `<slug>`는 소문자와 하이픈으로 짓는다(예: `user-lookup-404`, `layered-edge-start-point`).
   ```sh
   unfold-lens explain --target <path> --commit <sha> --scaffold --name <slug> [--behavior <id>] --json --non-interactive
   ```
   - 생성된 `.unfold-lens/explanations/<commit>/<slug>.json` 경로와 스캐폴드 내용을 확인한다.
3. **원문 확인 시 주의**:
   - 코드·문서 원문 확인은 `git show <commit>:<path>` 또는 읽기 전용 탐색 API(`GET /api/v1/commits/:commit/evidence/:recordId/slice`)를 사용한다.
   - 바이너리 파일로 감지된 메타 응답(`{ encoding: 'binary', byteLength, sha256 }`)은 텍스트로 억지 해석하지 말고 메타 사실만 인용한다.

## 3. 2단계: 하이브리드 설명 JSON 구조 (`unfold-lens/explanation/1`)

하나의 설명 파일은 **동작·기능을 입구로 두고**, 내부를 3층위(① 결과 우선 요약 → ② 비교표·흐름도 → ③ 근거별 상세·반박·미확인)로 구성한다. 아래는 구조 예시이며, 실제 작성 시에는 반드시 `review --json`에서 확인한 전체 커밋 해시와 실제 `ev_<64-hex>` 레코드 ID만 기입한다.

```json
{
  "schemaVersion": "unfold-lens/explanation/1",
  "title": "사용자 조회에서 200과 404가 갈리는 조건",
  "commit": "<40자 SHA-1 또는 64자 SHA-256 전체 커밋 해시>",
  "behaviorIds": ["users/show"],
  "sentences": [
    {
      "text": "ID가 1인 요청은 사용자와 게시물 두 건을 반환했고, ID가 -1인 요청은 사용자 조회 예외로 404 오류를 반환했다.",
      "evidence": [
        { "id": "ev_...", "basis": "run" },
        { "id": "ev_...", "basis": "run" }
      ]
    },
    {
      "text": "예외가 발생하면 컨트롤러가 예외 종류를 구분하지 않고 404로 변환하는 경로로 추론된다.",
      "evidence": [
        { "id": "ev_...", "basis": "inference" }
      ],
      "unknown": "사용자 부재 외의 다른 예외가 발생하는 시나리오는 실행하지 않아 관찰되지 않았다."
    },
    {
      "text": "사용자 부재 시 404를 반환해야 한다는 명세는 선언한 범위에서 찾지 못했다.",
      "evidence": [],
      "unknown": "README.md와 docs/api.md를 끝까지 확인했으나 404 정책 조항을 찾지 못했다. 그 밖의 문서는 확인하지 않았다."
    }
  ],
  "comparisons": [
    {
      "id": "cmp-user-id",
      "title": "ID 1 vs ID -1 실행 비교",
      "columns": [
        { "id": "id-1", "label": "ID=1 실행", "runId": "ev_..." },
        { "id": "id-minus-1", "label": "ID=-1 실행", "runId": "ev_..." }
      ],
      "rows": [
        {
          "label": "결과가 갈린 지점",
          "cells": {
            "id-1": { "text": "사건 5에서 사용자 객체 반환", "evidence": [{ "id": "ev_...", "basis": "run" }] },
            "id-minus-1": { "text": "사건 5에서 사용자 미발견 예외 발생", "evidence": [{ "id": "ev_...", "basis": "run" }] }
          }
        },
        {
          "label": "명세 부합 여부",
          "cells": {
            "id-1": { "text": "미확인", "evidence": [], "unknown": "확인된 명세 연결과 명세 부합 판정이 없다." },
            "id-minus-1": { "text": "범위 내 명세 미발견", "evidence": [], "unknown": "선언한 탐색 범위(README.md, docs/api.md)에서 404 규정 조항을 찾지 못했다." }
          }
        }
      ]
    }
  ],
  "diagrams": [
    {
      "id": "flow-user-branch",
      "title": "사용자 조회 분기 흐름",
      "kind": "branch",
      "nodes": [
        { "id": "lookup", "label": "User.find(id)", "evidence": [{ "id": "ev_...", "basis": "code" }] },
        { "id": "ok", "label": "게시물 조회 후 200 반환", "evidence": [{ "id": "ev_...", "basis": "run" }] },
        { "id": "err", "label": "예외 포착 후 404 반환", "evidence": [{ "id": "ev_...", "basis": "run" }] }
      ],
      "edges": [
        { "from": "lookup", "to": "ok", "label": "ID=1 (사용자 존재)", "diverged": true, "evidence": [{ "id": "ev_...", "basis": "run" }] },
        { "from": "lookup", "to": "err", "label": "ID=-1 (예외 발생)", "diverged": true, "evidence": [{ "id": "ev_...", "basis": "run" }] }
      ]
    }
  ]
}
```

### 구조화 블록 작성 세부 규약

- **`sentences[]` (`ExplanationSentence`)**:
  - 모든 문장은 `evidence.length >= 1` **또는** 비어 있지 않은 `unknown`을 반드시 가져야 한다.
  - `against` (선택): 문장과 어긋나는 근거(`EvidenceRef[]`, 예: 명세 불일치 판정, 예외 반례, **`conformanceConflicts`의 상충 판정**).
  - `unknown` (선택): 근거가 없거나 관측·탐색 한계가 있을 때 무엇을 모르고 어디까지 찾아봤는지 구체적으로 서술.
- **`comparisons[]` (`ComparisonTable`)**:
  - 시나리오가 둘 이상이거나 동일 커밋의 두 플랫폼을 대조할 때 조건·갈린 지점·내부 호출 차이·최종 결과·검증 상태를 표로 정리한다.
  - **`ComparisonCell` 필수 규칙**: 모든 `comparisons[].rows[].cells[colId]` 역시 문장과 동일하게 **`evidence.length >= 1` 또는 비어 있지 않은 `unknown`**을 가져야 한다. 근거가 없는 셀을 빈 배열(`evidence: []`)과 `unknown` 생략 상태로 두면 검증 실패(종료 코드 `4`)가 발생한다.
- **`diagrams[]` (`FlowDiagram`)**:
  - `kind`는 `'branch' | 'sequence' | 'state'` 중 하나를 선택한다.
  - 결과가 갈린 간선에는 `diverged: true`를 설정하고, `nodes[].evidence`와 `edges[].evidence`에 클릭 가능한 근거 레코드(`EvidenceRef`)를 연결한다.
  - 여러 동작에 공통으로 등장하는 공용 구현(`sharedCodeIds`)은 흐름의 핵심 차이를 가리지 않도록 필요한 지점에만 최소 인용한다.
- **단일 커밋 일관성**: `ExplanationFile` 안의 모든 `EvidenceRef`(`sentences`, `comparisons`, `diagrams`)는 반드시 최상위 `commit`과 **동일한 커밋 해시**의 레코드여야 한다. 서로 다른 두 커밋의 레코드를 한 설명 파일에 섞지 않는다(커밋 간 비교는 `skills/unfold-lens-compare/SKILL.md`의 `unfold-lens diff` 사용).

## 4. 3단계: 6종 `basis` ↔ 레코드 `kind` 정합성과 구분 서술 규칙

| `basis` | 뜻 | 허용되는 레코드 `kind` | 작성 시 반드시 지킬 구분 |
| --- | --- | --- | --- |
| `run` | 실행에서 확인 | `observation`, `run` | 실제 실행에서 기록된 출력·사건·커버리지·종료 코드만 인용. 실행되지 않은 조건으로 일반화 금지. |
| `proof` | 증명에서 확인 | `proof` | `axioms`에 `sorryAx`가 있으면 미완료 증명(`complete: false`)임을 명시. `usesImplementedByOrExtern: true`이면 논리 증명과 컴파일 실행의 차이를 명시. |
| `code` | 구현에서 확인 | `code` | 확인된 구현 위치(예: 실행 관찰로 실제 관여가 확인된 구현 또는 검증 정의 위치). |
| `inference` | 구현에서 추론 | `code` | 정적 읽기·색인만으로 추정한 구현 경로(실행 계측 없음). 문장에서도 "추론"임을 명시하고 확인된 사실처럼 쓰지 않음. |
| `spec` | 명세에 적힘 | `doc` | 저장소 내 문서·주석(또는 외부 문서 `url`/`version`/`section`)에 적힌 기대 동작. 코드 역추정으로 대체 금지. |
| `verdict` | 검증 판정에서 확인 | `verdict` | `criterion.kind`가 `test`/`parity`인지 `specification`인지, `condition` 적용 범위와 `platform`을 문장에 정확히 구분 표기. |

### 필수 서술 대조표

1. **관찰 vs 검증**: "반환값이 404였다"(`basis: "run"`)와 "테스트가 통과했다"(`basis: "verdict"`, `test`)와 "이 입력에서 명세에 부합한다"(`basis: "verdict"`, `specification`)를 각각 별도 문장 또는 별도 `EvidenceRef`로 분리한다.
2. **테스트·기준 일치(`test`/`parity`) vs 명세 부합(`conformance`)**: `parity`나 `test` 통과 `verdict`를 인용하면서 "명세에 부합한다"고 쓰지 않는다. `conformance[]`가 비어 있으면 명세 부합은 미확인임을 명시한다.
3. **`unknown` vs `not-found-in-scope` 및 `limits` 정합성 (`UL-EXP-007`)**:
   - `specification`이나 `implementation`이 `not-found-in-scope`이면 `specificationSearches`/`implementationSearches`의 `inspected` 목록을 그대로 반영해 "선언한 범위에서 찾지 못함"과 "미확인 범위"를 적는다. 범위 밖까지 부재하다고 쓰지 않는다.
   - 인용한 레코드의 `limits`(예: "프로세스 경계만 관찰", "QEMU 에뮬레이션 실행", "타임아웃으로 중단", "`#[cfg(target_os)]` 타겟 한정")와 모순되는 단정 문장을 쓰지 않는다.
4. **모순 판정(`conformanceConflicts`) 표현**:
   - 동일 `(specificationId, condition, platform ?? '')`에 `pass`와 `fail`이 공존하면, 하나의 결과만 선택해 쓰지 말고 충돌 사실을 문장으로 명시하며 `passVerificationIds`와 `failVerificationIds`를 `evidence`와 `against`(각각 `basis: "verdict"`)로 함께 연결한다.

## 5. 4단계: `explain --validate --json` 검증 루프 (위반 0건까지 반복)

작성·수정을 마칠 때마다 반드시 기계 검증기를 실행한다.

```sh
unfold-lens explain --target <path> --commit <sha> --validate --name <slug> --json --non-interactive
```

### 검증 규칙과 종료 코드 해석

- **기계 검증 항목**:
  1. 스키마 유효성(`schemaVersion: "unfold-lens/explanation/1"`, 필수 필드, `commit` 전체 해시).
  2. 모든 `sentences[]`와 모든 `comparisons[].rows[].cells`에 `evidence.length >= 1` 또는 비어 있지 않은 `unknown` 존재.
  3. `sentences`, `comparisons`, `diagrams`의 모든 `EvidenceRef`가 존재하는 레코드 ID이며, 6종 `basis` ↔ 레코드 `kind` 표와 정확히 일치.
  4. 모든 `EvidenceRef` 레코드의 `commit`이 설명 파일의 `commit`과 일치.
  5. (보조 검사) `unknown`·`limits`·`specificationSearches`/`implementationSearches` 간 모순 경고 점검.
- **종료 코드 (`0`~`5`) 대응**:
  - **`0` (위반 0건)**: 검증 통과. 설명 파일 완료.
  - **`1` (일반 오류 / 잘못된 인자)**: CLI 옵션·경로·인자를 점검해 재실행한다.
  - **`2` (`IntegrityError`)**: 즉시 중단하고 변경된 파일을 절대 자동 복원하지 않은 채 보고한다.
  - **`3` (`SchemaError` / `CorruptionError`)**: JSON 문법·`schemaVersion`·레코드 무결성 오류를 점검해 교정한다.
  - **`4` (`ExplanationViolation[]` 존재)**: `stdout` JSON의 위반 목록(항목 경로, 위반 사유)을 하나씩 수정하고 재실행한다.
    - 존재하지 않는 레코드 ID를 임의로 채워 넣어 검증을 통과시키려 하지 않는다.
    - 실제 근거 레코드가 없다면 ① `evidence: []`와 구체적 `unknown`으로 고치거나, ② 추가 근거 확보를 위해 `skills/unfold-lens-review/SKILL.md`로 돌아간다.
  - **`5` (`ToolUnavailableError` / `EnvironmentError`)**: 필요한 환경·도구 부재를 보고하고 확보 가능한 범위만 서술한다.

## 6. 5단계: 완료 체크리스트 및 리포트·탐색 연동

완료 보고 전 아래 항목을 모두 확인한다.

- [ ] `unfold-lens explain --validate --name <slug> --json`이 종료 코드 `0`, 위반 0건으로 통과했다.
- [ ] 저장된 레코드에 없는 수치·줄 번호·사건 번호·심볼이 단 하나도 없다.
- [ ] `test`/`parity` 통과와 `specification` 부합(`conformance`), `code`와 `inference`, `unknown`과 `not-found-in-scope`, `conformanceConflicts`가 모두 정확히 구분돼 있다.
- [ ] 인용한 레코드의 `limits`와 모순되는 단정이 없다.

검증을 통과한 설명을 정적 리포트나 로컬 탐색 API로 확인하려면 다음 CLI를 사용한다(`report` 실행 시 `stderr`의 비밀 토큰 탐지 경고도 함께 확인한다).

```sh
unfold-lens report --target <path> --commit <sha> --format html --out <dir> --json --non-interactive
unfold-lens report --target <path> --commit <sha> --format md --out <dir> --json --non-interactive
unfold-lens serve --target <path> --host 127.0.0.1 --port <n>
```
