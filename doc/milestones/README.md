# 구현 계획과 진행 기록

## 현재 계획

[재작성 구현 계획](reconstruction.md)의 첫 CLI 목표를 달성했다. [구현 및 검증 기록](reconstruction-progress.md)에서 실제 시험과 미지원 범위를 확인한다. [재작성 전 기준](reconstruction-baseline.md), [인수 시험](reconstruction-checks.md), [1차 검토 입력 이전과 복귀](reconstruction-legacy.md)를 함께 추적한다.

| 순서 | 확인할 결과 |
| --- | --- |
| RW-01~03 | [기준 자료와 첫 구현 작업](reconstruction-checks.md#1-첫-구현-작업)을 준비하고 항목·관계와 근거를 저장한 뒤 별도 CLI 프로세스로 다시 읽는다. |
| RW-04~05 | 구조·변경 영향과 검증 의무·절차·수행·판정을 대조한다. 두 작업은 RW-03 이후에 나누어 진행할 수 있다. |
| RW-06~07 | 기획 대비 개발 진행과 검증 커버리지, 성능 요구조건과 측정 결과를 설명한다. |
| RW-08~09 | 현황판·사용자 도구를 통합하고 [기존 자료 이전과 복귀](reconstruction-checks.md#4-기존-자료와-공개-규약의-전환)를 검증한다. |

아래 M1~M6의 실적은 [1차 명세](../spec/README.md#기존-구현의-명세)와 설계 결정 `00`~`15`를 기준으로 기록한 것이다. 재작성 작업의 선행 조건과 진척은 [작업별 상태표](reconstruction.md#3-구현-순서와-인수-기준)에서 별도로 관리한다.

## 1차 구현의 마일스톤 의존 흐름

```mermaid
flowchart LR
  M1["M1. 모노레포 전환 &\n코어·플러그인 SDK"]
  M2["M2. Store·무결성 &\n기본 CLI"]
  POC["사전 PoC\n(Docker / uv / mise)"]
  M3["M3. Runner·도구체인 &\n1차 언어 수집기"]
  M4["M4. 탐색 API·정적 리포트 &\n에이전트 스킬"]
  M5["M5. 증분 분석·diff &\n자기 적용(Dogfooding)"]
  M6["M6. 2차 확장\n(remote/vm · A2UI · SEA)"]

  M1 --> M2
  M2 --> POC --> M3
  M2 --> M4
  M3 --> M5
  M4 --> M5
  M5 --> M6
```

## 1차 구현과 후속 확장 현황

| 마일스톤 | 문서 | 상태 | 선행 | 핵심 패키지 / 자산 |
| :---: | --- | :---: | :---: | --- |
| **M1** | [모노레포 전환, 코어 완성 및 플러그인 SDK](M1-monorepo-and-core.md) | 완료 | 없음 | 루트 `npm` workspaces, `@unfold-lens/core`, `@unfold-lens/plugin-sdk` |
| **M2** | [저장소·무결성 계층과 기본 CLI](M2-store-and-cli.md) | 완료 | M1 | `@unfold-lens/store`, `@unfold-lens/app`, `unfold-lens` (CLI) |
| **M3** | [실행 백엔드, 도구체인, 플러그인 로더와 1차 수집기](M3-runners-toolchains-and-adapters.md) | 구현 완료 (macOS·Colima 검증 완료, 크로스 OS·CI 보류) | M2 (+사전 PoC) | `@unfold-lens/toolchains`, `@unfold-lens/runners`, `@unfold-lens/adapters` |
| **M4** | [설명 생성기, 탐색 HTTP API, 정적 리포트와 스킬](M4-explorer-api-and-skills.md) | 완료 | M2 | `@unfold-lens/explainer`, `@unfold-lens/explorer`, `skills/` 4종 |
| **M5** | [증분 분석, 통합 diff와 자기 적용(Dogfooding)](M5-incremental-diff-and-dogfooding.md) | 구현 완료 (102/102 `UL-*` 자동 검증 완료, 크로스 OS·CI 보류) | M3, M4 | `@unfold-lens/incremental`, Unfold Lens 자체 완결성 검토 |
| **M6** | [2차 확장: 원격 실행, A2UI, 추가 언어와 단일 바이너리](M6-stage2-extensions.md) | 미착수 | M5 | `remote`/`vm` Runner, `ViewModel → A2UI`, Node SEA, 6~22순위 언어 |
| **보류 계획** | [Linux · Windows · 크로스 OS · CI 검증 계획](cross-os-and-ci-plan.md) | 구현 보류 (계획 수립) | M3, M5 | Linux/Windows 실기, 네이티브 Docker/Podman, 3-OS CI 매트릭스 |

## 1차 계획의 운영 규칙

- 각 마일스톤 문서의 **작업 분해**와 **완료 기준**은 구현 중 진척에 따라 갱신하고, 완료 시 **진행 기록** 절에 실제 실행한 명령·커밋 해시·관측 결과를 남긴다([AGENTS.md](../../AGENTS.md)).
- 마일스톤을 진행하다가 명세 의미가 바뀌어야 할 경우, 코드를 임의로 어긋나게 두지 않고 [doc/decisions/](../decisions/)에 결정을 남긴 뒤 [doc/spec/](../spec/README.md)의 해당 `UL-*` 판본을 올린다.
- **M3 착수 전 PoC 게이트**: [M3 문서](M3-runners-toolchains-and-adapters.md#사전-poc-게이트-m3-착수-전-필수-확인)의 Docker `:ro`+`:rw`·예외 오버레이, `uv`+`PYTHONDONTWRITEBYTECODE=1`, `mise exec` 실동작 검증을 통과한 뒤 M3 구현에 들어간다.
