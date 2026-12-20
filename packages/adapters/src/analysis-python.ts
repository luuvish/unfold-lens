import { posix } from 'node:path';
import { parser } from '@lezer/python';
import type { SyntaxNode } from '@lezer/common';
import type { AnalysisFile } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';
import { collectSyntaxLimits, sourceName, sourceRange } from './analysis-syntax.js';
import { isPythonTestFile } from './languages/python.js';

interface Scope {
  kind: 'module' | 'class' | 'function' | 'test';
  key: string;
  name: string;
  parent?: Scope;
  port?: string;
  testClass?: boolean;
  // 문자열은 import한 원래 이름이다. 매개변수나 재할당으로 가려진 이름은 null로 남긴다.
  bindings: Map<string, Scope | string | null>;
}
interface Call { owner: Scope; name: string; line: number; path: string; condition?: string }

function children(node: SyntaxNode): SyntaxNode[] {
  const nodes = [];
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.name !== 'Comment') nodes.push(c);
  }
  return nodes;
}

function bind(scope: Scope, name: string, value: Scope | string | null) {
  const previous = scope.bindings.get(name);
  scope.bindings.set(name, previous === undefined || previous === value ? value : null);
}

function lookup(scope: Scope, name: string): Scope | string | null | undefined {
  for (let s: Scope | undefined = scope; s; s = s.parent) {
    // 메서드 본문에서 클래스 멤버를 이름만으로 참조할 수 없다.
    if (s !== scope && s.kind === 'class') continue;
    if (s.bindings.has(name)) return s.bindings.get(name);
  }
  return undefined;
}

function imports(file: AnalysisFile, node: SyntaxNode, scope: Scope, sink: DraftSink) {
  const tokens = children(node).filter(c => c.name !== '(' && c.name !== ')').map(c => sourceName(file.text, c));
  const split = tokens.indexOf('import');
  if (split < 0) return;
  let prefix = tokens.slice(1, split).join('');
  const dots = prefix.match(/^\.+/)?.[0].length ?? 0;
  if (dots) {
    const parts = file.path.split('/');
    if (dots >= parts.length) {
      sink.limit(file.path + ' — 상대 import의 상위 패키지를 확인할 수 없습니다.');
      return;
    }
    prefix = [...parts.slice(0, -dots), prefix.slice(dots)].filter(Boolean).join('.');
  }
  for (const part of tokens.slice(split + 1).join(' ').split(',')) {
    const [name, alias] = part.trim().split(/\s+as\s+/).map(s => s.replaceAll(' ', ''));
    if (name === '*') sink.limit(file.path + ' — 와일드카드 import의 이름을 추정하지 않습니다.');
    else if (name) {
      const imported = prefix ? prefix + '.' + name : alias ? name : name.split('.')[0];
      bind(scope, alias ?? name.split('.')[0], imported);
    }
  }
}

function and(outer: string | undefined, inner: string): string {
  return outer ? '(' + outer + ') and (' + inner + ')' : inner;
}

