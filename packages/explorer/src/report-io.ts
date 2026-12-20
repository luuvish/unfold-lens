import { randomUUID } from 'node:crypto';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { SchemaError } from '@unfold-lens/core';
import { toFsPath, type SecretWarning } from '@unfold-lens/store';
import { scanReportSecrets } from './report-html.js';

export type ReportFormat = 'html' | 'md';

export interface WriteStaticReportResult {
  readonly outDir: string;
  readonly reportPath: string;
  readonly format: ReportFormat;
  readonly byteLength: number;
  readonly warnings: readonly SecretWarning[];
}

function resolveReportTarget(
  outDirOrFile: string,
  format: ReportFormat,
): { readonly outDir: string; readonly reportPath: string } {
  const resolved = path.resolve(outDirOrFile);
  const lower = resolved.toLowerCase();
  const isExplicitFile =
    (format === 'html' && (lower.endsWith('.html') || lower.endsWith('.htm'))) ||
    (format === 'md' && (lower.endsWith('.md') || lower.endsWith('.markdown')));

  if (isExplicitFile) {
    return {
      outDir: path.dirname(resolved),
      reportPath: resolved,
    };
  }
  return {
    outDir: resolved,
    reportPath: path.join(resolved, format === 'html' ? 'index.html' : 'report.md'),
  };
}

/**
 * 정적 HTML/Markdown 리포트를 지정 출력 디렉터리(또는 파일 경로)에 원자적으로 기록하고
 * 비밀 토큰 패턴 경고를 반환한다 (`UL-UI-005`, `UL-SAFE-002`).
 */
export async function writeStaticReport(
  outDirOrFile: string,
  format: ReportFormat,
  content: string,
): Promise<WriteStaticReportResult> {
  if (typeof outDirOrFile !== 'string' || outDirOrFile.trim().length === 0) {
    throw new SchemaError('Report output path must be a non-empty string', { path: 'out' });
  }
  if (format !== 'html' && format !== 'md') {
    throw new SchemaError(`Unsupported report format '${String(format)}' (expected 'html' or 'md')`, {
      path: 'format',
    });
  }

  const { outDir, reportPath } = resolveReportTarget(outDirOrFile, format);
  await mkdir(toFsPath(outDir), { recursive: true });

  const tmpPath = path.join(
    outDir,
    `.${path.basename(reportPath)}.tmp-${process.pid}-${randomUUID()}`,
  );
  const bytes = Buffer.from(content, 'utf8');
  try {
    await writeFile(toFsPath(tmpPath), bytes);
    await rename(toFsPath(tmpPath), toFsPath(reportPath));
  } catch (err) {
    await unlink(toFsPath(tmpPath)).catch(() => undefined);
    throw err;
  }

  const warnings = scanReportSecrets(content, reportPath);
  return {
    outDir,
    reportPath,
    format,
    byteLength: bytes.byteLength,
    warnings,
  };
}
