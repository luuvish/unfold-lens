import { ADAPTERS_PACKAGE } from '@unfold-lens/adapters';
import { EXPLAINER_PACKAGE } from '@unfold-lens/explainer';
import { INCREMENTAL_PACKAGE } from '@unfold-lens/incremental';

export const APP_PACKAGE = '@unfold-lens/app' as const;

export const APP_LAYER_PACKAGES = [
  ADAPTERS_PACKAGE,
  EXPLAINER_PACKAGE,
  INCREMENTAL_PACKAGE,
] as const;

export * from './analysis.js';
export * from './analysis-report.js';
