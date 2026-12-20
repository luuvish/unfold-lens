# 06. 변경 감지, 증분 분석, 안전성과 수용 검증 기준 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정 (2026-12-20) |
| 식별자 접두사 | `UL-INC`, `UL-SAFE`, `UL-ACC` |
| 근거 결정 | [02](../decisions/02-evidence-source-formats.md), [03](../decisions/03-target-constraints.md), [07](../decisions/07-core-input-output-and-link-rules.md), [08](../decisions/08-execution-environments-and-runners.md), [10](../decisions/10-cli-and-behavior-identity.md), [11](../decisions/11-schemas-and-review-storage.md), [12](../decisions/12-plugins-and-implementation-search.md), [13](../decisions/13-explanation-skills-and-explorer-api.md), [14](../decisions/14-incremental-diff-and-windows-paths.md), [15](../decisions/15-pre-implementation-spec-hardening.md) |
| 해소된 미결 결정 | `OD-11`, `OD-12` → [14-incremental-diff-and-windows-paths.md](../decisions/14-incremental-diff-and-windows-paths.md) |
| 현재 구현 상태 | 1차 구현 완료(macOS arm64 검증, 크로스 OS CI 대기) — `@unfold-lens/incremental`, `@unfold-lens/store`·`runners` 안전성 계층, `unfold-lens diff`, `/api/v1/diff`, 수용 테스트(`UL-ACC-001`, `004`, `005` 및 `003` 스모크)가 macOS arm64에서 통과. Linux·Windows CI(`UL-ACC-002`)와 `UL-*` 102개 전체 수동 교차 연결 기준 리포트는 미완료. |

## 1. 목적과 범위

이 문서는 커밋이 바뀔 때 변경을 감지하고 분석을 증분 갱신하는 규칙(`@unfold-lens/incremental`), 대상 저장소와 사용자 환경을 보호하는 안전성·보안·리소스 규약, 그리고 Unfold Lens 전체 구현의 완료를 판정하는 수용 검증 기준을 정의한다.

## 2. 변경 감지, 연결 노후화와 증분 승계

### (1) 변경 감지 절차 (`@unfold-lens/incremental`)

단일 커밋 순수 코어(`@unfold-lens/core`)는 동일 커밋 정합성만 계산하고, 기준 커밋 `base`에서 새 커밋 `head`로의 영향 분석과 노후화 판별은 `@unfold-lens/incremental`이 전담한다([14 문서](../decisions/14-incremental-diff-and-windows-paths.md)).

1. **파일 변경 목록 계산**: `git diff --name-status <base> <head>`와 대상 파일의 git blob 해시를 비교해 추가(`A`), 수정(`M`), 삭제(`D`), 이름 변경(`R`) 파일을 분류한다.
2. **명세 조항 판본 대조**: `doc` 레코드에 `specId`와 `specRevision`이 있으면 두 커밋 간 동일 `specId`의 `specRevision`과 원문 범위를 대조한다([02 문서](../decisions/02-evidence-source-formats.md) 1절 OpenFastTrace 판본 원칙).
3. **코드 심볼·줄 범위 대조**: 미변경 파일은 그대로 일치로 보고, 수정된 파일은 SCIP `symbol` 또는 줄 범위 diff 겹침으로 영향을 판별한다.
4. **연결 노후화 상태 분류**:

| 상태 | 뜻 | 승계·처리 규칙 |
| --- | --- | --- |
| **`current`** | `head` 커밋에서 직접 수집·검증된 레코드와 연결 | 그대로 사용 |
| **`reusable`** | 가리키는 `code`·`doc` 원본 파일의 git blob 해시가 `base`와 `head`에서 동일함 | 이전 커밋 디렉터리를 직접 참조하지 않고 `commit: head` 레코드로 재발행·승계 후보 제시(copy-on-verify) |
| **`outdated`** | 가리키던 파일의 줄 범위·심볼·`specRevision`이 `head`에서 변경됨 | 자동 승계 금지, 재검토 대상으로 보고 |
| **`orphaned`** | 가리키던 파일·심볼·`specId`가 `head`에서 삭제됨 | 자동 승계 금지, 고아 연결로 보고 |

