import {
  SchemaError,
  normalizePosixRelativePath,
  type ObservationRecord,
  type VerdictOutcome,
  type VerificationRecord,
} from '@unfold-lens/core';
import { createObservationRecord, createVerdictRecord, dedupeLimits } from '../records.js';

export const JUNIT_VERDICT_LIMIT =
  'JUnit XML 판정은 테스트 실행기 결과(pass/fail/not-run)이며 명세 부합(specification conformance)과 별개다.';

export interface ParseJunitOptions {
  readonly commit: string;
  readonly runId: string;
  readonly file: string;
  readonly platform?: string;
  readonly conditionPrefix?: string;
  readonly definitionIds?: Readonly<Record<string, string>>;
  readonly extraLimits?: readonly string[];
}

export interface JunitTestCase {
  readonly suiteName?: string;
  readonly classname?: string;
  readonly name: string;
  readonly fullName: string;
  readonly time?: number;
  readonly outcome: VerdictOutcome;
  readonly detailKind?: 'failure' | 'error' | 'skipped';
  readonly message?: string;
  readonly type?: string;
  readonly body?: string;
  readonly startLine: number;
  readonly endLine: number;
}

export interface JunitTestSuite {
  readonly name?: string;
  readonly tests: number;
  readonly failures: number;
  readonly errors: number;
  readonly skipped: number;
  readonly testCases: readonly JunitTestCase[];
}

export interface ParsedJunitResult {
  readonly suites: readonly JunitTestSuite[];
  readonly testCases: readonly JunitTestCase[];
  readonly observations: readonly ObservationRecord[];
  readonly verdicts: readonly VerificationRecord[];
  readonly limits: readonly string[];
}

function unescapeXml(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');
}

function stripCdataAndUnescape(raw: string): string {
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < raw.length) {
    const start = raw.indexOf('<![CDATA[', cursor);
    if (start === -1) {
      parts.push(unescapeXml(raw.slice(cursor)));
      break;
    }
    if (start > cursor) {
      parts.push(unescapeXml(raw.slice(cursor, start)));
    }
    const end = raw.indexOf(']]>', start + 9);
    if (end === -1) {
      parts.push(raw.slice(start + 9));
      break;
    }
    parts.push(raw.slice(start + 9, end));
    cursor = end + 3;
  }
  return parts.join('').trim();
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrPattern = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of rawAttrs.matchAll(attrPattern)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? '';
    attrs[key] = unescapeXml(value);
  }
  return attrs;
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      starts.push(i + 1);
    }
  }
  return starts;
}

function offsetToLine(lineStarts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid] <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return Math.max(1, hi + 1);
}

interface ChildElementInfo {
  readonly kind: 'failure' | 'error' | 'skipped';
  readonly message?: string;
  readonly type?: string;
  readonly body?: string;
}

interface ParsedOpenTag {
  readonly tagName: string;
  readonly rawAttrs: string;
  readonly selfClosing: boolean;
  readonly endIndex: number; // '>' 위치
}

/** 따옴표로 감싼 속성 값 내부의 '>'를 건너뛰며 여는 태그를 파싱한다. */
function parseOpenTagAt(xml: string, ltIndex: number): ParsedOpenTag | null {
  if (xml.charCodeAt(ltIndex) !== 60 /* '<' */) return null;
  const nameMatch = /^<([A-Za-z_][\w:.-]*)/.exec(xml.slice(ltIndex));
  if (!nameMatch) return null;
  const tagName = nameMatch[1];
  let cursor = ltIndex + nameMatch[0].length;
  // 태그 이름 바로 뒤는 공백, '/', '>' 중 하나여야 한다.
  if (cursor < xml.length) {
    const nextCh = xml[cursor];
    if (!/\s/.test(nextCh) && nextCh !== '/' && nextCh !== '>') {
      return null;
    }
  }

  let quote: '"' | "'" | null = null;
  while (cursor < xml.length) {
    const ch = xml[cursor];
    if (quote !== null) {
      if (ch === quote) quote = null;
      cursor += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cursor += 1;
      continue;
    }
    if (ch === '>') {
      const inner = xml.slice(ltIndex + nameMatch[0].length, cursor);
      const trimmedEnd = inner.trimEnd();
      const selfClosing = trimmedEnd.endsWith('/');
      const rawAttrs = selfClosing ? trimmedEnd.slice(0, -1) : inner;
      return { tagName, rawAttrs, selfClosing, endIndex: cursor };
    }
    cursor += 1;
  }
  return null;
}

