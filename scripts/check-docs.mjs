import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const IGNORED_DIRS = new Set(['.git', 'node_modules', '.unfold-lens']);
const SPEC_TABLE_HEADER = ['ID', '판본', '수준', '상태', '요구사항', '근거'];
const UL_ID_EXACT_RE = /^`(UL-[A-Z]+-\d{3})`$/;
const UL_ID_GLOBAL_RE = /\bUL-[A-Z]+-\d{3}\b/g;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

function sortCodeUnit(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function toDisplayPath(rootDir, absPath) {
  return relative(rootDir, absPath).replaceAll('\\', '/');
}

/**
 * 펜스 코드 블록(``` 또는 ~~~)을 빈 줄로 치환하되 원본 줄 번호는 그대로 유지한다.
 */
export function stripFencedCodeBlocks(markdown) {
  const lines = markdown.split(/\r?\n/);
  const out = [];
  let fence = null;

  for (const line of lines) {
    if (fence === null) {
      const openMatch = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
      if (openMatch) {
        const fenceChars = openMatch[1];
        const info = openMatch[2];
        // CommonMark: 백틱 펜스의 info 문자열에는 백틱이 포함될 수 없다.
        if (fenceChars[0] === '~' || !info.includes('`')) {
          fence = { char: fenceChars[0], len: fenceChars.length };
          out.push('');
          continue;
        }
      }
      out.push(line);
    } else {
      const closeMatch = line.match(/^\s{0,3}(`{3,}|~{3,})\s*$/);
      if (closeMatch && closeMatch[1][0] === fence.char && closeMatch[1].length >= fence.len) {
        fence = null;
      }
      out.push('');
    }
  }

  return out;
}

/**
 * 펜스 코드 블록과 인라인 백틱 코드 스팬을 모두 제거하되 줄 번호(개행 개수)를 유지한다.
 */
export function stripMarkdownCode(markdown) {
  const withoutFences = stripFencedCodeBlocks(markdown).join('\n');
  let result = '';
  let i = 0;

  while (i < withoutFences.length) {
    const ch = withoutFences[i];
    if (ch === '\\' && i + 1 < withoutFences.length && withoutFences[i + 1] === '`') {
      result += '\\`';
      i += 2;
      continue;
    }

    if (ch === '`') {
      let tickLen = 0;
      while (i + tickLen < withoutFences.length && withoutFences[i + tickLen] === '`') {
        tickLen += 1;
      }

      // CommonMark 인라인 코드 스팬은 빈 줄(\n\n)을 넘지 않는다.
      const paragraphEnd = withoutFences.indexOf('\n\n', i + tickLen);
      const searchLimit = paragraphEnd === -1 ? withoutFences.length : paragraphEnd;

      let closeIdx = -1;
      let cursor = i + tickLen;
      while (cursor < searchLimit) {
        if (withoutFences[cursor] === '`') {
          let run = 0;
          while (cursor + run < searchLimit && withoutFences[cursor + run] === '`') {
            run += 1;
          }
          if (run === tickLen) {
            closeIdx = cursor;
            break;
          }
          cursor += run;
        } else {
          cursor += 1;
        }
      }

      if (closeIdx !== -1) {
        const end = closeIdx + tickLen;
        for (let k = i; k < end; k += 1) {
          result += withoutFences[k] === '\n' ? '\n' : ' ';
        }
        i = end;
        continue;
      }

      result += withoutFences.slice(i, i + tickLen);
      i += tickLen;
      continue;
    }

    result += ch;
    i += 1;
  }

  return result;
}

function isEscaped(text, index) {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

/**
 * 마크다운 텍스트에서 코드 블록·인라인 백틱을 제외한 모든 링크 대상(인라인·이미지·참조 정의)을 추출한다.
 */
export function extractMarkdownLinks(markdown) {
  const stripped = stripMarkdownCode(markdown);
  const links = [];

  // 1. 인라인 링크/이미지: !?[label](destination "title")
  let line = 1;
  let i = 0;
  while (i < stripped.length) {
    const ch = stripped[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === '[' && !isEscaped(stripped, i)) {
      const startLine = line;
      let depth = 1;
      let j = i + 1;
      let labelLines = 0;
      let crossedBlankLine = false;

      while (j < stripped.length && depth > 0) {
        if (stripped[j] === '\n') {
          labelLines += 1;
          if (stripped[j + 1] === '\n') {
            crossedBlankLine = true;
            break;
          }
        } else if (stripped[j] === '[' && !isEscaped(stripped, j)) {
          depth += 1;
        } else if (stripped[j] === ']' && !isEscaped(stripped, j)) {
          depth -= 1;
        }
        j += 1;
      }

      if (!crossedBlankLine && depth === 0 && stripped[j] === '(') {
        let k = j + 1;
        let destLines = 0;
        while (k < stripped.length && (stripped[k] === ' ' || stripped[k] === '\t' || stripped[k] === '\n')) {
          if (stripped[k] === '\n') destLines += 1;
          k += 1;
        }

        let rawTarget = '';
        let parsed = false;

        if (stripped[k] === '<') {
          k += 1;
          const destStart = k;
          while (k < stripped.length && stripped[k] !== '>' && stripped[k] !== '\n') {
            if (stripped[k] === '\\' && k + 1 < stripped.length) {
              k += 2;
              continue;
            }
            k += 1;
          }
          if (stripped[k] === '>') {
            rawTarget = stripped.slice(destStart, k);
            k += 1;
            parsed = true;
          }
        } else {
          const destStart = k;
          let parenDepth = 0;
          while (k < stripped.length) {
            const c = stripped[k];
            if (c === ' ' || c === '\t' || c === '\n') break;
            if (c === '\\' && k + 1 < stripped.length) {
              k += 2;
              continue;
            }
            if (c === '(') {
              parenDepth += 1;
            } else if (c === ')') {
              if (parenDepth === 0) break;
              parenDepth -= 1;
            }
            k += 1;
          }
          rawTarget = stripped.slice(destStart, k);
          parsed = true;
        }

        // 선택적 링크 제목을 건너뛰고 닫는 `)`를 찾는다.
        if (parsed) {
          let closePos = k;
          let titleLines = 0;
          let quote = null;
          let titleParen = 0;
          while (closePos < stripped.length) {
            const c = stripped[closePos];
            if (c === '\n') {
              titleLines += 1;
              if (stripped[closePos + 1] === '\n') break;
            }
            if (quote !== null) {
              if (c === '\\' && closePos + 1 < stripped.length) {
                closePos += 2;
                continue;
              }
              if (c === quote) quote = null;
            } else if (titleParen > 0) {
              if (c === '\\' && closePos + 1 < stripped.length) {
                closePos += 2;
                continue;
              }
              if (c === '(') titleParen += 1;
              else if (c === ')') titleParen -= 1;
            } else if (c === ')') {
              links.push({ line: startLine, rawTarget: rawTarget.trim() });
              line += labelLines + destLines + titleLines;
              i = closePos + 1;
              parsed = false;
              break;
            } else if (c === '"' || c === "'") {
              quote = c;
            } else if (c === '(') {
              titleParen = 1;
            }
            closePos += 1;
          }
          if (!parsed) continue;
        }
      }
    }

    i += 1;
  }

  // 2. 참조 링크 정의: [label]: destination
  const strippedLines = stripped.split('\n');
  for (let idx = 0; idx < strippedLines.length; idx += 1) {
    const refMatch = strippedLines[idx].match(/^\s{0,3}\[(?:[^\]\\]|\\.)+\]:\s*(?:<([^>\n]+)>|(\S+))/);
    if (refMatch) {
      const rawTarget = (refMatch[1] ?? refMatch[2] ?? '').trim();
      if (rawTarget.length > 0) {
        links.push({ line: idx + 1, rawTarget });
      }
    }
  }

  return links;
}

/**
 * 저장소 전체의 모든 `.md` 파일을 결정적 순서로 수집한다.
 */
export function collectMarkdownFiles(rootDir) {
  const files = [];

  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => sortCodeUnit(a.name, b.name));
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        files.push(fullPath);
      }
    }
  }

  walk(rootDir);
  return files;
}