### (2) 실행 관찰·검증 판정의 비승계 안전선

- **미변경 파일이라도 `observation`과 `verdict`는 새 커밋으로 자동 `confirmed` 승계하지 않는다.**
  - 테스트 대상 파일 자체는 바뀌지 않았더라도 의존 라이브러리, 공용 유틸리티, 빌드 설정, lockfile이 바뀌면 실행 결과가 달라질 수 있기 때문이다.
  - 이전 커밋의 실행·판정은 `diff`에서 참고 기준(`base`)으로만 비교하고, `head` 커밋의 `conformance`는 `head` 커밋에서 실제로 실행(또는 `import`)된 검증 판정과 증명만으로 계산한다.
- **불변 누적 원칙**: 새 커밋을 분석해도 이전 커밋의 `runs/<base>/`, `records/<base>/`, `reviews/<base>/`, `explanations/<base>/`는 수정하거나 삭제하지 않는다.

## 3. 커밋 간·플랫폼 간 통합 `DiffResult` 스키마

`unfold-lens diff` CLI와 `GET /api/v1/diff` 탐색 API는 `schemaVersion: 'unfold-lens/diff/1'`의 통합 결과를 반환한다([14 문서](../decisions/14-incremental-diff-and-windows-paths.md)).

```ts
type DiffResult = CommitDiffResult | PlatformDiffResult;

interface CommitDiffResult {
  readonly schemaVersion: 'unfold-lens/diff/1';
  readonly mode: 'commit';
  readonly baseCommit: string;
  readonly headCommit: string;
  readonly addedBehaviors: readonly string[];
  readonly removedBehaviors: readonly string[];
  readonly statusTransitions: readonly {
    readonly behaviorId: string;
    readonly axis: 'specification' | 'implementation' | 'check' | 'conformance';
    readonly before: string;
    readonly after: string;
  }[];
  readonly conformanceRegressions: readonly {
    readonly behaviorId: string;
    readonly specificationId: string;
    readonly condition: string;
    readonly platform?: string;
    readonly before: 'pass' | 'fail' | 'none';
    readonly after: 'pass' | 'fail' | 'none';
  }[];
  readonly linkStaleness: readonly {
    readonly linkId: string;
    readonly behaviorId: string;
    readonly state: 'reusable' | 'outdated' | 'orphaned';
    readonly reason: string;
  }[];
}

interface PlatformDiffResult {
  readonly schemaVersion: 'unfold-lens/diff/1';
  readonly mode: 'platform';
  readonly commit: string;
  readonly platforms: readonly string[];
  readonly behaviors: readonly {
    readonly behaviorId: string;
    readonly byPlatform: Readonly<Record<string, {
      readonly verdicts: readonly { readonly id: string; readonly criterionKind: string; readonly condition: string; readonly outcome: string }[];
      readonly conformance: readonly { readonly specificationId: string; readonly condition: string; readonly outcome: 'pass' | 'fail' }[];
    }>>;
    readonly divergent: boolean; // 동일 조건에서 플랫폼 간 outcome이 갈리면 true
  }[];
  readonly divergentBehaviorIds: readonly string[];
}
```

## 4. 안전성·무결성·보안·리소스 규약

### (1) 대상 비수정 및 예외 목록 뒤처리 3원칙
1. 실행 전에 없던 파일 중 [03 문서](../decisions/03-target-constraints.md) 예외 목록에 명시된 경로만 실행 뒤 삭제한다.
2. 실행 전부터 존재하던 추적 파일·미추적 파일·기존 빌드/의존성 디렉터리(`.venv`, `node_modules`, `.lake` 등)는 절대 삭제하거나 되돌리지 않는다.
3. `.unfold-lens/`와 예외 목록 밖에서 변경이 하나라도 감지되면 실행을 무효화하고 파일을 되돌리지 않은 채 `IntegrityError`(종료 코드 `2`)로 즉시 중단한다.

