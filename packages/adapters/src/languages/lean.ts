import { mkdir, stat, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import {
  ToolUnavailableError,
  normalizePosixRelativePath,
  type Behavior,
  type CodeRecord,
  type ObservationRecord,
  type ProofRecord,
  type RunRecord,
} from '@unfold-lens/core';
import type {
  AdapterContext,
  AdapterDetection,
  ProofAdapter,
  ProofCollectionRequest,
  ProofCollectionResult,
  StaticAdapter,
  StaticCollectionRequest,
  StaticCollectionResult,
} from '@unfold-lens/plugin-sdk';
import {
  ImplementationSearchTracker,
  applyStaticFallbackProvenance,
  runStaticFallbackLadder,
} from '../fallback.js';
import {
  IMPLEMENTED_BY_OR_EXTERN_LIMIT,
  SORRY_AX_INCOMPLETE_LIMIT,
  createCodeRecord,
  createObservationRecord,
  createProofRecord,
  createRunRecord,
  dedupeLimits,
} from '../records.js';
import {
  allocateUniqueBehaviorId,
  artifactRelativeToRunDir,
  dedupeBehaviors,
  listCommitFilesSafe,
  parseSimpleToml,
  readTextFileSafe,
  resolveRunOutputPaths,
  splitLines,
  tryReadCommitText,
} from './shared.js';

export const LEAN_EVAL_SCOPE_LIMIT =
  'Lean #eval 평가 결과는 지정한 단일 입력에 대한 실행·평가 결과만 보여 주며 모든 입력에 대한 증명이 아니다.';

export const LEAN_LAKE_EXCEPTION_NOTE =
  'Lake 빌드 시 .lake/ 디렉터리 생성은 대상 비수정 예외 목록 후보([03 문서])로 관리한다.';

export interface LeanProjectDetection {
  readonly detected: boolean;
  readonly hasLakefileToml: boolean;
  readonly hasLakefileLean: boolean;
  readonly hasLeanToolchain: boolean;
  readonly toolchain?: string;
  readonly packageName?: string;
  readonly leanFiles: readonly string[];
  readonly implementedByOrExternSymbols: readonly string[];
  readonly entryPoints: readonly string[];
  readonly notes: readonly string[];
}

export interface LeanTheoremInfo {
  readonly name: string;
  readonly path: string;
  readonly lines: readonly [number, number];
  readonly kind: 'theorem' | 'lemma' | 'def';
  readonly usesImplementedByOrExtern: boolean;
  readonly sourceSnippet?: string;
}

export interface ParsedLeanAxiomEntry {
  readonly theorem: string;
  readonly axioms: readonly string[];
  readonly complete: boolean;
  readonly usesImplementedByOrExtern: boolean;
  readonly lineNumber: number;
}

export interface ParseLeanPrintAxiomsOptions {
  readonly commit: string;
  readonly runId?: string;
  readonly theoremLocations?: Readonly<
    Record<string, { readonly path: string; readonly lines?: readonly [number, number] }>
  >;
  readonly implementedByOrExternSymbols?: readonly string[];
  readonly sourceTexts?: Readonly<Record<string, string>>;
  readonly extraLimits?: readonly string[];
}

export interface ParsedLeanPrintAxiomsResult {
  readonly entries: readonly ParsedLeanAxiomEntry[];
  readonly proofs: readonly ProofRecord[];
  readonly limits: readonly string[];
}

export interface ParsedLeanEvalEntry {
  readonly index: number;
  readonly label?: string;
  readonly output: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface ParseLeanEvalOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly extraLimits?: readonly string[];
}

export interface ParsedLeanEvalResult {
  readonly entries: readonly ParsedLeanEvalEntry[];
  readonly observations: readonly ObservationRecord[];
  readonly limits: readonly string[];
}

/** Lean 소스 파일에서 `theorem`/`lemma`/`def`와 `@[implemented_by ...]`/`@[extern ...]` 사용 정의를 정적 추출한다. */
export function scanLeanSource(
  posixPath: string,
  sourceText: string,
): {
  readonly declarations: readonly LeanTheoremInfo[];
  readonly implementedByOrExternSymbols: readonly string[];
} {
  const safePath = normalizePosixRelativePath(posixPath);
  const lines = splitLines(sourceText);
  const declarations: LeanTheoremInfo[] = [];
  const implBySymbols = new Set<string>();

  let pendingImplementedByOrExtern = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed.length === 0 || trimmed.startsWith('--')) continue;

    // 속성 `@[implemented_by foo]` 또는 `@[extern "c_foo"]` 또는 `attribute [implemented_by ...]`
    if (/@\[[^\]]*\b(?:implemented_by|extern)\b/.test(trimmed)) {
      pendingImplementedByOrExtern = true;
      // 같은 줄에 정의가 같이 쓰였는지 계속 검사한다.
    }
    const standaloneAttr =
      /^attribute\s+\[[^\]]*\b(?:implemented_by|extern)\b[^\]]*\]\s+([A-Za-z_][\w.']*)/.exec(
        trimmed,
      );
    if (standaloneAttr) {
      implBySymbols.add(standaloneAttr[1]);
      continue;
    }

    const declMatch =
      /(?:^|\s)(?:(?:private|protected|noncomputable|unsafe|partial)\s+)*(theorem|lemma|def)\s+([A-Za-z_][\w.']*)\b/.exec(
        trimmed,
      );
    if (declMatch) {
      const kind = declMatch[1] as 'theorem' | 'lemma' | 'def';
      const name = declMatch[2];
      const usesImpl = pendingImplementedByOrExtern;
      pendingImplementedByOrExtern = false;
      if (usesImpl) {
        implBySymbols.add(name);
      }
      declarations.push({
        name,
        path: safePath,
        lines: [i + 1, i + 1],
        kind,
        usesImplementedByOrExtern: usesImpl,
      });
      continue;
    }

    if (!trimmed.startsWith('@[')) {
      pendingImplementedByOrExtern = false;
    }
  }

  // 각 선언의 본문 구간(다음 선언의 속성/주석 직전까지)과 `attribute [implemented_by ...]`를 반영한다.
  const enriched = declarations.map((d, index) => {
    const startIdx0 = d.lines[0] - 1;
    const nextDecl = declarations[index + 1];
    let endIdx0 = nextDecl ? nextDecl.lines[0] - 2 : lines.length - 1;
    while (endIdx0 > startIdx0) {
      const tail = lines[endIdx0].trim();
      if (
        tail.length === 0 ||
        tail.startsWith('--') ||
        tail.startsWith('@[') ||
        /^attribute\s+\[/.test(tail)
      ) {
        endIdx0 -= 1;
      } else {
        break;
      }
    }
    const snippetLines = lines.slice(startIdx0, Math.max(startIdx0 + 1, endIdx0 + 1));
    const sourceSnippet = snippetLines.join('\n');
    const endLine = Math.max(d.lines[0], endIdx0 + 1);
    const directImpl = d.usesImplementedByOrExtern || implBySymbols.has(d.name);
    return {
      ...d,
      lines: [d.lines[0], endLine] as const,
      usesImplementedByOrExtern: directImpl,
      sourceSnippet,
    };
  });

  return {
    declarations: enriched,
    implementedByOrExternSymbols: Array.from(implBySymbols),
  };
}

/**
 * `.unfold-lens/` 아래 임시 Lean 드라이버 스크립트를 생성한다(대상 소스 비수정, `UL-COL-004`).
 */
export function buildLeanDriverScript(options: {
  readonly modules: readonly string[];
  readonly theorems?: readonly string[];
  readonly evalExpressions?: readonly { readonly label?: string; readonly expr: string }[];
}): string {
  const lines: string[] = [];
  for (const mod of options.modules) {
    lines.push(`import ${mod}`);
  }
  if (lines.length > 0) lines.push('');
  for (const thm of options.theorems ?? []) {
    lines.push(`#print axioms ${thm}`);
  }
  for (const item of options.evalExpressions ?? []) {
    const marker = item.label ? `UNFOLD_LENS_EVAL:${item.label}` : 'UNFOLD_LENS_EVAL';
    lines.push(`#eval IO.println "${marker}:begin"`);
    lines.push(`#eval ${item.expr}`);
    lines.push(`#eval IO.println "${marker}:end"`);
  }
  return `${lines.join('\n')}\n`;
}

export function buildLeanCommandSpecs(driverPath: string): {
  readonly check: readonly string[];
  readonly build: readonly string[];
} {
  return {
    check: ['lake', 'env', 'lean', driverPath],
    build: ['lake', 'build'],
  };
}

/**
 * Lean `#print axioms <thm>` 출력을 파싱해 `proof` 레코드로 정규화한다 (`UL-COL-004`, `UL-DATA-014`).
 * - 공리 목록에 `sorryAx`가 포함되면 `complete: false`와 미완료 경고를 강제 기록한다.
 * - `implemented_by`/`extern` 사용이 감지되면 `usesImplementedByOrExtern: true`와
 *   "증명됨" vs "그렇게 실행됨"을 구분하는 `limits` 경고를 반드시 기록한다.
 */
export function parseLeanPrintAxioms(
  outputText: string,
  options: ParseLeanPrintAxiomsOptions,
): ParsedLeanPrintAxiomsResult {
  const implBySet = new Set<string>(options.implementedByOrExternSymbols ?? []);
  const discoveredLocations = new Map<
    string,
    { readonly path: string; readonly lines?: readonly [number, number]; readonly sourceSnippet?: string }
  >();

  if (options.sourceTexts) {
    for (const [srcPath, srcText] of Object.entries(options.sourceTexts)) {
      const scanned = scanLeanSource(srcPath, srcText);
      for (const sym of scanned.implementedByOrExternSymbols) {
        implBySet.add(sym);
      }
      for (const decl of scanned.declarations) {
        if (!discoveredLocations.has(decl.name)) {
          discoveredLocations.set(decl.name, {
            path: decl.path,
            lines: decl.lines,
            sourceSnippet: decl.sourceSnippet,
          });
        }
      }
    }
  }

  const lines = splitLines(outputText);
  const entries: ParsedLeanAxiomEntry[] = [];
  const proofs: ProofRecord[] = [];
  const topLimits: string[] = [...(options.extraLimits ?? [])];

  const dependsPattern = /^'([^']+)'\s+depends on axioms:\s*\[([^\]]*)\]\s*$/;
  const dependsOpenPattern = /^'([^']+)'\s+depends on axioms:\s*\[(.*)$/;
  const noAxiomsPattern = /^'([^']+)'\s+does not depend on any axioms\.?\s*$/;

  // 출력 텍스트 자체에 implemented_by / extern 힌트가 함께 기록된 경우에도 감지한다.
  const outputMentionsImplBy = /\b(?:implemented_by|extern)\b/.test(outputText);

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i].trim();
    const lineNumber = i + 1;
    i += 1;
    if (rawLine.length === 0) continue;

    let theorem: string | null = null;
    let axioms: string[] = [];

    const noAxMatch = noAxiomsPattern.exec(rawLine);
    if (noAxMatch) {
      theorem = noAxMatch[1].trim();
      axioms = [];
    } else {
      const depMatch = dependsPattern.exec(rawLine);
      if (depMatch) {
        theorem = depMatch[1].trim();
        axioms = depMatch[2]
          .split(',')
          .map(s => s.trim())
          .filter(Boolean);
      } else {
        const openMatch = dependsOpenPattern.exec(rawLine);
        if (openMatch) {
          theorem = openMatch[1].trim();
          let buf = openMatch[2];
          while (i < lines.length && !buf.includes(']')) {
            buf += ` ${lines[i].trim()}`;
            i += 1;
          }
          const closeIdx = buf.indexOf(']');
          if (closeIdx < 0) {
            topLimits.push('공리 목록이 끝나기 전에 출력이 끊겨 해당 사건을 제외했습니다.');
            continue;
          }
          const inner = buf.slice(0, closeIdx);
          axioms = inner
            .split(',')
            .map(s => s.trim())
            .filter(Boolean);
        }
      }
    }

    if (theorem === null) continue;

    const hasSorry = axioms.includes('sorryAx');
    const complete = !hasSorry;

    // 정리 이름(또는 마지막 세그먼트)이 implemented_by/extern 집합에 있거나
    // 공리/출력 메타에 implemented_by/extern 표기가 함께 전달된 경우 표시한다.
    const shortName = theorem.includes('.') ? theorem.slice(theorem.lastIndexOf('.') + 1) : theorem;
    const discovered = discoveredLocations.get(theorem) ?? discoveredLocations.get(shortName);
    const snippetReferencesImplBy =
      discovered?.sourceSnippet !== undefined &&
      Array.from(implBySet).some(sym => {
        if (sym === '*') return true;
        const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp(`\\b${escaped}\\b`).test(discovered.sourceSnippet!);
      });

    const usesImplementedByOrExtern =
      implBySet.has(theorem) ||
      implBySet.has(shortName) ||
      implBySet.has('*') ||
      snippetReferencesImplBy ||
      (outputMentionsImplBy &&
        implBySet.size === 0 &&
        new RegExp(
          `\\b${theorem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[^\\n]*\\b(?:implemented_by|extern)\\b`,
        ).test(outputText));

    const location =
      options.theoremLocations?.[theorem] ??
      options.theoremLocations?.[shortName] ??
      discovered;

    const recordLimits: string[] = [
      'Lean 정리는 적힌 명제만 보장하며, 그 명제가 의도한 동작을 올바르게 기술했는지는 별도 명세 검토 대상이다.',
      ...(options.extraLimits ?? []),
    ];
    if (hasSorry) {
      recordLimits.push(SORRY_AX_INCOMPLETE_LIMIT);
      topLimits.push(SORRY_AX_INCOMPLETE_LIMIT);
    }
    if (usesImplementedByOrExtern) {
      recordLimits.push(IMPLEMENTED_BY_OR_EXTERN_LIMIT);
      topLimits.push(IMPLEMENTED_BY_OR_EXTERN_LIMIT);
    }

    entries.push({
      theorem,
      axioms,
      complete,
      usesImplementedByOrExtern,
      lineNumber,
    });

    proofs.push(
      createProofRecord({
        commit: options.commit,
        from: options.runId,
        theorem,
        axioms,
        complete,
        path: location?.path,
        lines: location?.lines,
        ...(usesImplementedByOrExtern ? { usesImplementedByOrExtern: true } : {}),
        limits: recordLimits,
      }),
    );
  }

  return {
    entries,
    proofs,
    limits: dedupeLimits(topLimits),
  };
}

