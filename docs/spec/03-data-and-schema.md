# 03. 데이터 모델, 저장소 배치와 JSON 스키마 명세 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-DATA` |
| 근거 결정 | [01](../decisions/01-rea-result-format.md), [03](../decisions/03-target-constraints.md), [05](../decisions/05-record-format.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [10](../decisions/10-cli-and-behavior-identity.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md), [15](../decisions/15-pre-implementation-spec-hardening.md) |
| 해소된 미결 결정 | `OD-04`, `OD-05`, `OD-06` → [11-schemas-and-review-storage.md](../decisions/11-schemas-and-review-storage.md); `OD-08`(`implementationSearches`) → [12-plugins-and-implementation-search.md](../decisions/12-plugins-and-implementation-search.md) |
| 현재 구현 상태 | 구현됨(macOS arm64 검증) — `@unfold-lens/core`([packages/core/src/](../../packages/core/src/index.ts))와 `@unfold-lens/store`([packages/store/src/](../../packages/store/src/index.ts))에 8종 레코드, `recordId()` 검증, 검토 규칙 판본 3(`implementationSearches`·`verdict.platform`·`conformanceConflicts`), `explain-check`, `.unfold-lens/` 배치·바이너리 안전 조회·`ImportManifest`가 모두 구현되어 테스트 통과. Linux·Windows 실호스트 검증은 미확인. |

## 1. 목적과 공통 직렬화 규약

이 문서는 `.unfold-lens/`의 물리 배치, 8종 레코드와 `recordId()` 계산 규약, 검토 코어의 입출력 모델과 계산 규칙, 설명 JSON, 설정 및 시나리오 파일의 데이터 스키마를 정의한다.

### 공통 직렬화·표현 불변 조건

1. **정규 JSON 및 `recordId()`**:
   - `id` 필드를 제외한 모든 필드를 대상으로, 객체 키를 코드 유닛 오름차순(`left < right ? -1 : 1`)으로 정렬하고 `undefined` 속성은 제거하며, 공백 없이 직렬화한다(배열 원소 순서는 유지).
   - 그 UTF-8 바이트열의 SHA-256 16진수 소문자 64자 앞에 `ev_`를 붙여 식별자로 쓴다(`ev_<64-hex>`, [packages/core/src/record.ts](../../packages/core/src/record.ts)).
   - JSON 숫자에는 `NaN`, `Infinity`를 허용하지 않는다.
2. **스키마 버전(`schemaVersion`)**:
   - 비-레코드 영구 파일(`reviews/`, `explanations/`, `config/env.json`, `scenarios/<시나리오>/scenario.json`, `import` manifest)에는 최상위 `schemaVersion` 필드를 필수로 둔다(`"unfold-lens/<파일종류>/1"`).
   - 개별 불변 레코드(`records/<커밋>/<id>.json`)는 `schemaVersion`이 생략되면 `v1`으로 해석한다(추후 구조 변경 시 `v2`부터 명시).
3. **POSIX 경로 정규화**:
   - 레코드와 검토 데이터 안의 모든 저장소 상대 경로(`at.path`, `at.file`, `at.directory`)는 OS와 무관하게 `/` 구분자를 사용한다.
   - 선행 `./`, 중복 `//`, 후행 `/`는 제거하며, `..`로 저장소 또는 `.unfold-lens/` 경계를 벗어나는 경로는 금지한다.
4. **커밋 해시**:
   - 대상 저장소의 전체 소문자 16진수 커밋 해시(SHA-1 40자, 또는 git SHA-256 저장소의 경우 64자)를 사용한다. 단축 해시는 저장 전에 전체 해시로 정규화한다.
5. **시각 표기**:
   - `runs/` 디렉터리 이름은 UTC 기본 형식 `YYYYMMDDTHHMMSSZ`(동일 초 충돌 시 `-01` 접미사 허용)를 사용한다.
   - 레코드 내부 시각(`startedAt`, `finishedAt`)은 UTC ISO 8601 문자열로 표기한다.
6. **줄 번호 기준과 바이너리 안전 조회**:
   - `lines: [start, end]`는 1-indexed 양끝 포함(`1 <= start <= end <= lineCount`)이며, 저장소 파일의 줄 수는 작업 트리가 아니라 `git show <commit>:<path>` 원문을 기준으로 검증한다.
   - UTF-8 텍스트를 기본으로 하되 NUL 바이트 등 바이너리 파일을 감지하면 억지로 텍스트 디코딩하지 않고 `{ encoding: 'binary', byteLength, sha256 }` 메타 요약을 반환한다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)).

