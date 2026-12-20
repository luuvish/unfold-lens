# M4. 설명 생성기, 탐색 HTTP API, 정적 리포트와 스킬 (1차 기록) · [현재 명령](../spec/analysis-cli.md) · [전환 내역](../milestones/language-transition.md)

| 항목 | 내용 |
| --- | --- |
| 상태 | 완료 |
| 선행 마일스톤 | [M2](M2-store-and-cli.md) *(M3와 병렬 진행 가능)* |
| 대상 패키지 / 자산 | `@unfold-lens/explainer`, `@unfold-lens/explorer`, `skills/` 4종, `unfold-lens explain` / `report` / `serve` |
| 포함 명세 ID | `UL-ARCH-006`, `UL-ARCH-009`, `UL-FEAT-003`, `UL-FEAT-004`, `UL-EXP-001`, `UL-EXP-002`, `UL-EXP-003`, `UL-EXP-004`, `UL-EXP-005`, `UL-EXP-006`, `UL-EXP-007`, `UL-UI-001`, `UL-UI-002`, `UL-UI-003`, `UL-UI-004`, `UL-UI-005`, `UL-UI-006`, `UL-UI-007`, `UL-ACC-005` |
| 참고 문서 | [05 설명·스킬·탐색기](../spec/05-explanation-and-explorer.md), [11 결정](../decisions/11-schemas-and-review-storage.md), [13 결정](../decisions/13-explanation-skills-and-explorer-api.md), [15 결정](../decisions/15-pre-implementation-spec-hardening.md) |

## 목표

설명 JSON 스캐폴딩·검증기(`@unfold-lens/explainer`), 공유 `ExplorerViewModel`과 프레임워크 비의존 정적 리포트(`report`), UI 클라이언트용 읽기 전용 HTTP JSON API(`serve`, `/api/v1`), 그리고 `skills/` 에이전트 스킬 4종을 완성한다.

## 작업 분해

- [x] **`@unfold-lens/explainer` 구현**
  - 하이브리드 설명 JSON 스캐폴더(`explain --scaffold`): 검토 결과(`ReviewOutput`)에서 동작·비교표·흐름도·미확인 범위(`SpecificationSearch`/`ImplementationSearch` 및 `limits`) 초안을 생성
  - 기계 검증기(`explain --validate`): `sentences[]`·`ComparisonCell`의 `evidence`/`unknown`, 6종 `basis`↔`kind`, `commit` 일치, 검색 범위·`limits` 모순 보조 검사
- [x] **`@unfold-lens/explorer` 구현 (읽기 전용 계층)**
  - `buildViewModel()`: `ExplorerViewModel` 생성(`statusCounts` 4축 비병합 + `conformance.conflict`, 4대 진입점 `byFeature`/`byScenario`/`bySpecification`/`byQuestionOrOutcome`, `sharedCodeIds` 공통 구현 접힘 계산)
  - `report-html.ts` / `report-md.ts`: 외부 UI 프레임워크 없이 순수 TypeScript로 오프라인 자체 완결 HTML 및 Markdown 정적 리포트 생성(인용된 구간 스니펫만 내장, 대용량 원본 비인라인)
  - `server.ts` (`unfold-lens serve`): 기본 `127.0.0.1` 루프백 바인딩, 읽기 전용 `GET /api/v1/...` 6개 엔드포인트(`/commits`, `/view-model`, `/behaviors/:behaviorId`, `/specifications/:docId`, `/evidence/:recordId/slice` 바이너리 안전 응답 포함, `/diff`) 구현
- [x] **`skills/` 에이전트 스킬 4종 작성**
  - `skills/unfold-lens/SKILL.md` (통합 진입 스킬)
  - `skills/unfold-lens-review/SKILL.md` (완결성 검토·탐색 범위·`annotate` 전문)
  - `skills/unfold-lens-explain/SKILL.md` (하이브리드 설명·비교표·흐름도 작성 및 `explain --validate` 전문)
  - `skills/unfold-lens-compare/SKILL.md` (시나리오·플랫폼·커밋 차이 분석 전문)
  - 모든 스킬은 `unfold-lens ... --json` CLI만 경유하고 저장소 내부 파일을 직접 우회 수정하지 않도록 지침 고정

## 완료 기준 (Exit Criteria)

- **`UL-ACC-005` 수용 테스트 통과:**
  - 근거와 `unknown`이 모두 없는 문장 또는 비교표 셀, `basis` 불일치, 커밋 불일치 설명에 대해 `explain --validate`가 종료 코드 `4`와 정확한 위반 위치를 반환한다.
  - `unfold-lens serve`는 `GET` 외 메서드(`POST`/`PUT`/`DELETE`)를 거부하고, `/api/v1/commits/:commit/evidence/:recordId/slice`가 대용량 파일 전체 대신 요청 구간(또는 바이너리 메타 요약)만 반환한다.
  - `unfold-lens report --format html` 및 `--format md`가 [elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/README.md) 데이터로 오프라인 자체 완결 리포트를 생성하고, 4축 상태(`linked`/`unconfirmed`/`not-found-in-scope`/`unknown`, `parity` vs `conformance`, `conflict`)를 합치지 않고 표시한다.
