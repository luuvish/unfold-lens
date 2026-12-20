import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * [docs/spec/01-system-architecture.md] 2절의 정적 의존성 허용 행렬.
 * - workspaceDeps: `dependencies` 및 실제 `import`에 허용되는 내부 워크스페이스 패키지 디렉터리 이름
 * - nodeBuiltins: `import`가 허용되는 `node:*` 표준 모듈 목록
 */
export const DEPENDENCY_MATRIX = {
  core: {
    packageName: '@unfold-lens/core',
    workspaceDeps: [],
    nodeBuiltins: ['node:crypto'],
  },
  'plugin-sdk': {
    packageName: '@unfold-lens/plugin-sdk',
    workspaceDeps: ['core'],
    nodeBuiltins: [],
  },
  store: {
    packageName: '@unfold-lens/store',
    workspaceDeps: ['core'],
    nodeBuiltins: ['node:fs', 'node:fs/promises', 'node:path', 'node:child_process', 'node:crypto'],
  },
  toolchains: {
    packageName: '@unfold-lens/toolchains',
    workspaceDeps: ['core', 'plugin-sdk', 'store'],
    nodeBuiltins: ['node:fs', 'node:fs/promises', 'node:path', 'node:os', 'node:child_process'],
  },
  runners: {
    packageName: '@unfold-lens/runners',
    workspaceDeps: ['core', 'plugin-sdk', 'store'],
    nodeBuiltins: ['node:fs', 'node:fs/promises', 'node:path', 'node:child_process', 'node:net', 'node:stream'],
  },
  adapters: {
    packageName: '@unfold-lens/adapters',
    workspaceDeps: ['core', 'plugin-sdk', 'store'],
    nodeBuiltins: ['node:path', 'node:stream', 'node:fs', 'node:fs/promises', 'node:util', 'node:url', 'node:buffer', 'node:crypto'],
  },
  explainer: {
    packageName: '@unfold-lens/explainer',
    workspaceDeps: ['core', 'store'],
    nodeBuiltins: ['node:path', 'node:util', 'node:url', 'node:crypto', 'node:buffer'],
  },
  incremental: {
    packageName: '@unfold-lens/incremental',
    workspaceDeps: ['core', 'store'],
    nodeBuiltins: ['node:path', 'node:util', 'node:url', 'node:crypto', 'node:buffer'],
  },
  app: {
    packageName: '@unfold-lens/app',
    workspaceDeps: ['core', 'plugin-sdk', 'store', 'toolchains', 'runners', 'adapters', 'explainer', 'incremental'],
    nodeBuiltins: ['node:path', 'node:util', 'node:url', 'node:crypto', 'node:buffer', 'node:events'],
  },
  explorer: {
    packageName: '@unfold-lens/explorer',
    workspaceDeps: ['core', 'store', 'explainer', 'incremental'],
    nodeBuiltins: ['node:http', 'node:fs', 'node:fs/promises', 'node:path', 'node:url', 'node:util', 'node:crypto'],
  },
  cli: {
    packageName: 'unfold-lens',
    workspaceDeps: ['core', 'app', 'explorer'],
    nodeBuiltins: ['node:util', 'node:process', 'node:path'],
  },
};

const NAME_TO_DIR = new Map(
  Object.entries(DEPENDENCY_MATRIX).map(([dir, spec]) => [spec.packageName, dir]),
);

const BARE_BUILTINS = new Set(
  builtinModules.map(name => (name.startsWith('node:') ? name.slice(5) : name)),
);

const SOURCE_EXTENSIONS = new Set(['.ts', '.mts', '.cts', '.js', '.mjs', '.cjs']);

/** 문자열 리터럴을 보존하면서 `//`·`/* *\/` 주석만 공백으로 치환한다. */
function stripComments(source) {
  let out = '';
  let i = 0;
  let quote = null;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote !== null) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** 소스 텍스트에서 모든 정적 import/export, side-effect import, dynamic import, require 지정자를 추출한다. */
export function extractModuleSpecifiers(source) {
  const clean = stripComments(source);
  const specifiers = [];
  const patterns = [
    /\b(?:import|export)(?:\s+type)?(?:\s*\*\s*(?:as\s+[A-Za-z_$][\w$]*\s*)?|\s*\{[^;{}]*\}|\s+[A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^;{}]*\}))?)\s*from\s*['"]([^'"]+)['"]/g,
    /(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const regex of patterns) {
    for (const match of clean.matchAll(regex)) {
      if (match[1]) specifiers.push(match[1]);
    }
  }
  return specifiers;
}

function collectSourceFiles(dir) {
  if (!existsSync(dir)) return [];
  const files = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      files.push(...collectSourceFiles(full));
    } else if (SOURCE_EXTENSIONS.has(extname(entry)) && !entry.endsWith('.d.ts')) {
      files.push(full);
    }
  }
  return files;
}

