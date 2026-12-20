# 레코드와 설명의 형식

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정. 사용자의 위임으로 정했다. |
| 결정일 | 2026-12-20 |
| 구현 상태 | 식별자 계산은 [packages/core/src/record.ts](../../packages/core/src/record.ts)에 있다. [elk-rs 예제](https://github.com/luuvish/unfold-lens/blob/a524329ce4f7259356ff89b5e62d54ada6520c19/examples/elk-rs-layered/README.md)의 수집 스크립트가 이 형식으로 `build`, `run`, `code`, `doc`, `observation` 레코드와 검증 판정을 만든다. `index`, `proof` 레코드, 설명 파일, 그리고 [08 문서](08-execution-environments-and-runners.md)에서 추가한 `at.environment`·`verdict.platform`·POSIX 경로 정규화 처리는 아직 구현하지 않았다. |

## 결정

1. **REA의 형식을 그대로 쓰지 않고 개념을 가져온다.** 가져온 것과 가져오지 않은 것은 마지막 표에 있다.
2. **레코드는 주소다.** 소스와 도구 산출물의 내용을 복사하지 않고 어디에 있는지만 적는다.
3. **레코드는 한 파일에 하나씩 `records/<커밋>/<id>.json`에 둔다.** 만든 뒤에는 고치지 않는다.
4. **설명은 `explanations/<커밋>/<이름>.json`에 둔다.** 설명은 문장의 목록이고, 문장마다 근거 레코드를 연결하거나 무엇을 모르는지 적는다.
5. **레코드는 도구가 만들고 설명은 스킬이 쓴다.** 레코드를 만들 때 주소가 그 커밋에 실제로 있는지 확인한다.
6. **검증 판정을 레코드로 둔다.** 판정은 관찰을 기준에 대조한 결과이고, 비교 기준과 적용 조건을 함께 적는다. 필드는 아래 "검증 판정"에 있다.

관찰과 검증은 서로 다른 용어이고 바꿔 쓰지 않는다. 구분은 [분석·근거·검증의 경계](00-analysis-evidence-and-verification.md)를 따른다.

- **관찰**은 실행해 보거나 내용을 보는 것이다. 무슨 일이 일어났는가에 답한다. 실행 기록, 실행 범위, 출력, 읽은 코드와 문서가 해당한다.
- **검증**은 결과를 기준과 비교하고 판단하는 것이다. 어떤 기준에 맞는가에 답한다. 테스트의 통과 여부, 증명, 명세 부합 판정, 원본 재현 비교가 해당한다.
- **증명은 검증의 일부다.** 구현이 명제라는 기준에 맞는지를 Lean이 판단한 결과다.
- 검증은 관찰을 재료로 쓴다. 같은 관찰을 다른 기준에 대조하면 판정이 달라질 수 있다.

배치의 나머지는 [분석 대상과 기록에 대한 결정](03-target-constraints.md)에 있다.

## 레코드

### 공통 필드

| 필드 | 내용 |
| --- | --- |
| `id` | `ev_` 뒤에 16진수 64자. `id`를 뺀 나머지 필드를 키 이름순으로 정렬하고 공백 없이 적은 JSON의 SHA-256이다. 내용이 같으면 `id`가 같다. |
| `kind` | 레코드의 종류 |
| `commit` | 전체 커밋 해시 |
| `at` | 종류별 주소. 검증 판정에는 없다. |
| `from` | 이 레코드를 낸 산출 레코드의 `id`. 저장소에서 직접 읽어 만든 레코드에는 없다. |
| `limits` | 관측 범위의 한계를 적은 문장의 목록 |

### 종류

산출 레코드는 도구를 한 번 실행한 사실을 적는다. `env/`, `index/`, `build/`, `runs/`에는 도구가 낸 파일만 있으므로 출처와 실행 환경은 여기에 남는다.

| `kind` | 가리키는 것 | `at`에 적는 것 |
| --- | --- | --- |
| `index` | 정적 색인을 만든 실행 | 도구, 판본, 명령, 종료 코드, 시작 시각, 산출물 디렉터리, 실행 환경(`environment`) |
| `build` | 빌드 | 위와 같고 빌드 구성을 더한다. |
| `run` | 시나리오 실행 한 번 | 위와 같고 시나리오 이름과 주입·허용 목록 환경 변수를 더한다. 쓴 빌드는 `from`에 적는다. |

- `environment`에는 실제 실행이 일어난 OS, 아키텍처, Runner, 에뮬레이션 여부, 컨테이너 이미지 digest, 도구 버전, lockfile 해시 등을 적는다([실행 환경, 크로스 플랫폼과 도구체인 관리](08-execution-environments-and-runners.md) 4절).
- macOS, Linux, Windows 어디에서 레코드를 만들어도 같은 내용이면 같은 `id`가 나오도록, 레코드 안의 모든 저장소 상대 경로(`at.path`, `at.file`, `at.directory`)는 POSIX 슬래시(`/`)로 정규화한다.

근거 레코드는 설명의 문장이 가리키는 대상이다.

| `kind` | 가리키는 것 | `at`에 적는 것 |
| --- | --- | --- |
| `code` | 소스의 범위 | 경로, 줄 범위, 심볼 식별자(있으면) |
| `doc` | 문서의 범위 | 저장소 안의 문서는 경로와 줄 범위. 저장소 밖의 문서는 URL, 판본, 절 |
| `observation` | 실행 산출물 안의 위치 | 실행 디렉터리 기준의 파일과 그 안의 위치(사건 번호, 줄 범위, 신호 경로와 시각 범위) |
| `proof` | 증명된 정리 | 정리의 이름과 의존하는 공리의 목록 |

`code`, `doc`, `observation`은 관찰이고 `proof`는 검증이다.

- 테스트 정의는 `code`로 적는다. 테스트를 실행하며 기록된 값과 실행 범위는 `observation`으로 적는다. 통과 여부는 기준과 비교해 판단한 결과이므로 검증 판정으로 적는다.
- Lean의 평가 결과와 프로세스 경계 관찰(표준 출력, 표준 오류)은 `observation`으로 적는다. 종료 코드는 `run` 레코드에 있다.
- `code` 레코드의 `from`은 그 범위를 찾은 색인의 `index` 레코드다. 색인 없이 코드를 읽어 찾았으면 `from`이 없다. 어느 수단으로 찾았는지가 이렇게 남는다.
- `index/`와 `build/`는 같은 커밋에서 다시 만들 수 있다. `runs/`는 다시 만들면 다른 실행이므로, 지우면 그 근거는 사라진다.

### 검증 판정

판정은 관찰을 기준에 대조한 결과를 적는 레코드다. `kind`는 `verdict`이고, `at` 대신 아래 필드를 갖는다. `id`, `commit`, `from`, `limits`는 다른 레코드와 같다. 첫 구현의 elk-rs 예제에서 필요했던 것만 정했다.

| 필드 | 내용 |
| --- | --- |
| `criterion` | 비교 기준. `kind`는 `test`(테스트 정의의 단언), `parity`(원본이나 기준 출력과의 일치), `specification`(명세 조항) 중 하나다. `test`와 `parity`는 `label`에 기준을 적는다. `specification`은 `specificationId`에 그 조항을 가리키는 `doc` 레코드의 `id`를 적는다. |
| `condition` | 적용 조건. 어떤 입력과 설정에서 판정했는지 적는다. |
| `evidenceIds` | 판정의 재료가 된 근거 레코드의 `id`. 하나 이상 있어야 한다. |
| `definitionId` | 판정이 따른 검증 정의(`code` 레코드)의 `id`. 정의 없이 내린 판정에는 없다. |
| `platform` | 선택. 판정이 확인된 대상 플랫폼(`<os>-<arch>`, 예: `linux-amd64`, `darwin-arm64`). Lean 증명처럼 플랫폼과 무관한 판정에는 생략할 수 있다. 상세 실행 환경은 `from`이 가리키는 `run` 레코드의 `at.environment`에 둔다([08 문서](08-execution-environments-and-runners.md) 4절). |
| `outcome` | `pass`, `fail`, `not-run`. `not-run`은 그 조건의 실행이 없었다는 기록이다. |

- `parity`와 `specification`을 나눈 것은 [분석·근거·검증의 경계](00-analysis-evidence-and-verification.md)가 구분한 원본 재현 비교와 명세 부합 검증이다. 기준 출력과 같다는 판정으로 명세 부합을 대신하지 않는다.
- `proof` 레코드는 판정과 함께 검증 연결의 대상이 된다. 증명이 어떤 명세 조항에 부합하는지는 `criterion.kind`가 `specification`인 판정이 `evidenceIds`에 그 `proof`를 적어 나타낸다.
- 판정을 읽어 동작별 결과를 계산하는 규칙은 [코어의 입출력과 연결 규칙](07-core-input-output-and-link-rules.md)에 있다.

## 설명

| 필드 | 내용 |
| --- | --- |
| `title` | 설명의 제목 |
| `commit` | 전체 커밋 해시 |
| `sentences` | 문장의 목록 |
| `sentences[].text` | 문장 |
| `sentences[].evidence` | 문장을 뒷받침하는 근거. 항목마다 레코드의 `id`와 근거 구분 `basis`를 적는다. |
| `sentences[].against` | 문장과 어긋나는 근거. 모양은 `evidence`와 같다. 없으면 생략한다. |
| `sentences[].unknown` | 근거가 없을 때, 무엇을 모르고 어디까지 찾아봤는지 |

| `basis` | 뜻 | 가리킬 수 있는 레코드 |
| --- | --- | --- |
| `run` | 실행에서 확인 | `observation`, `run` |
| `proof` | 증명에서 확인 | `proof` |
| `code` | 구현에서 확인 | `code` |
| `inference` | 구현에서 추론 | `code` |
| `spec` | 명세에 적힘 | `doc` |
| `verdict` | 검증 판정에서 확인 ([11 문서](11-schemas-and-review-storage.md)에서 추가) | `verdict` |

- [11 문서](11-schemas-and-review-storage.md)에서 설명 파일에 필수 `schemaVersion`과 선택 구조화 블록 `comparisons`(비교표)·`diagrams`(흐름도)를 추가했다. 세부 스키마는 [03-data-and-schema.md](../spec/03-data-and-schema.md)에 있다.

다음 규칙은 기계로 검사할 수 있다.

- 문장에는 `evidence`가 하나 이상 있거나 `unknown`이 있어야 한다.
- `basis`와 레코드의 `kind`가 위 표대로 맞아야 한다.
- 설명의 `commit`과 가리키는 레코드의 `commit`이 같아야 한다.

`<이름>`은 소문자와 하이픈으로 짓는다.

## 예

형식을 보이려고 지어낸 예다. `id`와 커밋은 줄여 적었다.

코드 범위를 가리키는 레코드:

```json
{
  "id": "ev_9c1f…",
  "kind": "code",
  "commit": "4b825d…",
  "at": {
    "path": "src/cli.rs",
    "lines": [
      41,
      58
    ],
    "symbol": "rust-analyzer cargo demo 0.1.0 cli/parse_args()."
  },
  "from": "ev_27aa…",
  "limits": []
}
```

실행 산출물 안의 위치를 가리키는 레코드:

```json
{
  "id": "ev_51d0…",
  "kind": "observation",
  "commit": "4b825d…",
  "at": {
    "file": "process/stderr",
    "lines": [
      1,
      1
    ]
  },
  "from": "ev_e802…",
  "limits": [
    "이 실행 한 번의 출력이다."
  ]
}
```

설명:

```json
{
  "title": "빈 입력을 주면 오류로 끝난다",
  "commit": "4b825d…",
  "sentences": [
    {
      "text": "입력이 비어 있으면 프로그램은 오류 메시지를 내고 끝난다.",
      "evidence": [
        {
          "id": "ev_51d0…",
          "basis": "run"
        },
        {
          "id": "ev_9c1f…",
          "basis": "code"
        }
      ]
    },
    {
      "text": "이 동작을 정한 명세는 찾지 못했다.",
      "evidence": [],
      "unknown": "README.md를 끝까지 읽었고 종료 정책을 찾지 못했다. 다른 문서는 읽지 않았다."
    }
  ]
}
```

## REA에서 가져온 것

왼쪽 열은 [REA의 결과 저장 형식을 참고하기로 한 결정](01-rea-result-format.md)의 "참고할 부분"이다.

| REA의 방식 | Unfold Lens |
| --- | --- |
| `ev_`와 16진수 64자로 된 식별자 | 같은 모양을 쓴다. 계산 방법은 위에서 따로 정했다. |
| 결과와 함께 권위, 한계, 관측 범위, 미확인 사항을 보존 | 결과는 복사하지 않고 주소만 적는다. 한계는 `limits`에 적는다. 권위는 따로 두지 않고 `basis`가 대신한다. |
| 요약이 `parent_evidence_id`로 원본을 가리킴 | `from`이 근거에서 산출로 이어진다. 요약 레코드는 두지 않는다. |
| 풀리지 않은 질문을 별도 레코드로 둠 | 별도 레코드 대신 문장의 `unknown`과 `against`에 적는다. |
| 원본이 완전한지, 끝까지 읽었는지를 따로 표시 | `limits`와 `unknown`에 적는다. 찾지 못한 것을 없다는 근거로 쓰지 않는다. |
| 순서가 고정된 묶음 파일로 내보내기 | 두지 않는다. `.unfold-lens/` 디렉터리가 그 역할을 한다. |

## 아직 정하지 않은 것

- `at`의 세부 필드. 산출 레코드의 `environment`와 저장소 상대 경로의 POSIX 정규화는 [08 문서](08-execution-environments-and-runners.md)와 [11 문서](11-schemas-and-review-storage.md)에서 확정했고, 도구별 어댑터 필드는 어댑터를 만들 때 정한다. elk-rs 예제가 쓴 필드(`url`, `pointer`, 인자 배열로 적은 명령)는 그 예제에 한정된다.
- 설명 안에서 문장을 묶는 구조는 [13 문서](13-explanation-skills-and-explorer-api.md)에서 동작·기능 입구 + 하이브리드 구조로 확정했다.
- 코드가 바뀌지 않은 부분의 레코드를 다음 커밋에서 이어 쓰는 방법은 [14 문서](14-incremental-diff-and-windows-paths.md)에서 명시적 승계(copy-on-verify) + 실행 판정 비승계 안전선으로 확정했다.
- 형식의 판 번호(`schemaVersion`) 정책은 [11 문서](11-schemas-and-review-storage.md)에서 확정했다(비-레코드 영구 파일 필수, v1 레코드는 생략 시 v1 간주).
- 판정을 내린 주체(도구, 사람)를 적는 필드. 지금은 `from`과 `limits`로만 드러난다.
- Lean 증명에 특화된 표현. `proof`를 검증 연결의 대상으로 쓰는 것까지만 정했다.

## 확인하지 않은 것

- 이 형식으로 설명 파일을 만들어 보지 않았다. `index`와 `proof` 레코드도 실제 도구로 만들어 보지 않았다.
- REA가 식별자를 계산하는 방법.