- `@unfold-lens/explorer`의 `package.json`에 `runners`·`adapters`·`toolchains` 의존성이 없음을 `npm run check:deps`로 검증한다.

## 위험 요소 및 확인 사항

- 정적 HTML 리포트 생성 시 대상 코드·로그·문서 스니펫에 포함된 HTML 특수 문자와 스크립트가 안전하게 이스케이프되어 XSS가 발생하지 않도록 단위 테스트로 검증한다.

## 진행 기록

- **2026-12-20 — `skills/` 에이전트 스킬 4종 작성 완료 (`main` 반영)**
  - **반영 커밋:** `6fc7ec97dfece93d11469e05712a7ca6b62c83eb` — `feat(skills): Unfold Lens 통합 및 역할별 에이전트 스킬 4종 작성`
  - **작성 자산:**
    - [skills/unfold-lens/SKILL.md](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens/SKILL.md) (통합 진입 스킬)
    - [skills/unfold-lens-review/SKILL.md](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-review/SKILL.md) (완결성 검토·탐색 범위·`annotate` 전문)
    - [skills/unfold-lens-explain/SKILL.md](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-explain/SKILL.md) (하이브리드 설명·비교표·흐름도 작성 및 `explain --validate` 전문)
    - [skills/unfold-lens-compare/SKILL.md](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/skills/unfold-lens-compare/SKILL.md) (시나리오·플랫폼·커밋 차이 분석 전문)
  - **검증 확인 사실:** 4종 `SKILL.md`의 YAML frontmatter(`name`, `description`) 및 내장 JSON 구문 유효성, `unfold-lens ... --json --non-interactive` CLI 전용 경계(`stdout`/`stderr` 분리, 저장소 내부 직접 우회 수정 금지), 11개 CLI 명령(`export` 포함), 6단계 종료 코드(`0`~`5`), 6종 `basis`↔레코드 `kind` 매핑, `ComparisonCell.unknown`, `specificationSearches`·`implementationSearches` 4상태, `conformanceConflicts`, `annotate`/`diff` 규칙의 명세 정합성을 검토 완료했다.
  - **남은 작업 및 미확인 범위:** `@unfold-lens/explainer`, `@unfold-lens/explorer` 및 `unfold-lens` CLI(`explain`/`report`/`serve`)가 아직 미구현이므로, 실제 CLI 실행을 포함한 종단 간 스킬 동작 검증 및 `UL-ACC-005` 수용 테스트는 M2와 M4 나머지 패키지 구현 후 수행한다.
- **2026-12-20 — `@unfold-lens/explainer`, `@unfold-lens/explorer` 및 CLI 연결 완료 (M4 완료, `main` 반영)**
  - **반영 커밋:**
    - `224c5f80144309dc2154b54921f2c50bdd60c017` — `feat(explorer): @unfold-lens/explainer 및 @unfold-lens/explorer 뷰모델·정적 리포트·읽기 전용 API 구현`
    - `89d1957e1f8c7a406b50628be1a09a152418e11d` + `3271deaf64752c4a7e1cea06d8226ad958ab30d4` — [packages/explorer/src/report-io.ts](../../packages/explorer/src/report-io.ts) 및 `unfold-lens explain`/`report`/`serve` CLI 종단 간 연결
  - **구현 요약:**
    - [packages/explainer/src/](../../packages/explainer/src/index.ts)(`scaffold.ts`, `validator.ts`): 하이브리드 설명 스캐폴딩, `UL-DATA-009`/`012` 기계 검증, `UL-EXP-007` 모순 보조 검사 구현.
    - [packages/explorer/src/](../../packages/explorer/src/index.ts)(`view-model.ts`, `report-html.ts`, `report-md.ts`, `report-io.ts`, `server.ts`): 4축 비병합 `ExplorerViewModel`, 4대 진입점, `sharedCodeIds` 기본 접힘, XSS 이스케이프가 적용된 프레임워크 비의존 오프라인 HTML/Markdown 리포트, `127.0.0.1` GET 전용 `/api/v1` 6개 엔드포인트(바이너리 안전 슬라이스 포함) 구현.
  - **검증 실행 결과 (`main` 통합 워킹 카피, macOS arm64, Node.js `v26.15.1`):**
    - `npm run check:deps` → 종료 코드 `0` (`@unfold-lens/explorer`의 `runners`·`adapters`·`toolchains` 비의존 확인 포함, `11 packages, 68 source files verified, 0 cycles`)
    - `npm test` → 종료 코드 `0` (`tests 109`, `pass 109`, `fail 0`, 루프백 허용 환경; [tests/explainer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explainer.test.mjs), [tests/explorer.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/explorer.test.mjs), [tests/cli.test.mjs](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/tests/cli.test.mjs)에서 `UL-ACC-005` 수용 기준 — `explain --validate` 종료 코드 `4`, `serve` `405` 읽기 전용 및 바이너리 슬라이스, `elk-rs` 정적 HTML/MD 리포트 및 XSS 방어 — 전부 통과)
  - **미확인 범위:** Linux·Windows 호스트 및 실제 웹 브라우저에서의 오프라인 HTML 수동 렌더링 점검, 에이전트 런타임에서 `skills/` 4종을 실 호출하는 종단 간 실사용 시나리오는 별도 확인 대상으로 남는다.