/**
 * Lean `#eval` 표준 출력을 파싱해 `observation` 레코드로 정규화한다 (`UL-COL-004`).
 * - `buildLeanDriverScript`가 만든 `UNFOLD_LENS_EVAL[:label]:begin`..`:end` 블록과
 *   일반 줄 단위 `#eval` 출력을 모두 지원한다.
 */
export function parseLeanEvalOutput(
  stdout: string,
  options: ParseLeanEvalOptions,
): ParsedLeanEvalResult {
  const normalizedFile = normalizePosixRelativePath(options.file, 'leanEval.file');
  const lines = splitLines(stdout);
  const entries: ParsedLeanEvalEntry[] = [];
  const observations: ObservationRecord[] = [];

  const beginPattern = /^UNFOLD_LENS_EVAL(?::([^:]+))?:begin$/;
  const endPattern = /^UNFOLD_LENS_EVAL(?::([^:]+))?:end$/;

  const hasMarkers = lines.some(line => beginPattern.test(line.trim()));

  if (hasMarkers) {
    let i = 0;
    while (i < lines.length) {
      const m = beginPattern.exec(lines[i].trim());
      if (!m) {
        i += 1;
        continue;
      }
      const label = m[1]?.trim();
      const contentStartIdx = i + 1;
      let endIdx = contentStartIdx;
      while (endIdx < lines.length && !endPattern.test(lines[endIdx].trim())) {
        endIdx += 1;
      }
      const contentLines = lines.slice(contentStartIdx, endIdx);
      const startLine = contentLines.length > 0 ? contentStartIdx + 1 : i + 1;
      const endLine = contentLines.length > 0 ? endIdx : i + 1;
      const output = contentLines.join('\n');
      const index = entries.length;

      entries.push({
        index,
        ...(label ? { label } : {}),
        output,
        startLine,
        endLine,
      });

      observations.push(
        createObservationRecord({
          commit: options.commit,
          from: options.runId,
          file: normalizedFile,
          lines: [startLine, endLine],
          limits: [
            LEAN_EVAL_SCOPE_LIMIT,
            ...(label ? [`Lean #eval 항목: ${label}`] : []),
            ...(options.extraLimits ?? []),
          ],
        }),
      );

      i = endIdx + 1;
    }
  } else {
    for (let idx = 0; idx < lines.length; idx++) {
      const text = lines[idx].trim();
      if (text.length === 0) continue;
      // `#print axioms` 출력 줄은 eval 관찰에서 제외한다.
      if (
        /^'[^']+'\s+depends on axioms:/.test(text) ||
        /^'[^']+'\s+does not depend on any axioms/.test(text)
      ) {
        continue;
      }
      const lineNo = idx + 1;
      const index = entries.length;
      entries.push({
        index,
        output: lines[idx],
        startLine: lineNo,
        endLine: lineNo,
      });
      observations.push(
        createObservationRecord({
          commit: options.commit,
          from: options.runId,
          file: normalizedFile,
          lines: [lineNo, lineNo],
          limits: [LEAN_EVAL_SCOPE_LIMIT, ...(options.extraLimits ?? [])],
        }),
      );
    }
  }

  return {
    entries,
    observations,
    limits: dedupeLimits([LEAN_EVAL_SCOPE_LIMIT, ...(options.extraLimits ?? [])]),
  };
}

