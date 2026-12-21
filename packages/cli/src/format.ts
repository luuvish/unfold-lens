import {
  CorruptionError,
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  UnfoldLensError,
} from '@unfold-lens/core';
export const CLI_VERSION = '0.1.0';

/** `--json` 모드에서 `stdout`에 단일 유효 JSON 객체만 출력하기 위한 직렬화기 (`UL-CLI-006`). */
export function formatJson(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function formatHelp(): string {
  return [
    'Unfold Lens · 프로그램 상태 진단',
    '사용법  unfold-lens analysis <작업> [--target <Git 저장소>] [--json] [--non-interactive]',
    '',
    '  scan [--commit <rev>] [--base <이전 결과 ID>]  Git 원문 정적 분석',
    '  watch --branch <이름> [--base <ID>] [--once]   로컬 브랜치 커밋별 진단 갱신',
    '  list                                          저장된 결과 ID 목록',
    '  show --result <ID> [--item <항목 ID>|--find <검색어>|--group <묶음 ID>] [--format html|markdown]',
    '  apply --result <ID> --input <json>             검토한 관계와 계획·수행 근거 추가',
    '  diff --base <이전 ID> --result <현재 ID>      결과 비교',
    '  serve [--host 127.0.0.1] [--port <port>]      읽기 전용 웹과 /api/v1/results',
    '',
    '대상 프로그램을 실행하거나 수정하지 않습니다. scan은 GitHub Actions 설정과 Markdown·JavaScript·TypeScript·Rust·Lean·Python을 읽습니다.',
    '',
  ].join('\n');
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