### (2) 환경 변수 허용 목록과 시크릿 보호 규칙
- `run` 레코드의 `at.env`에는 **Unfold Lens가 명시적으로 주입한 변수**와 **허용 목록 변수**만 기록한다.
  - 기본 허용 목록 예: `LANG`, `LC_ALL`, `TZ`, `CI`, `NO_COLOR`, `NODE_ENV`, `CARGO_TARGET_DIR`, `RUSTUP_TOOLCHAIN`, `UV_PROJECT_ENVIRONMENT`, `UV_FROZEN` + `.unfold-lens/config/env.json#allowedEnvKeys`.
- **민감 키 강제 차단**: 변수 이름이 `*TOKEN*`, `*SECRET*`, `*PASSWORD*`, `*PASSWD*`, `*PRIVATE_KEY*`, `*API_KEY*`, `*CREDENTIAL*`, `*AUTH*`, `AWS_SECRET_*`, `GITHUB_TOKEN`, `NPM_TOKEN` 패턴에 해당하면 `allowedEnvKeys`에 포함됐더라도 `at.env` 기록을 차단하고 값을 `[REDACTED]` 처리하거나 경고를 남긴다.
- **원본 `runs/` 보존과 외부 반출 경고**: 실행 산출물(`runs/.../process/{stdout,stderr}`) 자체는 증거 변조를 막기 위해 원본을 유지하되, 정적 리포트(`report`)나 외부 반출(`export`) 시 흔한 비밀 토큰 패턴(JWT, AWS Access Key, GitHub PAT, PEM 개인키 헤더 등)이 탐지되면 `stderr`에 경고를 출력한다.

### (3) lockfile 보호, 플러그인 신뢰, 서버 격리
- 모든 빌드·의존성 도구 호출은 lockfile 변경 차단 옵션(`--locked`, `--frozen`, `--frozen-lockfile`, `npm ci`)을 우선 사용한다.
- npm 동적 `import()` 플러그인은 대상 저장소의 `node_modules/`에서 자동 탐색·로드하지 않는다([12 문서](../decisions/12-plugins-and-implementation-search.md)).
- `unfold-lens serve`는 기본 `127.0.0.1` 루프백 바인딩과 읽기 전용 `GET` API만 제공한다([13 문서](../decisions/13-explanation-skills-and-explorer-api.md)).

