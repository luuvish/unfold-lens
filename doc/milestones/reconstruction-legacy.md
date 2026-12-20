# RW-09 · 1차 검토 입력 이전 및 복귀

[재작성 계획](reconstruction.md) · [AT-15와 AT-16](reconstruction-checks.md) · [AT-01의 관찰](reconstruction-baseline.md) · [이전 코드](../../packages/app/src/analysis-legacy.ts) · [시험](../../tests/reconstruction-legacy.test.mjs)

**현재 지원 범위는 `review-input.json` 형식의 검토 입력 한 건이다.** 저장한 동작·근거·판정·연결·탐색 범위를 읽고 원본에서 직접 확인되는 항목과 관계를 별도 결과로 만든다. 1차 저장소 전체, 실제 실행 산출물과 설명 파일의 일괄 이전 및 기본 경로 전환은 남아 있다.

## 기존 동작 ID로 조회하기

빌드 후 저장소 루트에서 [공개 예제](../../examples/elk-rs-layered/review-input.json)를 별도 임시 Git 저장소로 가져오는 예다. 이때 결과의 대상 커밋은 반입한 검토 입력에서 읽는다. 임시 저장소에는 분석 결과만 쓴다.

```sh
target=$(mktemp -d)
git init -q "$target"
cli=packages/cli/dist/bin.js
input=examples/elk-rs-layered/review-input.json
result=$(node "$cli" analysis migrate --target "$target" --input "$input" --json |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).id")
node "$cli" analysis show --target "$target" --result "$result" --item coffman_graham_layer_bound
```

`analysis show --json`의 `legacy.input`에는 원래의 검토 입력이 남는다. `legacy.mapping`은 자료마다 원래 ID, 대응하는 항목 ID 목록, 처리 사유를 제공한다. ID가 없던 탐색 범위는 배열명과 0부터 세는 순번으로 찾는다. 대응한 항목이 정확히 하나일 때 원래 ID로 조회할 수 있다. 여러 항목이 대응되면 목록에서 하나의 새 항목 ID를 골라 조회한다.

## 이전 원칙

- 검토 입력 형식, 커밋 일치, 각 레코드의 내용 ID, 연결과 출처의 참조, 민감정보 패턴을 확인한다. 손상된 입력과 민감한 실행 환경 키는 게시 전에 거부한다. 반입한 명령을 실행하거나 외부 문서·산출물을 내려받지 않는다.
- 기존 동작은 구현 영역의 동작 항목으로 만든다. 문서 주소, 구현 위치, 검증 정의와 증명은 확인된 역할로 옮긴다. ID의 접두사에 따라 그룹을 나누지 않는다.
- 직접 확인한 연결은 `legacy-*` 종류로 유지하고 `inferred`는 후보로 표시한다. 같은 동작에 연결되었다는 사실만으로 시험과 명세를 연결하지 않는다. 같은 두 항목에 같은 종류의 연결이 여러 건이면 모두 보류한다.
- 실행·빌드·색인·관찰·판정과 역할이 불분명한 코드는 원래 자료와 보류 사유를 남긴다. 초기 검토 입력의 시각 표기와 환경 정보가 현행 실행 레코드와 다를 수 있어 새 수행으로 집계하지 않는다.
- `legacy/<sourceId>/review-input.jsonl`은 반입 자료의 **가상 주소**다. 동작, 근거, 판정, 연결, 명세 탐색, 구현 탐색의 여섯 배열을 차례로 펼쳐 원소마다 정규 JSON 한 줄을 배정한다. 첫 줄은 1이다. Git 소스의 실제 경로와 줄은 해당 원소의 `at`에서 확인한다.
- `legacy.sourceId`는 정규화한 검토 입력의 내용 ID다. 같은 자료를 다시 가져오면 [저장소](../../packages/store/src/analysis-store.ts)가 쓰기 잠금 안에서 이미 게시한 결과를 찾는다. 입력 파일의 공백과 객체 속성 순서는 달라도 된다. 배열 순서는 보존한다.

## 실제 확인한 결과

2026-12-20 macOS arm64, Node.js `v26.15.1`에서 `node --test tests/reconstruction-legacy.test.mjs`를 수행했다. AT-15 세 건과 AT-16 중 공개 예제 한 건을 통과했다. 저장소 자체 분석은 별도 검증 범위다.

| 대조한 조건 | 관찰 |
| --- | --- |
| 공개 입력 59행 | 동작 3개, 명세 위치 2개, 구현 위치 2개와 검증 정의 1개가 항목이 됐다. 직접 연결 7행과 탐색 범위 3행을 대응시켰다. 남은 41행은 사유와 함께 보류했다. |
| 같은 입력 재반입 | 원래 결과 ID와 정규 JSON이 일치했다. 결과 하나만 게시됐고 새 수행은 0건이다. |
| 일부 잘린 입력, 내용 ID·참조 손상, 민감 환경 키, 쓰기 잠금 충돌 | 매번 게시되지 않았다. 잠금을 해제하고 손상되지 않은 입력을 반입하면 결과 한 건이 생겼다. |
| [기준 실험 A~D](reconstruction-baseline.md) 재검토 | 접두사를 바꿔도 그룹 소속이 유지됐다. 등록 동작을 제거해도 명세 위치 2개를 찾았다. 공통 검증 정의는 한 개이며 현재 변환 범위에서 수행은 미확인이다. |

**복귀 실험** — 기준 커밋 `362d738`을 별도로 빌드하고 임시 출고 저장소에 1차 `init`, `collect --level L1`, `review --json`을 실행했다. 같은 저장소에 새 CLI로 공개 입력을 두 번 반입하고 원래 동작 ID로 조회한 뒤 기준 커밋의 `review --json`을 다시 실행했다. 두 1차 출력은 바이트 단위로 일치했다. `legacy.input`을 기준 커밋의 `reviewBehaviors`로 다시 읽은 결과도 반입 전 원본과 일치했다. 복귀할 때는 이전 버전과 기존 저장 위치를 선택하고 새 결과는 보존한다.
