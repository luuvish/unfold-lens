import type { AnyRecord } from '@unfold-lens/core';
import type {
  Adapter,
  AdapterContext,
  AdapterDetection,
  DynamicAdapter,
  ProofAdapter,
  StaticAdapter,
} from '@unfold-lens/plugin-sdk';
import type { LensStore } from '@unfold-lens/store';

export const ADAPTERS_PACKAGE = '@unfold-lens/adapters' as const;

export type {
  Adapter,
  AdapterContext,
  AdapterDetection,
  AnyRecord,
  DynamicAdapter,
  LensStore,
  ProofAdapter,
  StaticAdapter,
};