### (4) Windows 경로 길이(`MAX_PATH`)·컨테이너 권한·실행 상한
- **Windows 260자 경로 제한 3단계 대응**([14 문서](../decisions/14-incremental-diff-and-windows-paths.md)):
  1. `.unfold-lens/`의 전체 커밋 해시 규칙과 POSIX 경로 결정성을 유지한다.
  2. `doctor`가 Windows 레지스트리 `LongPathsEnabled` 상태를 사전 진단하고, `@unfold-lens/store`가 긴 경로 API(`\\?\`)를 지원한다.
  3. 경로가 가장 깊어지는 재생성 캐시(`env/`, `build/`)는 `.unfold-lens/config/env.json`의 `cacheRoot`로 짧은 외부 작업 경로(예: `%LOCALAPPDATA%\unfold-lens\work\<repoHash>`)에 우회할 수 있다.
- **실행 상한**: 모든 외부 도구 실행에 기본 타임아웃과 파일 스트리밍 크기 상한 경고를 적용한다.
- **컨테이너 소유권**: `container` Runner는 `.unfold-lens/` 아래 생성 파일이 호스트 사용자로 읽고 정리될 수 있도록 Linux 호스트에서 `--user <uid>:<gid>` 매핑을 기본 고려하며(Docker Desktop/Podman/WSL2 동작은 구현 시 CI로 실검증), 호스트 파일시스템 권한 손상을 막는다.

## 5. 요구사항 목록 (`UL-INC`, `UL-SAFE`, `UL-ACC`)

### 변경 감지 및 증분 분석 (`UL-INC`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-INC-001` | 1 | `SHOULD` | 확정 | 명세 조항(또는 그 `specRevision`), 구현 코드, 테스트 정의가 다음 커밋에서 변경됐을 때, 기존 연결과 설명이 낡았음(`outdated`/`orphaned`)을 기계적으로 감지할 수 있어야 한다. | [02 문서](../decisions/02-evidence-source-formats.md) 1절, [01 원문](../origins/01-project-motivation.md) 5단계 |
| `UL-INC-002` | 1 | `MUST` | 확정 | 새 커밋을 분석하거나 동일 커밋에 추가 실행·판정·탐색 범위를 더할 때, 기존 커밋의 실행 산출물(`runs/`)과 불변 레코드(`records/`)를 덮어쓰거나 삭제하지 않고 누적 보존해야 한다. | [00 문서](../decisions/00-analysis-evidence-and-verification.md), [05 문서](../decisions/05-record-format.md), [07 문서](../decisions/07-core-input-output-and-link-rules.md) |
| `UL-INC-003` | 1 | `MUST` | 확정 | 커밋 간 미변경 `code`·`doc` 레코드와 정적 연결은 이전 커밋 디렉터리를 직접 참조하지 않고 새 커밋 해시로 재발행·승계 후보(`reusable`, copy-on-verify)로 제시하며, 두 커밋 비교 노후화 판별(`reusable`/`outdated`/`orphaned`)은 `@unfold-lens/incremental`이 전담해야 한다. | [14 문서](../decisions/14-incremental-diff-and-windows-paths.md), 2절 |
| `UL-INC-004` | 1 | `SHOULD` | 확정 | 두 커밋 또는 두 플랫폼 간 동작·판정·실행 관찰의 차이는 단일 `unfold-lens diff` 명령과 통합 `DiffResult`(`schemaVersion: "unfold-lens/diff/1"`, `mode: 'commit' \| 'platform'`)로 보고해야 한다. | [14 문서](../decisions/14-incremental-diff-and-windows-paths.md), 3절 |
| `UL-INC-005` | 1 | `MUST` | 확정 | 이전 커밋의 실행 관찰(`observation`)과 검증 판정(`verdict`)은 파일이 바뀌지 않았더라도 새 커밋의 확인 판정(`confirmed`)으로 자동 승계하지 않아야 한다. | [14 문서](../decisions/14-incremental-diff-and-windows-paths.md), 2절 |

### 안전성·무결성·보안 (`UL-SAFE`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-SAFE-001` | 1 | `MUST` | 확정 | Unfold Lens는 대상 저장소의 추적 파일과 실행 전부터 존재하던 미추적 파일을 수정하거나 삭제하지 않아야 하며, `.unfold-lens/` 밖의 뒤처리는 [03 문서](../decisions/03-target-constraints.md) 예외 목록에 명시된 경로에서 실행 전에 없던 항목으로 한정해야 한다. | [03 문서](../decisions/03-target-constraints.md) 결정 1·10·11 |
| `UL-SAFE-002` | 1 | `MUST` | 확정 | 레코드와 실행 메타데이터에는 주입 환경 변수와 허용 목록 변수만 기록하며, 민감 키 패턴(`*TOKEN*`, `*SECRET*`, `*PASSWORD*` 등)은 `at.env` 기록을 차단하고 리포트·외부 반출 시 비밀 패턴 탐지 경고를 제공해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) 4절, 4절 |
| `UL-SAFE-003` | 1 | `MUST` | 확정 | 빌드·의존성 설치·테스트 실행 시 lockfile 변경을 막는 도구 옵션(`--locked`, `--frozen`, `--frozen-lockfile`, `npm ci`)을 우선 사용해야 한다. | [03 문서](../decisions/03-target-constraints.md), [08 문서](../decisions/08-execution-environments-and-runners.md) 5절 |
| `UL-SAFE-004` | 1 | `MUST` | 확정 | Windows에서는 전체 커밋 해시 규칙을 유지하되 `doctor`의 `LongPathsEnabled` 진단, `@unfold-lens/store`의 `\\?\` 긴 경로 API, 재생성 캐시(`env/`, `build/`)용 `config/env.json#cacheRoot` 외부 경로 우회를 지원하고, 컨테이너 파일 소유권(UID/GID)과 실행 타임아웃 상한을 안전하게 관리해야 한다. | [14 문서](../decisions/14-incremental-diff-and-windows-paths.md), 4절 |
| `UL-SAFE-005` | 1 | `MUST` | 확정 | 플러그인 로더는 대상 저장소 `node_modules/`의 패키지를 자동 탐색·실행하지 않고 신뢰된 설치 환경 또는 명시 허용 목록(`config/env.json#plugins`)만 로드해야 한다. | [12 문서](../decisions/12-plugins-and-implementation-search.md) |

