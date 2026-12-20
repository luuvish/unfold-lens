import { posix } from 'node:path';
import type { AnalysisArea, AnalysisFile } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';

type Token = { value: string; line: number; column: number };
type Scope = { namespace: string; owner: string; opened: string[]; variables: Set<string> };
type SymbolTarget = { path: string; key: string; exported?: string };
type Reference = {
  path: string; token: Token; from: string; scope: Scope; imports: Set<string>;
};

const identifier = /(?:«[^»\n]+»|[_\p{L}][_\p{L}\p{M}\p{N}'!?]*)(?:\.(?:«[^»\n]+»|[_\p{L}][_\p{L}\p{M}\p{N}'!?]*))*/uy;
const named = (value: string) => /^[_«\p{L}]/u.test(value);
const modifiers = new Set(['private', 'public', 'protected', 'noncomputable', 'unsafe', 'partial', 'local', 'meta']);
const proofs = new Set(['theorem', 'lemma', 'example']);
const declarations = new Set(['def', 'abbrev', 'structure', 'opaque', 'axiom', ...proofs]);
const commands = new Set([
  ...declarations, 'namespace', 'end', 'section', 'import', 'open', 'attribute', 'variable',
  'universe', 'include', 'omit', 'module', 'set_option', 'export', 'mutual', 'inductive',
  'class', 'instance', 'syntax', 'macro', 'macro_rules', 'notation', 'infix', 'infixr', 'infixl',
  'initialize', 'elab', 'elab_rules', 'deriving',
]);

/** 중첩 주석, 여러 줄에 걸친 문자열과 문자 리터럴 안의 키워드를 제외한다. */
function lex({ path, text }: AnalysisFile, sink: DraftSink): Token[] {
  const tokens: Token[] = [];
  let depth = 0, quote = '';
  const atom = /r#*"|#\w+!?|'(?:\\(?:u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)|[^\\'])'|(?:0[xob][0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]+)?)|:=|=>|./uy;
  for (const [n, line] of text.split(/\r\n?|\n/).entries()) {
    for (let i = 0; i < line.length;) {
      if (quote) {
        if (line.startsWith(quote, i)) {
          if (tokens.at(-1)?.line !== n + 1) tokens.push({ value: '…', line: n + 1, column: i });
          i += quote.length;
          quote = '';
        } else i += quote === '"' && line[i] === '\\' ? 2 : 1;
        continue;
      }
      if (line.startsWith('/-', i)) { depth++; i += 2; continue; }
      if (depth) {
        if (line.startsWith('-/', i)) { depth--; i += 2; }
        else i++;
        continue;
      }
      if (line.startsWith('--', i)) break;
      if (/\s/u.test(line[i])) { i++; continue; }
      atom.lastIndex = identifier.lastIndex = i;
      const raw = line[i] === 'r' && /^r#*"/.test(line.slice(i));
      let value = (!raw && identifier.exec(line)?.[0]) || atom.exec(line)![0];
      const column = i;
      i += value.length;
      if (raw || value === '"') {
        quote = raw ? '"' + value.slice(1, -1) : '"';
        value = '"…"';
      }
      tokens.push({ value, column, line: n + 1 });
    }
  }
  if (depth || quote) sink.limit(path + ' — 닫히지 않은 주석 또는 문자열 이후는 조사하지 못했다.');
  return tokens;
}

// 속성과 수식어는 다음 선언에 포함한다. 들여쓴 where 내부의 지역 선언은 따로 내보내지 않는다.
function commandStarts(tokens: Token[]) {
  const starts: { start: number; head: number }[] = [];
  let indent = Infinity;
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i - 1]?.line === tokens[i].line || tokens[i].column > indent) continue;
    const start = i;
    while (tokens[i]?.value === '@' && tokens[i + 1]?.value === '[') {
      i += 2;
      let depth = 1;
      while (depth && i < tokens.length) {
        if (tokens[i].value === '[') depth++;
        if (tokens[i].value === ']') depth--;
        i++;
      }
    }
    while (modifiers.has(tokens[i]?.value)) i++;
    const value = tokens[i]?.value;
    if (!value || !(commands.has(value) || value.startsWith('#'))) continue;
    starts.push({ start, head: i });
    indent = declarations.has(value) ? tokens[start].column : Infinity;
  }
  return starts;
}

function bodyIndex(tokens: Token[]): number {
  let depth = 0;
  for (const [i, token] of tokens.entries()) {
    if ('([{⦃'.includes(token.value)) depth++;
    else if (')]}⦄'.includes(token.value)) depth--;
    else if (depth === 0 && [':=', 'where', '|'].includes(token.value)) return i;
  }
  return tokens.length;
}