## 2. `.unfold-lens/` 저장소 배치와 수명 분류

```text
<대상 프로젝트 루트>/
└─ .unfold-lens/
   ├─ .gitignore                                        내용은 `*` 한 줄
   ├─ config/                                           [공유 설정] 커밋 비의존
   │  ├─ env.json                                       Runner·툴체인·환경 변수 오버라이드(선택)
   │  └─ <도구>/                                         도구별 설정 파일
   ├─ scenarios/<시나리오>/                              [공유 정의] 시나리오 정의(scenario.json)와 입력 파일
   ├─ env/<커밋>/<플랫폼>/<도구>/                        [재생성 가능] 격리 런타임 환경(예: uv/venv)
   ├─ index/<커밋>/<플랫폼>/<도구>/                      [재생성 가능] 정적 색인(플랫폼 비의존은 `any`)
   ├─ build/<커밋>/<플랫폼>/<구성>/                      [재생성 가능] 빌드 산출물
   ├─ runs/<커밋>/<시나리오>/<실행>/<도구>/              [불변 원본] 실행 한 번의 원본 산출물(삭제 시 근거 소실)
   ├─ records/<커밋>/<id>.json                          [불변 레코드] 한 파일에 레코드 하나
   ├─ reviews/<커밋>/                                   [누적 검토 입력]
   │  ├─ behaviors.json                                 등록된 동작 목록 (schemaVersion: "unfold-lens/behaviors/1")
   │  ├─ suggested-behaviors.json                       도구가 추출한 동작 후보 (schemaVersion: "unfold-lens/suggested-behaviors/1")
   │  ├─ links.json                                     동작-근거 연결 목록 (schemaVersion: "unfold-lens/links/1")
   │  └─ searches.json                                  명세·구현 탐색 범위 목록 (schemaVersion: "unfold-lens/searches/1")
   └─ explanations/<커밋>/<이름>.json                   [누적 설명] 사람용 설명 파일 (schemaVersion: "unfold-lens/explanation/1")
```

| 분류 | 경로 | 수정 정책 | 삭제 시 영향 |
| --- | --- | --- | --- |
| **불변 원본** | `runs/`, `records/` | 생성 후 수정 금지(append-only) | `runs/` 삭제 시 그 실행의 관찰 근거 영구 소실 |
| **누적 검토·설명** | `reviews/`, `explanations/` | `annotate` / `explain`으로 누적·갱신 | 기존 레코드를 기반으로 재구성·재등록 필요 |
| **공유 설정·정의** | `config/`, `scenarios/` | 여러 커밋에 걸쳐 재사용 | 재실행·자동 환경 해석 조건 변경 |
| **재생성 캐시** | `env/`, `index/`, `build/` | 플랫폼·커밋별 격리 재생성 가능 | 같은 커밋에서 재빌드·재색인으로 복구 가능 |

## 3. 레코드 8종 상세 스키마

모든 레코드는 공통 필드를 가지며 `records/<커밋>/<id>.json`에 한 파일당 하나씩 저장한다.

```ts
interface RecordBase {
  readonly schemaVersion?: string; // 생략 시 v1으로 간주
  readonly id: string;             // `ev_${sha256}`
  readonly kind: 'index' | 'build' | 'run' | 'code' | 'doc' | 'observation' | 'proof' | 'verdict';
  readonly commit: string;         // 전체 커밋 해시
  readonly from?: string;          // 이 레코드를 생성한 산출 레코드의 id
  readonly limits: readonly string[];
}
```

### (1) 산출 레코드 3종 (`index`, `build`, `run`)

도구 실행 한 번의 출처와 실제 실행 환경을 기록한다.