/** 대상 커밋에서 Lean 프로젝트(`lakefile.toml`/`lakefile.lean`/`lean-toolchain`)를 감지한다. */
export async function detectLeanProject(context: AdapterContext): Promise<LeanProjectDetection> {
  const files = await listCommitFilesSafe(context);
  const fileSet = files ? new Set(files) : null;

  const lakefileToml =
    fileSet === null || fileSet.has('lakefile.toml')
      ? await tryReadCommitText(context, 'lakefile.toml')
      : null;
  const lakefileLean =
    fileSet === null || fileSet.has('lakefile.lean')
      ? await tryReadCommitText(context, 'lakefile.lean')
      : null;
  const leanToolchain =
    fileSet === null || fileSet.has('lean-toolchain')
      ? await tryReadCommitText(context, 'lean-toolchain')
      : null;

  const leanFiles = files
    ? files.filter(f => f.endsWith('.lean') && f !== 'lakefile.lean')
    : [];

  const hasLakefileToml = lakefileToml !== null;
  const hasLakefileLean = lakefileLean !== null;
  const hasLeanToolchain = leanToolchain !== null;

  if (!hasLakefileToml && !hasLakefileLean && !hasLeanToolchain && leanFiles.length === 0) {
    return {
      detected: false,
      hasLakefileToml: false,
      hasLakefileLean: false,
      hasLeanToolchain: false,
      leanFiles: [],
      implementedByOrExternSymbols: [],
      entryPoints: [],
      notes: [],
    };
  }

  let packageName: string | undefined;
  if (lakefileToml !== null) {
    const parsed = parseSimpleToml(lakefileToml);
    if (typeof parsed.root.name === 'string') packageName = parsed.root.name;
  } else if (lakefileLean !== null) {
    const pkgMatch = /package\s+«?([A-Za-z0-9_-]+)»?/.exec(lakefileLean);
    if (pkgMatch) packageName = pkgMatch[1];
  }

  const toolchain = leanToolchain?.trim().split(/\r?\n/)[0]?.trim() || undefined;
  const entryPoints: string[] = [];
  if (hasLakefileToml) entryPoints.push('lakefile.toml');
  if (hasLakefileLean) entryPoints.push('lakefile.lean');
  if (hasLeanToolchain) entryPoints.push('lean-toolchain');
  entryPoints.push(...leanFiles.slice(0, 10));

  const implBySet = new Set<string>();
  for (const lf of leanFiles.slice(0, 50)) {
    const src = await tryReadCommitText(context, lf);
    if (src === null) continue;
    const scanned = scanLeanSource(lf, src);
    for (const sym of scanned.implementedByOrExternSymbols) {
      implBySet.add(sym);
    }
  }

  const notes: string[] = [LEAN_LAKE_EXCEPTION_NOTE];
  if (toolchain) notes.push(`lean-toolchain: ${toolchain}`);
  if (implBySet.size > 0) {
    notes.push(`${IMPLEMENTED_BY_OR_EXTERN_LIMIT} (감지 심볼: ${Array.from(implBySet).join(', ')})`);
  }

  return {
    detected: true,
    hasLakefileToml,
    hasLakefileLean,
    hasLeanToolchain,
    ...(toolchain !== undefined ? { toolchain } : {}),
    ...(packageName !== undefined ? { packageName } : {}),
    leanFiles,
    implementedByOrExternSymbols: Array.from(implBySet),
    entryPoints: Array.from(new Set(entryPoints)),
    notes,
  };
}

