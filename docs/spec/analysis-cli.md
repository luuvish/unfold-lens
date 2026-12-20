# 항목 단위 분석과 결과 조회

Git 커밋을 선택해 정적으로 분석한 뒤, 명세 문장·구현 위치·검증 정의 중 하나를 골라 관계와 근거를 확인한다. [검토 입력과 수행 기록](evaluation-input.md)을 추가하면 조건별 의무와 적용 가능한 판정, 작업 진행과 성능 목표를 대조한다. [언어별 지원과 검증 기록](../milestones/language-transition.md)에서 확인한 범위를 설명한다.

## 1. 첫 분석

저장소 루트에서 `npm ci`와 `npm run build`를 마친 뒤 실행한다. 아래는 Unfold Lens 자체를 조사하는 예다. 다른 프로그램은 `target`에 Git 저장소 루트 경로를 지정한다.

```sh
cli=packages/cli/dist/bin.js
target=.
result=$(node "$cli" analysis scan --target "$target" --json |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).id")
node "$cli" analysis show --target "$target" --result "$result" --find UL2-ITEM-004
node "$cli" analysis serve --target "$target"
```

서버가 안내한 `/results`에서 결과를 열고 항목 이름·문서 번호·그룹·경로를 검색한다. 항목명을 고르면 직접 연결된 항목과 근거를 볼 수 있다. 검색이나 조회로 대상 프로그램을 실행하지 않는다.

| 명령 | 하는 일 |
| --- | --- |
| `analysis scan [--commit <rev>] [--base <결과 ID>]` | 기본은 HEAD다. 선택 커밋의 Git 원본을 읽고 미커밋 수정은 제외한다. `--base`가 있으면 이전 결과를 참조하고 확인된 파일 이동에서 조건을 만족하는 항목 ID를 이어 쓴다. |
| `analysis list` | 저장한 결과 ID를 정렬해 보여준다. 순서는 조사 시각과 무관하다. |
| `analysis show --result <ID>` | 당시의 조사 범위·항목·관계·수행과 판정을 읽는다. `--find <검색어>`는 일치 항목과 그 사이의 관계, `--item <항목 ID>`는 지정 항목과 직접 연결된 이웃을 보여준다. 계획 지표의 분모는 두 경우 모두 그대로다. |
| `analysis apply --result <ID> --input <파일>` | 검토 근거와 보고서를 반입한다. 실제로 내용이 바뀌면 선행 결과를 가리키는 새 결과를 만든다. |
| `analysis run --result <ID> --format <형식> [--timeout <밀리초>] -- <프로그램> [인자...]` | 지정한 검증 명령을 로컬에서 실행하고 정적 항목과 대응하는 수행 근거를 추가한다. |
| `analysis diff --base <이전 ID> --result <새 ID>` | 추가·삭제·변경·이동, 재검토할 관계와 영향 후보, 수행과 지표의 변화를 비교한다. |
| `analysis serve [--host 127.0.0.1] [--port <포트>]` | 로컬 루프백 주소에서 읽기 전용 웹과 조회 API를 제공한다. 기본 포트는 자동 배정한다. |

모든 명령에서 `--target`, `--json`과 `--non-interactive`를 사용할 수 있다. 자동화에서는 성공한 명령의 표준 출력에서 JSON 한 건을 읽고 오류는 표준 오류로 확인한다. `show --format html` 또는 `show --format markdown`은 표준 출력으로 보고서를 보낸다. HTML 관계 그래프는 처음 18개 관계를 그린다. 전체 관계는 표에서 볼 수 있다.

## 2. 원문과 관계를 검토할 때

`apply`는 `reason`이 있는 JSON 객체를 받는다. 아래는 코드 근거가 일부만 확인된 관계를 후보로 등록하는 예다. `I3`과 `S3`은 실제 조회에서 얻은 항목 ID로 바꾼다. [출고 사례의 검토 입력](../../tests/fixtures/reconstruction/shipment-review.mjs)은 정적 조사에서 실제로 얻은 항목 ID를 사용한다.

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

## 3. 정적 분석과 직접 실행

`scan`은 커밋에 기록한 소스를 읽는다. 대상 저장소의 설치·빌드·시험을 수행하지 않는다. 자동으로 찾은 연결은 `state`·`reason`·`condition`을 함께 대조한다.

