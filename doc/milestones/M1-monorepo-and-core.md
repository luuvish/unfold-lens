# M1. 모노레포 전환, 코어 완성 및 플러그인 SDK

| 항목 | 내용 |
| --- | --- |
| 상태 | 미착수 |
| 선행 마일스톤 | 없음 |
| 대상 패키지 / 자산 | 루트 `npm` workspaces(`package.json`, `package-lock.json`, `tsconfig.base.json`), `@unfold-lens/core`, `@unfold-lens/plugin-sdk` |
| 포함 명세 ID | `UL-ARCH-001`, `UL-ARCH-002`, `UL-ARCH-007`, `UL-ARCH-008`, `UL-ARCH-014`, `UL-ARCH-016`, `UL-DATA-002`, `UL-DATA-006`, `UL-DATA-007`, `UL-DATA-008`, `UL-DATA-009`, `UL-DATA-012`, `UL-DATA-013`, `UL-DATA-014`, `UL-DATA-016`, `UL-DATA-018`, `UL-ACC-001` |
| 참고 문서 | [01 아키텍처](../spec/01-system-architecture.md), [03 데이터·스키마](../spec/03-data-and-schema.md), [09 결정](../decisions/09-monorepo-and-packaging.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

단일 루트 `src/` 구조를 `npm` workspaces + `tsc -b`(`dist/`) 멀티 패키지 모노레포로 전환하고, I/O가 없는 순수 도메인 코어(`@unfold-lens/core`)와 외부·내부 공용 계약 패키지(`@unfold-lens/plugin-sdk`)를 공식 명세 최신 판본에 맞춰 완성한다.

## 작업 분해

- [ ] **모노레포 골격 및 빌드 파이프라인 구축**
  - 루트 `package.json`(`"workspaces": ["packages/*"]`), `tsconfig.base.json`(`strict`, `composite`, `erasableSyntaxOnly`, `verbatimModuleSyntax`), 루트 `tsconfig.json`(Project References), `package-lock.json` 생성
  - 11개 패키지 스캐폴딩(`packages/core`, `plugin-sdk`, `store`, `toolchains`, `runners`, `adapters`, `explainer`, `incremental`, `app`, `explorer`, `cli`) 및 `exports` → `dist/` 설정
  - [01 문서](../spec/01-system-architecture.md) 2절의 정적 의존성 허용 행렬을 검사하는 스크립트(`npm run check:deps`) 추가
- [ ] **`@unfold-lens/core` 이전 및 확장**
  - 기존 `src/record.ts`·`src/review-core.ts`를 `packages/core/src/`로 이전하고 기존 `tests/`·`examples/elk-rs-layered/review.test.mjs` 경로 정합
  - `verdict.platform` → `verifications` 및 `conformance[].platform` 보존·전달 구현
  - `implementationSearches` 입력과 `implementation: 'not-found-in-scope'` 계산 구현
  - 동일 `(specificationId, condition, platform)`의 `pass`/`fail` 공존 시 `conformanceConflicts[]` 산출 구현
  - `Behavior` 슬러그·`condition`·`origin` 검증, `Link.id` 슬러그·결정적 기본 ID 생성기, `proof`의 `sorryAx` → `complete: false` 검증 구현
  - `explain-check.ts` 구현: `sentences[]` 및 `ComparisonCell`의 `evidence`/`unknown` 규칙, 6종 `basis`(`verdict` 포함)↔레코드 `kind` 일치, `commit` 일치 기계 검증
  - 5종 오류 계층(`IntegrityError`, `SchemaError`, `CorruptionError`, `ToolUnavailableError`, `EnvironmentError`) 및 스키마 검증기 구현
- [ ] **`@unfold-lens/plugin-sdk` 작성**
  - `pluginApiVersion = 1`, `Runner`, `ToolchainProvider`, `StaticAdapter`/`DynamicAdapter`/`ProofAdapter`, `PluginRegistry` 인터페이스 정의(I/O 모듈 금지, `@unfold-lens/core` 타입만 참조)

## 완료 기준 (Exit Criteria)

- `npm ci` 후 `npm run build`(`tsc -b`), `npm run typecheck`, `npm run check:deps`, `npm test`가 모두 오류 없이 통과한다.
- [examples/elk-rs-layered/review.test.mjs](../../examples/elk-rs-layered/review.test.mjs)가 `@unfold-lens/core`를 대상으로 그대로 통과한다.
- `UL-ACC-001`(판본 3)의 모든 경계 조건(`specification`/`implementation` 4상태, `parity` vs `conformance`, `platform` 보존, `conformanceConflicts`, `checks` 3상태, `proof`, 양방향 동일 연결)과 `explain-check`(문장·비교표·흐름도·`basis: 'verdict'`)에 대한 단위 테스트가 통과한다.
- `@unfold-lens/core`는 `node:crypto` 외의 Node I/O 모듈을 `import`하지 않고, `@unfold-lens/plugin-sdk`는 내부 구현 패키지에 의존하지 않는다.

## 위험 요소 및 확인 사항

- `typescript` 7.x(`tsc -b` + `composite: true`)에서 `.js` 확장자 ESM 상대 임포트와 `erasableSyntaxOnly`가 `packages/*` 간 Project References와 충돌하지 않는지 초기 스캐폴딩 시 즉시 확인한다.

## 진행 기록

- *(아직 착수하지 않음)*
