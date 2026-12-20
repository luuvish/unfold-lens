import type { ExplanationFile, ReviewIssue, ReviewOutput } from '@unfold-lens/core';
import type { LensStore } from '@unfold-lens/store';
import { EXPLAINER_PACKAGE } from '@unfold-lens/explainer';
import { INCREMENTAL_PACKAGE } from '@unfold-lens/incremental';

export const EXPLORER_PACKAGE = '@unfold-lens/explorer' as const;

export const EXPLORER_READ_DEPS = [EXPLAINER_PACKAGE, INCREMENTAL_PACKAGE] as const;

export type { ExplanationFile, LensStore, ReviewIssue, ReviewOutput };