function extractOutcomeElement(innerXml: string): ChildElementInfo | null {
  // CDATA와 주석 안의 가짜 태그에 걸리지 않도록 순차 스캔한다.
  const elements: ChildElementInfo[] = [];
  let i = 0;
  while (i < innerXml.length) {
    const lt = innerXml.indexOf('<', i);
    if (lt === -1) break;
    if (innerXml.startsWith('<!--', lt)) {
      const end = innerXml.indexOf('-->', lt + 4);
      i = end === -1 ? innerXml.length : end + 3;
      continue;
    }
    if (innerXml.startsWith('<![CDATA[', lt)) {
      const end = innerXml.indexOf(']]>', lt + 9);
      i = end === -1 ? innerXml.length : end + 3;
      continue;
    }
    const openTag = parseOpenTagAt(innerXml, lt);
    const lowerName = openTag?.tagName.toLowerCase();
    if (
      !openTag ||
      (lowerName !== 'failure' && lowerName !== 'error' && lowerName !== 'skipped')
    ) {
      i = lt + 1;
      continue;
    }
    const tagName = lowerName;
    const attrs = parseAttributes(openTag.rawAttrs);
    const afterOpen = openTag.endIndex + 1;
    let body = '';
    if (openTag.selfClosing) {
      i = afterOpen;
    } else {
      const closePattern = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = innerXml.slice(afterOpen);
      const closeMatch = closePattern.exec(rest);
      if (closeMatch) {
        body = stripCdataAndUnescape(rest.slice(0, closeMatch.index));
        i = afterOpen + closeMatch.index + closeMatch[0].length;
      } else {
        i = innerXml.length;
      }
    }
    elements.push({
      kind: tagName,
      ...(attrs.message !== undefined && attrs.message.length > 0 ? { message: attrs.message } : {}),
      ...(attrs.type !== undefined && attrs.type.length > 0 ? { type: attrs.type } : {}),
      ...(body.length > 0 ? { body } : {}),
    });
  }

  // failure / error가 skipped보다 우선한다.
  const failOrErr = elements.find(item => item.kind === 'failure' || item.kind === 'error');
  if (failOrErr) return failOrErr;
  return elements[0] ?? null;
}

/**
 * JUnit XML 문서를 파싱해 `<testsuite>`/`<testcase>`별 `observation` 및 `verdict(criterion: { kind: 'test' })` 레코드를 생성한다.
 */
