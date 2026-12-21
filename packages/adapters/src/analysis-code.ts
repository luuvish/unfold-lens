import { posix } from 'node:path';
import ts from 'typescript';
import type { AnalysisFile, ItemDraft } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';

/** 모듈과 심볼을 조사한 커밋 내부에서만 해석한다. tsconfig, 의존성, 대상의 스크립트를 읽거나 실행하지 않는다. */
function snapshotProgram(files: readonly AnalysisFile[]): ts.Program {
  const sources = new Map(files.map(({ path, text }) => ['/' + path, text]));
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    moduleDetection: ts.ModuleDetectionKind.Force,
    allowJs: true, noLib: true, types: [], noEmit: true, jsx: ts.JsxEmit.Preserve,
  };
  return ts.createProgram([...sources.keys()], options, {
    fileExists: path => sources.has(path),
    readFile: path => sources.get(path),
    getSourceFile(path) {
      const text = sources.get(path);
      return text === undefined ? undefined : ts.createSourceFile(path, text, options.target!, true);
    },
    getDefaultLibFileName: () => '',
    writeFile: () => { throw new Error('정적 분석 중에는 파일을 쓸 수 없습니다.'); },
    getCurrentDirectory: () => '/',
    getCanonicalFileName: path => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  });
}

type Owner = { key: string; kind: string };
type Declaration = { path: string; fn: string; port?: string };
type Reference = {
  from: string; path: string; symbol: ts.Symbol; line: number;
  kind: 'calls' | 'entry'; condition?: string;
};

function resolvedSymbol(checker: ts.TypeChecker, expression: ts.Node): ts.Symbol | undefined {
  const symbol = checker.getSymbolAtLocation(expression);
  return symbol && (symbol.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(symbol) : symbol;
}

/** 표준 시험 도구의 import 별칭과 전역 test/it/expect만 인식한다. 지역 동명 함수는 제외한다. */
function testingRole(checker: ts.TypeChecker, call: ts.CallExpression): 'test' | 'assertion' | undefined {
  let expression = call.expression;
  while (ts.isPropertyAccessExpression(expression)) expression = expression.expression;
  if (!ts.isIdentifier(expression)) return undefined;
  const declaration = checker.getSymbolAtLocation(expression)?.declarations?.[0];
  let name = expression.text;
  if (declaration) {
    const imp = ts.findAncestor(declaration, ts.isImportDeclaration);
    if (!imp || !ts.isStringLiteral(imp.moduleSpecifier)) return undefined;
    const module = imp.moduleSpecifier.text;
    if (/^(?:node:)?assert(?:\/strict)?$/.test(module)) return 'assertion';
    if (!['node:test', '@jest/globals', 'vitest', 'mocha'].includes(module)) return undefined;
    if (ts.isImportSpecifier(declaration)) name = declaration.propertyName?.text ?? name;
    if (ts.isImportClause(declaration) && module === 'node:test') name = 'test';
  }
  if (name === 'test' || name === 'it') return 'test';
  if (name === 'assert' || name === 'expect') return 'assertion';
  return undefined;
}

// 단순 이름 대신 해당 호출의 import 선언을 확인한다.
function fastCheck(checker: ts.TypeChecker, expr: ts.Expression): string | undefined {
  const base = ts.isPropertyAccessExpression(expr) ? expr.expression : expr;
  if (!ts.isIdentifier(base)) return;
  const binding = checker.getSymbolAtLocation(base)?.declarations?.[0];
  if (!binding) return;
  const imp = ts.findAncestor(binding, ts.isImportDeclaration);
  if (!imp || !ts.isStringLiteral(imp.moduleSpecifier) || imp.moduleSpecifier.text !== 'fast-check') return;
  if (ts.isImportSpecifier(binding) && expr === base) return (binding.propertyName ?? binding.name).text;
  if ((ts.isNamespaceImport(binding) || ts.isImportClause(binding)) && ts.isPropertyAccessExpression(expr)) {
    return expr.name.text;
  }
}

function propertyCheck(checker: ts.TypeChecker, call: ts.CallExpression) {
  const prop = call.arguments[0];
  if (fastCheck(checker, call.expression) !== 'assert' || !prop || !ts.isCallExpression(prop)
    || !['property','asyncProperty'].includes(fastCheck(checker, prop.expression) ?? '')) return false;
  return prop.arguments.length > 1 && prop.arguments.slice(0, -1).some(arg =>
    ts.isCallExpression(arg) && !!fastCheck(checker, arg.expression));
}

function assertionPractice(checker: ts.TypeChecker, node: ts.Node): ItemDraft['practice'] {
  if (!ts.isCallExpression(node)) return;
  let name: string | undefined;
  if (ts.isPropertyAccessExpression(node.expression)) name = node.expression.name.text;
  else if (ts.isIdentifier(node.expression)) {
    const binding = checker.getSymbolAtLocation(node.expression)?.declarations?.[0];
    if (binding && ts.isImportSpecifier(binding)) name = (binding.propertyName ?? binding.name).text;
  }
  if (!name) return;
  if (/^toMatch(?:Inline)?Snapshot$/.test(name)) return 'snapshot';
  if (!/^(?:toBe|toEqual|toStrictEqual|equal|strictEqual|deepEqual|deepStrictEqual)$/.test(name)) return;
  const expected = node.arguments[name.startsWith('to') ? 0 : 1];
  if (expected && (ts.isLiteralExpression(expected) || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword,
    ts.SyntaxKind.NullKeyword].includes(expected.kind))) return 'example';
}