```ts
interface ExecutionEnvironment {
  readonly os: 'darwin' | 'linux' | 'windows' | string;
  readonly arch: 'amd64' | 'arm64' | string;
  readonly osVersion?: string;
  readonly runner: 'local' | 'container' | 'remote' | 'import';
  readonly emulated: boolean;
  readonly emulator?: string;      // 예: 'qemu-x86_64', 'rosetta2'
  readonly containerImage?: string; // 예: 'docker.io/library/rust@sha256:...'
  readonly toolchains?: Readonly<Record<string, string>>;     // 예: { cargo: '1.97.1' }
  readonly lockfileHashes?: Readonly<Record<string, string>>; // 예: { 'Cargo.lock': 'sha256:...' }
}

interface ProducerAtBase {
  readonly tool: string;
  readonly version: string;
  readonly command: readonly string[];
  readonly exitCode: number | null;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly timedOut?: boolean;
  readonly directory: string;      // .unfold-lens/ 기준 POSIX 상대 경로
  readonly environment: ExecutionEnvironment;
}
```

- **`index`**: `ProducerAtBase` + `platform: string` (`<os>-<arch>` 또는 `'any'`).
- **`build`**: `ProducerAtBase` + `platform: string`, `configuration: string`(예: `'default'`, `'coverage'`).
- **`run`**: `ProducerAtBase` + `scenario: string`, `env: Readonly<Record<string, string>>`(주입·허용 목록 변수만). 빌드를 썼으면 `from`에 `build` 레코드 ID를 적는다.

### (2) 근거 레코드 3종 (`code`, `doc`, `observation`) + 증명 레코드 (`proof`)

| `kind` | `at` 구조 | 설명 및 불변 규칙 |
| --- | --- | --- |
| `code` | `{ path: string; lines?: [number, number]; symbol?: string; roles?: readonly ('definition'\|'reference'\|'read'\|'write'\|'test'\|'generated')[]; url?: string }` | `path`는 저장소 상대 POSIX 경로. SCIP 색인에서 얻었으면 `from`에 `index` ID와 `symbol`을 적고, 코드 읽기로 찾았으면 `from`을 생략한다. |
| `doc` | **저장소 내부:** `{ path: string; lines?: [number, number]; section?: string; specId?: string; specRevision?: number; url?: string }`<br>**저장소 외부:** `{ url: string; version: string; section: string; specId?: string; specRevision?: number }` | 저장소 내부 명세(`path`)가 1차 기준이다. `specId`와 `specRevision`이 있으면 변경 감지([06 문서](06-incremental-and-safety.md))에서 명세 판본 비교에 사용한다. |
| `observation` | `{ file: string; lines?: [number, number]; pointer?: string; eventId?: number; eventIds?: readonly number[]; signal?: string; timeRange?: [number, number]; timeUnit?: string; coveredPath?: string; coveredLines?: readonly number[] }` | `from`에 반드시 해당 `run` 레코드 ID를 적는다. `file`은 `run.at.directory` 기준 POSIX 상대 경로이며, `lines`·`pointer`(RFC 6901)·`eventId(s)`(AppMap)·`signal`+`timeRange`(파형)·`coveredPath`+`coveredLines`(LCOV) 중 하나 이상의 위치를 적는다. |
| `proof` | `{ theorem: string; axioms: readonly string[]; complete: boolean; path?: string; lines?: [number, number]; usesImplementedByOrExtern?: boolean }` | `axioms`에 `sorryAx`가 포함되면 `complete`는 반드시 `false`다. `usesImplementedByOrExtern: true`이면 논리 증명과 컴파일 실행의 차이를 `limits`에도 남긴다([04 문서](../decisions/04-execution-trace-tools.md) 4절). |

### (3) 검증 판정 레코드 (`verdict`)

`verdict`는 `at` 대신 비교 기준·적용 조건·근거·플랫폼·결과를 갖는다([05 문서](../decisions/05-record-format.md), [08 문서](../decisions/08-execution-environments-and-runners.md)).

```ts
interface VerificationRecord extends RecordBase {
  readonly kind: 'verdict';
  readonly criterion:
    | { readonly kind: 'test' | 'parity'; readonly label: string }
    | { readonly kind: 'specification'; readonly specificationId: string };
  readonly condition: string;                // 공백 제외 1자 이상
  readonly evidenceIds: readonly string[];   // 1개 이상, 동일 커밋 근거 레코드 ID
  readonly definitionId?: string;            // 따른 검증 정의(`code` 레코드) ID
  readonly platform?: string;                // 선택. `<os>-<arch>` (플랫폼 무관 증명은 생략 가능)
  readonly outcome: 'pass' | 'fail' | 'not-run';
}
```

