import type { ExecutionEnvironment } from '@unfold-lens/core';
import type {
  DetectedToolchain,
  ResolvedToolchain,
  ToolchainProvider,
  ToolchainRequest,
} from '@unfold-lens/plugin-sdk';
import type { LensStore } from '@unfold-lens/store';

export const TOOLCHAINS_PACKAGE = '@unfold-lens/toolchains' as const;

export type {
  DetectedToolchain,
  ExecutionEnvironment,
  LensStore,
  ResolvedToolchain,
  ToolchainProvider,
  ToolchainRequest,
};
