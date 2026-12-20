# 구현 계획과 진행 기록

현재 작업의 기준은 [재작성 계획과 상태표](reconstruction.md#3-구현-순서와-인수-기준)다. [분석 CLI](../spec/analysis-cli.md)는 정적 조사·검토·실행과 조회를 분리한다. [언어별 지원과 검증 기록](language-transition.md)에서 실행 형식과 확인한 범위를 확인한다.

| 작업 | 확인할 결과 | 검증 근거 |
| --- | --- | --- |
| RW-01~03 | 항목을 독립적으로 식별한 뒤 관계와 원문을 저장하고 별도 CLI 프로세스로 다시 읽는다. | [출고 기준](reconstruction-baseline.md) · [첫 구현 작업](reconstruction-checks.md#1-첫-구현-작업) |
| RW-04~05 | 소스 변경·절차 정의와 수행 기록을 구분하고 근거를 적용할 판본과 조건을 대조한다. | [언어별 지원과 검증 기록](language-transition.md) |
| RW-06~07 | 개발 진행과 검증 커버리지, 성능 측정과 요구별 판정을 대조한다. | [검토 계획과 입력](../spec/evaluation-input.md) · [출고 사례 결과](reconstruction-progress.md) |
| RW-08~09 | CLI·웹·스킬의 조회 범위와 공개 규약을 일치시키고 자체 분석으로 검증한다. | [인수 시험](reconstruction-checks.md) · [구현 및 검증 기록](reconstruction-progress.md) |

[요구사항별 담당 작업과 시험](../spec/reconstruction-requirements.md)을 통해 각 조건을 추적한다. 운영체제별 실환경 검증은 [크로스 OS·CI 계획](cross-os-and-ci-plan.md)에서 확인한다.

## 설계와 구현 이력

M1~M6 문서는 당시의 설계와 검증 이력이다. 현재 CLI 사용 범위는 [분석 명령](../spec/analysis-cli.md)에 정리한다.

- [M1 코어](M1-monorepo-and-core.md) · [M2 저장소](M2-store-and-cli.md) · [M3 실행기와 수집기](M3-runners-toolchains-and-adapters.md)
- [M4 탐색기와 설명](M4-explorer-api-and-skills.md) · [M5 변경 분석](M5-incremental-diff-and-dogfooding.md) · [M6 후속 확장](M6-stage2-extensions.md)