function exits(statement: ts.Statement): boolean {
  if (ts.isBlock(statement)) return statement.statements.some(exits);
  return ts.isThrowStatement(statement) || ts.isReturnStatement(statement);
}

function conjunction(outer: string | undefined, inner: string): string {
  return outer ? '(' + outer + ') && (' + inner + ')' : inner;
}

export function extractCode(files: readonly AnalysisFile[], sink: DraftSink): void {
  const program = snapshotProgram(files);
  const checker = program.getTypeChecker();
  const targets = new Map<ts.Symbol, Declaration>();
  const references: Reference[] = [];

  for (const source of program.getSourceFiles()) {
    const path = source.fileName.substring(1);
    // 파일 본문에 JS의 U+2028/U+2029가 있어도 저장소와 같은 줄 번호를 사용한다.
    const starts = [0];
    for (const m of source.text.matchAll(/\r\n?|\n/g)) starts.push(m.index + m[0].length);
    const lineAt = (position: number) => {
      let lo = 0, hi = starts.length;
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (starts[mid] <= position) lo = mid;
        else hi = mid;
      }
      return lo + 1;
    };
    const failure = program.getSyntacticDiagnostics(source)[0];
    if (failure) {
      sink.limit(path + ':' + lineAt(failure.start ?? 0) + ' — 구문 오류로 코드 추출을 생략했다.');
      continue;
    }
    const add = (
      node: ts.Node, kind: string, name: string, anchor: string,
      condition?: string, end: ts.Node = node, group = path, practice?: ItemDraft['practice'],
    ) => sink.add({
      path, area: kind === 'test' || kind === 'assertion' ? 'verification' : 'implementation',
      kind, name, group, ...(practice ? { practice } : {}), start: lineAt(node.getStart(source)), end: lineAt(end.end - 1),
      ...(condition ? { condition } : {}),
    }, anchor);
    if (!source.statements.length) continue;
    const moduleKey = add(source, 'component', posix.basename(path), 'module');
    const exported = new Map<ts.Symbol, string[]>();
    const moduleSymbol = checker.getSymbolAtLocation(source);
    for (const port of moduleSymbol ? checker.getExportsOfModule(moduleSymbol) : []) {
      const symbol = (port.flags & ts.SymbolFlags.Alias) ? checker.getAliasedSymbol(port) : port;
      if (symbol.valueDeclaration?.getSourceFile() === source) {
        exported.set(symbol, [...(exported.get(symbol) ?? []), port.getName()]);
      }
    }

    function visit(node: ts.Node, owner: Owner, condition?: string): void {
      const link = (from: string, to: string, kind: string, reason: string) =>
        sink.link({ from, to, kind, reason, state: 'confirmed', condition });

      if (ts.isFunctionDeclaration(node) || ts.isVariableStatement(node) || ts.isMethodDeclaration(node)) {
        for (const tag of ts.getJSDocTags(node)) {
          const kind = tag.tagName.text;
          if (!['requirement', 'contract', 'constraint', 'definition'].includes(kind)) continue;
          if (typeof tag.comment !== 'string' || !tag.comment.trim()) continue;
          const name = tag.comment.trim();
          sink.add({
            path, start: lineAt(tag.getStart(source)), end: lineAt(tag.end - 1),
            group: path + ' › JSDoc', area: 'spec', name, kind,
          }, 'doc/' + name);
        }
      }

      if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ||
          ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
        if (!node.body) return;
        const variable = ts.isVariableDeclaration(node.parent) ? node.parent : undefined;
        const identifier = variable?.name ?? node.name;
        if (identifier) {
          const prefix = ts.isMethodDeclaration(node) && ts.isClassLike(node.parent) && node.parent.name
            ? node.parent.name.text + '.' : '';
          const name = prefix + identifier.getText(source);
          const fn = add(variable ?? node, 'function', name, owner.key + '/' + name, condition);
          link(owner.key, fn, 'contains', '원문에 함수 정의가 있다.');
          const symbol = resolvedSymbol(checker, identifier);
          if (symbol) {
            const interfaces = exported.get(symbol) ?? [];
            for (const portName of interfaces) {
              const port = add(identifier, 'interface', portName, 'export/' + portName);
              link(moduleKey, port, 'provides', '모듈이 이 이름으로 함수를 내보낸다.');
              link(port, fn, 'entry', '내보내기 선언이 이 함수 정의를 가리킨다.');
              // 여러 이름으로 내보내면 특정 접점을 선택하지 않고 정의만 참조한다.
              if (interfaces.length === 1) targets.set(symbol, { path, fn, port });
            }
            if (interfaces.length !== 1) targets.set(symbol, { path, fn });
          }
          visit(node.body, { key: fn, kind: 'function' });
          return;
        }
      }

      if (ts.isIfStatement(node)) {
        const expression = node.expression.getText(source);
        const yes = conjunction(condition, expression);
        visit(node.expression, owner, condition);
        const branch = (from: ts.Node, to: ts.Node, guard: string) => {
          if (owner.kind !== 'function') return;
          const key = add(from, 'behavior', 'if ' + guard, owner.key + '/' + guard, guard, to);
          sink.link({
            from: owner.key, to: key, kind: 'contains', reason: '조건에 따른 처리 경로다.',
            condition: guard, state: 'confirmed',
          });
        };
        branch(node, node.thenStatement, yes);
        visit(node.thenStatement, owner, yes);
        const no = conjunction(condition, '!(' + expression + ')');
        if (node.elseStatement) {
          branch(node.elseStatement, node.elseStatement, no);
          visit(node.elseStatement, owner, no);
        } else if (exits(node.thenStatement) && ts.isBlock(node.parent)) {
          const statements = node.parent.statements;
          const next = statements[statements.indexOf(node) + 1];
          if (next) branch(next, statements[statements.length - 1], no);
        }
        return;
      }

      if (ts.isReturnStatement(node) && owner.kind === 'function' && node.expression &&
          ts.isBinaryExpression(node.expression) && /^[+\-*/%]$/.test(node.expression.operatorToken.getText(source))) {
        const expression = node.expression.getText(source);
        const key = add(node, 'algorithm', expression, owner.key + '/return', condition);
        link(owner.key, key, 'contains', '함수의 반환식에서 산술 연산을 확인했다.');
      }

      if (ts.isCallExpression(node)) {
        const role = testingRole(checker, node);
        const first = node.arguments[0];
        if (role === 'test' && first && ts.isStringLiteralLike(first) && first.text.trim()) {
          const key = add(node, 'test', first.text, first.text, condition);
          ts.forEachChild(node, child => visit(child, { key, kind: 'test' }, condition));
          return;
        }
        const property = owner.kind === 'test' && propertyCheck(checker, node);
        if ((role === 'assertion' || property) && owner.kind === 'test') {
          // expect(value).toEqual(expected)의 기대값까지 인용한다.
          let assertion: ts.Node = node;
          while (ts.isPropertyAccessExpression(assertion.parent) && ts.isCallExpression(assertion.parent.parent)) {
            assertion = assertion.parent.parent;
          }
          const name = assertion.getText(source);
          const key = add(assertion, 'assertion', name, owner.key + '/' + name, condition, assertion, path,
            property ? 'property' : assertionPractice(checker, assertion));
          link(owner.key, key, 'contains', '시험 본문의 단언문이다.');
        }

        const callee = node.expression;
        if (ts.isPropertyAccessExpression(callee) &&
            ['registerTool', 'tool', 'onRequest'].includes(callee.name.text) &&
            first && ts.isStringLiteralLike(first) && first.text.trim()) {
          const provider = callee.expression.getText(source);
          const group = path + ' › ' + provider + '.' + callee.name.text;
          const port = add(node, 'interface', first.text, group + '/' + first.text, condition, node, group);
          sink.link({
            from: moduleKey, to: port, kind: 'provides', state: 'candidate', condition,
            reason: '접점 등록 형태의 코드다. 세션별 노출과 실제 호출은 확인하지 않았다.',
          });
          const handler = node.arguments.at(-1);
          if (handler && (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler))) {
            const fn = add(handler, 'function', first.text + ' handler', port + '/handler', condition);
            link(port, fn, 'entry', '등록 호출의 마지막 인자에 처리 함수가 있다.');
            visit(handler.body, { key: fn, kind: 'function' });
            return;
          }
          const symbol = handler && resolvedSymbol(checker, handler);
          if (symbol) references.push({ from: port, path, symbol, line: lineAt(node.getStart(source)), kind: 'entry', condition });
        }
        const symbol = resolvedSymbol(checker, callee);
        if (symbol) references.push({
          from: owner.key, path, symbol, line: lineAt(node.getStart(source)), kind: 'calls', condition,
        });
      }
      ts.forEachChild(node, child => visit(child, owner, condition));
    }
    visit(source, { key: moduleKey, kind: 'component' });
  }

  for (const ref of references) {
    const target = targets.get(ref.symbol);
    if (!target) continue;
    const to = ref.kind === 'calls' && ref.path !== target.path && target.port ? target.port : target.fn;
    sink.link({
      from: ref.from, to, kind: ref.kind, state: 'candidate', condition: ref.condition,
      reason: ref.path + ':' + ref.line + '에서 확인한 정적 참조다. 실행 여부는 미확인이다.',
    });
  }
}
