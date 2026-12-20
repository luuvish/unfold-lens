# CLI 명령 체계, 종료 코드와 동작 식별자 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. `packages/cli`와 `packages/app`는 아직 구현하지 않았다. |
| 해소한 미결 결정 | `OD-02`, `OD-03` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **CLI는 핵심 10개 명령과 누적 등록 명령 `annotate`의 11개 최상위 명령 체계로 구성한다(`OD-02a`, [15 문서](15-pre-implementation-spec-hardening.md)에서 `export` 추가).**
   - 핵심 10개: `init`, `doctor`, `collect`, `export`, `import`, `review`, `explain`, `diff`, `report`, `serve`
   - 등록·보완 명령: `annotate` (하위 명령 `behavior`, `link`, `search`, `verdict`, 일괄 등록용 `--from-file` 멱등 처리, `--upsert`/`--replace`/`--remove` 지원)
   - 사람과 에이전트 모두가 JSON을 직접 손으로 편집하다가 스키마·참조 오류를 만드는 대신, `annotate`를 통해 검증을 거쳐 안전하게 동작·연결·탐색 범위를 누적 등록한다.
2. **CLI 종료 코드는 6단계 체계를 따른다(`OD-02b`).**
   - `0`: 정상 완료(기본 `review`는 `issues`나 `conformance: fail`을 보고한 경우에도 리포팅 성공으로 `0` 반환)
   - `1`: 일반 오류 / 잘못된 인자
   - `2`: 대상 무결성 위반(`IntegrityError` — git 아님, 미커밋 변경, 실행 후 예외 목록 밖 변경; 파일 자동 복원 금지)
   - `3`: 데이터·스키마 위반(`SchemaError` / `CorruptionError` — 중복 ID, `recordId()` 불일치, 커밋 불일치 반입)
   - `4`: 검토·설명 정합성 게이트 실패(`review --strict`의 `issues`/`conformance: fail`, `explain --validate` 위반)
   - `5`: 환경·도구 부재(`ToolUnavailableError` / `EnvironmentError` — 요청 수준을 대체 불가하게 충족 실패)
3. **`behaviorId`는 사람이 읽을 수 있는 안정적 슬러그를 사용하고, 발견 출처는 `origin` 필드에 별도 기록한다(`OD-03a`).**
   - 소문자·숫자·하이픈(`-`)·밑줄(`_`)·계층 구분(`/`)을 허용한다(예: `cli/review-empty-input`, `coffman_graham_layer_bound`).
   - `label` 표현을 다듬거나 코드 줄 번호가 바뀌어도 `behaviorId`가 유지되어 기존 연결·설명·URL이 깨지지 않는다.
4. **동작(`Behavior`) 발견은 후보 추출과 등록의 2단계 절차를 따른다(`OD-03b`).**
   - 도구가 프로젝트 설정(`Cargo.toml`, `package.json` 등)·코드 진입점·테스트 이름에서 후보 목록(`suggested`)을 추출한다.
   - 사람 또는 에이전트 스킬이 조건·결과별로 후보를 묶거나 나눠 등록(`registered`)한다. 모든 공개 함수·내부 헬퍼를 자동 확정해 동작 수가 폭주하는 것을 막는다.

## 결정이 뜻하는 것

- **스트림 분리와 에이전트 친화성**: `--json` 지정 시 `stdout`에는 단일 유효 JSON만 출력하고 로그·경고·오류는 `stderr`로 보내므로, 에이전트와 CI 스크립트가 종료 코드(0~5)와 `stdout` JSON만으로 안정적으로 분기할 수 있다.
- **읽기 명령의 작업 트리 독립성**: `review`, `explain --validate`, `diff`, `report`, `serve`는 `.unfold-lens/`와 `git show <commit>:<path>`만 읽으므로 이미 수집된 과거 커밋 조회 시 현재 작업 트리의 미커밋 변경 때문에 막히지 않는다. 반대로 `collect`는 반드시 깨끗한 `HEAD` 커밋을 요구한다.
- **기존 예제와의 호환**: 밑줄(`_`)을 허용함으로써 [elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/review-input.json)의 기존 `behaviorId`(`coffman_graham_layer_bound` 등)가 그대로 유효하다.

## 아직 정하지 않은 것

- `annotate`로 등록된 `behaviors`, `links`, `specificationSearches`와 `suggested` 후보 목록을 `.unfold-lens/` 아래 어떤 파일에 물리 저장할지(`OD-04`, [03-data-and-schema.md](../spec/03-data-and-schema.md)에서 다룬다).
