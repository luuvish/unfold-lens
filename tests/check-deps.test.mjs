import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkWorkspaceDeps, extractModuleSpecifiers } from '../scripts/check-deps.mjs';

const repoRoot = resolve(import.meta.dirname, '..');

function withTempWorkspace(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'unfold-lens-deps-'));
  try {
    cpSync(join(repoRoot, 'tsconfig.json'), join(dir, 'tsconfig.json'));
    cpSync(join(repoRoot, 'packages'), join(dir, 'packages'), {
      recursive: true,
      filter: src => !src.endsWith('/dist') && !src.endsWith('.tsbuildinfo'),
    });
    mutate(dir);
    return checkWorkspaceDeps(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('실제 모노레포가 정적 의존성 허용 행렬을 만족한다 (UL-ARCH-007)', () => {
  const result = checkWorkspaceDeps(repoRoot);
  assert.equal(result.ok, true, result.violations.join('\n'));
  assert.equal(result.checkedPackages, 11);
  assert.ok(result.checkedFiles >= 16);
});

test('check:deps는 core의 I/O 모듈, plugin-sdk의 Node 내장 모듈, explorer의 실행 계층 의존 및 순환을 차단한다', () => {
  const coreFs = withTempWorkspace(dir => {
    writeFileSync(
      join(dir, 'packages/core/src/bad.ts'),
      "import { readFileSync } from 'node:fs';\nexport const x = readFileSync;\n",
    );
  });
  assert.equal(coreFs.ok, false);
  assert.ok(coreFs.violations.some(v => v.includes('node:fs') && v.includes('packages/core')));

  const sdkCrypto = withTempWorkspace(dir => {
    writeFileSync(
      join(dir, 'packages/plugin-sdk/src/bad.ts'),
      "import { createHash } from 'node:crypto';\nexport const h = createHash;\n",
    );
  });
  assert.equal(sdkCrypto.ok, false);
  assert.ok(sdkCrypto.violations.some(v => v.includes('node:crypto') && v.includes('packages/plugin-sdk')));

  const explorerRunners = withTempWorkspace(dir => {
    const pkgPath = join(dir, 'packages/explorer/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies['@unfold-lens/runners'] = '0.1.0';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    writeFileSync(
      join(dir, 'packages/explorer/src/bad.ts'),
      "import { RUNNERS_PACKAGE } from '@unfold-lens/runners';\nexport const r = RUNNERS_PACKAGE;\n",
    );
  });
  assert.equal(explorerRunners.ok, false);
  assert.ok(explorerRunners.violations.some(v => v.includes('[package.json]') && v.includes('explorer') && v.includes('runners')));
  assert.ok(explorerRunners.violations.some(v => v.includes('[import]') && v.includes('explorer') && v.includes('runners')));

  const cycle = withTempWorkspace(dir => {
    const corePkgPath = join(dir, 'packages/core/package.json');
    const corePkg = JSON.parse(readFileSync(corePkgPath, 'utf8'));
    corePkg.dependencies = { '@unfold-lens/store': '0.1.0' };
    writeFileSync(corePkgPath, JSON.stringify(corePkg, null, 2));
  });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.violations.some(v => v.includes('[cycle]')));

  const escapeImport = withTempWorkspace(dir => {
    writeFileSync(
      join(dir, 'packages/explorer/src/escape.ts'),
      "import '../../runners/src/index.js';\n",
    );
  });
  assert.equal(escapeImport.ok, false);
  assert.ok(escapeImport.violations.some(v => v.includes('escaping package boundary')));

  const bareBuiltin = withTempWorkspace(dir => {
    writeFileSync(
      join(dir, 'packages/core/src/bare.ts'),
      "import { createHash } from 'crypto';\nexport const h = createHash;\n",
    );
  });
  assert.equal(bareBuiltin.ok, false);
  assert.ok(bareBuiltin.violations.some(v => v.includes("must use 'node:' prefix")));

  const badExports = withTempWorkspace(dir => {
    const pkgPath = join(dir, 'packages/core/package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.exports['.'].default = './src/index.ts';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
  });
  assert.equal(badExports.ok, false);
  assert.ok(badExports.violations.some(v => v.includes('[exports]') && v.includes('./dist/')));
});

test('extractModuleSpecifiers는 주석과 문자열 오탐을 피하고 다양한 ESM 구문을 추출한다', () => {
  const sample = `
    // import { nope } from 'node:fs';
    /* export * from 'node:http'; */
    export const msg = "text from 'not-a-module'";
    import{createHash}from'node:crypto';
    export type { Foo } from '@unfold-lens/core';
    const dyn = import('node:path');
  `;
  assert.deepEqual(extractModuleSpecifiers(sample), ['node:crypto', '@unfold-lens/core', 'node:path']);
});