function resolveWorkspacePackage(specifier) {
  if (specifier === 'unfold-lens' || specifier.startsWith('unfold-lens/')) {
    return 'cli';
  }
  if (specifier.startsWith('@unfold-lens/')) {
    const parts = specifier.split('/');
    const pkgName = `${parts[0]}/${parts[1]}`;
    return NAME_TO_DIR.get(pkgName) ?? null;
  }
  return null;
}

function classifyNodeBuiltin(specifier) {
  if (specifier.startsWith('node:')) {
    const bare = specifier.slice(5);
    const rootMod = bare.split('/')[0];
    if (BARE_BUILTINS.has(bare) || BARE_BUILTINS.has(rootMod)) {
      return { isBuiltin: true, normalized: specifier, hasNodePrefix: true };
    }
    return { isBuiltin: true, normalized: specifier, hasNodePrefix: true };
  }
  const rootMod = specifier.split('/')[0];
  if (BARE_BUILTINS.has(specifier) || BARE_BUILTINS.has(rootMod)) {
    return { isBuiltin: true, normalized: `node:${specifier}`, hasNodePrefix: false };
  }
  return { isBuiltin: false, normalized: specifier, hasNodePrefix: false };
}

function detectCycles(graph) {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map();
  const stack = [];
  const cycles = [];

  for (const node of graph.keys()) color.set(node, WHITE);

  function dfs(node) {
    color.set(node, GRAY);
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      if (!graph.has(next)) continue;
      const state = color.get(next);
      if (state === GRAY) {
        const startIdx = stack.indexOf(next);
        cycles.push([...stack.slice(startIdx), next]);
      } else if (state === WHITE) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(node, BLACK);
  }

  for (const node of graph.keys()) {
    if (color.get(node) === WHITE) dfs(node);
  }
  return cycles;
}

function checkExportsPointToDist(pkgDirName, exportsField, violations) {
  const visit = (value, keyPath) => {
    if (typeof value === 'string') {
      if (!value.startsWith('./dist/')) {
        violations.push(`[exports] packages/${pkgDirName}/package.json ${keyPath} must point to ./dist/ (got '${value}')`);
      }
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [key, nested] of Object.entries(value)) {
        visit(nested, `${keyPath}.${key}`);
      }
    }
  };
  if (exportsField === undefined) {
    violations.push(`[exports] packages/${pkgDirName}/package.json is missing exports field`);
    return;
  }
  visit(exportsField, 'exports');
}

/**
 * 워크스페이스 전체의 package.json, tsconfig.json, 실제 소스 import 및 순환 의존을 정적 검증한다.
 */
