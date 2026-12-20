# 설명 구성, 에이전트 스킬 체계와 CLI·탐색 API 분리 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. `skills/`는 `.gitkeep`만 존재하며 `@unfold-lens/explainer`와 `@unfold-lens/explorer`는 아직 구현하지 않았다. |
| 해소한 미결 결정 | `OD-09`, `OD-10` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **설명 파일은 동작·기능 입구 + 내부 하이브리드 구조로 통일한다(`OD-09a`).**
   - 하나의 설명 JSON(`explanations/<커밋>/<이름>.json`) 안에 ① 결과 우선 요약(`sentences` 서두) → ② 조건·결과 비교표(`comparisons`) 및 분기 흐름도(`diagrams`) → ③ 문장별 근거·반박·미확인(`sentences`)을 함께 담고, 탐색기에서 기능·시나리오·명세·결과/질문의 4대 진입점으로 재정렬한다.
2. **`skills/`는 역할별 3개 전문 스킬과 통합 진입 스킬을 함께 제공한다(`OD-09b`).**
   - 역할별 전문 스킬: `skills/unfold-lens-review/`, `skills/unfold-lens-explain/`, `skills/unfold-lens-compare/`
   - 통합 진입 스킬: `skills/unfold-lens/` (분석 단계를 안내하고 필요에 따라 위 세 역할을 조율)
   - 모든 스킬은 `.unfold-lens/` 내부 파일을 임의로 우회 수정하지 않고 `unfold-lens ... --json` CLI를 경유해 수집·`annotate`·`review`·`explain --validate`를 수행한다.
3. **코어와 워크플로는 CLI로 구현하고, 탐색 UI는 버전 고정 읽기 전용 HTTP JSON API로 지원한다(`OD-10a`).**
   - 1차 핵심 제공물은 `unfold-lens` CLI, 프레임워크 비의존 정적 리포트(`report`: 자체 완결 HTML 및 Markdown), 그리고 `unfold-lens serve`가 노출하는 읽기 전용 HTTP JSON API(`/api/v1/...`)다.
   - 인터랙티브 UI(웹 프런트엔드, IDE 확장 등)는 이 읽기 전용 HTTP API와 `ExplorerViewModel`을 소비하는 독립 클라이언트로 지원하며, Unfold Lens 본체는 특정 프런트엔드 UI 프레임워크에 종속되지 않는다.
4. **A2UI는 1차 필수 채택을 보류하고, 2차에 `ExplorerViewModel`/탐색 API 위의 선택적 출력 어댑터로 지원한다(`OD-10b`).**

## 결정이 뜻하는 것

- **UI 프레임워크 비종속성**: `@unfold-lens/explorer`는 `ViewModel` 생성, 정적 HTML/Markdown 리포트 출력, 읽기 전용 HTTP JSON API 서버에 집중한다. 특정 UI 프레임워크가 필요해도 API 클라이언트 계층으로 완전히 격리되므로 코어·CLI의 런타임 의존성 0/최소화 원칙이 깨지지 않는다.
- **에이전트 사용성**: 단발성 작업(검토만, 설명만, 비교만)은 전문 스킬로 컨텍스트를 좁혀 실행하고, 처음부터 끝까지 맡길 때는 통합 스킬 `skills/unfold-lens/`를 진입점으로 쓸 수 있다.
- **보안 경계 유지**: 탐색 HTTP API는 `127.0.0.1` 루프백 바인딩과 읽기 전용(`GET`) 엔드포인트만 제공하므로 UI 클라이언트가 대상 저장소를 수정하거나 외부 명령을 실행할 수 없다.