### 수용 검증 기준 (`UL-ACC`)

| ID | 판본 | 수준 | 상태 | 요구사항 | 근거 |
| --- | --- | --- | --- | --- | --- |
| `UL-ACC-001` | 3 | `MUST` | 확정 | 검토 코어는 ① 탐색 미완료(`unknown`) vs 범위 내 미발견(`not-found-in-scope`, 명세·구현 양쪽) ② 테스트 통과/기준값 일치(`test`/`parity`) vs 명세 부합(`specification`, `platform` 보존 및 모순 판정 `conformanceConflicts` 명시) ③ 추론 연결(`inferred`) vs 확인 연결(`confirmed`) ④ 검증 정의의 실행(`executed`) vs 미실행(`not-run`) vs 미확인(`unknown`)을 구분하고, 정방향·역방향 탐색이 동일 연결·동일 커밋 원본을 참조해야 한다. | [07 문서](../decisions/07-core-input-output-and-link-rules.md), [08 문서](../decisions/08-execution-environments-and-runners.md), [12 문서](../decisions/12-plugins-and-implementation-search.md), [15 문서](../decisions/15-pre-implementation-spec-hardening.md) |
| `UL-ACC-002` | 1 | `MUST` | 확정 | macOS, Linux, Windows의 `amd64`/`arm64` 호스트에서 동일한 대상 커밋·동일 입력에 대해 `recordId()`와 `reviewBehaviors()` 결과가 바이트 수준으로 일치해야 하며, 전체 자동 테스트와 TypeScript 타입 검사가 통과해야 한다. | [08 문서](../decisions/08-execution-environments-and-runners.md) |
| `UL-ACC-003` | 1 | `SHOULD` | 확정 | **자기 적용(Dogfooding):** Unfold Lens 자체 저장소를 대상으로 `docs/spec/`의 `UL-*` 명세 조항, `packages/` 구현, 테스트 검증을 연결해 완결성 검토를 수행하고 누락·미확인을 드러낼 수 있어야 한다. | [06 문서](../decisions/06-behavior-review-core.md) |
| `UL-ACC-004` | 1 | `MUST` | 확정 | 대상 무결성·안전성 자동 회귀 테스트에서 ① 대상 추적 파일을 수정하는 테스트 실행 시 `IntegrityError`(종료 코드 `2`)·무효화·미복원 ② 예외 목록의 기존 파일 비삭제 ③ 시크릿 환경 변수 미기록 ④ 대상 `node_modules` 플러그인 로드 차단이 모두 통과해야 한다. | 4절 |
| `UL-ACC-005` | 1 | `MUST` | 확정 | 설명·API 자동 테스트에서 ① 근거 없는 문장·`basis` 불일치 설명에 대한 `explain --validate` 종료 코드 `4` ② `serve`의 `GET` 읽기 전용 계약 및 구간 지연 로딩(`/evidence/:id/slice`) ③ `report` 정적 HTML/Markdown의 `ExplorerViewModel` 정합성이 모두 통과해야 한다. | [05 문서](05-explanation-and-explorer.md) |

## 6. 전체 명세 영역별 검증 방법 매핑