| 원본 | 정적 조사 대상 | 직접 실행의 출력 형식 |
| --- | --- | --- |
| Markdown | 표의 번호·판본, 절과 본문 문장, 정의·규약·요구 후보 | 해당 없음 |
| JavaScript·TypeScript | 선언·접점·분기, 호출 후보, 시험 정의와 단언 | `tap`으로 Node.js TAP |
| Rust | 모듈, trait·impl, 조건별 분기, 정적 호출과 시험·단언 | `rust`로 libtest |
| Python | 모듈·클래스, 공개 접점과 스텁, 조건, pytest·unittest 및 단언 | `python`으로 unittest 또는 pytest의 상세 출력 |
| Lean | 선언·정리와 증명 본문, 전제·공리와 미완성 증명 | `lean`으로 `#print axioms` 결과 |

**`run`은 신뢰할 수 있는 검증 명령을 명시한 경우에만 사용한다.** 대상 저장소의 HEAD가 분석한 커밋과 일치하고 작업 트리가 깨끗해야 한다. 아래는 [출고 예제](../../tests/fixtures/reconstruction/shipment/)를 별도 Git 저장소에 커밋한 뒤 `scan`으로 조사한 경우다. `target`과 `result`에는 그 저장소와 결과 ID를 넣는다.

```sh
node "$cli" analysis run --target "$target" --result "$result" --format tap -- \
  node --test --test-reporter=tap tests/order.test.ts
```

다른 언어에서도 해당 프로젝트에서 준비된 검증 명령을 지정한다. 예를 들어 `--format rust -- cargo test --locked`, `--format python -- python3 -m unittest -v`, `--format python -- python3 -m pytest -v -p no:cacheprovider`를 사용할 수 있다. Lean은 조사한 정리의 `#print axioms`가 있는 파일을 지정한다. 이 명령들은 필요한 언어 도구와 의존성이 준비된 환경을 전제로 한다.

- 터미널 요약은 이번 실행에서 연결한 사건만 집계한다. `--json`과 `analysis show`에는 이전 수행을 포함한 결과가 담긴다.
- 출력에서 이름과 제공된 경로가 한 절차에 대응할 때만 실행 기록에 연결한다. 중복 이름과 미확인 사건을 임의로 연결하지 않는다. 한 건도 연결할 수 없으면 분석 결과를 추가하지 않는다.
- `runs`의 실행 판본·환경·보고서·사건 위치와 `scope.limits`를 읽는다. 대상 명령이 실패하면 출력 중 통과라고 적힌 사건도 조사 오류로 다룬다. 종료 코드 하나로 모든 시험 결과를 추정하지 않는다.
- 자동으로 연결한 시험 출력은 `runs[].output`에 남는다. `runs[].observed`는 검토자가 반입한 명세 대조용 관찰값이다. 실제 반환값이나 기록의 변화를 확인하려면 별도 관찰 근거가 필요하다. Lean의 공리 목록도 해당 명제와 가정에 한정한다.

## 4. 저장과 조회의 경계

결과는 `.unfold-lens/analysis/result_<해시>.json`에 저장한다. 커밋·조사 시각·항목·관계·계획·수행과 선행 결과를 포함한 내용 ID를 검증한다. 같은 커밋을 두 번 조사하면 조사 시각에 따라 결과 ID가 달라질 수 있다. 요약은 항목마다 원문의 처음 600자까지 보이며 전체 위치와 내용 해시는 별도로 보존한다.

- 읽기 전용 HTTP 경로는 `GET /api/v1/results`, `GET /api/v1/results/<결과 ID>`, `GET /api/v1/results/<결과 ID>/items/<항목 ID>`다. 결과 단건의 `?q=검색어`는 CLI의 `--find`와 같은 조건을 쓴다. 웹은 `/results`에서 시작한다.
- 지원하지 않는 형식·경로, 2 MiB를 넘는 파일, 바이너리와 민감정보 패턴이 있는 파일은 제외 사유를 남긴다. 조사하지 못한 파일은 구현 부재의 근거로 사용할 수 없다.
- 외부 모듈과 동적 호출, 실제 접점의 노출 여부, 계약과 코드의 의미상 일치는 따로 검토한다. [구현 기록과 남은 범위](../milestones/reconstruction-progress.md)에 현재 제약을 정리했다.