function localNames(tokens: Token[]) {
  const local = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const value = tokens[i].value;
    const binder = ['(', '{', '[', '⦃'].includes(value);
    if (!binder && !['fun', 'λ', '∀', 'let', 'have', 'intro'].includes(value)) continue;
    let j = i + 1;
    while (tokens[j] && named(tokens[j].value)) j++;
    if (!binder || tokens[j]?.value === ':') {
      for (const t of tokens.slice(i + 1, j)) local.add(t.value);
    }
  }
  return local;
}

function resolve(ref: Reference, targets: Map<string, SymbolTarget[]>, sink: DraftSink) {
  const { path, token, scope } = ref;
  const find = (name: string) => (targets.get(name) ?? []).filter(t => t.path === path ||
    (t.exported && [...ref.imports].some(p => t.path === p || t.path.endsWith('/' + p))));
  const prefix = scope.namespace ? scope.namespace.split('.') : [];
  const name = token.value;
  let choices: SymbolTarget[] = [];
  if (name.startsWith('_root_.')) choices = find(name.slice(7));
  else {
    while (prefix.length && !choices.length) {
      choices = find(prefix.join('.') + '.' + name);
      prefix.pop();
    }
    if (!choices.length) {
      choices = [...new Set([...find(name), ...scope.opened.flatMap(p => find(p + '.' + name))])];
    }
  }
  if (choices.length > 1) {
    sink.limit(path + ':' + token.line + ' — ' + name + ' 참조 후보가 여럿이라 연결을 보류했다.');
  } else if (choices.length === 1) {
    const target = choices[0];
    const to = target.path === path ? target.key : target.exported!;
    if (to !== ref.from) sink.link({
      from: ref.from, to, kind: 'references', state: 'candidate',
      reason: path + ':' + token.line + '의 이름 참조다. Lean 이름 해석과 실행 여부는 미확인이다.',
    });
  }
}

