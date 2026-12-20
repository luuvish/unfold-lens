import type { AnyRecord } from '@unfold-lens/core';
import type {
  Adapter,
  AdapterContext,
  AdapterDetection,
  DynamicAdapter,
  DynamicFallbackStage,
  ProofAdapter,
  StaticAdapter,
  StaticFallbackStage,
} from '@unfold-lens/plugin-sdk';
import type { LensStore } from '@unfold-lens/store';

export const ADAPTERS_PACKAGE = '@unfold-lens/adapters' as const;

export * from './records.js';
export * from './fallback.js';
export * from './formats/index.js';
export * from './languages/index.js';
export * from './registry.js';

export type {
  Adapter,
  AdapterContext,
  AdapterDetection,
  AnyRecord,
  DynamicAdapter,
  DynamicFallbackStage,
  LensStore,
  ProofAdapter,
  StaticAdapter,
  StaticFallbackStage,
};

export * from './analysis.js';
