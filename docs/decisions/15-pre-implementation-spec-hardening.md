# 구현 전 명세 보강: 모노레포 빌드, 플러그인 SDK, export/import, 모순 판정과 격리 세칙

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. M1 구현 착수 전에 명세 기준선([01](../spec/01-system-architecture.md)~[06](../spec/06-incremental-and-safety.md))에 선반영했다. |

## 배경

공식 명세 1차 기준선(`01`~`06`)을 구현 관점에서 교차 점검하면서, 착수 전에 닫아두지 않으면 모노레포 빌드·플러그인 의존성·CI 번들 왕복·비결정적 테스트 처리·Python 비수정 검사에서 충돌이 생길 6가지 지점을 보강했다.

## 결정

1. **모노레포 빌드 및 배포 전략 (`tsc -b` + `dist/` 출력):**
   - Node.js 24+의 내장 TypeScript 타입 스트리핑은 `node_modules/` 아래 경로의 `.ts` 실행을 의도적으로 차단한다. `npm workspaces`(`node_modules/@unfold-lens/*`) 및 npm 패키지 배포 환경에서 정상 동작하도록 **TypeScript Project References(`composite: true`)와 `tsc -b`로 각 패키지의 `dist/*.js`·`dist/*.d.ts`를 생성**하고 `package.json#exports`가 `dist/`를 가리키게 한다.
   - `erasableSyntaxOnly: true`와 `verbatimModuleSyntax: true`는 계속 유지해 표준 ESM과 단일 파일 직접 실행 호환성을 보존한다.
2. **플러그인 공용 계약 패키지 `@unfold-lens/plugin-sdk` 신설:**
   - 외부 npm 동적 `import()` 플러그인(`unfold-lens-adapter-*`, `unfold-lens-runner-*`, `unfold-lens-toolchain-*`)이 내부 구현 패키지 5개에 동시에 의존하지 않도록 **`packages/plugin-sdk` (`@unfold-lens/plugin-sdk`)**를 분리한다.
   - `@unfold-lens/plugin-sdk`는 `@unfold-lens/core` 타입에만 의존(I/O 없음)하며 `pluginApiVersion`, `Runner`, `ToolchainProvider`, `Adapter`, `PluginRegistry` 인터페이스만 공개한다. 모노레포는 총 11개 패키지로 구성한다.
3. **`unfold-lens export` 명령 추가 및 `ImportManifest` 스키마 확정:**
   - CLI 최상위 명령을 10개에서 **11개**(`init`, `doctor`, `collect`, `export`, `import`, `annotate`, `review`, `explain`, `diff`, `report`, `serve`)로 확장한다.
   - `export`는 지정 커밋(및 선택적 플랫폼·시나리오 필터)의 `records/`와 `runs/`를 묶어 `manifest.json`(`schemaVersion: "unfold-lens/import-manifest/1"`, 파일별 SHA-256 포함)이 든 반출 번들을 생성하며, 반출 전 비밀 패턴 탐지 경고를 수행한다.
4. **`Link.id` 규칙, `annotate` 멱등성·승격·철회, 모순 판정(`conflict`) 처리:**
   - `Link.id`는 안정적 슬러그(`/^[a-z0-9](?:[a-z0-9_:/-]*[a-z0-9])?$/`)를 기본으로 하며 미지정 시 `<behaviorId>:<kind>:<targetId 접두사>`로 결정적 생성한다.
   - `annotate`는 기본 중복 거부, `--upsert`/`--replace`로 `inferred` → `confirmed` 승격·갱신 허용, `--remove <id>`로 잘못 등록한 연결 철회 허용(불변 `records/`는 수정하지 않고 `reviews/<커밋>/`만 갱신), `--from-file`은 동일 내용 재실행 시 멱등(idempotent)하게 처리한다.
   - 동일 `(commit, behaviorId, specificationId, condition, platform)`에 `pass`와 `fail` 판정이 공존하는 비결정적(flaky) 실행이 관찰되면, 코어는 두 판정을 모두 `conformance[]`에 보존하고 별도의 **`conformanceConflicts[]`**로 충돌을 명시해 집계·표시한다(최신 실행으로 이전 실행을 덮어쓰지 않는다).
5. **설명 비교표(`ComparisonCell`) `unknown` 지원 및 바이너리 파일 안전 조회:**
   - `ComparisonCell`에 선택 필드 `unknown?: string`을 추가하고 `explain --validate`에서 문장과 동일하게 **`evidence.length >= 1` 또는 비어 있지 않은 `unknown`**을 요구한다.
   - `Store.readCommitFile()`과 `GET /api/v1/commits/:commit/evidence/:recordId/slice`는 UTF-8 텍스트를 기본으로 하되 바이너리(NUL 바이트 등) 감지 시 원문을 억지로 텍스트 디코딩하지 않고 `{ encoding: 'binary', byteLength, sha256 }` 메타 요약을 반환한다.
6. **Python `__pycache__` 생성 차단 및 `container` 예외 디렉터리 보강:**
   - Python 실행(`uv`/`ambient`/DAP/coverage) 시 `PYTHONDONTWRITEBYTECODE=1`을 기본 주입하고 테스트 캐시(`pytest -o cache_dir=.unfold-lens/...` 등)를 `.unfold-lens/` 아래로 돌려 대상 소스 트리에 `__pycache__/*.pyc`·`.pytest_cache/`가 생겨 `IntegrityError`가 나는 것을 차단한다.
   - `container` Runner에서 대상 루트가 `readonly`이고 호스트에 없는 예외 디렉터리(`node_modules/`, `.lake/` 등) 쓰기가 필요한 경우 컨테이너 내부 격리 마운트/오버레이 전략을 적용하며, 실제 엔진별 동작은 M3 착수 전 소규모 PoC로 검증한다.

## 기존 문서에 반영한 정합 사항

- [09-monorepo-and-packaging.md](09-monorepo-and-packaging.md), [10-cli-and-behavior-identity.md](10-cli-and-behavior-identity.md), [11-schemas-and-review-storage.md](11-schemas-and-review-storage.md), [12-plugins-and-implementation-search.md](12-plugins-and-implementation-search.md)에 보강 참조를 연결했다.
- [01](../spec/01-system-architecture.md) ~ [06](../spec/06-incremental-and-safety.md) 공식 명세에 해당 요구사항과 개정 판본(`판본 2`/`3`)을 반영했다.