## 4. 검토 코어 입출력 모델과 계산 규칙

### 입력 모델 (`ReviewInput` 및 `reviews/<커밋>/*.json`)

```ts
interface Behavior {
  readonly id: string;            // 안정적 슬러그: /^[a-z0-9](?:[a-z0-9_/-]*[a-z0-9])?$/
  readonly label: string;
  readonly condition?: string;    // 같은 기능에서 조건별 동작을 나눌 때 구분 조건
  readonly origin?: {             // 발견 출처
    readonly kind: 'doc' | 'code' | 'test' | 'manual';
    readonly recordId?: string;
    readonly note?: string;
  };
}

interface Link {
  readonly id: string;            // 고유 슬러그: /^[a-z0-9](?:[a-z0-9_:/-]*[a-z0-9])?$/ (미지정 시 `<behaviorId>:<kind>:<targetId 접두사>`로 생성)
  readonly behaviorId: string;
  readonly kind: 'specification' | 'implementation' | 'observation' | 'check' | 'verification';
  readonly targetId: string;
  readonly confidence: 'confirmed' | 'inferred';
  readonly evidenceIds: readonly string[]; // 1개 이상, 동일 커밋 근거 ID
  readonly reason: string;        // 공백 제외 1자 이상
}

interface ScopeSearch {
  readonly behaviorId: string;
  readonly planned: readonly string[];
  readonly inspected: readonly string[];
  readonly state: 'complete' | 'partial' | 'failed';
}

type SpecificationSearch = ScopeSearch;
type ImplementationSearch = ScopeSearch;
```

- `reviews/<커밋>/behaviors.json`: `{ schemaVersion: "unfold-lens/behaviors/1", commit, behaviors }`
- `reviews/<커밋>/suggested-behaviors.json`: `{ schemaVersion: "unfold-lens/suggested-behaviors/1", commit, behaviors }`
- `reviews/<커밋>/links.json`: `{ schemaVersion: "unfold-lens/links/1", commit, links }`
- `reviews/<커밋>/searches.json`: `{ schemaVersion: "unfold-lens/searches/1", commit, specificationSearches, implementationSearches }`

### 연결 대상 매칭과 유효성 검사 (`issues`)

| `Link.kind` | 유효한 `targetId` 대상 |
| --- | --- |
| `specification` | 동일 커밋 `doc` 레코드 |
| `implementation` | 동일 커밋 `code` 레코드 |
| `check` | 동일 커밋 `code` 레코드 |
| `observation` | 동일 커밋 `observation` 또는 `run` 레코드 |
| `verification` | 동일 커밋 유효 `verdict` 레코드(비어 있지 않은 `condition`, 동일 커밋 `evidenceIds` 1개 이상, `definitionId`가 있으면 동일 커밋 `code` 레코드) **또는** 동일 커밋 `proof` 레코드 |

- 검사 우선순위: `unknown-behavior` → `invalid-target` → `invalid-evidence` → `missing-reason`.
- 문제가 있는 연결은 `issues`에 기록하고 유효 `links`에서 제외한다(단, `unconfirmed` 후보 존재 판정에는 원래 입력 연결을 참고해 빈칸을 닫지 않는다).
- `evidence`, `verifications`, `behaviors`, `links`의 ID 중복은 스키마 오류(`SchemaError`)로 즉시 거부한다.

### 상태 계산 진리표 (`ReviewOutput`)

