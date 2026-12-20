# npm 플러그인 로딩, 원격 실행 전송 규약과 구현 탐색 범위 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. npm 동적 플러그인 로더, 2차 `remote`/`vm` Runner, 그리고 [packages/core/src/review-core.ts](../../packages/core/src/review-core.ts)의 `implementationSearches`·`implementation: "not-found-in-scope"` 계산은 아직 구현하지 않았다. |
| 해소한 미결 결정 | `OD-07`, `OD-08` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **1차부터 npm 동적 `import()` 기반 플러그인 로딩 체계를 구축한다(`OD-07a`).**
   - 내장 모듈(`@unfold-lens/runners`, `@unfold-lens/adapters`, `@unfold-lens/toolchains`)과 동일한 인터페이스로 외부 npm 패키지 플러그인(명명 규약 예: `unfold-lens-adapter-*`, `unfold-lens-runner-*`, `unfold-lens-toolchain-*` 또는 스코프 변형)을 동적 `import()`로 적재할 수 있게 한다. 플러그인 공용 인터페이스는 [15 문서](15-pre-implementation-spec-hardening.md)에서 분리한 `@unfold-lens/plugin-sdk`에서 제공한다.
   - 모든 플러그인은 `pluginApiVersion`을 선언하고 로드 시 호환성 검사를 거친다.
   - **보안 경계:** 대상 저장소의 신뢰할 수 없는 `node_modules/`에서 플러그인을 자동 탐색·실행하지 않는다. 플러그인은 Unfold Lens 자신의 실행 환경, 전역 플러그인 디렉터리, 또는 사용자가 `.unfold-lens/config/env.json`에 명시적으로 등록한 신뢰 목록에서만 로드한다.
2. **2차 `remote`/`vm` Runner는 `git bundle create` 전송, SSH 터널 중계, `import` 동일 검증 회수 규약을 따른다(`OD-07b`).**
   - 커밋 전송: 로컬 대상 저장소에서 `git bundle create`로 대상 커밋 단일 스냅샷을 만들어 원격으로 전송하고, 원격 임시 디렉터리에 읽기 전용 체크아웃한다(로컬 미푸시 커밋과 사내 비공개 환경 지원).
   - 대화형 채널: DAP·LSP는 SSH 로컬 포트 포워딩 또는 stdio 터널로 중계한다.
   - 결과 회수: 원격의 `runs/`·`records/`를 아카이브로 회수한 뒤 `import` Runner와 동일한 커밋 일치·`recordId()` 무결성 검증을 거쳐 로컬 `.unfold-lens/`에 등록하고, 원격 임시 디렉터리는 정리한다.
3. **구현 연결(`implementation`)에도 탐색 범위(`implementationSearches`)와 `not-found-in-scope` 상태를 도입한다(`OD-08`).**
   - 명세 탐색(`specificationSearches`)과 대칭적으로 `implementationSearches: readonly ImplementationSearch[]`를 코어 입력(`ReviewInput`)과 `.unfold-lens/reviews/<커밋>/searches.json`에 둔다.
   - 확인된 구현 연결과 후보 연결이 모두 없고, 선언한 `implementationSearches`가 모두 `state === 'complete'`이며 `planned` 전체가 `inspected`에 포함될 때 `implementation` 상태를 **`not-found-in-scope`**로 계산한다.
   - 이 상태는 "선언한 코드·색인 범위 안에서 구현을 찾지 못함"을 뜻하며, 범위 밖까지 구현이 없다고 단정하지 않는다.

## 기존 문서에 반영한 정합 사항

- [07-core-input-output-and-link-rules.md](07-core-input-output-and-link-rules.md): 구현 탐색 범위와 `implementation: "not-found-in-scope"` 도입 및 현재 `src/review-core.ts` 미구현 상태를 기록했다.
- [03-data-and-schema.md](../spec/03-data-and-schema.md): `ImplementationSearch`, `reviews/<커밋>/searches.json`, `implementation` 4상태 진리표, `UL-DATA-007`(판본 2)과 `UL-DATA-016`을 반영했다.
- [02-features-and-cli.md](../spec/02-features-and-cli.md): `annotate search`의 명세·구현 범위 지원과 시나리오 A 서술을 맞췄다.
- [04-collectors-and-runners.md](../spec/04-collectors-and-runners.md): npm 동적 `import()` 플러그인 규약과 보안 경계, `remote`/`vm` 규약, `implementationSearches` 수집을 확정했다.
