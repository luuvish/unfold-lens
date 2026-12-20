import {
  CorruptionError,
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  UnfoldLensError,
} from '@unfold-lens/core';
import type {
  AnnotateResult,
  CollectResult,
  DoctorResult,
  ExplainResult,
  ExportResult,
  ImportResult,
  InitResult,
  RunReviewResult,
} from '@unfold-lens/app';
import type { WriteStaticReportResult } from '@unfold-lens/explorer';
import type { CliCommandName } from './parse.js';

export const CLI_VERSION = '0.1.0';

/** `--json` 모드에서 `stdout`에 단일 유효 JSON 객체만 출력하기 위한 직렬화기 (`UL-CLI-006`). */
export function formatJson(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function formatHelp(topic?: CliCommandName): string {
  if (topic === undefined) {
    return [
      `unfold-lens v${CLI_VERSION} — 코드·실행·명세 양방향 완결성 검토 및 근거 기반 설명 CLI`,
      '',
      '사용법:',
      '  unfold-lens <command> [options]',
      '',
      '하위 명령:',
      '  analysis   항목·관계 기반 분석, 검토, 결과 조회와 비교 (analysis --help)',
      '  init       .unfold-lens/ 디렉터리 및 .gitignore(*) 초기화',
      '  doctor     git 상태, 언어·도구체인, Runner, 전역 캐시, Windows LongPaths 점검',
      '  collect    대상 커밋에서 L1 정적 또는 L3/L4 동적·증명 근거 레코드 수집',
      '  export     지정 커밋의 records/·runs/를 ImportManifest(SHA-256) 번들로 반출',
      '  import     외부 반출 번들 무결성 검증 후 .unfold-lens/에 반입',
      '  annotate   동작(behavior), 연결(link), 탐색 범위(search), 판정(verdict) 등록·갱신·철회',
      '  review     양방향 완결성·conformance·conflict·issues 결정적 계산',
      '  explain    설명 JSON 기계 검증(--validate) 또는 초안 생성(--scaffold)',
      '  diff       두 커밋(--base/--head) 또는 두 플랫폼(--platforms) 간 차이 비교',
      '  report     공유 ExplorerViewModel 기반 정적 리포트(HTML/Markdown) 생성',
      '  serve      로컬 127.0.0.1 읽기 전용 HTTP JSON API(/api/v1) 서버 실행',
      '',
      '공통 플래그:',
      '  --target <path>       대상 git 저장소 루트 (기본: 현재 작업 디렉터리)',
      '  --commit <sha|rev>    대상 커밋 리비전 (기본: HEAD)',
      '  --profile <name>      config/env.json 환경 프로필 이름',
      '  --json                stdout에 단일 유효 JSON만 출력 (로그·경고·오류는 stderr)',
      '  --quiet               stderr 진행 로그 억제',
      '  --non-interactive     비대화형 실행 (TTY가 아니면 자동 활성)',
      '  -h, --help            도움말 출력',
      '  -v, --version         버전 출력',
      '',
      '종료 코드:',
      '  0  정상 완료 (기본 review는 issues/fail 보고 시에도 0)',
      '  1  일반 오류 / 잘못된 인자',
      '  2  대상 무결성 위반 (IntegrityError — 파일 미복원 중단)',
      '  3  데이터·스키마·무결성 해시 위반 (SchemaError / CorruptionError)',
      '  4  검토·설명 게이트 실패 (review --strict, explain --validate)',
      '  5  환경·도구·Runner 부재 (ToolUnavailableError / EnvironmentError)',
      '',
    ].join('\n');
  }

  const commandUsage: Record<CliCommandName, readonly string[]> = {
    analysis: [
      '사용법: unfold-lens analysis <작업> [--target <path>] [--json]',
      '  scan [--commit <rev>] [--base <결과 ID>]  Git 원문을 정적으로 분석해 별도 결과 저장',
      '  list                                      저장된 결과 ID 목록',
      '  show --result <결과 ID> [--item <항목 ID>|--find <검색어>] [--format html|markdown]',
      '  apply --result <결과 ID> --input <json>    관계 검토, 수행 기록과 계획 반입',
      '  attach --result <결과 ID> --input <json>   collect --json으로 기록한 시험 연결',
      '  diff --base <이전 결과 ID> --result <새 결과 ID>',
      '  migrate --input <review-input.json>       1차 검토 입력의 복사본을 변환',
    ],
    init: [
      '사용법: unfold-lens init [--force-config] [--target <path>] [--json]',
      '설명: .unfold-lens/ 디렉터리, .gitignore(*), 기본 config/env.json을 초기화하고 진입점을 감지한다.',
    ],
    doctor: [
      '사용법: unfold-lens doctor [--profile <name>] [--target <path>] [--commit <rev>] [--json]',
      '설명: git 상태, 감지된 언어·선언 파일, Runner·ToolchainProvider, 전역 도구 캐시, Windows LongPathsEnabled를 진단한다.',
    ],
    collect: [
      '사용법: unfold-lens collect [--level L1|L3|L4] [--scenario <name>] [--save-scenario] [--path <dir,...>] [--profile <name>] [--adapter <name>] [--timeout <ms>] [--behavior <id>] [--target <path>] [--commit <rev>] [--json] [-- <command...>]',
      '설명: 깨끗한 git 작업 트리에서 정적(L1) 또는 동적·증명(L3/L4) 근거 레코드를 수집한다. -- <command...>로 즉석 실행 시나리오를 실행할 수 있다.',
    ],
    export: [
      '사용법: unfold-lens export --out <dir> [--platform <p>] [--scenario <name>] [--target <path>] [--commit <rev>] [--json]',
      '설명: 지정 커밋의 레코드와 참조 runs/ 산출물을 ImportManifest(SHA-256) 번들로 반출한다.',
    ],
    import: [
      '사용법: unfold-lens import <bundle-path> [--dry-run] [--target <path>] [--commit <rev>] [--json]',
      '설명: 외부 번들의 커밋·recordId·SHA-256·경로 무결성을 검증한 뒤 .unfold-lens/에 반입한다.',
    ],
    annotate: [
      '사용법:',
      '  unfold-lens annotate --from-file <json> [--upsert|--replace]',
      '  unfold-lens annotate behavior --id <slug> --label <text> [--condition <text>] [--origin-kind doc|code|test|manual] [--origin-record <id>] [--origin-note <text>] [--upsert|--replace] | --remove <id>',
      '  unfold-lens annotate link --behavior <id> --kind specification|implementation|observation|check|verification --target-id <recordId> --confidence confirmed|inferred --evidence <id,...> --reason <text> [--id <linkId>] [--upsert|--replace] | --remove <linkId>',
      '  unfold-lens annotate search --kind spec|impl --behavior <id> --planned <s,...> --inspected <s,...> --state complete|partial|failed [--upsert|--replace] | --remove <behaviorId>',
      '  unfold-lens annotate verdict --criterion-kind test|parity|specification [--criterion-label <text>|--spec <docId>] --condition <text> --evidence <id,...> --outcome pass|fail|not-run [--definition <codeId>] [--platform <p>] [--from <id>]',
      '  unfold-lens annotate doc --path <posix-path> [--lines <start-end>] [--section <text>] [--spec-id <id>] [--spec-revision <n>] [--url <url>]',
    ],
    review: [
      '사용법: unfold-lens review [--behavior <id>] [--spec <docId>] [--status <filter>] [--strict] [--compact] [--target <path>] [--commit <rev>] [--json]',
      '설명: 저장된 레코드와 검토 입력으로 양방향 완결성을 결정적으로 계산한다. --strict는 issues/conformance fail/conflict 시 종료 코드 4를 반환하며, --compact는 미연결 근거 레코드를 출력에서 생략한다.',
    ],
    explain: [
      '사용법: unfold-lens explain (--validate | --scaffold) [--name <slug>] [--title <text>] [--behavior <id>] [--target <path>] [--commit <rev>] [--json]',
      '설명: 설명 JSON의 근거·basis·commit 일치를 기계 검증하거나 ReviewOutput 기반 초안을 생성한다.',
    ],
    diff: [
      '사용법:',
      '  unfold-lens diff --base <rev> --head <rev> [--target <path>] [--json]',
      '  unfold-lens diff --platforms <a,b> [--commit <rev>] [--target <path>] [--json]',
      '설명: 두 커밋 또는 두 플랫폼 간 동작·판정·노후화 차이를 비교한다.',
    ],
    report: [
      '사용법: unfold-lens report [--format html|md] [--out <dir>] [--all-evidence] [--target <path>] [--commit <rev>] [--json]',
      '설명: 공유 ExplorerViewModel로 오프라인 자체 완결 HTML 또는 Markdown 정적 리포트를 생성한다. 대량 미연결 정적 레코드까지 모두 포함하려면 --all-evidence를 지정한다.',
    ],
    serve: [
      '사용법: unfold-lens serve [--host 127.0.0.1] [--port 4310] [--target <path>] [--commit <rev>] [--json]',
      '설명: 읽기 전용 GET /api/v1 탐색 HTTP 서버를 실행한다.',
    ],
  };

  return `${commandUsage[topic].join('\n')}\n`;
}

export function formatInitResult(result: InitResult): string {
  const lines: string[] = [
    `초기화 완료: ${result.lensRoot}`,
    `  .gitignore: ${result.gitignorePath}`,
    `  config/env.json: ${result.envConfigPath}${result.envConfigWritten ? ' (생성/갱신됨)' : ' (기존 유지)'}`,
    `  커밋: ${result.commit ?? '(HEAD 없음)'}`,
    `  감지된 언어: ${result.detectedLanguages.map(l => l.language).join(', ') || '없음'}`,
    `  진입점: ${result.entryPoints.join(', ') || '없음'}`,
  ];
  return `${lines.join('\n')}\n`;
}

export function formatDoctorResult(result: DoctorResult): string {
  const lines: string[] = [
    `Unfold Lens 환경 진단 (${result.targetRoot}) — 전체 상태: ${result.overallStatus}`,
    '',
  ];
  for (const check of result.checks) {
    lines.push(`  [${check.status.toUpperCase()}] ${check.name}: ${check.detail}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatCollectResult(result: CollectResult): string {
  const kindsSummary =
    Object.entries(result.recordsByKind)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([kind, count]) => `${kind}=${count}`)
      .join(', ') || '없음';
  const lines: string[] = [
    `수집 완료 (수준: ${result.level}, 커밋: ${result.commit.slice(0, 12)}, 플랫폼: ${result.platform})`,
    `  Runner: ${result.runner} | Toolchain: ${result.toolchain.provider}`,
    `  사용 어댑터: ${result.adaptersUsed.join(', ') || '없음'}`,
    `  저장 레코드 (${result.recordIds.length}건): ${kindsSummary}`,
    `  동작 후보(suggested): ${result.suggestedBehaviorsCount}건 | 구현 탐색 기록: ${result.implementationSearchesCount}건`,
  ];
  if (result.scenariosExecuted.length > 0) {
    lines.push(
      `  실행 시나리오: ${result.scenariosExecuted.join(', ')}${result.targetRuntimeFailures > 0 ? ` (대상 실행 실패 ${result.targetRuntimeFailures}건 — 정상 관찰 기록됨)` : ''}`,
    );
  }
  if (result.limits.length > 0) {
    lines.push('  관측 한계 (limits):');
    for (const lim of result.limits) {
      lines.push(`    - ${lim}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function formatExportResult(result: ExportResult): string {
  const lines: string[] = [
    `반출 완료: ${result.outDir}`,
    `  커밋: ${result.commit}`,
    `  매니페스트: ${result.manifestPath}`,
    `  레코드: ${result.recordsCount}건 | 산출물: ${result.artifactsCount}건 | 플랫폼: ${result.platforms.join(', ') || '없음'}`,
  ];
  if (result.warnings.length > 0) {
    lines.push(`  비밀 패턴 경고: ${result.warnings.length}건 (stderr 확인)`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatImportResult(result: ImportResult): string {
  const lines: string[] = [
    `${result.dryRun ? '반입 사전 검증 완료 (dry-run)' : '반입 완료'}: ${result.bundleDir}`,
    `  커밋: ${result.commit}`,
    `  레코드: ${result.recordsCount}건 | 산출물: ${result.artifactsCount}건`,
  ];
  if (result.warnings.length > 0) {
    lines.push(`  비밀 패턴 경고: ${result.warnings.length}건 (stderr 확인)`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatAnnotateResult(result: AnnotateResult): string {
  if (result.kind === 'from-file') {
    const s = result.summary;
    return [
      `일괄 등록 완료 (${result.filePath}, 커밋: ${result.commit.slice(0, 12)})`,
      `  behaviors: +${s.behaviors.added} / ~${s.behaviors.updated} / =${s.behaviors.unchanged}`,
      `  links: +${s.links.added} / ~${s.links.updated} / =${s.links.unchanged}`,
      `  specificationSearches: +${s.specificationSearches.added} / ~${s.specificationSearches.updated} / =${s.specificationSearches.unchanged}`,
      `  implementationSearches: +${s.implementationSearches.added} / ~${s.implementationSearches.updated} / =${s.implementationSearches.unchanged}`,
      ...(result.docsAdded && result.docsAdded.length > 0
        ? [`  docs (불변 레코드 추가): +${result.docsAdded.length}`]
        : []),
      ...(result.verdictsAdded.length > 0
        ? [`  verdicts (불변 레코드 추가): +${result.verdictsAdded.length}`]
        : []),
      '',
    ].join('\n');
  }
  if (result.kind === 'search') {
    return `annotate search (${result.axis}) [${result.action}]: ${result.behaviorId} (${result.commit.slice(0, 12)})\n`;
  }
  return `annotate ${result.kind} [${result.action}]: ${result.id} (${result.commit.slice(0, 12)})\n`;
}

export function formatReviewResult(result: RunReviewResult): string {
  const { review } = result;
  const lines: string[] = [
    `완결성 검토 결과 (커밋: ${review.commit.slice(0, 12)}, 동작: ${review.behaviors.length}/${result.totalBehaviors}, 문제: ${review.issues.length}건)`,
    '',
  ];

  if (review.behaviors.length === 0) {
    lines.push('  (표시할 동작이 없다)');
  } else {
    for (const b of review.behaviors) {
      const confStr =
        b.conformanceConflicts.length > 0
          ? `conflict(${b.conformanceConflicts.length})`
          : b.conformance.length === 0
            ? 'none'
            : b.conformance
                .map(c => `${c.outcome}${c.platform ? `@${c.platform}` : ''}`)
                .join(',');
      const testParity = b.verifications.filter(v => v.criterion.kind !== 'specification');
      const tpStr =
        testParity.length > 0
          ? testParity.map(v => `${v.criterion.kind}:${v.outcome}`).join(',')
          : 'none';
      const checksStr =
        b.checks.length > 0 ? b.checks.map(c => c.state).join(',') : 'none';
      lines.push(
        `  - ${b.id} (${b.label}) | spec=${b.specification} | impl=${b.implementation} | checks=${checksStr} | test/parity=${tpStr} | conformance=${confStr}`,
      );
    }
  }

  if (review.bySpecification.length > 0) {
    lines.push('');
    lines.push(`명세 역방향 색인 (bySpecification: ${review.bySpecification.length}건):`);
    for (const spec of review.bySpecification) {
      const bIds = Array.from(new Set(spec.links.map(l => l.behaviorId))).join(', ');
      lines.push(`  - ${spec.specificationId.slice(0, 15)} -> [${bIds}]`);
    }
  }

  if (review.issues.length > 0) {
    lines.push('');
    lines.push(`검토 문제 (issues: ${review.issues.length}건):`);
    for (const issue of review.issues) {
      lines.push(`  - ${issue.linkId}: ${issue.problem}`);
    }
  }

  if (result.strict && result.strictFailed) {
    lines.push('');
    lines.push('STRICT 게이트 실패: issues, conformance fail, 또는 conformance conflict가 감지됐다.');
  }

  return `${lines.join('\n')}\n`;
}

export function formatExplainResult(result: ExplainResult): string {
  if (result.mode === 'scaffold') {
    const lines = [
      `설명 초안 생성 완료: ${result.path}`,
      `  커밋: ${result.commit.slice(0, 12)} | 이름: ${result.name} | 제목: ${result.explanation.title}`,
      `  검증 상태: ${result.ok ? 'OK' : `위반 ${result.violations.length}건`} | 경고: ${result.warnings.length}건`,
    ];
    return `${lines.join('\n')}\n`;
  }

  const lines: string[] = [
    `설명 기계 검증 결과 (커밋: ${result.commit.slice(0, 12)}, 파일: ${result.files.length}건, 상태: ${result.ok ? 'OK' : 'FAIL'})`,
  ];
  for (const file of result.files) {
    lines.push(
      `  - ${file.name} (${file.title}): ${file.ok ? 'OK' : `위반 ${file.violations.length}건`} / 경고 ${file.warnings.length}건`,
    );
    for (const v of file.violations) {
      lines.push(`      [VIOLATION] ${v.path} (${v.code}): ${v.message}`);
    }
    for (const w of file.warnings) {
      lines.push(`      [WARN] ${w.path} (${w.code}): ${w.message}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

export function formatDiffResult(
  result:
    | {
        readonly mode: 'commit';
        readonly baseCommit: string;
        readonly headCommit: string;
        readonly addedBehaviors: readonly string[];
        readonly removedBehaviors: readonly string[];
        readonly statusTransitions: readonly {
          readonly behaviorId: string;
          readonly axis: string;
          readonly before: string;
          readonly after: string;
        }[];
        readonly conformanceRegressions: readonly {
          readonly behaviorId: string;
          readonly specificationId: string;
          readonly condition: string;
          readonly platform?: string;
          readonly before: string;
          readonly after: string;
        }[];
        readonly linkStaleness: readonly {
          readonly linkId: string;
          readonly behaviorId: string;
          readonly state: string;
          readonly reason: string;
        }[];
      }
    | {
        readonly mode: 'platform';
        readonly commit: string;
        readonly platforms: readonly string[];
        readonly behaviors: readonly { readonly behaviorId: string; readonly divergent: boolean }[];
        readonly divergentBehaviorIds: readonly string[];
      },
): string {
  if (result.mode === 'commit') {
    const lines = [
      `커밋 비교: ${result.baseCommit.slice(0, 12)} -> ${result.headCommit.slice(0, 12)}`,
      `  추가 동작: ${result.addedBehaviors.join(', ') || '없음'}`,
      `  제거 동작: ${result.removedBehaviors.join(', ') || '없음'}`,
      `  상태 전이: ${result.statusTransitions.length}건`,
      `  명세 부합 후퇴: ${result.conformanceRegressions.length}건`,
      `  연결 노후화: ${result.linkStaleness.length}건`,
    ];
    for (const t of result.statusTransitions) {
      lines.push(`    - [transition] ${t.behaviorId} (${t.axis}): ${t.before} -> ${t.after}`);
    }
    for (const r of result.conformanceRegressions) {
      lines.push(
        `    - [regression] ${r.behaviorId} (${r.condition}${r.platform ? `, ${r.platform}` : ''}): ${r.before} -> ${r.after}`,
      );
    }
    for (const s of result.linkStaleness) {
      lines.push(`    - [${s.state}] ${s.linkId} (${s.behaviorId}): ${s.reason}`);
    }
    return `${lines.join('\n')}\n`;
  }

  const lines = [
    `플랫폼 비교 (커밋: ${result.commit.slice(0, 12)}, 플랫폼: ${result.platforms.join(', ')})`,
    `  전체 동작: ${result.behaviors.length}건 | 분기(divergent) 동작: ${result.divergentBehaviorIds.length}건`,
  ];
  for (const id of result.divergentBehaviorIds) {
    lines.push(`    - [divergent] ${id}`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatReportWrittenResult(
  commit: string,
  written: WriteStaticReportResult,
): string {
  const lines = [
    `정적 리포트 생성 완료: ${written.reportPath}`,
    `  커밋: ${commit.slice(0, 12)} | 형식: ${written.format} | 크기: ${written.byteLength} bytes`,
  ];
  if (written.warnings.length > 0) {
    lines.push(`  비밀 패턴 경고: ${written.warnings.length}건 (stderr 확인)`);
  }
  return `${lines.join('\n')}\n`;
}

export function formatErrorForStderr(error: unknown): string {
  if (error instanceof IntegrityError) {
    const lines = [`[INTEGRITY_ERROR] ${error.message}`];
    if (error.changedPaths && error.changedPaths.length > 0) {
      lines.push(`  변경된 경로 (자동 복원하지 않음): ${error.changedPaths.join(', ')}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if (error instanceof CorruptionError) {
    const lines = [`[CORRUPTION_ERROR] ${error.message}`];
    if (error.path) lines.push(`  경로: ${error.path}`);
    return `${lines.join('\n')}\n`;
  }
  if (error instanceof SchemaError) {
    const lines = [`[SCHEMA_ERROR] ${error.message}`];
    if (error.path) lines.push(`  경로: ${error.path}`);
    if (error.violations && error.violations.length > 0) {
      for (const v of error.violations) lines.push(`  - ${v}`);
    }
    return `${lines.join('\n')}\n`;
  }
  if (error instanceof ToolUnavailableError) {
    return `[TOOL_UNAVAILABLE] ${error.message}${error.tool ? ` (tool: ${error.tool})` : ''}\n`;
  }
  if (error instanceof UnfoldLensError) {
    return `[${error.code}] ${error.message}\n`;
  }
  return `[ERROR] ${error instanceof Error ? error.message : String(error)}\n`;
}