/** 대상 코드를 실행하거나 Lake를 호출하지 않는다. 선언한 명제, 증명 본문과 검사 명령을 분리한다. */
export function extractLean(files: readonly AnalysisFile[], sink: DraftSink): void {
  const targets = new Map<string, SymbolTarget[]>();
  const references: Reference[] = [];
  for (const file of files) {
    const { path } = file;
    const tokens = lex(file, sink);
    if (!tokens.length) continue;
    const component = sink.add({
      area: 'implementation', kind: 'component', name: posix.basename(path), group: path,
      path, start: tokens[0].line, end: tokens.at(-1)!.line,
    }, 'module');
    let scope: Scope = { namespace: '', owner: component, opened: [], variables: new Set() };
    const stack: Scope[] = [];
    const imports = new Set<string>();
    const starts = commandStarts(tokens);
    const link = (from: string, to: string, kind: string, reason: string) =>
      sink.link({ from, to, kind, reason, state: 'confirmed' });
    const qualify = (s: string) => s.startsWith('_root_.') ? s.slice(7) :
      scope.namespace ? scope.namespace + '.' + s : s;
    for (const [i, { start, head }] of starts.entries()) {
      const prefix = tokens.slice(start, head);
      const attrs = prefix.map(t => t.value);
      const command = tokens[head].value;
      const args = tokens.slice(head + 1, starts[i + 1]?.start);
      const line = tokens[start].line;
      const end = args.at(-1)?.line ?? tokens[head].line;
      const symbol = args[0]?.value;
      const group = scope.namespace ? path + ' › ' + scope.namespace : path;
      const limit = (message: string) => sink.limit(path + ':' + line + ' — ' + message);
      const add = (area: AnalysisArea, kind: string, name: string, first = line, last = end) =>
        sink.add({ area, kind, name, path, start: first, end: last, group }, name);

      if (command === 'import') {
        for (const t of args) if (named(t.value)) imports.add(t.value.replaceAll('.', '/') + '.lean');
        continue;
      }
      if (command === 'variable') {
        scope = { ...scope, variables: new Set([...scope.variables, ...localNames(args)]) };
        continue;
      }
      if (command === 'open') {
        if (args.every(t => named(t.value) && !['scoped', 'in', 'hiding', 'renaming'].includes(t.value))) {
          scope = { ...scope, opened: [...scope.opened, ...args.map(t => t.value)] };
        } else limit('제한된 open 구문의 범위는 해석하지 않았다.');
        continue;
      }
      if (command === 'end') { scope = stack.pop() ?? scope; continue; }
      if (command === 'section') { stack.push(scope); continue; }
      if (command === 'namespace' && symbol) {
        const namespace = qualify(symbol);
        const owner = add('implementation', 'component', namespace);
        link(scope.owner, owner, 'contains', 'Lean 이름공간을 선언한다.');
        stack.push(scope);
        scope = { ...scope, namespace, owner };
        continue;
      }
      const replacement = (command === 'attribute' ? args : prefix)
        .find(t => t.value === 'implemented_by' || t.value === 'extern');
      if (replacement) {
        limit(replacement.value + ' 속성이 있다. 증명한 정의와 실행 구현의 일치는 미확인이다.');
      }
      const action = command === '#check' || command === '#eval' || command === '#eval!';
      if (!action && !declarations.has(command)) continue;
      const anonymous = command === 'example';
      if (!symbol || (!action && !anonymous && !named(symbol))) {
        limit('선언의 이름 또는 본문을 식별하지 못했다.');
        continue;
      }
      if (args.some(t => /^(?:sorry|admit|(?:Lean\.)?sorryAx)$/.test(t.value))) {
        limit('sorry 또는 admit이 나타난다. 확인되지 않은 부분이 남아 있다.');
      }
      const body = anonymous || action ? args : args.slice(1);
      const split = bodyIndex(body);
      const local = localNames(body);
      function collect(from: string, parts: Token[]) {
        const seen = new Set<string>();
        for (const token of parts) {
          if (!named(token.value) || seen.has(token.value)) continue;
          const root = token.value.split('.', 1)[0];
          if (local.has(root) || scope.variables.has(root)) continue;
          seen.add(token.value);
          references.push({ from, path, token, scope, imports });
        }
      }
      if (action) {
        const title = command + ' ' + body.map(t => t.value).join(' ');
        const key = add('verification', command === '#check' ? 'check' : 'test', title);
        collect(key, body);
        continue;
      }
      const name = anonymous ? qualify('example ' + body.slice(0, split).map(t => t.value).join(' ')) : qualify(symbol);
      const headEnd = body[split - 1]?.line ?? args[0].line;
      let key: string;
      let port: string | undefined;
      if (proofs.has(command)) {
        key = add('spec', 'proposition', name, line, headEnd);
        collect(key, body.slice(0, split));
        const term = body[split]?.value === ':=' ? split + 1 : split;
        if (term < body.length) {
          const proof = add('verification', 'proof', name, body[term].line);
          link(proof, key, 'targets', '이 명제를 대상으로 증명 항을 작성했다. 증명 통과 여부는 미확인이다.');
          collect(proof, body.slice(term));
        } else limit('명제의 증명 본문을 식별하지 못했다.');
        if (anonymous) continue;
      } else if (command === 'axiom') {
        key = add('spec', 'axiom', name);
        limit('axiom ' + name + '은 증명의 전제다. 실제 의존 여부는 Lean 검사 결과가 필요하다.');
        collect(key, body);
      } else if (command !== 'structure' &&
                 (split === body.length || (body[split].value === ':=' && split + 1 === body.length))) {
        limit(command + ' ' + name + '의 실제 구현 본문을 찾지 못했다.');
        if (attrs.includes('private')) continue;
        key = add('implementation', 'interface', name);
        sink.link({ from: scope.owner, to: key, kind: 'provides', state: 'candidate',
          reason: '이름과 형식만 확인했다. 구현과 노출 여부는 미확인이다.' });
        collect(key, body);
      } else {
        const kind = command === 'structure' ? 'structure' : command === 'abbrev' ? 'abbreviation' : 'function';
        key = add('implementation', kind, name);
        link(scope.owner, key, 'contains', 'Lean 선언이 이 범위에 있다.');
        if (!attrs.includes('private')) {
          port = add('implementation', 'interface', name, line, headEnd);
          sink.link({ from: scope.owner, to: port, kind: 'provides', state: 'candidate',
            reason: '비공개로 표시되지 않은 선언이다. 외부 노출 여부는 미확인이다.' });
          link(port, key, 'entry', '접점에 해당하는 Lean 선언이다.');
        }
        if (command === 'opaque') limit('opaque 선언의 실제 구현은 별도로 확인해야 한다.');
        collect(key, body);
      }
      const entries = targets.get(name) ?? [];
      if (replacement?.value === 'implemented_by') {
        const alternate = prefix[prefix.indexOf(replacement) + 1];
        if (alternate && named(alternate.value)) collect(key, [alternate]);
      }
      entries.push({ path, key, exported: attrs.includes('private') ? undefined : port ?? key });
      targets.set(name, entries);
    }
  }
  if (files.length) sink.limit('Lean 정적 분석이다. 매크로 확장·전이 import·타입 추론·공리 의존성·증명 성공·#eval 수행은 미확인이다.');
  for (const ref of references) resolve(ref, targets, sink);
}
