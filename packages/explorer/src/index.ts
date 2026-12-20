import type { ExplanationFile, ReviewIssue, ReviewOutput } from '@unfold-lens/core';
import type { LensStore } from '@unfold-lens/store';
import { EXPLAINER_PACKAGE } from '@unfold-lens/explainer';

export const EXPLORER_PACKAGE = '@unfold-lens/explorer' as const;

export const EXPLORER_READ_DEPS = [EXPLAINER_PACKAGE] as const;

export * from './view-model.js';
export * from './report-html.js';
export * from './report-md.js';
export * from './report-io.js';
export * from './analysis-report.js';
export * from './server.js';

export type { ExplanationFile, LensStore, ReviewIssue, ReviewOutput };
