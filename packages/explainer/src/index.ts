import {
  validateExplanation,
  type ExplanationFile,
  type ExplanationValidationInput,
  type ExplanationViolation,
} from '@unfold-lens/core';
import type { LensStore } from '@unfold-lens/store';

export const EXPLAINER_PACKAGE = '@unfold-lens/explainer' as const;

export * from './scaffold.js';
export * from './validator.js';

export {
  validateExplanation,
  type ExplanationFile,
  type ExplanationValidationInput,
  type ExplanationViolation,
  type LensStore,
};
