# 항목 단위 분석과 결과 조회

현재 `analysis` 명령은 Git 커밋에 있는 Markdown과 JavaScript·TypeScript를 읽는다. 동작을 등록하기 전에 명세 문장·구현 위치·검증 정의를 각각 찾을 수 있다. [검토 입력과 수행 기록](evaluation-input.md)을 추가하면 조건별 의무와 적용 가능한 판정, 계획의 진행 상황과 성능 목표를 대조한다.

## 1. 첫 분석

저장소 루트에서 `npm ci`와 `npm run build`를 마친 뒤 실행한다. 아래는 Unfold Lens 자체를 조사하는 예다. 다른 프로그램은 `target`에 Git 저장소 루트 경로를 지정한다.

```sh
cli=packages/cli/dist/bin.js
target=.
result=$(node "$cli" analysis scan --target "$target" --json |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).id")
node "$cli" analysis show --target "$target" --result "$result" --find UL2-ITEM-004
node "$cli" serve --target "$target"
```

서버가 안내한 `/results`에서 결과를 열고 항목 이름·문서 번호·그룹·경로를 검색한다. 항목명을 고르면 직접 연결된 항목과 근거를 볼 수 있다. 검색이나 조회로 대상 프로그램을 실행하지 않는다.

| 명령 | 하는 일 |
| --- | --- |
| `analysis scan [--commit <rev>] [--base <결과 ID>]` | 기본은 HEAD다. 선택 커밋의 Git 원본을 읽고 미커밋 수정은 제외한다. `--base`가 있으면 이전 결과를 참조하고 확인된 파일 이동에서 조건을 만족하는 항목 ID를 이어 쓴다. |
| `analysis list` | 저장한 결과 ID를 정렬해 보여준다. 순서는 조사 시각과 무관하다. |
| `analysis show --result <ID>` | 당시의 조사 범위·항목·관계·수행과 판정을 읽는다. `--find <검색어>`는 일치 항목과 그 사이의 관계, `--item <항목 ID>`는 지정 항목과 직접 연결된 이웃을 보여준다. 계획 지표의 분모는 두 경우 모두 그대로다. |
| `analysis apply --result <ID> --input <파일>` | 검토 근거와 보고서를 반입한다. 실제로 내용이 바뀌면 선행 결과를 가리키는 새 결과를 만든다. |
| `analysis attach --result <ID> --input <파일>` | 기존 `collect --json` 출력으로 저장된 수행을 찾아 시험 정의와 대조한다. |
| `analysis diff --base <이전 ID> --result <새 ID>` | 추가·삭제·변경·이동, 재검토할 관계와 영향 후보, 수행과 지표의 변화를 비교한다. |
| `analysis migrate --input <파일>` | [1차 검토 입력](../milestones/reconstruction-legacy.md)을 독립된 결과로 옮긴다. |

모든 명령에서 `--target`과 `--json`을 사용할 수 있다. `show --format html` 또는 `show --format markdown`은 표준 출력으로 보고서를 보낸다. HTML 관계 그래프는 처음 18개 관계를 그린다. 전체 관계는 표에서 볼 수 있다.

## 2. 원문과 관계를 검토할 때

