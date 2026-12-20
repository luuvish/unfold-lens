# 증분 승계, 통합 diff 스키마와 Windows 경로 제한 대응 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. `@unfold-lens/incremental`, `unfold-lens diff`, Windows 긴 경로 처리와 `cacheRoot` 우회는 아직 구현하지 않았다. |
| 해소한 미결 결정 | `OD-11`, `OD-12` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **커밋 간 미변경 레코드 재사용은 명시적 승계(copy-on-verify)와 커밋별 불변 분리로 처리한다(`OD-11a`).**
   - 새 커밋 분석 시 `git diff --name-status <base> <head>`와 파일 blob 해시, 심볼·줄 범위, `specId`/`specRevision`을 대조한다.
   - 미변경 `code`·`doc` 레코드와 정적 연결(`reusable`)은 이전 커밋 디렉터리를 직접 참조하지 않고 새 커밋의 `commit: head` 레코드로 재발행·승계 후보로 제시한다.
   - 변경된 원본을 가리키는 연결은 `outdated`, 삭제된 원본을 가리키는 연결은 `orphaned`로 표시한다.
   - **비승계 안전선:** 파일이 바뀌지 않았더라도 실행 관찰(`observation`)과 검증 판정(`verdict`)은 간접 의존성·빌드 설정 변화로 결과가 달라질 수 있으므로 새 커밋의 확인 판정(`confirmed`)으로 자동 승계하지 않는다.
2. **연결 노후화(`reusable`/`outdated`/`orphaned`) 판별은 `@unfold-lens/incremental`이 전담한다(`OD-11b`).**
   - 단일 커밋 순수 코어(`@unfold-lens/core`)는 동일 커밋 정합성 계산에만 집중하고, 두 커밋 비교 노후화 판별과 `annotate` 승계 보조는 `@unfold-lens/incremental`에 격리한다.
3. **Windows 260자 경로 제한(`MAX_PATH`)은 전체 커밋 해시 규칙을 유지한 채 3단계로 대응한다(`OD-12a`).**
   - `.unfold-lens/`의 전체 커밋 해시 규칙([03 문서](03-target-constraints.md))과 POSIX 경로 결정성은 그대로 유지한다.
   - Windows에서는 ① `doctor`가 레지스트리 `LongPathsEnabled` 상태를 진단하고 ② `@unfold-lens/store`가 긴 경로 API(`\\?\`)를 지원하며 ③ 경로가 가장 깊어지는 재생성 캐시(`env/`, `build/`)는 `.unfold-lens/config/env.json`의 `cacheRoot`로 짧은 외부 작업 경로(예: `%LOCALAPPDATA%\unfold-lens\work\<repoHash>`)에 우회할 수 있게 한다.
4. **커밋 비교와 플랫폼 비교는 단일 `unfold-lens diff` 명령과 통합 `DiffResult` 스키마로 제공한다(`OD-12b`).**
   - `schemaVersion: "unfold-lens/diff/1"`을 사용하며 `mode: 'commit' | 'platform'`으로 구분한다([06-incremental-and-safety.md](../spec/06-incremental-and-safety.md) 3절).

## 기존 문서에 반영한 정합 사항

- [05-record-format.md](05-record-format.md): "아직 정하지 않은 것" 중 커밋 간 레코드 재사용과 설명 묶음 구조가 각각 본 문서와 [13 문서](13-explanation-skills-and-explorer-api.md)에서 확정됐음을 기록했다.
- [03-data-and-schema.md](../spec/03-data-and-schema.md): `EnvConfigFile`에 선택 필드 `cacheRoot?: string`을 추가했다.
- [06-incremental-and-safety.md](../spec/06-incremental-and-safety.md): `OD-11`, `OD-12` 확정 내용을 반영해 문서를 `확정` 상태로 전환했다.