export function parseJunitXml(xmlText: string, options: ParseJunitOptions): ParsedJunitResult {
  if (typeof xmlText !== 'string' || xmlText.trim().length === 0 || !xmlText.includes('<')) {
    throw new SchemaError('JUnit XML input must be a non-empty XML string', { path: 'junitXml' });
  }

  const normalizedFile = normalizePosixRelativePath(options.file, 'junit.file');
  const lineStarts = buildLineStarts(xmlText);

  const suiteStack: { name?: string; testCases: JunitTestCase[] }[] = [];
  const completedSuites: { name?: string; testCases: JunitTestCase[] }[] = [];
  const allTestCases: JunitTestCase[] = [];

  let i = 0;
  let sawJunitTag = false;

  while (i < xmlText.length) {
    const lt = xmlText.indexOf('<', i);
    if (lt === -1) break;

    if (xmlText.startsWith('<!--', lt)) {
      const end = xmlText.indexOf('-->', lt + 4);
      i = end === -1 ? xmlText.length : end + 3;
      continue;
    }
    if (xmlText.startsWith('<![CDATA[', lt)) {
      const end = xmlText.indexOf(']]>', lt + 9);
      i = end === -1 ? xmlText.length : end + 3;
      continue;
    }
    if (xmlText.startsWith('<?', lt)) {
      const end = xmlText.indexOf('?>', lt + 2);
      i = end === -1 ? xmlText.length : end + 2;
      continue;
    }

    const closeSuite = /^<\/testsuite\s*>/i.exec(xmlText.slice(lt));
    if (closeSuite) {
      const finished = suiteStack.pop();
      if (finished) completedSuites.push(finished);
      i = lt + closeSuite[0].length;
      continue;
    }

    const openTag = parseOpenTagAt(xmlText, lt);
    if (!openTag) {
      i = lt + 1;
      continue;
    }
    const lowerTag = openTag.tagName.toLowerCase();

    if (lowerTag === 'testsuites') {
      sawJunitTag = true;
      i = openTag.endIndex + 1;
      continue;
    }

    if (lowerTag === 'testsuite') {
      sawJunitTag = true;
      const attrs = parseAttributes(openTag.rawAttrs);
      const suite = {
        ...(attrs.name !== undefined && attrs.name.length > 0 ? { name: attrs.name } : {}),
        testCases: [] as JunitTestCase[],
      };
      if (openTag.selfClosing) {
        completedSuites.push(suite);
      } else {
        suiteStack.push(suite);
      }
      i = openTag.endIndex + 1;
      continue;
    }

    if (lowerTag === 'testcase') {
      sawJunitTag = true;
      const attrs = parseAttributes(openTag.rawAttrs);
      const caseStartOffset = lt;
      let caseEndOffset = openTag.endIndex;
      let innerXml = '';

      if (openTag.selfClosing) {
        i = openTag.endIndex + 1;
      } else {
        const afterOpen = openTag.endIndex + 1;
        const rest = xmlText.slice(afterOpen);
        const closeMatch = /<\/testcase\s*>/i.exec(rest);
        if (!closeMatch) {
          throw new SchemaError(
            `Unclosed <testcase> element near line ${offsetToLine(lineStarts, caseStartOffset)}`,
            { path: 'junitXml' },
          );
        }
        innerXml = rest.slice(0, closeMatch.index);
        caseEndOffset = afterOpen + closeMatch.index + closeMatch[0].length - 1;
        i = caseEndOffset + 1;
      }

      const name = (attrs.name ?? '').trim() || `testcase-${allTestCases.length + 1}`;
      const classname = attrs.classname?.trim() || undefined;
      const fullName = classname ? `${classname}::${name}` : name;
      const suiteName = suiteStack.length > 0 ? suiteStack[suiteStack.length - 1].name : undefined;
      const parsedTime = attrs.time !== undefined ? Number.parseFloat(attrs.time) : undefined;

      const child = extractOutcomeElement(innerXml);
      let outcome: VerdictOutcome = 'pass';
      if (child?.kind === 'failure' || child?.kind === 'error') {
        outcome = 'fail';
      } else if (
        child?.kind === 'skipped' ||
        attrs.status?.toLowerCase() === 'skipped' ||
        attrs.status?.toLowerCase() === 'disabled'
      ) {
        outcome = 'not-run';
      }

      const tc: JunitTestCase = {
        ...(suiteName !== undefined ? { suiteName } : {}),
        ...(classname !== undefined ? { classname } : {}),
        name,
        fullName,
        ...(parsedTime !== undefined && Number.isFinite(parsedTime) ? { time: parsedTime } : {}),
        outcome,
        ...(child !== null ? { detailKind: child.kind } : {}),
        ...(child?.message !== undefined ? { message: child.message } : {}),
        ...(child?.type !== undefined ? { type: child.type } : {}),
        ...(child?.body !== undefined ? { body: child.body } : {}),
        startLine: offsetToLine(lineStarts, caseStartOffset),
        endLine: offsetToLine(lineStarts, caseEndOffset),
      };

      allTestCases.push(tc);
      if (suiteStack.length > 0) {
        suiteStack[suiteStack.length - 1].testCases.push(tc);
      }
      continue;
    }

    i = openTag.endIndex + 1;
  }

  while (suiteStack.length > 0) {
    const leftover = suiteStack.pop();
    if (leftover) completedSuites.push(leftover);
  }

  if (!sawJunitTag) {
    throw new SchemaError('XML document does not contain any <testsuites>, <testsuite>, or <testcase> elements', {
      path: 'junitXml',
    });
  }

  const suites: JunitTestSuite[] = completedSuites.map(suite => {
    let failures = 0;
    let errors = 0;
    let skipped = 0;
    for (const tc of suite.testCases) {
      if (tc.detailKind === 'failure') failures += 1;
      else if (tc.detailKind === 'error') errors += 1;
      else if (tc.outcome === 'not-run') skipped += 1;
    }
    return {
      ...(suite.name !== undefined ? { name: suite.name } : {}),
      tests: suite.testCases.length,
      failures,
      errors,
      skipped,
      testCases: suite.testCases,
    };
  });

  const observations: ObservationRecord[] = [];
  const verdicts: VerificationRecord[] = [];

  for (const tc of allTestCases) {
    const obsLimits: string[] = [
      `JUnit 테스트 케이스 '${tc.fullName}' 실행 결과 기록(outcome=${tc.outcome}).`,
      ...(options.extraLimits ?? []),
    ];
    if (tc.detailKind === 'skipped') {
      obsLimits.push(
        tc.message
          ? `테스트가 실행되지 않고 건너뛰어졌다(skipped): ${tc.message}`
          : '테스트가 실행되지 않고 건너뛰어졌다(skipped).',
      );
    }

    const obs = createObservationRecord({
      commit: options.commit,
      from: options.runId,
      file: normalizedFile,
      lines: [tc.startLine, tc.endLine],
      limits: obsLimits,
    });
    observations.push(obs);

    const conditionParts: string[] = [];
    if (options.conditionPrefix && options.conditionPrefix.trim().length > 0) {
      conditionParts.push(options.conditionPrefix.trim());
    }
    if (tc.suiteName) {
      conditionParts.push(`suite=${tc.suiteName}`);
    }
    conditionParts.push(`testcase=${tc.fullName}`);

    const definitionId = options.definitionIds?.[tc.fullName] ?? options.definitionIds?.[tc.name];

    const verdict = createVerdictRecord({
      commit: options.commit,
      from: options.runId,
      criterion: { kind: 'test', label: tc.fullName },
      condition: conditionParts.join(', '),
      evidenceIds: [obs.id],
      definitionId,
      platform: options.platform,
      outcome: tc.outcome,
      limits: [JUNIT_VERDICT_LIMIT, ...(options.extraLimits ?? [])],
    });
    verdicts.push(verdict);
  }

  return {
    suites,
    testCases: allTestCases,
    observations,
    verdicts,
    limits: dedupeLimits([JUNIT_VERDICT_LIMIT, ...(options.extraLimits ?? [])]),
  };
}
