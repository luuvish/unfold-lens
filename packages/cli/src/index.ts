import { EXIT_CODES, type ExitCode } from '@unfold-lens/core';
import { APP_PACKAGE } from '@unfold-lens/app';
import { EXPLORER_PACKAGE } from '@unfold-lens/explorer';

export const CLI_PACKAGE = 'unfold-lens' as const;
export const CLI_LAYER_DEPS = [APP_PACKAGE, EXPLORER_PACKAGE] as const;

export * from './parse.js';
export * from './format.js';
export * from './main.js';

export { EXIT_CODES, type ExitCode };