| 출력 항목 | 계산 규칙 |
| --- | --- |
| `specification` | ① 확인된(`confirmed`) 유효 `specification` 연결 ≥ 1 → **`linked`**<br>② ①이 아니고 입력에 `specification` 연결 후보 ≥ 1 → **`unconfirmed`**<br>③ ①·②가 아니고 `specificationSearches` ≥ 1이며 모든 항목이 `state === 'complete'`·`planned.length > 0`·`planned` 전체가 `inspected`에 포함 → **`not-found-in-scope`**<br>④ 그 외 → **`unknown`** |
| `implementation` | ① 확인된 유효 `implementation` 연결 ≥ 1 → **`linked`**<br>② ①이 아니고 입력에 `implementation` 연결 후보 ≥ 1 → **`unconfirmed`**<br>③ ①·②가 아니고 `implementationSearches` ≥ 1이며 모든 항목이 `state === 'complete'`·`planned.length > 0`·`planned` 전체가 `inspected`에 포함 → **`not-found-in-scope`**<br>④ 그 외 → **`unknown`** |
| `checks[]` | 확인된 `check` 연결(`definitionId`)마다, 해당 동작의 확인된 `verdict` 중 `verdict.definitionId === definitionId`인 목록(`ran`)을 모아:<br>① `ran` 중 `outcome !== 'not-run'` ≥ 1 → **`executed`**<br>② ①이 아니고 `ran.length > 0` → **`not-run`**<br>③ 그 외 → **`unknown`** |
| `conformance[]` | 확인된 `verdict` 중 ① `outcome !== 'not-run'` ② `criterion.kind === 'specification'` ③ `criterion.specificationId`가 해당 동작의 확인된 `specification` 대상 집합에 포함될 때만 생성. 출력 항목: `{ verificationId, specificationId, condition, ...(platform && { platform }), outcome }` |
| `conformanceConflicts[]` | 동일 동작 안에서 `(specificationId, condition, platform ?? '')`가 같은 `conformance` 항목들에 `pass`와 `fail`이 동시에 존재하면(비결정적 실행), 모든 개별 `conformance`를 유지한 채 `{ specificationId, condition, ...(platform && { platform }), passVerificationIds, failVerificationIds }`로 충돌을 명시한다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)). |
| `proofs[]` | 확인된 `verification` 연결이 가리키는 `proof` 레코드 목록(증명에서 `conformance`를 직접 생성하지 않고, 그 `proof`를 `evidenceIds`로 든 `specification` 판정으로 연결한다). |
| `bySpecification[]` | 유효 `specification` 연결을 `targetId`별로 묶어, 정방향 `behaviors[].links`와 **동일한 연결 객체**를 노출한다. |

## 5. 설명 파일(`explanations/<커밋>/<이름>.json`) 스키마

[05 문서](../decisions/05-record-format.md)와 [11 문서](../decisions/11-schemas-and-review-storage.md)에서 확정한 구조다.

```ts
interface ExplanationFile {
  readonly schemaVersion: 'unfold-lens/explanation/1';
  readonly title: string;
  readonly commit: string;
  readonly behaviorIds?: readonly string[];
  readonly sentences: readonly ExplanationSentence[];
  readonly comparisons?: readonly ComparisonTable[];
  readonly diagrams?: readonly FlowDiagram[];
}

interface EvidenceRef {
  readonly id: string;
  readonly basis: 'run' | 'proof' | 'code' | 'inference' | 'spec' | 'verdict';
}

interface ExplanationSentence {
  readonly text: string;
  readonly evidence: readonly EvidenceRef[];
  readonly against?: readonly EvidenceRef[];
  readonly unknown?: string;
}

interface ComparisonCell {
  readonly text: string;
  readonly evidence: readonly EvidenceRef[];
  readonly unknown?: string;           // 근거가 없을 때 관측 한계·미확인 범위 명시 ([15 문서](../decisions/15-pre-implementation-spec-hardening.md))
}

interface ComparisonTable {
  readonly id: string;
  readonly title: string;
  readonly columns: readonly { readonly id: string; readonly label: string; readonly runId?: string }[];
  readonly rows: readonly {
    readonly label: string;            // 예: '요청한 값', '결과가 갈린 지점', '최종 반환'
    readonly cells: Readonly<Record<string, ComparisonCell>>;
  }[];
}

interface FlowDiagram {
  readonly id: string;
  readonly title: string;
  readonly kind: 'branch' | 'sequence' | 'state';
  readonly nodes: readonly { readonly id: string; readonly label: string; readonly evidence?: readonly EvidenceRef[] }[];
  readonly edges: readonly { readonly from: string; readonly to: string; readonly label?: string; readonly diverged?: boolean; readonly evidence?: readonly EvidenceRef[] }[];
}
```

### `basis` ↔ 레코드 `kind` 정합성 표

| `basis` | 뜻 | 허용되는 레코드 `kind` |
| --- | --- | --- |
| `run` | 실행에서 확인 | `observation`, `run` |
| `proof` | 증명에서 확인 | `proof` |
| `code` | 구현에서 확인 | `code` |
| `inference` | 구현에서 추론 | `code` |
| `spec` | 명세에 적힘 | `doc` |
| `verdict` | 검증 판정에서 확인 | `verdict` |