export function checkWorkspaceDeps(rootDir) {
  const violations = [];
  const packagesDir = join(rootDir, 'packages');

  if (!existsSync(packagesDir)) {
    return { ok: false, violations: [`Missing packages directory: ${packagesDir}`], checkedPackages: 0, checkedFiles: 0 };
  }

  const actualDirs = readdirSync(packagesDir)
    .filter(name => statSync(join(packagesDir, name)).isDirectory())
    .sort();
  const expectedDirs = Object.keys(DEPENDENCY_MATRIX).sort();

  for (const dir of expectedDirs) {
    if (!actualDirs.includes(dir)) {
      violations.push(`[layout] Missing expected workspace package directory: packages/${dir}`);
    }
  }
  for (const dir of actualDirs) {
    if (!Object.prototype.hasOwnProperty.call(DEPENDENCY_MATRIX, dir)) {
      violations.push(`[layout] Unexpected workspace package not in dependency matrix: packages/${dir}`);
    }
  }

  // 루트 tsconfig.json Project References 확인
  const rootTsconfigPath = join(rootDir, 'tsconfig.json');
  if (existsSync(rootTsconfigPath)) {
    const rootTsconfig = JSON.parse(readFileSync(rootTsconfigPath, 'utf8'));
    const refs = new Set((rootTsconfig.references ?? []).map(ref => ref.path));
    for (const dir of expectedDirs) {
      if (!refs.has(`packages/${dir}`) && !refs.has(`./packages/${dir}`)) {
        violations.push(`[tsconfig] Root tsconfig.json is missing project reference to packages/${dir}`);
      }
    }
  }

  const pkgJsonGraph = new Map();
  const importGraph = new Map();
  let checkedFiles = 0;

  for (const dir of actualDirs) {
    const spec = DEPENDENCY_MATRIX[dir];
    if (!spec) continue;

    const allowedWorkspace = new Set(spec.workspaceDeps);
    const allowedNode = new Set(spec.nodeBuiltins);
    const pkgDir = join(packagesDir, dir);
    const pkgJsonPath = join(pkgDir, 'package.json');

    pkgJsonGraph.set(dir, new Set());
    importGraph.set(dir, new Set());

    if (!existsSync(pkgJsonPath)) {
      violations.push(`[package.json] Missing packages/${dir}/package.json`);
      continue;
    }

    const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    if (pkgJson.name !== spec.packageName) {
      violations.push(`[package.json] packages/${dir} name mismatch: expected '${spec.packageName}', got '${pkgJson.name}'`);
    }
    checkExportsPointToDist(dir, pkgJson.exports, violations);

    const declaredDeps = new Set();
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) {
      const deps = pkgJson[section] ?? {};
      for (const depName of Object.keys(deps)) {
        const targetDir = resolveWorkspacePackage(depName);
        if (targetDir === null) {
          if (depName.startsWith('@unfold-lens/')) {
            violations.push(`[package.json] packages/${dir} (${section}) references unknown internal package '${depName}'`);
          }
          continue;
        }
        if (section === 'dependencies') {
          declaredDeps.add(targetDir);
        }
        pkgJsonGraph.get(dir).add(targetDir);
        if (targetDir === dir) {
          violations.push(`[package.json] packages/${dir} must not depend on itself ('${depName}')`);
        } else if (!allowedWorkspace.has(targetDir)) {
          violations.push(`[package.json] packages/${dir} (${section}) is NOT allowed to depend on '${depName}' (packages/${targetDir})`);
        }
      }
    }

    // 패키지 tsconfig.json Project References 확인
    const tsconfigPath = join(pkgDir, 'tsconfig.json');
    if (existsSync(tsconfigPath)) {
      const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf8'));
      for (const ref of tsconfig.references ?? []) {
        const refAbs = resolve(pkgDir, ref.path);
        const relToPackages = relative(packagesDir, refAbs).replaceAll('\\', '/');
        if (relToPackages === dir) {
          violations.push(`[tsconfig] packages/${dir}/tsconfig.json must not reference itself`);
        } else if (!allowedWorkspace.has(relToPackages)) {
          violations.push(`[tsconfig] packages/${dir}/tsconfig.json is NOT allowed to reference '${ref.path}' (packages/${relToPackages})`);
        }
      }
    }

    // 실제 소스 파일의 import/export 정적 검사
    const srcFiles = collectSourceFiles(join(pkgDir, 'src'));
    for (const filePath of srcFiles) {
      checkedFiles += 1;
      const relFile = relative(rootDir, filePath).replaceAll('\\', '/');
      const source = readFileSync(filePath, 'utf8');
      const specifiers = extractModuleSpecifiers(source);

      for (const specifier of specifiers) {
        if (specifier.startsWith('.')) {
          const targetAbs = resolve(dirname(filePath), specifier);
          const relInsidePkg = relative(pkgDir, targetAbs);
          if (relInsidePkg.startsWith('..')) {
            violations.push(`[import] ${relFile} uses relative import escaping package boundary: '${specifier}'`);
          }
          continue;
        }

        const wsTarget = resolveWorkspacePackage(specifier);
        if (wsTarget !== null) {
          importGraph.get(dir).add(wsTarget);
          if (wsTarget === dir) {
            violations.push(`[import] ${relFile} imports its own package '${specifier}'`);
          } else if (!allowedWorkspace.has(wsTarget)) {
            violations.push(`[import] ${relFile} imports disallowed workspace package '${specifier}' (packages/${wsTarget})`);
          } else if (!declaredDeps.has(wsTarget)) {
            violations.push(`[import] ${relFile} imports '${specifier}' which is not declared in packages/${dir}/package.json#dependencies`);
          }
          continue;
        }

        if (specifier.startsWith('@unfold-lens/')) {
          violations.push(`[import] ${relFile} imports unknown internal package '${specifier}'`);
          continue;
        }

        const builtin = classifyNodeBuiltin(specifier);
        if (builtin.isBuiltin) {
          if (!builtin.hasNodePrefix) {
            violations.push(`[import] ${relFile} must use 'node:' prefix for Node builtin '${specifier}'`);
          }
          if (!allowedNode.has(builtin.normalized)) {
            violations.push(`[import] ${relFile} imports disallowed Node builtin '${specifier}' for packages/${dir} (allowed: ${spec.nodeBuiltins.length ? spec.nodeBuiltins.join(', ') : 'none'})`);
          }
        }
      }
    }
  }

  for (const cycle of detectCycles(pkgJsonGraph)) {
    violations.push(`[cycle] Workspace package.json dependency cycle detected: ${cycle.join(' -> ')}`);
  }
  for (const cycle of detectCycles(importGraph)) {
    violations.push(`[cycle] Source import dependency cycle detected: ${cycle.join(' -> ')}`);
  }

  return {
    ok: violations.length === 0,
    violations,
    checkedPackages: actualDirs.length,
    checkedFiles,
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const result = checkWorkspaceDeps(rootDir);
  if (!result.ok) {
    console.error(`Dependency check failed with ${result.violations.length} violation(s):`);
    for (const violation of result.violations) {
      console.error(`  - ${violation}`);
    }
    process.exit(1);
  }
  console.log(`check:deps OK (${result.checkedPackages} packages, ${result.checkedFiles} source files verified, 0 cycles).`);
}
