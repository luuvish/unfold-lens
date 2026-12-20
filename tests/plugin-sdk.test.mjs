import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EnvironmentError } from '@unfold-lens/core';
import {
  PLUGIN_API_VERSION,
  assertValidPlugin,
  isCompatiblePluginApiVersion,
} from '@unfold-lens/plugin-sdk';
import { STORE_PACKAGE } from '@unfold-lens/store';
import { TOOLCHAINS_PACKAGE } from '@unfold-lens/toolchains';
import { RUNNERS_PACKAGE } from '@unfold-lens/runners';
import { ADAPTERS_PACKAGE } from '@unfold-lens/adapters';
import { EXPLAINER_PACKAGE } from '@unfold-lens/explainer';
import { INCREMENTAL_PACKAGE } from '@unfold-lens/incremental';
import { APP_PACKAGE } from '@unfold-lens/app';
import { EXPLORER_PACKAGE } from '@unfold-lens/explorer';
import { CLI_PACKAGE } from 'unfold-lens';

test('PLUGIN_API_VERSION은 1이고 플러그인 계약을 검증한다 (UL-ARCH-016, UL-COL-005)', async () => {
  assert.equal(PLUGIN_API_VERSION, 1);
  assert.equal(isCompatiblePluginApiVersion(1), true);
  assert.equal(isCompatiblePluginApiVersion(2), false);
  assert.equal(isCompatiblePluginApiVersion('1'), false);

  const registered = { runners: [], toolchains: [], adapters: [] };
  const registry = {
    registerRunner(runner) { registered.runners.push(runner); },
    registerToolchainProvider(provider) { registered.toolchains.push(provider); },
    registerAdapter(adapter) { registered.adapters.push(adapter); },
  };

  const plugin = {
    name: 'unfold-lens-adapter-sample',
    version: '0.1.0',
    pluginApiVersion: PLUGIN_API_VERSION,
    register(reg) {
      reg.registerRunner({
        kind: 'local',
        async probe() { return { kind: 'local', available: true }; },
        async execute() { throw new Error('unused'); },
      });
      reg.registerToolchainProvider({
        name: 'ambient',
        async detect() { return null; },
        async prepare() { throw new Error('unused'); },
      });
      reg.registerAdapter({
        kind: 'static',
        name: 'sample-static',
        languages: ['typescript'],
        async detect() { return { detected: true, language: 'typescript' }; },
        async collect() {
          return { stage: 'source-read', records: [], suggestedBehaviors: [], implementationSearches: [], limits: [] };
        },
      });
    },
  };

  assertValidPlugin(plugin);
  await plugin.register(registry);
  assert.equal(registered.runners.length, 1);
  assert.equal(registered.toolchains.length, 1);
  assert.equal(registered.adapters.length, 1);

  for (const invalid of [
    null,
    {},
    { name: 'p', version: '1.0.0', pluginApiVersion: 2, register() {} },
    { name: '', version: '1.0.0', pluginApiVersion: 1, register() {} },
    { name: 'p', version: '', pluginApiVersion: 1, register() {} },
    { name: 'p', version: '1.0.0', pluginApiVersion: 1 },
  ]) {
    assert.throws(() => assertValidPlugin(invalid), err =>
      err instanceof EnvironmentError && err.exitCode === 5);
  }
});

test('11개 모노레포 패키지가 모두 dist/ ESM exports로 정상 로드된다 (UL-ARCH-008)', () => {
  assert.deepEqual(
    [
      STORE_PACKAGE,
      TOOLCHAINS_PACKAGE,
      RUNNERS_PACKAGE,
      ADAPTERS_PACKAGE,
      EXPLAINER_PACKAGE,
      INCREMENTAL_PACKAGE,
      APP_PACKAGE,
      EXPLORER_PACKAGE,
      CLI_PACKAGE,
    ],
    [
      '@unfold-lens/store',
      '@unfold-lens/toolchains',
      '@unfold-lens/runners',
      '@unfold-lens/adapters',
      '@unfold-lens/explainer',
      '@unfold-lens/incremental',
      '@unfold-lens/app',
      '@unfold-lens/explorer',
      'unfold-lens',
    ],
  );
});