/** 실제 인터프리터·설정 파일 없이 커밋 안의 모듈과 명시적인 import만 대조한다. */
export function extractPython(files: readonly AnalysisFile[], sink: DraftSink): void {
  const modules = new Map<string, Scope[]>();
  const calls: Call[] = [];
  for (const file of files) {
    const { path, text } = file;
    const stub = /\.pyi$/i.test(path);
    const tree = parser.parse(text);
    collectSyntaxLimits(file, tree, sink);
    const invalid = new Set<number>();
    tree.iterate({ enter(ref) {
      if (!ref.type.isError) return;
      let node = ref.node;
      while (node.parent && node.parent.name !== 'Script') node = node.parent;
      invalid.add(node.from);
    } });
    const root = tree.topNode;
    const statements = children(root).filter(n => !invalid.has(n.from));
    if (!statements.length) continue;
    const range = sourceRange(text);
    const raw = (n: SyntaxNode) => sourceName(text, n);
    const add = (node: SyntaxNode, kind: string, name: string, anchor: string,
      condition?: string, last = node, externalId?: string) => sink.add({
      area: kind === 'test' || kind === 'assertion' ? 'verification' : 'implementation',
      path, group: path, start: range(node).start, end: range(last).end, name, kind,
      ...(externalId && externalId !== name ? { externalId } : {}),
      ...(condition ? { condition } : {}),
    }, anchor);
    const module: Scope = {
      kind: 'module', name: posix.basename(path), bindings: new Map(),
      key: add(root, 'component', posix.basename(path), 'module'),
    };
    const dotted = path.replace(/(?:\/__init__)?\.pyi?$/i, '').replaceAll('/', '.');
    for (const key of new Set([dotted, dotted.replace(/^src\./, '')])) {
      modules.set(key, [...(modules.get(key) ?? []), module]);
    }
    const isTest = isPythonTestFile(path) || module.name === 'tests.py';
    // 정적 __all__ 목록이 없는 경우 밑줄로 시작하지 않는 이름은 공개 접점 후보에 그친다.
    const exports = statements.filter(n => n.firstChild && /^__all__\b/.test(raw(n.firstChild)));
    const value = exports.length === 1 && exports[0].name === 'AssignStatement' ? exports[0].lastChild : null;
    const literal = value && ['ArrayExpression', 'TupleExpression'].includes(value.name)
      && children(value).every(n => ['(', ')', '[', ']', ','].includes(n.name)
        || (n.name === 'String' && /^(['"])[\p{L}_][\p{L}\p{N}_]*\1$/u.test(raw(n))));
    const publicNames = literal ? new Set(value.getChildren('String').map(n => raw(n).slice(1, -1))) : null;
    if (exports.length && !publicNames) sink.limit(path + ' — 동적 __all__ 목록을 확인할 수 없습니다.');

    function visit(node: SyntaxNode, owner: Scope, condition?: string) {
      const link = (from: string, to: string, kind: string, reason: string, candidate = false) =>
        sink.link({ from, to, kind, reason, condition, state: candidate ? 'candidate' : 'confirmed' });
      const assertion = () => {
        const key = add(node, 'assertion', raw(node), owner.key + '/' + raw(node), condition);
        link(owner.key, key, 'contains', '시험 본문에서 단언을 확인했습니다.');
      };
      const branch = (start: SyntaxNode, end: SyntaxNode, guard: string) => {
        if (owner.kind === 'test') return;
        const key = add(start, 'behavior', 'if ' + guard, owner.key + '/' + guard, guard, end);
        sink.link({ from: owner.key, to: key, kind: 'contains', reason: '조건에 따른 처리 경로입니다.',
          state: 'confirmed', condition: guard });
      };
      if (node.name === 'ImportStatement') return imports(file, node, owner, sink);
      if (node.name === 'ClassDefinition' || node.name === 'FunctionDefinition') {
        const ident = node.getChild('VariableName');
        const body = node.getChild('Body');
        if (!ident || !body) return;
        const name = raw(ident);
        const cls = node.name === 'ClassDefinition';
        const bases = node.getChild('ArgList');
        const unittest = bases && children(bases).some(n => {
          const [base, prop] = raw(n).split('.');
          const imported = lookup(owner, base);
          return typeof imported === 'string' &&
            /^unittest\.(?:IsolatedAsyncio)?TestCase$/.test(prop ? imported + '.' + prop : imported);
        });
        const decorators = node.parent?.getChildren('Decorator').map(raw) ?? [];
        const fixture = decorators.some(d => /\bfixture\b/.test(d));
        const testClass = cls && (unittest || (isTest && name.startsWith('Test')));
        const test = !cls && !stub && /^test_[\p{L}\p{N}_]/u.test(name) && !fixture &&
          (owner.kind === 'module' ? isTest : owner.testClass);
        const display = test && owner.kind === 'class' && owner.name.startsWith('Test')
          ? owner.name + '::' + name : name;
        const anchor = owner.key + '/' + name;
        const visible = !test && !testClass && !fixture && (owner === module ? publicNames?.has(name) ?? !name.startsWith('_')
          : owner.kind === 'class' && !!owner.port && !name.startsWith('_'));
        const port = visible ? add(node, 'interface', name, anchor, condition, node.getChild('ParamList') ?? ident) : undefined;
        if (port) {
          const explicit = owner === module && publicNames !== null;
          link(owner.key, port, 'provides', explicit ? '__all__ 목록에 포함된 선언입니다.'
            : 'Python 이름 규약에 따른 공개 접점 후보입니다. 실제 노출 여부는 미확인입니다.', !explicit);
        }
        if (stub && !cls && !port) return;
        const symbol = test && owner.kind === 'class' ? owner.name + '::' + name : undefined;
        const key = stub && !cls ? port! : add(node, cls ? 'component' : test ? 'test' : 'function',
          display, anchor, condition, node, symbol);
        if (key !== port) link(owner.key, key, 'contains', '원문에서 선언의 소속을 확인했습니다.');
        if (port && key !== port) link(port, key, 'entry', '같은 선언의 구현 위치입니다.');
        const inner: Scope = {
          key, parent: owner, name, port, bindings: new Map(), kind: cls ? 'class' : test ? 'test' : 'function',
          testClass,
        };
        bind(owner, name, inner);
        if (stub && !cls) return;
        for (const param of node.getChild('ParamList')?.getChildren('VariableName') ?? []) {
          bind(inner, raw(param), null);
        }
        visit(body, inner, condition);
        return;
      }
      if (node.name === 'Body') {
        const statements = children(node).filter(c => c.name !== ':');
        let guard = condition;
        for (const [index, stmt] of statements.entries()) {
          visit(stmt, owner, guard);
          // 단일 if 블록이 직접 반환하거나 예외를 던지면 뒤의 문장에 도달하는 조건이 좁혀진다.
          if (stmt.name !== 'IfStatement' || !statements[index + 1] || stmt.getChildren('Body').length !== 1) continue;
          const block = stmt.getChild('Body');
          if (!block?.prevSibling || !children(block).some(c => ['ReturnStatement', 'RaiseStatement'].includes(c.name))) continue;
          guard = and(guard, 'not (' + raw(block.prevSibling) + ')');
          branch(statements[index + 1], statements.at(-1)!, guard);
        }
        return;
      }
      if (node.name === 'IfStatement') {
        let remaining = condition;
        for (const block of node.getChildren('Body')) {
          const expr = block.prevSibling;
          if (!expr) continue;
          const otherwise = expr.name === 'else';
          if (!otherwise) visit(expr, owner, remaining);
          const guard = otherwise ? remaining : and(remaining, raw(expr));
          if (guard) branch(otherwise ? expr : expr.prevSibling ?? expr, block, guard);
          visit(block, owner, guard);
          if (!otherwise) remaining = and(remaining, 'not (' + raw(expr) + ')');
        }
        return;
      }
      if (node.name === 'AssertStatement' && owner.kind === 'test') assertion();
      if (node.name === 'ReturnStatement' && owner.kind === 'function') {
        const expression = node.getChild('BinaryExpression');
        if (expression?.getChild('ArithOp')) {
          const key = add(node, 'algorithm', raw(expression), owner.key + '/return', condition);
          link(owner.key, key, 'contains', '반환값을 계산하는 산술식입니다.');
        }
      }
      if (node.name === 'CallExpression' && node.firstChild) {
        const callee = raw(node.firstChild).replace(/\s+/g, '');
        const [base] = callee.split('.');
        const imported = lookup(owner, base);
        const qualified = typeof imported === 'string' ? imported + callee.slice(base.length) : callee;
        if (owner.kind === 'test' && (/^self\.assert[A-Z]/.test(callee)
          || /^pytest\.(raises|warns)$/.test(qualified))) assertion();
        else if (/^[\p{L}_][.\p{L}\p{N}_]*$/u.test(callee)) {
          calls.push({ owner, name: callee, path, line: range(node).start, condition });
        }
      }
      if (['AssignStatement', 'UpdateStatement', 'NamedExpression', 'ForStatement'].includes(node.name)) {
        for (const target of children(node)) {
          if (['AssignOp', 'UpdateOp', 'in'].includes(target.name)) break;
          if (target.name === 'VariableName') bind(owner, raw(target), null);
        }
      }
      if (/ComprehensionExpression$|^LambdaExpression$/.test(node.name)) {
        sink.limit(path + ' — 컴프리헨션과 람다 내부의 지역 이름은 해석하지 않습니다.');
        return;
      }
      for (const child of children(node)) visit(child, owner, condition);
    }
    for (const node of statements) visit(node, module);
  }

  for (const call of calls) {
    const [base, ...members] = call.name.split('.');
    const binding = lookup(call.owner, base);
    let target: Scope | string | null | undefined = binding;
    if (typeof binding === 'string') {
      const parts = [...binding.split('.'), ...members];
      const symbol = parts.pop()!;
      const matches = modules.get(parts.join('.')) ?? [];
      if (matches.length > 1) {
        sink.limit(call.path + ':' + call.line + ' — import 대상 모듈이 여러 개여서 호출을 연결하지 않았습니다.');
        continue;
      }
      target = matches[0]?.bindings.get(symbol);
    } else if (members.length) {
      const receiver = ['self', 'cls'].includes(base) ? call.owner.parent : binding;
      target = members.length === 1 && receiver?.kind === 'class' ? receiver.bindings.get(members[0]) : undefined;
    }
    if (target === null) sink.limit(call.path + ':' + call.line + ' — 지역 이름 또는 중복 선언으로 호출 대상이 불명확합니다.');
    if (!target || typeof target === 'string' || target.kind === 'test') continue;
    sink.link({
      from: call.owner.key, to: typeof binding === 'string' && target.port ? target.port : target.key,
      kind: 'calls', state: 'candidate', condition: call.condition,
      reason: call.path + ':' + call.line + '의 정적 참조입니다. 실행 여부는 미확인입니다.',
    });
  }
}