/** Lean 1차 `StaticAdapter`를 생성한다(SCIP 미지원으로 LSP → 텍스트 검색 → 소스 읽기로 강등). */
export function createLeanStaticAdapter(): StaticAdapter {
  return {
    kind: 'static',
    name: 'lean-static',
    languages: ['lean'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectLeanProject(context);
      return {
        detected: info.detected,
        language: 'lean',
        entryPoints: info.entryPoints,
        confidence:
          info.hasLakefileToml || info.hasLakefileLean || info.hasLeanToolchain
            ? 'high'
            : info.detected
              ? 'medium'
              : 'low',
        notes: info.notes,
      };
    },

    async collect(req: StaticCollectionRequest): Promise<StaticCollectionResult> {
      const { context } = req;
      const detection = await detectLeanProject(context);
      if (!detection.detected) {
        return {
          stage: req.preferredStage ?? 'source-read',
          records: [],
          suggestedBehaviors: [],
          implementationSearches: [],
          limits: ['대상 커밋에서 Lean 프로젝트(lakefile/lean-toolchain/.lean)를 감지하지 못했다.'],
        };
      }

      const tracker = new ImplementationSearchTracker();
      const plannedScopes =
        detection.leanFiles.length > 0 ? detection.leanFiles : detection.entryPoints;
      for (const behaviorId of req.behaviorIds ?? []) {
        tracker.plan(behaviorId, plannedScopes);
      }

      const collectDeclarations = async () => {
        const usedIds = new Set<string>();
        const records: CodeRecord[] = [];
        const suggested: Behavior[] = [];

        for (const lf of detection.leanFiles) {
          const src = await tryReadCommitText(context, lf);
          if (src === null) continue;
          const scanned = scanLeanSource(lf, src);
          for (const decl of scanned.declarations) {
            const rec = createCodeRecord({
              commit: context.commit,
              path: decl.path,
              lines: decl.lines,
              symbol: decl.name,
              roles: ['definition'],
              limits: decl.usesImplementedByOrExtern ? [IMPLEMENTED_BY_OR_EXTERN_LIMIT] : [],
            });
            records.push(rec);

            const id = allocateUniqueBehaviorId(
              `lean/${decl.kind}/${decl.name}`,
              usedIds,
              'lean-decl',
            );
            suggested.push({
              id,
              label: `Lean ${decl.kind} ${decl.name} (${decl.path})`,
              origin: {
                kind: 'code',
                recordId: rec.id,
                note: `${decl.path}#L${decl.lines[0]}`,
              },
            });
          }
          for (const behaviorId of req.behaviorIds ?? []) {
            tracker.markInspected(behaviorId, [lf]);
          }
        }

        if (detection.leanFiles.length === 0) {
          for (const behaviorId of req.behaviorIds ?? []) {
            tracker.markInspected(behaviorId, plannedScopes);
          }
        }

        return {
          available: true as const,
          value: { records, suggestedBehaviors: dedupeBehaviors(suggested) },
          limits: [LEAN_LAKE_EXCEPTION_NOTE],
        };
      };

      const fallbackResult = await runStaticFallbackLadder<{
        readonly records: readonly CodeRecord[];
        readonly suggestedBehaviors: readonly Behavior[];
      }>({
        preferredStage: req.preferredStage,
        handlers: {
          scip: () => ({
            available: false,
            reason: 'Lean은 공식 SCIP 색인기를 지원하지 않는다',
          }),
          lsp: () => ({
            available: false,
            reason: 'Lean LSP 서버 채널이 현재 컨텍스트에 열려 있지 않다',
          }),
          'text-search': collectDeclarations,
          'source-read': collectDeclarations,
        },
      });

      const decoratedRecords = fallbackResult.value.records.map(rec =>
        applyStaticFallbackProvenance(rec, fallbackResult.stage, {
          from: fallbackResult.from,
          degradations: fallbackResult.degradations,
        }),
      );

      const idRemap = new Map<string, string>();
      for (let i = 0; i < fallbackResult.value.records.length; i++) {
        idRemap.set(fallbackResult.value.records[i].id, decoratedRecords[i].id);
      }
      const suggestedBehaviors = fallbackResult.value.suggestedBehaviors.map(b =>
        b.origin?.recordId && idRemap.has(b.origin.recordId)
          ? { ...b, origin: { ...b.origin, recordId: idRemap.get(b.origin.recordId)! } }
          : b,
      );

      return {
        stage: fallbackResult.stage,
        records: decoratedRecords,
        suggestedBehaviors,
        implementationSearches: tracker.toArray(),
        limits: fallbackResult.limits,
      };
    },
  };
}

