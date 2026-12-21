import { posix } from 'node:path';
import type { SyntaxNode } from '@lezer/common';
import { parser } from '@lezer/rust';
import type { AnalysisFile, ItemDraft } from '@unfold-lens/core';
import type { DraftSink } from './analysis.js';
import { collectSyntaxLimits, sourceName, sourceRange } from './analysis-syntax.js';

type RustScope = {
  key: string;
  module: string[];
  imports: Map<string, string[][]>;
  condition?: string;
  type?: string;
  trait?: string;
  traitDeclaration?: boolean;
};

type Target = { path: string; key: string; port?: string; condition?: string };

function children(node: SyntaxNode) {
  const nodes: SyntaxNode[] = [];
  for (let c = node.firstChild; c; c = c.nextSibling) nodes.push(c);
  return nodes;
}

function combine(a?: string, b?: string): string | undefined {
  return a && b && a !== b ? '(' + a + ') && (' + b + ')' : a || b;
}

// src/lib.rs, src/foo.rs, src/foo/mod.rs의 관례를 따른다. 서로 다른 패키지의 이름은 합치지 않는다.
function modulePath(path: string): string[] {
  const base = path.replace(/\.rs$/i, '');
  const root = /^(.*(?:^|\/)src)\/(.+)$/.exec(base);
  const parts = (root?.[2] ?? posix.basename(base)).split('/');
  if ((parts.length === 1 && ['lib', 'main'].includes(parts[0])) || parts.at(-1) === 'mod') parts.pop();
  return [root?.[1] ?? posix.dirname(base), ...parts];
}

function paths(scope: RustScope, name: string): string[][] {
  const parts = name.replace(/\s/g, '').split('::');
  const [first, ...rest] = parts;
  if (first === 'crate') return [[scope.module[0], ...rest]];
  if (first === 'self') return [[...scope.module, ...rest]];
  if (first === 'Self' && scope.type) return [[...scope.module, scope.type, ...rest]];
  if (first === 'super') {
    const base = [...scope.module];
    while (parts[0] === 'super') {
      if (base.length === 1) return [];
      parts.shift();
      base.pop();
    }
    return [[...base, ...parts]];
  }
  const imported = scope.imports.get(first);
  if (imported) return imported.map(path => [...path, ...rest]);
  return [[...scope.module, ...parts], ...(scope.imports.get('*') ?? []).map(path => [...path, ...parts])];
}

