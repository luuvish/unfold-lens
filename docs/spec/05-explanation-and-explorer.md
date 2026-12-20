# 05. 설명 생성, 에이전트 스킬과 탐색기 명세 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-EXP`, `UL-UI` |
| 근거 결정 | [00](../decisions/00-analysis-evidence-and-verification.md), [05](../decisions/05-record-format.md), [06](../decisions/06-behavior-review-core.md), [07](../decisions/07-core-input-output-and-link-rules.md), [09](../decisions/09-monorepo-and-packaging.md), [10](../decisions/10-cli-and-behavior-identity.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md), [13](../decisions/13-explanation-skills-and-explorer-api.md), [15](../decisions/15-pre-implementation-spec-hardening.md), [01 원문](../origins/01-project-motivation.md), [02 원문](../origins/02-prior-art-review.md) |
| 해소된 미결 결정 | `OD-09`, `OD-10` → [13-explanation-skills-and-explorer-api.md](../decisions/13-explanation-skills-and-explorer-api.md) |
| 현재 구현 상태 | 1차 구현 완료(macOS arm64 검증) — `skills/` 에이전트 스킬 4종, `@unfold-lens/explainer`([packages/explainer/src/](../../packages/explainer/src/index.ts)), `@unfold-lens/explorer`([packages/explorer/src/](../../packages/explorer/src/index.ts)) 및 CLI(`explain`, `report`, `serve`)가 구현되어 [tests/explainer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explainer.test.mjs)·[tests/explorer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explorer.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 통과. 2차 선택 어댑터(A2UI, `UL-UI-005`, M6)는 미구현. |

## 1. 목적과 범위

이 문서는 사람이 이해하기 쉬운 동작 설명을 작성·검증하는 규격, `skills/` 에이전트 스킬 체계와 호출 경계, 정적 리포트와 외부/로컬 탐색 UI 클라이언트가 공유하는 읽기 전용 `ExplorerViewModel` 및 HTTP JSON API 규격을 정의한다.

## 2. 기계 사실과 에이전트 서술의 책임 분리

Unfold Lens는 **기계가 기록·계산한 사실**과 **에이전트·사람이 작성한 해석·서술**을 명확히 분리한다.

| 담당 주체 | 책임 범위 | 금지 사항 |
| --- | --- | --- |
| **도구·코어** (`@unfold-lens/core`, `runners`, `adapters`, `explainer`) | 불변 레코드 생성(`records/`), `recordId()` 무결성 검사, 완결성·`conformance`·`issues` 결정적 계산, 설명 JSON의 문장·표·흐름도 근거 정합성 기계 검증(`explain --validate`) | 자연어 추론이나 명세 의도 추정으로 빈칸을 임의로 닫지 않음 |
| **에이전트 스킬** (`skills/`) | 진입점 후보(`suggested`) 묶기·분리 제안, 문서·코드 읽기 및 `annotate` 호출, 사람이 이해하기 쉬운 요약·비교표·분기 흐름도 초안 작성(`explanations/<커밋>/`) | 저장된 레코드에 없는 값·사건 번호·커밋·줄 번호를 지어내거나, `inferred` 연결을 근거 없이 `confirmed`로 승격하거나, 탐색·관측 범위 밖의 부재를 단정하지 않음 |

### 설명의 6가지 근거 구분과 한계 표현

모든 설명 주장(`sentences`, `comparisons`, `diagrams`)은 [03 문서](03-data-and-schema.md) 5절의 `basis`를 통해 다음을 구분해 표시한다.

- **명세에 적힘 (`spec`)** — `doc` 레코드
- **실행에서 확인 (`run`)** — `observation`, `run` 레코드
- **증명에서 확인 (`proof`)** — `proof` 레코드
- **검증 판정에서 확인 (`verdict`)** — `verdict` 레코드(`test`/`parity`와 `specification` 부합을 구분 표기)
- **구현에서 확인 (`code`)** / **구현에서 추론 (`inference`)** — `code` 레코드
- **미확인 (`unknown`)** — 근거가 없을 때 무엇을 모르고 어디까지 찾아봤는지(`SpecificationSearch`/`ImplementationSearch`와 레코드 `limits`를 반영) 명시

### 설명 품질 평가 기준 ([02 원문](../origins/02-prior-art-review.md) 구체화)

1. **동작 이해 정답률**: 처음 보는 사용자가 특정 조건의 결과와 갈린 지점을 정확히 답하는 비율.
2. **근거 탐색 소요 시간**: 설명에서 원본 실행 사건·코드 줄·명세 조항을 열어 확인하기까지 걸리는 시간.
3. **근거 없이 단정한 횟수(목표 0회)**: 명세나 측정 근거가 없는 질문에 "주어진 자료로 판단할 수 없다"고 관측 범위·한계와 함께 답할 수 있는지.

## 3. 설명 구성과 `skills/` 에이전트 스킬 체계

### 설명 파일의 기본 배치

하나의 설명 파일(`explanations/<커밋>/<이름>.json`)은 **동작·기능을 입구로 두고**, 내부를 다음 세 층위로 구성한다([13 문서](../decisions/13-explanation-skills-and-explorer-api.md)).

1. **결과 우선 요약(`sentences` 서두)**: 사용자가 관찰한 결과나 기능 동작을 쉬운 한두 문장으로 먼저 답한다.
2. **조건·갈림 지점 시각화(`comparisons`, `diagrams`)**: 시나리오가 둘 이상이면 조건·갈린 지점·결과를 비교표로 정리하고, 흐름이 갈린 지점을 분기 다이어그램으로 표시하며 셀·노드·간선마다 근거 레코드를 연결한다.
3. **근거별 상세와 빈칸(`sentences` 상세·`unknown`·`against`)**: 확인된 사실, 추론, 반박 근거, 미확인 범위와 관측 한계를 문장 단위로 분리한다.

### `skills/` 디렉터리 구성 (전문 3종 + 통합 1종)

모든 스킬은 `unfold-lens ... --json` CLI를 통해서만 읽기·`annotate`·`explain --validate`를 수행한다.

| 스킬 경로 | 성격 | 역할 |
| --- | --- | --- |
| `skills/unfold-lens/` | **통합 진입 스킬** | 최초 분석부터 수집·검토·설명·비교까지 전체 흐름을 안내하고 단계별로 아래 전문 스킬의 절차를 조율 |
| `skills/unfold-lens-review/` | 전문 스킬 | `doctor`/`collect`/`review --json` 결과를 바탕으로 동작 후보 정리, 명세·구현 탐색 및 `annotate` 등록으로 빈칸·미확인 정밀화 |
| `skills/unfold-lens-explain/` | 전문 스킬 | `review --json`과 레코드를 바탕으로 하이브리드 설명 JSON 작성 및 `explain --validate --json` 통과까지 보완 |
| `skills/unfold-lens-compare/` | 전문 스킬 | 두 시나리오, 두 플랫폼, 또는 두 커밋 간 실행 관찰·판정 차이를 비교표·분기 흐름도로 정리 |

## 4. 공유 읽기 전용 뷰 모델 (`ExplorerViewModel`)과 탐색 HTTP API

[13 문서](../decisions/13-explanation-skills-and-explorer-api.md)에 따라 코어·워크플로는 CLI로 구현하고, 탐색 UI는 정적 리포트(`report`)와 버전 고정 읽기 전용 HTTP JSON API(`serve`)로 지원한다.

### (1) 공유 뷰 모델 (`ExplorerViewModel`)

```ts
interface ExplorerViewModel {
  readonly schemaVersion: 'unfold-lens/view-model/1';
  readonly commit: string;
  readonly generatedAt: string;
  readonly statusCounts: {
    readonly behaviorsTotal: number;
    readonly specification: Readonly<Record<'linked' | 'unconfirmed' | 'not-found-in-scope' | 'unknown', number>>;
    readonly implementation: Readonly<Record<'linked' | 'unconfirmed' | 'not-found-in-scope' | 'unknown', number>>;
    readonly conformance: { readonly pass: number; readonly fail: number; readonly conflict: number; readonly none: number };
    readonly issuesCount: number;
  };
  readonly entries: {
    readonly byFeature: readonly EntryGroup[];          // 기능/behaviorId 계층 진입
    readonly byScenario: readonly EntryGroup[];         // 시나리오별 실행·비교 진입
    readonly bySpecification: readonly SpecEntry[];     // 명세 조항(doc) → 연결된 동작 역방향 진입
    readonly byQuestionOrOutcome: readonly EntryGroup[]; // 결과·질문("왜 404인가?" 등) 진입
  };
  readonly behaviors: readonly BehaviorView[];          // 상태 4축, links, verifications, checks, conformance(platform?), proofs, searches
  readonly explanations: readonly ExplanationFile[];    // 검증 완료된 설명 JSON 목록
  readonly evidenceIndex: Readonly<Record<string, EvidenceSummary>>; // 원본 주소·limits·지연 조회용 메타
  readonly sharedCodeIds: readonly string[];            // 다수 동작에서 공유돼 기본 접힘 대상인 code 레코드 ID
  readonly issues: readonly ReviewIssue[];
}
```

- `statusCounts`는 각 상태 축의 건수를 따로 보여줄 뿐, **단일 종합 점수나 단일 통과 배지로 합치지 않는다**.

### (2) `unfold-lens serve` 읽기 전용 HTTP JSON API (`/api/v1`)

UI 클라이언트(외부 웹 프런트엔드, IDE 확장, 추후 A2UI 렌더러 등)는 아래 읽기 전용 `GET` API만 소비한다.

| 엔드포인트 | 반환 내용 |
| --- | --- |
| `GET /api/v1/commits` | `.unfold-lens/`에 분석 기록이 존재하는 커밋 목록과 메타데이터 |
| `GET /api/v1/commits/:commit/view-model` | 해당 커밋의 전체 `ExplorerViewModel` JSON |
| `GET /api/v1/commits/:commit/behaviors/:behaviorId` | 단일 동작의 검토 상세, 연결, 판정, 탐색 범위, 관련 설명 |
| `GET /api/v1/commits/:commit/specifications/:docId` | 명세 조항 기준 역방향 연결 동작·검증 목록(`bySpecification`) |
| `GET /api/v1/commits/:commit/evidence/:recordId/slice` | `Store.readArtifactSlice()` 또는 `git show`로 지연 조회한 원본 구간 텍스트·주소·`limits`(바이너리 감지 시 `{ encoding: 'binary', byteLength, sha256 }` 메타 요약) |
| `GET /api/v1/diff?base=<c1>&head=<c2>` 또는 `?commit=<c>&platforms=<a,b>` | 커밋 간 또는 플랫폼 간 `DiffResult` JSON([06 문서](06-incremental-and-safety.md)) |

### (3) 정적 리포트와 A2UI 확장 경계

- **1차 정적 리포트(`unfold-lens report --format html|md`)**: `@unfold-lens/explorer`가 외부 UI 프레임워크 없이 순수 TypeScript로 `ExplorerViewModel` 기반의 자체 완결 HTML 및 Markdown을 생성한다.
- **인터랙티브 UI 클라이언트**: 특정 프런트엔드 프레임워크를 본체 필수 의존성으로 묶지 않고 `/api/v1` API 소비자로 분리 지원한다.
- **2차 A2UI 어댑터**: 1차 필수 채택은 보류하고, 2차에서 `ExplorerViewModel` 또는 `/api/v1` 응답을 A2UI 위젯 트리로 변환하는 선택적 출력 어댑터를 추가한다.

## 5. 탐색기 상호작용·표현·보안 규칙

```mermaid
flowchart LR
  ENTRY["4대 진입점\n(기능 / 시나리오 / 명세 / 결과·질문)"]
  EXP["동작 설명\n(요약 문장 · 비교표 · 분기 흐름도)"]
  CORE["검토 데이터\n(4축 상태 · Link · Conformance · Searches)"]
  VER["검증 원본\n(run · observation · verdict · proof)"]
  CODE["구현 원본\n(code · commit:path#lines · symbol)"]
  SPEC["명세 원본\n(doc · commit:path#lines · specId)"]

  ENTRY --> EXP
  EXP <--> CORE
  CORE <--> VER
  CORE <--> CODE
  CORE <--> SPEC
```

1. **양방향 근거 점프**: 설명의 문장·비교표 셀·흐름도 노드·간선을 선택하면 근거 드로어에서 해당 실행 사건 원문, 코드 위치, 명세 조항 원문과 `limits`를 바로 연다. 반대로 명세 조항이나 구현 코드 하나를 선택하면 그 원본과 연결된 모든 동작·검증·설명을 역으로 조회한다.
2. **공통 구현 기본 접기**: 여러 동작에 공통으로 등장하는 구현(`sharedCodeIds`, 예: 공통 로깅·렌더링·직렬화 헬퍼)은 기본 접힘 상태로 두고 해당 동작에 특유한 구현을 먼저 노출한다([02 원문](../origins/02-prior-art-review.md)).
3. **비인라인·지연 원문 로딩**: 정적 리포트에는 인용된 구간 스니펫과 주소만 포함하고 대용량 원본을 통째로 내장하지 않으며, HTTP API 서버는 `/evidence/:recordId/slice`로 필요한 구간만 지연 조회한다.
4. **루프백 읽기 전용 보안 경계**: `unfold-lens serve`는 기본 `127.0.0.1`에만 바인딩하고 `GET` 읽기 전용 API만 노출한다(대상 수정·도구 실행 엔드포인트 금지).

## 6. 요구사항 목록 (`UL-EXP`, `UL-UI`)

### 설명 생성 및 에이전트 스킬 (`UL-EXP`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-EXP-001` | 1 | `MUST` | 확정 | 설명은 사용자가 아는 기능이나 관찰한 결과에서 출발해 쉬운 문장으로 작성하며, 문장마다 뒷받침 근거(`evidence`), 반박 근거(`against`), 또는 미확인 범위(`unknown`)를 연결해야 한다. | [AGENTS.md](../../AGENTS.md), [05 문서](../decisions/05-record-format.md), [02 원문](../origins/02-prior-art-review.md) |
| `UL-EXP-002` | 1 | `MUST` | 확정 | 에이전트 스킬(`skills/`)은 동작 발견, 정보 묶기, 쉬운 설명 서술, 추론 후보 제안을 담당하되, 실행 사실과 원본 위치는 반드시 도구가 생성한 레코드와 코어 출력에서 인용해야 한다. | [05 문서](../decisions/05-record-format.md) 결정 5, [01 원문](../origins/01-project-motivation.md) 5절 |
| `UL-EXP-003` | 1 | `MUST` | 확정 | 모든 설명 주장은 **명세에 적힘(`spec`)**, **실행에서 확인(`run`)**, **증명에서 확인(`proof`)**, **검증 판정에서 확인(`verdict`)**, **구현에서 확인(`code`)**, **구현에서 추론(`inference`)**, **미확인(`unknown`)**을 명확히 구분해 표기해야 한다. | [AGENTS.md](../../AGENTS.md), [05 문서](../decisions/05-record-format.md), [11 문서](../decisions/11-schemas-and-review-storage.md) |
| `UL-EXP-004` | 1 | `MUST` | 확정 | 시나리오 비교 설명은 조건, 결과가 갈린 지점, 최종 결과를 비교표(`comparisons`)와 분기 흐름도(`diagrams`)로 제시하고, 갈림 지점에서 실제 기록된 값·결정 코드·기대 명세로 바로 따라갈 수 있어야 한다. | [README.md](../../README.md), [11 문서](../decisions/11-schemas-and-review-storage.md) |
| `UL-EXP-005` | 2 | `MUST` | 확정 | 기계 검증기는 설명 JSON의 모든 문장(`sentences`)과 구조화 블록(`comparisons`, `diagrams`)에 대해 ① 문장 및 비교표 셀(`ComparisonCell`)별 `evidence` 1개 이상 또는 `unknown` 존재 ② `basis`와 가리키는 레코드 `kind` 일치 ③ 설명과 모든 근거 레코드의 `commit` 일치를 검증해야 한다. | [05 문서](../decisions/05-record-format.md), [11 문서](../decisions/11-schemas-and-review-storage.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-EXP-006` | 1 | `MUST` | 확정 | 설명 파일은 동작·기능 입구 아래 결과 요약·비교표·흐름도·문장별 근거를 담는 하이브리드 구조로 구성하고, `skills/`는 역할별 3개 스킬(`unfold-lens-review`, `unfold-lens-explain`, `unfold-lens-compare`)과 통합 진입 스킬(`unfold-lens`)을 제공하며 모두 `unfold-lens ... --json` CLI를 경유해야 한다. | [13 문서](../decisions/13-explanation-skills-and-explorer-api.md), 3절 |
| `UL-EXP-007` | 1 | `SHOULD` | 확정 | 설명에 포함되는 미확인(`unknown`)과 관측 한계 서술은 해당 동작의 `SpecificationSearch`·`ImplementationSearch` 범위 및 인용 레코드의 `limits`와 모순되지 않도록 검증·보조해야 한다. | 2절 |

### 탐색기, 정적 리포트와 HTTP API (`UL-UI`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-UI-001` | 1 | `MUST` | 확정 | 정적 리포트(HTML/Markdown)와 읽기 전용 탐색 HTTP API(`/api/v1`)는 `@unfold-lens/explorer`가 생성한 **동일한 읽기 전용 `ExplorerViewModel`**을 공유해야 한다. | [docs/README.md](../README.md), [13 문서](../decisions/13-explanation-skills-and-explorer-api.md), 4절 |
| `UL-UI-002` | 1 | `MUST` | 확정 | 탐색 데이터(`ExplorerViewModel`과 `/api/v1`)는 ① 기능별 ② 시나리오별 ③ 명세별 ④ 관찰 결과·질문별 4대 진입점을 제공하고, 설명·동작에서 원본으로 이동하는 정방향 탐색과 원본에서 관련 동작·설명을 찾는 역방향 탐색을 모두 지원해야 한다. | [01 원문](../origins/01-project-motivation.md) 3절, [06 문서](../decisions/06-behavior-review-core.md) |
| `UL-UI-003` | 2 | `MUST` | 확정 | 정적 리포트와 탐색 API는 `specification`(`linked`\|`unconfirmed`\|`not-found-in-scope`\|`unknown`), `implementation`(`linked`\|`unconfirmed`\|`not-found-in-scope`\|`unknown`), `checks[].state`(`executed`\|`not-run`\|`unknown`), `verifications`(`test`\|`parity`), `conformance`(`specification` 부합/불일치 및 `platform`), 그리고 동일 조건·플랫폼의 모순 판정(`conformanceConflicts`)을 단일 상태나 점수로 합치지 않고 구분 제공해야 한다. | [06 문서](../decisions/06-behavior-review-core.md), [07 문서](../decisions/07-core-input-output-and-link-rules.md), [12 문서](../decisions/12-plugins-and-implementation-search.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-UI-004` | 1 | `SHOULD` | 확정 | 여러 기능에서 공통으로 등장하는 구현(`sharedCodeIds`)은 기본적으로 접힘 대상으로 표기하고, 해당 동작에 특유한 핵심 구현을 먼저 노출하며 필요할 때 펼칠 수 있어야 한다. | [02 원문](../origins/02-prior-art-review.md) 2절, 5절 |
| `UL-UI-005` | 1 | `MUST` | 확정 | 1차 탐색 계층은 CLI 기반의 프레임워크 비의존 정적 리포트(HTML/Markdown)와 버전 고정 읽기 전용 HTTP JSON API(`/api/v1`)로 UI 클라이언트를 지원하며, A2UI는 2차에서 `ExplorerViewModel`/API 위의 선택적 출력 어댑터로 지원한다. | [13 문서](../decisions/13-explanation-skills-and-explorer-api.md), 4절 |
| `UL-UI-006` | 1 | `MUST` | 확정 | 정적 리포트는 인용된 구간 스니펫과 주소만 내장해 대용량 원본을 통째로 인라인하지 않으며, HTTP API 서버는 `/api/v1/commits/:commit/evidence/:recordId/slice`로 구간 단위 지연 로딩을 제공해야 한다. | [01 문서](01-system-architecture.md) `UL-ARCH-012`, 4~5절 |
| `UL-UI-007` | 1 | `MUST` | 확정 | 로컬 탐색 API 서버(`unfold-lens serve`)는 기본 `127.0.0.1`에 바인딩하고 `GET` 읽기 전용 API만 노출해야 하며, 대상 저장소 수정이나 외부 도구 실행 엔드포인트를 제공하지 않아야 한다. | [01 문서](01-system-architecture.md) `UL-ARCH-009`, 4~5절 |

## 7. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-EXP-001` ~ `007` | 구현됨 | `skills/` 4종([unfold-lens](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens/SKILL.md), [review](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-review/SKILL.md), [explain](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-explain/SKILL.md), [compare](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-compare/SKILL.md)) 및 `@unfold-lens/explainer`([packages/explainer/src/scaffold.ts](../../packages/explainer/src/scaffold.ts), [validator.ts](../../packages/explainer/src/validator.ts)) 구현, [tests/explainer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explainer.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 통과. |
| `UL-UI-001` ~ `004`, `006`, `007` | 구현됨 | `@unfold-lens/explorer`([packages/explorer/src/view-model.ts](../../packages/explorer/src/view-model.ts), [report-html.ts](../../packages/explorer/src/report-html.ts), [report-md.ts](../../packages/explorer/src/report-md.ts), [report-io.ts](../../packages/explorer/src/report-io.ts), [server.ts](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/packages/explorer/src/server.ts)) 구현 및 [tests/explorer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explorer.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs)(`127.0.0.1` GET 전용 `/api/v1` 실서버 포함) 통과(macOS arm64). |
| `UL-UI-005` | 부분 구현 | 1차 프레임워크 비의존 정적 리포트(HTML/Markdown)와 읽기 전용 HTTP JSON API(`/api/v1`) 구현·검증 완료. 2차 A2UI 선택 어댑터(M6)는 미구현. |
