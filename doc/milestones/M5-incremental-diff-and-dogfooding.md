# M5. 증분 분석, 통합 diff와 자기 적용(Dogfooding)

| 항목 | 내용 |
| --- | --- |
| 상태 | 미착수 |
| 선행 마일스톤 | [M3](M3-runners-toolchains-and-adapters.md), [M4](M4-explorer-api-and-skills.md) |
| 대상 패키지 / 자산 | `@unfold-lens/incremental`, `unfold-lens diff`, `GET /api/v1/diff`, Unfold Lens 자기 적용 검증 |
| 포함 명세 ID | `UL-FEAT-007`, `UL-INC-001`, `UL-INC-002`, `UL-INC-003`, `UL-INC-004`, `UL-INC-005`, `UL-ACC-003` |
| 참고 문서 | [06 변경 감지·안전·수용 기준](../spec/06-incremental-and-safety.md), [14 결정](../decisions/14-incremental-diff-and-windows-paths.md) |

## 목표

커밋 간 변경 감지와 정적 연결 승계·노후화 판별(`@unfold-lens/incremental`), 커밋·플랫폼 통합 비교(`unfold-lens diff` 및 `/api/v1/diff`)를 구현하고, **Unfold Lens 자체 저장소를 첫 자기 적용(Dogfooding) 대상**으로 삼아 `doc/spec/` `UL-*` 102개와 `packages/` 구현·테스트의 완결성을 검토한다.

## 작업 분해

- [ ] **`@unfold-lens/incremental` 구현**
  - `staleness.ts`: `git diff --name-status <base> <head>`, 파일 blob 해시, SCIP 심볼·줄 범위 겹침, `doc.at.specId`+`specRevision` 대조로 연결 노후화 4상태(`current`, `reusable`, `outdated`, `orphaned`) 계산
  - 명시적 승계(copy-on-verify) 보조: 미변경 `code`·`doc` 레코드와 정적 연결만 `commit: head`로 재발행 후보 제시, 실행 `observation`·`verdict`는 자동 `confirmed` 승계 금지(`UL-INC-005`)
  - `diff.ts`: 통합 `DiffResult`(`schemaVersion: "unfold-lens/diff/1"`, `mode: 'commit' | 'platform'`) 계산 — 커밋 모드(`addedBehaviors`, `removedBehaviors`, `statusTransitions`, `conformanceRegressions`, `linkStaleness`) 및 플랫폼 모드(`byPlatform`, `divergentBehaviorIds`)
- [ ] **CLI 및 API 연결**
  - `unfold-lens diff --base <c1> --head <c2>` 및 `unfold-lens diff --commit <c> --platforms <a,b>` 연결
  - `GET /api/v1/diff` 탐색 API 연결
- [ ] **Unfold Lens 자기 적용(Dogfooding, `UL-ACC-003`)**
  - Unfold Lens 자체 저장소의 특정 커밋을 대상으로 `unfold-lens init → doctor → collect → annotate → review → explain --validate → report` 전체 파이프라인 실행
  - [doc/spec/](../spec/README.md)의 `UL-*` 102개 명세 조항을 `doc` 레코드(`specId`, `specRevision`)로 연결하고 `packages/*` 구현 및 테스트 검증 판정을 대조해 누락·미확인을 드러내는 기준 리포트 생성

## 완료 기준 (Exit Criteria)

- 두 커밋 픽스처 테스트에서 미변경 파일 정적 연결은 `reusable`, 수정된 파일·`specRevision` 상향 조항은 `outdated`, 삭제된 파일·조항은 `orphaned`로 판별되고, 실행 `observation`·`verdict`는 새 커밋의 `confirmed` 판정으로 자동 승계되지 않는다(`UL-INC-003`, `UL-INC-005`).
- 이전 커밋의 `runs/`·`records/`·`reviews/`·`explanations/`가 새 커밋 분석 뒤에도 변경되지 않음을 검증한다(`UL-INC-002`).
- 다중 플랫폼(`darwin-arm64`, `linux-amd64`, `windows-amd64` 합성/CI 반입) `diff --platforms`에서 동일 조건의 결과 분기가 `divergentBehaviorIds`로 보고된다.
- Unfold Lens 자기 적용 검토에서 `explain --validate` 위반 0건, 정적 리포트·`/api/v1` 양방향 탐색(명세 `UL-*` ↔ 구현·테스트)이 동작한다.

## 진행 기록

- *(아직 착수하지 않음)*