| 명세 영역 | 단위 테스트 | 통합 테스트 | 크로스 OS CI (macOS/Linux/Win) | 실대상 회귀·자기 적용 |
| --- | --- | --- | --- | --- |
| `UL-ARCH` ([01](01-system-architecture.md)) | 패키지 의존성 행렬 정적 검사 | 락 직렬화·스트리밍·오류 계층 전파 | 6개 호스트 중 가용 매트릭스 빌드·타입·테스트 | 모노레포 자체 구조 검증 |
| `UL-FEAT`, `UL-CLI` ([02](02-features-and-cli.md)) | 플래그 파싱·`behaviorId`/`Link.id` 슬러그·종료 코드 매핑 | 11개 CLI 명령(`export`↔`import` 왕복, `annotate` 멱등성/승격/철회)·`--json` 스트림 분리 | POSIX/Windows 경로·종료 코드 일치 | `elk-rs` 및 Unfold Lens 자체 워크플로 |
| `UL-DATA` ([03](03-data-and-schema.md)) | `recordId`, `reviewBehaviors`(`conformanceConflicts`), `explain-check`(`ComparisonCell.unknown`), `ImportManifest` | `.unfold-lens/` 저장·로드·`CorruptionError`·바이너리 안전 조회 | POSIX 정규화·`recordId` 바이트 일치 | 저장된 `elk-rs` 재생 테스트 |
| `UL-RUN`, `UL-TOOL`, `UL-COL` ([04](04-collectors-and-runners.md)) | 어댑터 파서(SCIP/LCOV/JUnit/AppMap/DAP), `@unfold-lens/plugin-sdk` 버전 검사 | `local`/`import`/`container` 실행·`uv`(`PYTHONDONTWRITEBYTECODE=1`)/`mise` 격리·실제 마운트 PoC | 컨테이너 `:ro`+`:rw`, Windows `mise`/`uv` 실검증 | Rust(`elk-rs`), Lean, TS, Python 소규모 표본 저장소 |
| `UL-EXP`, `UL-UI` ([05](05-explanation-and-explorer.md)) | `buildViewModel`, HTML/MD 스냅샷 | `serve` `/api/v1` 읽기 전용 계약·지연 슬라이스 | 정적 HTML 오프라인 열기 | [02 원문](../origins/02-prior-art-review.md) 3대 품질 지표 실험 |
| `UL-INC`, `UL-SAFE`, `UL-ACC` ([06](06-incremental-and-safety.md)) | 노후화 상태 분류, 시크릿 키 필터, `DiffResult` | 고의 파일 변조 `IntegrityError`, 미변경 승계·비승계 테스트 | Windows 긴 경로(`MAX_PATH`)·컨테이너 UID/GID 검증 | Unfold Lens 자체 `UL-*` 자기 적용(Dogfooding) |

## 7. 현재 구현 상태 추적

| ID | 구현 상태 | 현재 코드 및 근거 |
| --- | --- | --- |
| `UL-INC-001` ~ `005` | 구현됨 | `@unfold-lens/incremental`([packages/incremental/src/staleness.ts](../../packages/incremental/src/staleness.ts), [diff.ts](../../packages/incremental/src/diff.ts)), `unfold-lens diff`, `/api/v1/diff` 구현 및 [tests/incremental.test.mjs](../../tests/incremental.test.mjs)·[tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs) 통과(미변경 승계 후보·실행 판정 비승계 안전선·기준 커밋 불변성 검증). |
| `UL-SAFE-001` ~ `005` | 구현됨 | `@unfold-lens/store`([integrity.ts](../../packages/store/src/integrity.ts), [secrets.ts](../../packages/store/src/secrets.ts), [paths.ts](../../packages/store/src/paths.ts)), `@unfold-lens/runners`([lifecycle.ts](../../packages/runners/src/lifecycle.ts), [plugins.ts](../../packages/runners/src/plugins.ts)), `@unfold-lens/toolchains`([mise.ts](../../packages/toolchains/src/mise.ts)) 구현 및 회귀 테스트 통과(Windows 실제 호스트 `LongPathsEnabled`·`\\?\`는 미확인). |
| `UL-ACC-001`, `004`, `005` | 구현됨 | 판본 3 코어 규칙·무결성/시크릿/플러그인 차단·설명 검증/`serve`/`report` 수용 테스트가 macOS arm64에서 109/109 통과([tests/](../../tests/), [examples/elk-rs-layered/review.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/review.test.mjs)). |
| `UL-ACC-002` | 부분 구현 | macOS arm64에서 `npm run build`·`typecheck`·`check:deps`·`npm test` 109/109 통과. Linux·Windows `amd64`/`arm64` CI 매트릭스 바이트 일치 실증은 미실행. |
| `UL-ACC-003` | 부분 구현 | 자체 저장소 클론에서 `runDogfoodCheck`([tests/app.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/app.test.mjs)) 및 실 CLI 스모크(`init → doctor → collect L1 → review → report html/md`, 레코드 220건·후보 114건·대상 무오염) 통과. `UL-*` 102개 전체의 수동 `annotate`·`explain --validate` 완전 연결 리포트는 후속 작업으로 남음. |