- **기계 검증 규칙**: ① 모든 `sentences[]`와 `comparisons[].rows[].cells`는 `evidence.length >= 1` 또는 비어 있지 않은 `unknown`을 가져야 한다. ② `sentences`, `comparisons`, `diagrams` 안의 모든 `EvidenceRef`는 설명과 동일한 `commit`의 레코드여야 하며 위 `basis`↔`kind` 표와 일치해야 한다.

## 6. 설정(`config/env.json`)과 시나리오(`scenarios/`) 스키마

### `.unfold-lens/config/env.json`

```ts
interface EnvConfigFile {
  readonly schemaVersion: 'unfold-lens/env-config/1';
  readonly defaultProfile?: string;
  readonly allowedEnvKeys?: readonly string[]; // at.env에 기록 허용할 추가 환경 변수 이름
  readonly plugins?: readonly string[];        // 명시적으로 허용한 npm 플러그인 패키지 목록
  readonly cacheRoot?: string;                 // Windows MAX_PATH 우회용 env/·build/ 외부 작업 경로(선택)
  readonly profiles: Readonly<Record<string, EnvProfile>>;
}

interface EnvProfile {
  readonly runner: 'local' | 'container' | 'remote';
  readonly platform?: string;                  // 예: 'linux-amd64'
  readonly toolchainProvider?: 'auto' | 'ambient' | 'uv' | 'mise';
  readonly image?: string;                     // container Runner용 이미지(digest 권장)
  readonly timeoutMs?: number;
  readonly env?: Readonly<Record<string, string>>;
}
```

### `.unfold-lens/scenarios/<시나리오>/scenario.json`

```ts
interface ScenarioFile {
  readonly schemaVersion: 'unfold-lens/scenario/1';
  readonly id: string;                         // 디렉터리 이름과 동일한 소문자 하이픈 슬러그
  readonly label: string;
  readonly description?: string;
  readonly behaviorIds?: readonly string[];
  readonly buildConfiguration?: string;        // 기본 'default'
  readonly command: readonly string[];         // 인자 배열 기반 실행 명령
  readonly inputs?: readonly string[];         // 시나리오 디렉터리 기준 상대 POSIX 경로
  readonly env?: Readonly<Record<string, string>>;
  readonly expected?: readonly string[];       // 기준 출력 비교용 경로(선택)
  readonly timeoutMs?: number;
}
```

### 외부 반출·반입 번들 매니페스트 (`manifest.json`)

`unfold-lens export`가 생성하고 `unfold-lens import`가 검증하는 반입 번들의 루트 매니페스트다([15 문서](../decisions/15-pre-implementation-spec-hardening.md)).

```ts
interface ImportManifest {
  readonly schemaVersion: 'unfold-lens/import-manifest/1';
  readonly commit: string;                     // 대상 저장소 전체 커밋 해시
  readonly createdAt: string;                  // UTC ISO 8601
  readonly platforms: readonly string[];       // 포함된 실행 플랫폼 목록
  readonly records: readonly {
    readonly id: string;                       // `ev_<64-hex>`
    readonly path: string;                     // 번들 내 POSIX 상대 경로 (예: `records/<commit>/<id>.json`)
    readonly sha256: string;                   // 파일 바이트 SHA-256
  }[];
  readonly artifacts: readonly {
    readonly path: string;                     // `.unfold-lens/` 기준 POSIX 상대 경로 (`runs/<commit>/...`)
    readonly sha256: string;                   // 파일 바이트 SHA-256
    readonly byteLength: number;
  }[];
}
```

