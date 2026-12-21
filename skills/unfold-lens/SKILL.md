---
name: unfold-lens
description: Unfold Lens로 Git 저장소의 구조, 구현과 명세의 대응, 개발 진행, 검증 범위와 성능 목표를 분석한다. analysis 결과를 조회·검토·비교하고 기존 검증 근거와 공백을 확인한다.
---

# Unfold Lens 통합 분석 가이드

## 분석 결과 ID로 작업하기

기획·명세·구현·검증 중 사용자가 아는 항목에서 출발한다. 이미 저장한 분석 결과를 묻는다면 **읽기 전용**으로 진행한다. 예시의 `PROJECT`는 대상 저장소, `RESULT`는 선택한 결과 ID다. 여러 결과가 같은 커밋을 가리킬 수 있어 목록 순서만으로 최신 결과를 정하지 않는다.

```sh
unfold-lens analysis list --target "$PROJECT" --json --non-interactive
unfold-lens analysis show --target "$PROJECT" --result "$RESULT" --json --non-interactive
```

조사를 요청받았을 때만 `REV`에 대상 Git 판본을 지정해 새 결과를 저장한다. 정적 분석은 대상 프로그램을 실행하지 않는다. 대상 명세·코드·시험을 작성하거나 변경하지 않고 CI를 호출하지 않는다.

```sh
unfold-lens analysis scan --target "$PROJECT" --commit "$REV" --json --non-interactive
```

- `list`의 `results`에서 결과를 고르고 `show` 또는 `scan`이 반환한 `id`·`commit`·`scope`를 기록한다. `scope.excluded`와 `scope.limits`에서 조사 범위를 확인한다. `.unfold-lens/`를 직접 편집하지 않는다.
- `diagnosis`에서 프로그램·구성 요소·기능·시나리오, 채택한 기준, 검증 방식과 연결 공백을 확인한다. 후보와 미확인을 확정 관계와 구분한다.
- 관계와 수행 근거 검토는 `unfold-lens-review`, 설명과 지표 해석은 `unfold-lens-explain`, 두 결과의 차이는 `unfold-lens-compare` 절차를 따른다. 모두 같은 결과 ID와 선택한 항목 ID를 전달한다.
- `analysis apply`로 검토한 관계·계획·수행 자료를 반입할 수 있다. 저장 요청을 받았을 때만 사용한다.
- 정적 분석은 GitHub Actions 설정, Markdown과 JavaScript·TypeScript·Rust·Lean·Python을 읽는다. 지원하지 않는 구문과 모호한 연결은 조사 한계로 보고한다.

## 웹 조회 요청

현황판 요청이 있으면 대상 저장소에서 읽기 전용 서버를 시작한다. 시작 응답의 `url`에 `/results`를 붙여 안내한다. API는 `/api/v1/results`의 GET 요청만 사용한다.

```sh
unfold-lens analysis serve --target "$PROJECT" --host 127.0.0.1 --port 0 --json --non-interactive
```

`--json` 응답은 성공한 경우 표준 출력의 JSON 한 건을 읽는다. 실패했다면 표준 오류와 종료 코드를 확인하고 분석 결과나 대상 소스를 직접 수정하지 않는다.