`apply`는 `reason`이 있는 JSON 객체를 받는다. 아래는 코드 근거가 일부만 확인된 관계를 후보로 등록하는 예다. `I3`과 `S3`은 실제 조회에서 얻은 항목 ID로 바꾼다. 바로 실행할 수 있는 사례는 [자체 분석에 사용한 입력](../milestones/evidence/dc17a03-at04.json)과 [재현 절차](../milestones/reconstruction-progress.md#자체-분석을-재현하려면)를 참고한다.

```json
{
  "reason": "출고 거절 경로를 검토했다.",
  "relations": [{
    "from": "I3",
    "to": "S3",
    "kind": "implements",
    "state": "candidate",
    "condition": "available < requested",
    "reason": "기록 추가 전에 반환한다. 다른 경로에서 기록하는지는 조사하지 않았다."
  }]
}
```

- `relations`는 두 항목의 근거 위치를 함께 참조한다. 같은 방향·종류·조건에 새 사유와 `confirmed` 또는 `candidate`를 지정하면 이전 판단은 선행 결과에 남는다. 자동 추출한 관계의 출처는 `extractor`, 검토로 지정한 관계는 `review`다.
- `items`로 기존 원문을 추가 분류할 수 있다. 원본 항목 `sourceId`와 검토자가 정한 `key`, `area`(`spec`, `implementation`, `verification`), `kind`, `name`, `group`, `reason`을 기재한다. 같은 위치에서 검사와 감사를 구분할 때 `verification` 영역에 `check`·`audit`를 서로 다른 키로 등록한다. 절차 ID는 저장 후 조회할 수 있다.
- `renameGroups`의 각 항목은 `id`와 `name`을 받는다. `lineage`는 이전 항목 `previousId`와 현재 항목 `itemId`, 변경 사유 `reason`을 기록한다. 소속만으로 항목 간 관계를 만들지 않는다.
- `runs`는 개별 수행을 추가한다. 같은 ID의 서로 다른 기록은 거부한다. `plan`을 생략하면 이전 계획을 유지하며, 지정하면 해당 결과에서 사용할 계획 전체를 교체한다. 세부 규약은 [평가 입력](evaluation-input.md)에 있다.

## 3. 실제로 수행한 시험을 연결할 때

실행을 허용한 대상에서 기존 `collect --level L4`로 시험을 실행할 수 있다. 깨끗한 HEAD, 실행 환경과 대상에서 지원하는 시험 명령을 확인한다. 아래는 [출고 예제](../../tests/fixtures/reconstruction/shipment/)의 다섯 파일을 별도 Git 저장소에 커밋하고 정적 분석한 뒤의 예다. 그 저장소와 결과를 `target`과 `result`에 지정한다. 첫 명령만 대상 코드를 실행한다.

```sh
log=$(mktemp)
node "$cli" collect --target "$target" --level L4 --json -- node --test --test-reporter=tap tests/order.test.ts > "$log"
node "$cli" analysis attach --target "$target" --result "$result" --input "$log"
```

`attach`는 제출한 ID로 같은 커밋의 실행·판정·관찰 레코드를 다시 읽는다. 시험명, 파일과 선언 시작 줄이 한 절차와 일치해야 연결한다. 보고된 통과·실패만으로 반환값을 만들어 넣지 않는다. 관찰값이 필요한 의무는 해당 값이 있어야 판정할 수 있다.

## 4. 저장과 조회의 경계

결과는 `.unfold-lens/analysis/result_<해시>.json`에 저장한다. 커밋·조사 시각·항목·관계·계획·수행과 선행 결과를 포함한 내용 ID를 검증한다. 같은 커밋을 두 번 조사하면 조사 시각에 따라 결과 ID가 달라질 수 있다. 요약은 항목마다 원문의 처음 600자까지 보이며 전체 위치와 내용 해시는 별도로 보존한다.

- 읽기 전용 HTTP 경로는 `GET /api/v1/results`, `GET /api/v1/results/<결과 ID>`, `GET /api/v1/results/<결과 ID>/items/<항목 ID>`다. 결과 단건의 `?q=검색어`는 CLI의 `--find`와 같은 조건을 쓴다. 웹은 `/results`에서 시작한다.
- 지원하지 않는 형식·경로, 2 MiB를 넘는 파일, 바이너리와 민감정보 패턴이 있는 파일은 제외 사유를 남긴다. 조사하지 못한 파일은 구현 부재의 근거로 사용할 수 없다.
- 외부 모듈과 동적 호출, 실제 접점의 노출 여부, 계약과 코드의 의미상 일치는 따로 검토한다. [구현 기록과 남은 범위](../milestones/reconstruction-progress.md)에 현재 제약을 정리했다.