/** 조사한 파일의 구문만 이용한다. cfg 평가, 매크로 확장 및 타입에 따른 동적 호출 판정은 하지 않는다. */
export function extractRust(files: readonly AnalysisFile[], sink: DraftSink): void {
  const symbols = new Map<string, Target[]>();
  const pending: Array<() => void> = [];
  const define = (parts: string[], target: Target) => {
    const key = JSON.stringify(parts);
    symbols.set(key, [...(symbols.get(key) ?? []), target]);
  };
  for (const file of files) {
    const { path, text } = file;
    const tree = parser.parse(text);
    const range = sourceRange(text);
    const read = (node: SyntaxNode) => sourceName(text, node);
    collectSyntaxLimits(file, tree, sink);
    const damaged = new Set<number>();
    tree.iterate({
      enter(ref) {
        if (ref.type.isError) {
          for (let n = ref.node.parent; n; n = n.parent) {
            if (n.name === 'FunctionItem') { damaged.add(n.from); break; }
          }
        }
        if (ref.name === 'LineComment' || ref.name === 'BlockComment') {
          const comment = read(ref.node).replace(/^\/[/*!]+\s*/, '').replace(/\*\/$/, '').trim();
          const tag = /^@(contract|definition|constraint|requirement)\s+(.+)$/s.exec(comment);
          if (tag) sink.add({
            path, ...range(ref.node), area: 'spec', kind: tag[1], name: tag[2], group: path + ' › rustdoc',
          }, 'doc/' + tag[2]);
        }
      },
    });

    function add(node: SyntaxNode, kind: string, name: string, anchor: string, scope?: RustScope,
      condition = scope?.condition, start: SyntaxNode = node, end: SyntaxNode = node): string {
      const area: ItemDraft['area'] = kind === 'test' || kind === 'assertion' ? 'verification' : 'implementation';
      const group = [path, ...(scope?.module.slice(1) ?? []), scope?.type].filter(Boolean).join(' › ');
      // libtest는 크레이트 루트의 파일명을 생략하고 모듈 경로를 붙인다.
      const modules = scope?.module.slice(/(?:^|\/)src\//.test(path) ? 1 : module.length) ?? [];
      return sink.add({
        path, start: range(start).start, end: range(end).end, area, kind, name, group,
        ...(kind === 'test' && modules.length ? { externalId: [...modules, name].join('::') } : {}),
        ...(condition ? { condition } : {}),
      }, anchor);
    }

    function link(from: string, to: string, kind: string, condition?: string) {
      const reason = kind === 'entry' ? '공개 선언에 함수 본문이 있다.'
        : kind === 'provides' ? '접점 선언을 확인했다.' : '원문에 포함된 선언 또는 처리다.';
      sink.link({ from, to, kind, reason, state: 'confirmed', condition });
    }

    function defer(node: SyntaxNode, scope: RustScope, from: string, name: string,
      kind: 'calls' | 'contains' | 'implements', condition?: string) {
      const location = path + ':' + range(node).start;
      pending.push(() => {
        const candidates = paths(scope, name).flatMap(parts => symbols.get(JSON.stringify([kind, ...parts])) ?? []);
        if (candidates.length > 1) {
          sink.limit(location + ' — ' + name + '의 선언이 여러 개여서 관계를 보류했다.');
          return;
        }
        const target = candidates[0];
        if (!target) return;
        const to = target.path === path ? target.key : target.port ?? target.key;
        sink.link({
          from, to, kind, state: 'candidate', condition: combine(condition, target.condition),
          reason: location + '에서 ' + name + '의 정적 참조를 확인했다. 빌드 조건과 실제 호출은 미확인이다.',
        });
      });
    }

    function collectUse(node: SyntaxNode, scope: RustScope, prefix = '') {
      const nested = node.getChild('UseList');
      if (nested) {
        const base = prefix + text.slice(node.from, nested.from);
        for (const entry of children(nested)) {
          if (!['{', '}', ',', 'BlockComment', 'LineComment'].includes(entry.name)) collectUse(entry, scope, base);
        }
        return;
      }
      const [raw, alias] = (prefix + read(node)).trim().split(/\s+as\s+/);
      const full = raw.replace(/\s/g, '').replace(/::self$/, '');
      const bound = alias ?? full.split('::').at(-1)!;
      const from = /^(?:crate|self|super)::/.test(full) ? scope.module : [scope.module[0]];
      const resolved = paths({ ...scope, module: from, imports: new Map() }, full)[0];
      if (!resolved) return;
      if (bound === '*') resolved.pop();
      scope.imports.set(bound, [...(scope.imports.get(bound) ?? []), resolved]);
    }

    function functionBody(fn: SyntaxNode, body: SyntaxNode, scope: RustScope, owner: string, test: boolean) {
      let locals = new Set<string>();
      fn.getChild('ParamList')?.cursor().iterate(ref => {
        if (ref.name === 'BoundIdentifier') locals.add(read(ref.node));
      });
      const call = (node: SyntaxNode, name: string, condition?: string) => {
        if (locals.has(name)) return;
        defer(node, scope, owner, name, 'calls', condition);
      };
      function visit(node: SyntaxNode, condition?: string) {
        const kind = node.name;
        const branch = (start: SyntaxNode, end: SyntaxNode, guard: string) => {
          if (test) return;
          const key = add(start, 'behavior', guard, owner + '/' + guard, scope, guard, start, end);
          link(owner, key, 'contains', guard);
        };
        if (kind === 'Block') {
          const outer = locals;
          locals = new Set(outer);
          for (const child of children(node)) {
            visit(child, condition);
            const bound = child.name === 'LetDeclaration' && child.getChild('BoundIdentifier');
            if (bound) locals.add(read(bound));
            const guard = child.getChild('IfExpression');
            // 첫 분기에서 곧장 반환하면 이후 같은 블록의 처리는 반대 조건에서만 도달한다.
            if (!guard || child.name !== 'ExpressionStatement' || guard.getChild('else')) continue;
            const yes = guard.getChild('Block');
            const keyword = guard.getChild('if');
            if (!keyword || !yes?.getChildren('ExpressionStatement').some(s => s.getChild('ReturnExpression'))) continue;
            const next = child.nextSibling, last = node.lastChild?.prevSibling;
            if (next && last && next.from <= last.from) {
              condition = combine(condition, '!(' + text.slice(keyword.to, yes.from).trim() + ')');
              branch(next, last, condition!);
            }
          }
          locals = outer;
          return;
        }
        if (kind === 'IfExpression') {
          const yes = node.getChild('Block');
          const keyword = node.getChild('if');
          if (!yes || !keyword) return;
          const guard = text.slice(keyword.to, yes.from).trim();
          if (!guard) return;
          const positive = combine(condition, guard)!;
          const negative = combine(condition, '!(' + guard + ')')!;
          branch(keyword, yes, positive);
          for (const child of children(node)) {
            if (child.from < yes.from) visit(child, condition);
            else if (child.from === yes.from) visit(child, positive);
            else if (['Block', 'IfExpression'].includes(child.name)) {
              if (child.name === 'Block') branch(child, child, negative);
              visit(child, negative);
            }
          }
          return;
        }
        if (kind === 'MatchArm') {
          const arrow = node.getChild('=>');
          const subject = node.parent?.parent;
          if (arrow && subject && node.parent) {
            const guard = text.slice(subject.from, node.parent.from).trim() + ' → ' + text.slice(node.from, arrow.from).trim();
            condition = combine(condition, guard);
            branch(node, node, condition!);
          }
        }
        if (kind === 'CallExpression') {
          const first = node.firstChild;
          const callee = first?.name === 'GenericFunction' ? first.firstChild : first;
          if (callee?.name === 'Identifier' || callee?.name === 'ScopedIdentifier') call(node, read(callee), condition);
          if (callee?.name === 'FieldExpression' && callee.firstChild?.name === 'self' && callee.lastChild) {
            call(node, 'Self::' + read(callee.lastChild), condition);
          }
        }
        if (kind === 'MacroInvocation') {
          const macro = node.firstChild && read(node.firstChild).split('::').at(-1);
          if (!test || !macro || !/^(?:debug_)?assert(?:_eq|_ne|_matches)?$/.test(macro)) return;
          const key = add(node, 'assertion', read(node), owner + '/' + read(node), scope, condition);
          link(owner, key, 'contains', condition);
          // 매크로 인수는 CallExpression 대신 토큰 트리다. 문자열·주석 내부를 탐색하지 않는다.
          node.cursor().iterate(ref => {
            if (ref.name !== 'ParenthesizedTokens') return;
            let head = ref.node.prevSibling;
            if (head?.name !== 'Identifier') return;
            while (head.prevSibling?.name === '::' && head.prevSibling.prevSibling?.name === 'Identifier') {
              head = head.prevSibling.prevSibling;
            }
            // Lezer가 토큰 트리에서 . 을 생략하므로 임의의 값에 대한 메서드를 자유 함수로 오인하지 않는다.
            const gap = text.slice(head.prevSibling?.to ?? node.from, head.from);
            if (!gap.trimEnd().endsWith('.')) call(ref.node, text.slice(head.from, ref.from).trim(), condition);
          });
          return;
        }
        if (kind === 'FunctionItem' || kind === 'MacroDefinition') return;
        for (const child of children(node)) visit(child, condition);
      }
      visit(body, scope.condition);
    }

    function declaration(node: SyntaxNode, scope: RustScope, attrs: string[] = []) {
      if (node.name === 'AttributeItem') {
        const annotations = node.getChildren('Attribute').map(a => read(a.getChild('MetaItem') ?? a));
        for (const child of children(node)) {
          if (child.name !== 'Attribute') declaration(child, scope, annotations);
        }
        return;
      }
      const cfg = attrs.filter(a => /^cfg\s*\(/.test(a)).join(' && ');
      if (cfg) scope = { ...scope, condition: combine(scope.condition, cfg) };
      if (node.name === 'UseDeclaration') {
        const clause = children(node).find(c => !['Vis', 'use', ';', 'LineComment', 'BlockComment'].includes(c.name));
        if (clause) collectUse(clause, scope);
        return;
      }
      const id = node.getChild('BoundIdentifier') ?? node.getChild('TypeIdentifier');
      const name = id && read(id);
      if (node.name === 'FunctionItem' && name && !damaged.has(node.from)) {
        const body = node.getChild('Block');
        const test = attrs.some(s => /^(?:\w+::)*test(?:\s*\(|$)/.test(s));
        const identifier = scope.key + '/' + name;
        const start = node.getChild('fn') ?? node;
        let port: string | undefined;
        if (!test && (scope.traitDeclaration || node.getChild('Vis'))) {
          port = add(node, 'interface', name, identifier, scope, scope.condition, start, node.getChild('ParamList') ?? start);
          link(scope.key, port, 'provides', scope.condition);
          if (scope.trait) define(['implements', ...scope.module, scope.trait, name], { path, key: port, condition: scope.condition });
        }
        if (!body) return;
        const key = add(node, test ? 'test' : 'function', name, identifier, scope, scope.condition, start);
        link(scope.key, key, 'contains', scope.condition);
        if (port) link(port, key, 'entry', scope.condition);
        if (!test) {
          define(['calls', ...scope.module, ...(scope.type ? [scope.type] : []), name], { path, key, port, condition: scope.condition });
          if (scope.trait && !scope.traitDeclaration) defer(node, scope, key, scope.trait + '::' + name, 'implements', scope.condition);
        }
        functionBody(node, body, scope, key, test);
        return;
      }
      if (!['ModItem', 'ImplItem', 'TraitItem', 'StructItem', 'EnumItem', 'UnionItem', 'TypeItem'].includes(node.name)) return;
      const body = node.getChild('DeclarationList');
      const impl = node.name === 'ImplItem';
      const module = node.name === 'ModItem';
      const label = impl && body ? text.slice(node.from, body.from).trim() : name;
      if (!label) return;
      const key = add(node, 'component', label, scope.key + '/' + node.name + '/' + label, scope);
      link(scope.key, key, 'contains', scope.condition);
      if (module && !body) defer(node, scope, key, label, 'contains', scope.condition);
      if (!body) return;
      const member = (n: SyntaxNode | null) => n && read(n).split('<')[0].trim();
      const separator = node.getChild('for');
      const target = (separator ?? node.getChild('TypeParamList') ?? node.getChild('impl'))?.nextSibling;
      const nested: RustScope = module
        ? { key, imports: new Map(), module: [...scope.module, label], condition: scope.condition }
        : {
          ...scope, key, type: impl && target ? member(target) || label : label, traitDeclaration: !impl,
          trait: impl ? member(separator?.prevSibling ?? null) || undefined : label,
        };
      for (const child of children(body)) declaration(child, nested);
    }

    const module = modulePath(path);
    const key = add(tree.topNode, 'component', posix.basename(path), 'file');
    define(['contains', ...module], { path, key });
    const scope = { key, module, imports: new Map() };
    for (const node of children(tree.topNode)) {
      declaration(node, scope);
      if (node.name !== 'MacroInvocation' && node.name !== 'ExpressionStatement') continue;
      const macro = node.name === 'MacroInvocation' ? node : node.getChild('MacroInvocation');
      if (!macro || !/^(?:libfuzzer_sys::)?fuzz_target!\s*[\(\{]\s*\|/.test(read(macro))) continue;
      const target = sink.add({ path, group: path, ...range(macro), area: 'verification', kind: 'test',
        name: 'fuzz_target! ' + posix.basename(path), practice: 'fuzz' }, 'fuzz_target');
      link(key, target, 'contains');
    }
  }
  if (files.length) sink.limit('Rust 구문 기준이다. cfg 활성화 여부, 매크로 확장과 타입 기반 메서드 선택은 조사하지 않았다.');
  for (const resolve of pending) resolve();
}