/** Lean 1차 `ProofAdapter`를 생성한다 (`UL-COL-004`, `UL-DATA-014`). */
export function createLeanProofAdapter(): ProofAdapter {
  return {
    kind: 'proof',
    name: 'lean-proof',
    languages: ['lean'],

    async detect(context: AdapterContext): Promise<AdapterDetection> {
      const info = await detectLeanProject(context);
      return {
        detected: info.detected,
        language: 'lean',
        entryPoints: info.entryPoints,
        confidence:
          info.hasLakefileToml || info.hasLakefileLean || info.hasLeanToolchain
            ? 'high'
            : info.detected
              ? 'medium'
              : 'low',
        notes: info.notes,
      };
    },

    async collect(req: ProofCollectionRequest): Promise<ProofCollectionResult> {
      const { context } = req;
      if (!context.runner) {
        throw new ToolUnavailableError('Lean proof collection requires context.runner', {
          tool: 'runner',
        });
      }

      const detection = await detectLeanProject(context);
      const runOut = resolveRunOutputPaths(context.targetRoot, context.commit, 'lean-proof');
      const driverHostPath = path.join(runOut.hostDir, 'lean', 'driver.lean');

      const sourceTexts: Record<string, string> = {};
      const discoveredTheorems: string[] = [];
      for (const lf of detection.leanFiles) {
        const text = await tryReadCommitText(context, lf);
        if (text === null) continue;
        sourceTexts[lf] = text;
        const scanned = scanLeanSource(lf, text);
        for (const decl of scanned.declarations) {
          if (decl.kind === 'theorem' || decl.kind === 'lemma') {
            discoveredTheorems.push(decl.name);
          }
        }
      }

      const theorems =
        req.theorems !== undefined && req.theorems.length > 0 ? req.theorems : discoveredTheorems;
      const modules =
        req.modules !== undefined && req.modules.length > 0
          ? req.modules
          : detection.packageName
            ? [detection.packageName]
            : [];

      // `.unfold-lens/`가 이미 초기화된 대상 저장소인 경우에만 임시 드라이버를 `.unfold-lens/runs/.../` 아래에 기록한다.
      if (modules.length > 0 || theorems.length > 0) {
        const lensRoot = path.join(path.resolve(context.targetRoot), '.unfold-lens');
        try {
          const info = await stat(lensRoot);
          if (info.isDirectory()) {
            const driverScript = buildLeanDriverScript({ modules, theorems });
            await mkdir(path.dirname(driverHostPath), { recursive: true });
            await writeFile(driverHostPath, driverScript, 'utf8');
          }
        } catch {
          // 모의 경로 또는 미초기화 컨텍스트에서는 디스크 쓰기를 건너뛴다.
        }
      }

      const specs = buildLeanCommandSpecs(driverHostPath);
      const execResult = await context.runner.execute({
        targetRoot: context.targetRoot,
        commit: context.commit,
        command: specs.check,
        env: { ...(context.toolchain?.env ?? {}) },
        outputDir: runOut.hostDir,
        network: 'none',
        platform: context.platform,
        toolchain: context.toolchain,
      });

      const runRec = createRunRecord({
        commit: context.commit,
        tool: 'lake',
        version: execResult.environment.toolchains?.lean ?? detection.toolchain ?? 'unknown',
        command: specs.check,
        exitCode: execResult.exitCode,
        startedAt: execResult.startedAt,
        finishedAt: execResult.finishedAt,
        timedOut: execResult.timedOut,
        directory: runOut.relativeDir,
        environment: execResult.environment,
        scenario: 'lean-proof',
        env: execResult.recordedEnv,
        limits: [
          ...execResult.limits,
          LEAN_LAKE_EXCEPTION_NOTE,
          ...(modules.length === 0 ? ['조회할 Lean 모듈 이름이 명시되지 않았다.'] : []),
          ...(theorems.length === 0 ? ['대상 정리 목록이 비어 있다.'] : []),
        ],
      });

      const stdoutText = (await readTextFileSafe(execResult.stdoutPath)) ?? '';
      const stdoutRel = artifactRelativeToRunDir(
        runOut.hostDir,
        execResult.stdoutPath,
        'process/stdout',
      );

      const parsedAxioms = parseLeanPrintAxioms(stdoutText, {
        commit: context.commit,
        runId: runRec.id,
        implementedByOrExternSymbols: detection.implementedByOrExternSymbols,
        sourceTexts,
      });

      const parsedEval = parseLeanEvalOutput(stdoutText, {
        commit: context.commit,
        runId: runRec.id,
        file: stdoutRel,
      });

      const records: (RunRecord | ProofRecord | ObservationRecord)[] = [
        runRec,
        ...parsedAxioms.proofs,
        ...parsedEval.observations,
      ];

      return {
        records,
        limits: dedupeLimits([
          ...execResult.limits,
          LEAN_LAKE_EXCEPTION_NOTE,
          ...parsedAxioms.limits,
          ...(parsedEval.observations.length > 0 ? parsedEval.limits : []),
        ]),
      };
    },
  };
}
