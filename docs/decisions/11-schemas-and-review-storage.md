# 스키마 버전, 검토 입력 물리 배치와 설명 확장 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. 현재 [packages/core/src/record.ts](../../packages/core/src/record.ts)와 [packages/core/src/review-core.ts](../../packages/core/src/review-core.ts)에는 `recordId()`와 초기 `reviewBehaviors()`만 구현돼 있으며, `schemaVersion` 검증, `.unfold-lens/reviews/` 로더, `env.json`/`scenario.json` 파서, `basis: 'verdict'` 및 비교표·흐름도 검증기는 아직 구현하지 않았다. |
| 해소한 미결 결정 | `OD-04`, `OD-05`, `OD-06` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **비-레코드 영구 파일에 `schemaVersion`을 필수화하고, v1 레코드는 `schemaVersion` 생략을 허용한다(`OD-04a`).**
   - `reviews/`, `explanations/`, `config/env.json`, `scenarios/<시나리오>/scenario.json`, `import` manifest에는 최상위 `schemaVersion` 문자열을 필수로 둔다(예: `"unfold-lens/behaviors/1"`, `"unfold-lens/explanation/1"`, `"unfold-lens/env-config/1"`, `"unfold-lens/scenario/1"`, `"unfold-lens/import-manifest/1"`).
   - 개별 불변 레코드(`records/<커밋>/<id>.json`)는 `schemaVersion`이 생략되면 `v1`으로 해석한다. 기존 [packages/core/src/record.ts](../../packages/core/src/record.ts)·[tests/record.test.mjs](../../tests/record.test.mjs)·[elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/review-input.json)의 레코드 해시와 호환을 유지하면서, 필요 시 `v2`부터 명시적 버전을 붙인다.
2. **검토 입력(`behaviors`, `links`, `specificationSearches`)은 `.unfold-lens/reviews/<커밋>/` 아래 역할별 파일로 분리 저장한다(`OD-04b`).**
   - 파일 구성: `behaviors.json`, `suggested-behaviors.json`, `links.json`, `searches.json`.
   - 불변 원본 레코드(`records/<커밋>/`)와 `annotate`로 누적·편집하는 검토 입력(`reviews/<커밋>/`)의 수명을 명확히 분리하고, 하위 명령별 원자적 갱신과 깔끔한 diff를 확보한다.
3. **`at.environment`, `.unfold-lens/config/env.json`, `scenarios/<시나리오>/scenario.json`의 표준 필드 집합을 확정한다(`OD-05`).**
   - `ExecutionEnvironment`: 필수 `os`, `arch`, `runner`, `emulated`; 선택 `osVersion`, `emulator`, `containerImage`, `toolchains`, `lockfileHashes`.
   - `EnvConfigFile`: `schemaVersion`, `defaultProfile?`, `allowedEnvKeys?`, `profiles`.
   - `ScenarioFile`: `schemaVersion`, `id`, `label`, `description?`, `behaviorIds?`, `buildConfiguration?`, `command`, `inputs?`, `env?`, `expected?`, `timeoutMs?`.
   - 세부 타입 정의는 [03-data-and-schema.md](../spec/03-data-and-schema.md) 3절·6절을 따른다.
4. **설명 파일(`explanations/<커밋>/<이름>.json`)에 `basis: 'verdict'`와 선택적 구조화 블록 `comparisons`·`diagrams`를 추가한다(`OD-06`).**
   - `basis` 표에 `'verdict'`(허용 레코드 `kind`: `verdict`, 뜻: "검증 판정에서 확인")를 더해, 설명 문장이 테스트·기준 일치·명세 부합 판정을 직접 인용할 수 있게 한다.
   - 기존 `sentences[]`를 유지하면서 선택 필드 `comparisons?: ComparisonTable[]`(조건·갈린 지점·결과 비교표, 셀별 `evidence` 연결)과 `diagrams?: FlowDiagram[]`(분기·시퀀스·상태 흐름도, 노드·간선별 `evidence` 연결)을 추가해 정적 리포트와 탐색 UI가 클릭 가능한 근거 링크를 공통 데이터로 렌더링하게 한다.

## 기존 결정 문서에 반영한 정합 사항

- [03-target-constraints.md](03-target-constraints.md): `.unfold-lens/` 배치에 `reviews/<커밋>/` 디렉터리를 추가했다.
- [05-record-format.md](05-record-format.md): 설명 파일의 `basis` 표에 `verdict`를 추가하고, `schemaVersion`·`comparisons`·`diagrams`와 `at.environment` 확정을 연결했다.
- [15-pre-implementation-spec-hardening.md](15-pre-implementation-spec-hardening.md): `ImportManifest`, `Link.id`, `conformanceConflicts`, `ComparisonCell.unknown`, 바이너리 안전 조회를 추가 보강했다.
