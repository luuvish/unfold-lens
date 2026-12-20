import type { ReviewInput, ReviewOutput } from '@unfold-lens/core';
import type { PluginRegistry } from '@unfold-lens/plugin-sdk';
import type { LensStore } from '@unfold-lens/store';
import { TOOLCHAINS_PACKAGE } from '@unfold-lens/toolchains';
import { RUNNERS_PACKAGE } from '@unfold-lens/runners';
import { ADAPTERS_PACKAGE } from '@unfold-lens/adapters';
import { EXPLAINER_PACKAGE } from '@unfold-lens/explainer';
import { INCREMENTAL_PACKAGE } from '@unfold-lens/incremental';

export const APP_PACKAGE = '@unfold-lens/app' as const;

export const APP_LAYER_PACKAGES = [
  TOOLCHAINS_PACKAGE,
  RUNNERS_PACKAGE,
  ADAPTERS_PACKAGE,
  EXPLAINER_PACKAGE,
  INCREMENTAL_PACKAGE,
] as const;

export * from './orchestrator.js';
export * from './workflows.js';

export type { LensStore, PluginRegistry, ReviewInput, ReviewOutput };
export * from './analysis.js';
export * from './analysis-legacy.js';
export * from './analysis-attach.js';
