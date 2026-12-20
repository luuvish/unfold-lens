import type { ReviewOutput } from '@unfold-lens/core';
import type { LensStore } from '@unfold-lens/store';

export const INCREMENTAL_PACKAGE = '@unfold-lens/incremental' as const;

export type LinkStalenessState = 'current' | 'reusable' | 'outdated' | 'orphaned';

export type { LensStore, ReviewOutput };
