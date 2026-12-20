# 멀티 패키지 모노레포, npm 워크스페이스와 배포 형태 결정

| 항목 | 내용 |
| --- | --- |
| 상태 | 확정된 결정 |
| 결정일 | 2026-12-20 |
| 구현 상태 | 없음. 현재 저장소는 단일 루트 `package.json`([package.json](../../package.json))에 잠금 파일 없이 초기 코어(`src/record.ts`, `src/review-core.ts`)만 두고 있으며, 워크스페이스 전환과 패키지 분할은 구현 단계에서 수행한다. |
| 해소한 미결 결정 | `OD-01` ([명세 총람](../spec/README.md#4-전체-미결-결정-목록-od-)) |

## 결정

1. **멀티 패키지 모노레포 구조를 채택한다(`OD-01a`).** [전체 시스템 아키텍처](../spec/01-system-architecture.md)가 정의한 계층(`core`, `store`, `toolchains`, `runners`, `adapters`, `explainer`, `incremental`, `app`, `explorer`, `cli`)을 `packages/` 아래 독립 패키지로 분리해, 정적 의존성 허용 행렬을 패키지 경계에서 구조적으로 강제한다.
2. **패키지 관리자는 `npm`(npm workspaces)을 사용하고 `package-lock.json`을 커밋한다(`OD-01b`).** Node.js 설치 시 기본 포함되므로 macOS, Linux, Windows `amd64`/`arm64` 호스트 어디서나 추가 도구 없이 동일한 잠금 파일로 재현 설치(`npm ci`)할 수 있다.
3. **1차 배포 형태는 Node.js 24+ 기반의 순수 ESM/TypeScript npm 패키지로 한다(`OD-01c`).** Unfold Lens 본체는 플랫폼별 네이티브 애드온(`.node`)에 의존하지 않으므로 단일 배포물로 6개 호스트 플랫폼을 지원한다. Node SEA(Single Executable Application) 같은 단일 실행 바이너리 배포는 2차 선택 과제로 둔다.

## 결정이 뜻하는 것

- **의존성 경계 강제**: `@unfold-lens/core`는 내부 워크스페이스 의존성이 0개이며 `node:crypto` 외의 Node I/O 모듈을 쓰지 않는다. `@unfold-lens/explorer`의 `package.json`에는 `@unfold-lens/runners`·`@unfold-lens/adapters`가 들어가지 않으므로 읽기 전용 경계가 패키지 수준에서 보장된다.
- **UI 분리 유연성**: 추후 `OD-10`에서 인터랙티브 탐색 화면의 프레임워크나 A2UI 도입을 결정하더라도 UI 전용 의존성이 `@unfold-lens/explorer` 패키지에 격리돼 코어·CLI에 번지지 않는다.
- **런타임 의존성 최소화**: 본체 패키지(`core`, `store`, `runners`, `cli` 등)는 Node.js 24+ 표준 모듈을 우선 사용하고 외부 런타임 의존성을 최소화한다.

## 패키지 배치 기준

```text
packages/
├─ core/          # @unfold-lens/core
├─ plugin-sdk/    # @unfold-lens/plugin-sdk ([15 문서](15-pre-implementation-spec-hardening.md)에서 추가)
├─ store/         # @unfold-lens/store
├─ toolchains/    # @unfold-lens/toolchains
├─ runners/       # @unfold-lens/runners
├─ adapters/      # @unfold-lens/adapters
├─ explainer/     # @unfold-lens/explainer
├─ incremental/   # @unfold-lens/incremental
├─ app/           # @unfold-lens/app
├─ explorer/      # @unfold-lens/explorer
└─ cli/           # unfold-lens (CLI 실행 진입 패키지)
```

- **빌드 전략 보강 ([15 문서](15-pre-implementation-spec-hardening.md)):** Node.js 24+의 `node_modules/` 내 `.ts` 타입 스트리핑 제한에 대응해 TypeScript Project References(`composite: true`)와 `tsc -b`로 각 패키지의 `dist/*.js`·`dist/*.d.ts`를 생성하고 `package.json#exports`가 `dist/`를 가리키게 한다.

## 아직 정하지 않은 것

- npm 공개 레지스트리 스코프(`@unfold-lens/*`)의 실제 등록 가능 여부 및 배포 시 내부 패키지를 함께 공개할지 번들해 `unfold-lens` 단일 패키지로 배포할지(구현·릴리스 단계에서 확인).
- 2차 단일 실행 바이너리(Node SEA 등)의 코드 서명·릴리스 파이프라인.