function isRelativeFileTarget(rawTarget) {
  if (!rawTarget) return false;
  if (rawTarget.startsWith('#') || rawTarget.startsWith('//')) return false;
  if (URI_SCHEME_RE.test(rawTarget)) return false;
  return true;
}

/**
 * (a) 저장소 내 모든 `.md` 파일의 상대 마크다운 링크가 깨지지 않았는지 검증한다.
 */
export function checkMarkdownLinks(rootDir) {
  const resolvedRoot = resolve(rootDir);
  const files = collectMarkdownFiles(resolvedRoot);
  const violations = [];
  let checkedLinks = 0;

  for (const filePath of files) {
    const displayFile = toDisplayPath(resolvedRoot, filePath);
    const content = readFileSync(filePath, 'utf8');
    const links = extractMarkdownLinks(content);

    for (const link of links) {
      if (!isRelativeFileTarget(link.rawTarget)) continue;

      const withoutFragment = link.rawTarget.split('#')[0];
      const pathPart = withoutFragment.split('?')[0];
      if (!pathPart) continue;

      checkedLinks += 1;

      let decodedPath;
      try {
        decodedPath = decodeURIComponent(pathPart);
      } catch {
        violations.push(`[link] ${displayFile}:${link.line} malformed URI encoding in '${link.rawTarget}'`);
        continue;
      }

      if (decodedPath.startsWith('/')) {
        violations.push(`[link] ${displayFile}:${link.line} root-relative path is not portable: '${link.rawTarget}'`);
        continue;
      }

      const targetAbs = resolve(dirname(filePath), decodedPath);
      const relToRoot = relative(resolvedRoot, targetAbs);
      if (relToRoot === '..' || relToRoot.startsWith(`..${sep}`) || isAbsolute(relToRoot)) {
        violations.push(`[link] ${displayFile}:${link.line} escapes repository root: '${link.rawTarget}'`);
        continue;
      }

      if (!existsSync(targetAbs)) {
        violations.push(
          `[link] ${displayFile}:${link.line} broken relative link '${link.rawTarget}' (missing '${toDisplayPath(resolvedRoot, targetAbs)}')`,
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    checkedLinks,
    violations,
  };
}

/** 이스케이프되지 않은 `|` 기준으로 마크다운 표 행을 셀 배열로 분해한다. */
function parseTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;

  const inner = trimmed.slice(1, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length && inner[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isSeparatorRow(cells) {
  return cells !== null && cells.length > 0 && cells.every(cell => /^:?-{3,}:?$/.test(cell));
}

function isSpecRequirementHeader(cells) {
  return (
    cells !== null &&
    cells.length === SPEC_TABLE_HEADER.length &&
    SPEC_TABLE_HEADER.every((expected, idx) => cells[idx] === expected)
  );
}

/**
 * (b) `docs/spec/01..06`의 모든 `UL-*` 요구사항 정의가 100% 고유하고 전부 `확정` 상태인지 검증한다.
 */
export function checkSpecDefinitions(rootDir) {
  const resolvedRoot = resolve(rootDir);
  const specDir = join(resolvedRoot, 'docs', 'spec');
  const violations = [];
  const definitions = new Map();

  if (!existsSync(specDir)) {
    return {
      ok: false,
      specFiles: [],
      definitions,
      violations: ['[spec] Missing directory docs/spec'],
    };
  }

  const allEntries = readdirSync(specDir).sort(sortCodeUnit);
  const numberedFiles = [];
  for (let num = 1; num <= 6; num += 1) {
    const prefix = `0${num}-`;
    const matches = allEntries.filter(name => name.startsWith(prefix) && name.endsWith('.md'));
    if (matches.length === 0) {
      violations.push(`[spec] Missing specification document docs/spec/${prefix}*.md`);
    } else if (matches.length > 1) {
      violations.push(`[spec] Multiple specification documents match docs/spec/${prefix}*.md: ${matches.join(', ')}`);
    } else {
      numberedFiles.push(join(specDir, matches[0]));
    }
  }

  for (const filePath of numberedFiles) {
    const displayFile = toDisplayPath(resolvedRoot, filePath);
    const lines = stripFencedCodeBlocks(readFileSync(filePath, 'utf8'));
    let fileDefCount = 0;

    let i = 0;
    while (i < lines.length) {
      const headerCells = parseTableRow(lines[i]);
      if (!isSpecRequirementHeader(headerCells)) {
        i += 1;
        continue;
      }

      const sepLineIdx = i + 1;
      const sepCells = sepLineIdx < lines.length ? parseTableRow(lines[sepLineIdx]) : null;
      if (!isSeparatorRow(sepCells)) {
        violations.push(`[spec-table] ${displayFile}:${i + 1} requirement table missing separator row`);
        i += 1;
        continue;
      }

      i = sepLineIdx + 1;
      while (i < lines.length) {
        const rowCells = parseTableRow(lines[i]);
        if (rowCells === null) break;

        const lineNo = i + 1;
        if (rowCells.length !== SPEC_TABLE_HEADER.length) {
          violations.push(
            `[spec-row] ${displayFile}:${lineNo} expected ${SPEC_TABLE_HEADER.length} columns, got ${rowCells.length}`,
          );
          i += 1;
          continue;
        }

        const [idCell, revCell, levelCell, statusCell] = rowCells;
        const idMatch = idCell.match(UL_ID_EXACT_RE);
        if (!idMatch) {
          violations.push(`[spec-id] ${displayFile}:${lineNo} invalid requirement ID cell: '${idCell}'`);
          i += 1;
          continue;
        }

        const id = idMatch[1];
        if (!/^[1-9]\d*$/.test(revCell)) {
          violations.push(`[spec-rev] ${displayFile}:${lineNo} (${id}) invalid revision '${revCell}'`);
        }
        if (!/^`(MUST|SHOULD|MAY)`$/.test(levelCell)) {
          violations.push(`[spec-level] ${displayFile}:${lineNo} (${id}) invalid requirement level '${levelCell}'`);
        }
        if (statusCell !== '확정') {
          violations.push(
            `[spec-status] ${displayFile}:${lineNo} (${id}) must have status '확정', got '${statusCell}'`,
          );
        }

        if (definitions.has(id)) {
          const prev = definitions.get(id);
          violations.push(
            `[spec-duplicate] ${displayFile}:${lineNo} duplicate UL-* definition '${id}' (already defined at ${prev.file}:${prev.line})`,
          );
        } else {
          definitions.set(id, {
            id,
            file: displayFile,
            line: lineNo,
            revision: Number.parseInt(revCell, 10),
            level: levelCell.slice(1, -1),
            status: statusCell,
          });
          fileDefCount += 1;
        }

        i += 1;
      }
    }

    if (fileDefCount === 0) {
      violations.push(`[spec] ${displayFile} defines 0 UL-* requirements`);
    }
  }

  return {
    ok: violations.length === 0,
    specFiles: numberedFiles.map(file => toDisplayPath(resolvedRoot, file)),
    definitions,
    violations,
  };
}

/**
 * (c) `docs/milestones/M1..M6`이 `docs/spec/01..06`의 모든 `UL-*` ID를 100% 매핑하며 미등록/미매핑 ID가 0개인지 검증한다.
 */
export function checkMilestoneCoverage(rootDir, specDefinitions) {
  const resolvedRoot = resolve(rootDir);
  const milestonesDir = join(resolvedRoot, 'docs', 'milestones');
  const violations = [];
  const mappedIds = new Map();

  if (!existsSync(milestonesDir)) {
    return {
      ok: false,
      milestoneFiles: [],
      mappedIds,
      violations: ['[milestone] Missing directory docs/milestones'],
    };
  }

  const allEntries = readdirSync(milestonesDir).sort(sortCodeUnit);
  const milestoneFiles = [];
  for (let num = 1; num <= 6; num += 1) {
    const prefix = `M${num}-`;
    const matches = allEntries.filter(name => name.startsWith(prefix) && name.endsWith('.md'));
    if (matches.length === 0) {
      violations.push(`[milestone] Missing milestone document docs/milestones/${prefix}*.md`);
    } else if (matches.length > 1) {
      violations.push(`[milestone] Multiple milestone documents match docs/milestones/${prefix}*.md: ${matches.join(', ')}`);
    } else {
      milestoneFiles.push(join(milestonesDir, matches[0]));
    }
  }

  for (const filePath of milestoneFiles) {
    const displayFile = toDisplayPath(resolvedRoot, filePath);
    const lines = stripFencedCodeBlocks(readFileSync(filePath, 'utf8'));

    let foundScopeRow = false;
    for (let idx = 0; idx < lines.length; idx += 1) {
      const cells = parseTableRow(lines[idx]);
      if (cells && cells.length >= 2 && cells[0] === '포함 명세 ID') {
        foundScopeRow = true;
        const lineNo = idx + 1;
        const idsInRow = [...cells[1].matchAll(UL_ID_GLOBAL_RE)].map(match => match[0]);
        if (idsInRow.length === 0) {
          violations.push(`[milestone] ${displayFile}:${lineNo} '포함 명세 ID' row lists 0 UL-* IDs`);
        }
        const seenInRow = new Set();
        for (const id of idsInRow) {
          if (seenInRow.has(id)) {
            violations.push(`[milestone-dup] ${displayFile}:${lineNo} repeats '${id}' in '포함 명세 ID' row`);
            continue;
          }
          seenInRow.add(id);

          if (!specDefinitions.has(id)) {
            violations.push(`[milestone-unknown] ${displayFile}:${lineNo} references unknown spec ID '${id}'`);
            continue;
          }
          const owners = mappedIds.get(id) ?? [];
          owners.push(displayFile);
          mappedIds.set(id, owners);
        }
      }
    }

    if (!foundScopeRow) {
      violations.push(`[milestone] ${displayFile} is missing '포함 명세 ID' metadata row`);
    }

    // 본문 전체(펜스 코드 블록 제외)에 미등록 UL-* ID가 없는지도 확인한다.
    const unknownReportedInFile = new Set();
    for (let idx = 0; idx < lines.length; idx += 1) {
      for (const match of lines[idx].matchAll(UL_ID_GLOBAL_RE)) {
        const id = match[0];
        if (!specDefinitions.has(id) && !unknownReportedInFile.has(`${idx + 1}:${id}`)) {
          unknownReportedInFile.add(`${idx + 1}:${id}`);
          violations.push(
            `[milestone-unknown] ${displayFile}:${idx + 1} mentions unknown spec ID '${id}'`,
          );
        }
      }
    }
  }

  for (const id of Array.from(specDefinitions.keys()).sort(sortCodeUnit)) {
    if (!mappedIds.has(id)) {
      const def = specDefinitions.get(id);
      violations.push(
        `[milestone-unmapped] Spec ID '${id}' (${def.file}:${def.line}) is not mapped in any docs/milestones/M1..M6`,
      );
    }
  }

  return {
    ok: violations.length === 0,
    milestoneFiles: milestoneFiles.map(file => toDisplayPath(resolvedRoot, file)),
    mappedIds,
    violations,
  };
}

/**
 * 저장소 전체의 마크다운 상대 링크, `docs/spec/01..06` `UL-*` 확정 유일성, `docs/milestones/M1..M6` 커버리지를 검증한다.
 */
export function checkDocs(rootDir) {
  const links = checkMarkdownLinks(rootDir);
  const specs = checkSpecDefinitions(rootDir);
  const milestones = checkMilestoneCoverage(rootDir, specs.definitions);
  const violations = [...links.violations, ...specs.violations, ...milestones.violations];

  return {
    ok: violations.length === 0,
    links,
    specs,
    milestones,
    violations,
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const invoked = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  return process.platform === 'win32'
    ? invoked.toLowerCase() === self.toLowerCase()
    : invoked === self;
}

if (isMainModule()) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = checkDocs(rootDir);
  if (!result.ok) {
    console.error(`Documentation check failed with ${result.violations.length} violation(s):`);
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }
  console.log(
    `check:docs OK (${result.links.checkedFiles} markdown files, ${result.links.checkedLinks} relative links verified, ${result.specs.definitions.size}/${result.specs.definitions.size} UL-* specs confirmed, ${result.milestones.mappedIds.size}/${result.specs.definitions.size} milestone coverage, 0 violations).`,
  );
}