## 7. 요구사항 목록 (`UL-DATA`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-DATA-001` | 1 | `MUST` | 확정 | 모든 분석 데이터는 대상 루트의 `.unfold-lens/` 아래에 두고 `.unfold-lens/.gitignore`에 `*`를 기록하며, `env/`·`index/`·`build/`에 `<플랫폼>`(`<os>-<arch>` 또는 `any`) 계층을 두어야 한다. | [03 문서](../decisions/03-target-constraints.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-DATA-002` | 1 | `MUST` | 확정 | 레코드는 소스와 산출물의 내용을 복사하지 않는 불변 주소여야 하며, 식별자 `id`는 `id`를 제외한 필드의 키 정렬·무공백 정규 JSON에 대한 SHA-256(`ev_<64-hex>`)이어야 한다. | [05 문서](../decisions/05-record-format.md), [packages/core/src/record.ts](../../packages/core/src/record.ts) |
| `UL-DATA-003` | 1 | `MUST` | 확정 | 레코드 내 모든 저장소 상대 경로(`at.path`, `at.file`, `at.directory`)는 OS와 무관하게 POSIX(`/`) 구분자로 정규화하고 `..` 탈출을 금지하며, 저장소 파일 줄 번호 검증은 `git show <commit>:<path>` 원문을 사용해야 한다. | [05 문서](../decisions/05-record-format.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-DATA-004` | 1 | `MUST` | 확정 | 산출 레코드(`index`, `build`, `run`)는 `at.environment`에 실제 실행 환경 메타데이터를 기록해야 하며, `at.env`에는 주입·허용 목록 환경 변수만 기록해 민감 정보 유출을 막아야 한다. | [05 문서](../decisions/05-record-format.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-DATA-005` | 1 | `MUST` | 확정 | 근거 레코드(`code`, `doc`, `observation`, `proof`)는 원본 위치와 관측 한계(`limits`)를 보존하고, 도구 산출물에서 도출된 경우 `from`으로 산출 레코드를 가리켜야 한다. | [05 문서](../decisions/05-record-format.md) |
| `UL-DATA-006` | 1 | `MUST` | 확정 | 검증 판정(`verdict`)은 비교 기준(`test`\|`parity`\|`specification`), 적용 조건(`condition`), 1개 이상의 근거(`evidenceIds`), 선택적 검증 정의(`definitionId`), 선택적 대상 플랫폼(`platform`), 결과(`pass`\|`fail`\|`not-run`)를 가져야 한다. | [05 문서](../decisions/05-record-format.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-DATA-007` | 3 | `MUST` | 확정 | 검토 코어는 중복 ID를 거부하고, 대상 커밋 불일치·대상 종류 불일치·근거 누락·이유 누락 연결을 `issues`로 분리하며, 4절 진리표대로 확인된 연결(`confirmed`)만으로 빈칸을 닫고(`implementationSearches` 기반 `not-found-in-scope` 포함) 동일 조건·플랫폼의 `pass`/`fail` 공존을 `conformanceConflicts`로 명시해야 한다. | [07 문서](../decisions/07-core-input-output-and-link-rules.md), [12 문서](../decisions/12-plugins-and-implementation-search.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-DATA-008` | 1 | `MUST` | 확정 | 검토 코어는 `verdict.platform`이 존재하면 `verifications`와 `conformance` 출력에 이를 변경 없이 보존·전달해야 하며, 정방향(`behaviors[].links`)과 역방향(`bySpecification[].links`)이 동일한 연결을 참조해야 한다. | [07 문서](../decisions/07-core-input-output-and-link-rules.md), [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-DATA-009` | 2 | `MUST` | 확정 | 설명 파일(`explanations/<커밋>/<이름>.json`)의 모든 문장과 비교표 셀(`ComparisonCell`)은 1개 이상의 `evidence` 또는 `unknown`을 가져야 하며, `sentences`·`comparisons`·`diagrams`의 모든 `EvidenceRef`에 대해 `basis`↔`kind` 정합성과 `commit` 일치를 기계로 검증할 수 있어야 한다. | [05 문서](../decisions/05-record-format.md), [11 문서](../decisions/11-schemas-and-review-storage.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-DATA-010` | 1 | `MUST` | 확정 | 비-레코드 영구 JSON 파일에는 최상위 `schemaVersion`을 필수로 두고 v1 레코드는 생략 시 `v1`으로 간주하며, 검토 입력은 `.unfold-lens/reviews/<커밋>/` 아래 역할별 파일(`behaviors.json`, `suggested-behaviors.json`, `links.json`, `searches.json`)로 분리 저장해야 한다. | [11 문서](../decisions/11-schemas-and-review-storage.md) |
| `UL-DATA-011` | 1 | `MUST` | 확정 | 산출 레코드의 `at.environment`, `.unfold-lens/config/env.json`, `scenarios/<시나리오>/scenario.json`은 3절과 6절의 표준 필드 집합을 따라야 한다. | [11 문서](../decisions/11-schemas-and-review-storage.md) |
| `UL-DATA-012` | 1 | `MUST` | 확정 | 설명 파일은 `basis: 'verdict'`를 지원하고, 선택적 구조화 블록 `comparisons`(비교표)와 `diagrams`(분기·시퀀스·상태 흐름도)로 셀·노드·간선 단위 근거 링크를 표현할 수 있어야 한다. | [11 문서](../decisions/11-schemas-and-review-storage.md) |
| `UL-DATA-013` | 1 | `MUST` | 확정 | `Behavior.id`는 소문자·숫자·`-`·`_`·`/`로 된 안정적 슬러그여야 하며, 선택적 `origin` 필드로 발견 출처(`doc`\|`code`\|`test`\|`manual`)와 원본 레코드를 보존할 수 있어야 한다. | [10 문서](../decisions/10-cli-and-behavior-identity.md) |
| `UL-DATA-014` | 1 | `MUST` | 확정 | `proof` 레코드는 의존 공리 목록(`axioms`)을 보존하고 `sorryAx` 포함 시 미완료(`complete: false`)로 표시해야 하며, `implemented_by`·`extern` 사용 시 논리 증명과 실행의 차이를 명시해야 한다. | [04 문서](../decisions/04-execution-trace-tools.md) 4절 |
| `UL-DATA-015` | 1 | `MUST` | 확정 | 저장소에서 레코드를 로드하거나 외부에서 `import`할 때, 저장된 `id`가 `recordId(record)` 재계산 결과와 다르면 `CorruptionError`로 거부해야 한다. | [01 문서](01-system-architecture.md) 5절 |
| `UL-DATA-016` | 1 | `MUST` | 확정 | 검토 코어 입력과 `reviews/<커밋>/searches.json`은 `implementationSearches`를 지원하고, 확인·후보 구현 연결이 없으며 선언한 코드·색인 범위를 모두 살핀 경우 `implementation` 상태를 `not-found-in-scope`로 계산해야 한다(범위 밖 미구현을 단정하지 않음). | [12 문서](../decisions/12-plugins-and-implementation-search.md) |
| `UL-DATA-017` | 1 | `MUST` | 확정 | `export`/`import` 반출 번들은 6절의 `ImportManifest`(`schemaVersion: "unfold-lens/import-manifest/1"`)와 레코드·산출물별 SHA-256 해시 목록을 포함해야 한다. | [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-DATA-018` | 1 | `MUST` | 확정 | `Link.id`는 고유 슬러그(`/^[a-z0-9](?:[a-z0-9_:/-]*[a-z0-9])?$/`)를 따르며 미지정 시 `<behaviorId>:<kind>:<targetId 접두사>`로 결정적 생성해야 한다. | [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-DATA-019` | 1 | `MUST` | 확정 | 저장소 원본 조회와 근거 슬라이스 응답은 바이너리 파일을 감지할 때 텍스트 강제 디코딩을 하지 않고 `{ encoding: 'binary', byteLength, sha256 }` 메타 요약을 반환해야 한다. | [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |

## 8. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-DATA-002`, `006` ~ `009`, `012` ~ `014`, `016`, `018` | 구현됨 | [packages/core/src/record.ts](../../packages/core/src/record.ts), [review-core.ts](../../packages/core/src/review-core.ts), [explain-check.ts](../../packages/core/src/explain-check.ts), [schema.ts](../../packages/core/src/schema.ts) 구현 및 [tests/record.test.mjs](../../tests/record.test.mjs)·[tests/review-core.test.mjs](../../tests/review-core.test.mjs)·[tests/explain-check.test.mjs](../../tests/explain-check.test.mjs)·[tests/schema.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/schema.test.mjs) 통과. |
| `UL-DATA-001`, `003` ~ `005`, `010`, `011`, `015`, `017`, `019` | 구현됨 | [packages/store/src/paths.ts](../../packages/store/src/paths.ts), [git.ts](../../packages/store/src/git.ts), [secrets.ts](../../packages/store/src/secrets.ts), [lens-store.ts](../../packages/store/src/lens-store.ts) 구현 및 [tests/store.test.mjs](../../tests/store.test.mjs) 통과(macOS arm64; Windows 실제 호스트의 `\\?\`·CRLF 동작은 미확인). |
