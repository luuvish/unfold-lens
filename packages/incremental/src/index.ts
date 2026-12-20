import type { ReviewOutput } from '@unfold-lens/core';
import type { LensStore } from '@unfold-lens/store';

export const INCREMENTAL_PACKAGE = '@unfold-lens/incremental' as const;

export {
  analyzeCommitStaleness,
  buildCarryoverCandidates,
  hunkOverlapsLineRange,
  isStaticLinkKind,
  isStaticRecord,
  parseUnifiedDiffHunks,
  remintStaticRecord,
  type BuildCarryoverInput,
  type CarryoverCandidates,
  type CarryoverLinkCandidate,
  type CarryoverRecordCandidate,
  type CommitStalenessResult,
  type LinkStalenessDetail,
  type LinkStalenessState,
  type RecordStalenessEntry,
  type StaticLinkKind,
  type StaticRecord,
  type UnifiedDiffHunk,
} from './staleness.js';

export {
  DIFF_SCHEMA_VERSION,
  diffCommits,
  diffPlatforms,
  type CommitDiffLinkStaleness,
  type CommitDiffResult,
  type ConformanceOutcomeOrNone,
  type ConformanceRegression,
  type DiffResult,
  type PlatformBehaviorDiff,
  type PlatformBehaviorSummary,
  type PlatformConformanceSummary,
  type PlatformDiffResult,
  type PlatformVerdictSummary,
  type StatusTransition,
  type StatusTransitionAxis,
} from './diff.js';

export type { LensStore, ReviewOutput };
export * from './analysis-diff.js';
