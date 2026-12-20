#!/usr/bin/env node
import process from 'node:process';
import { EXIT_CODES } from '@unfold-lens/core';
import { runCli } from './main.js';

runCli(process.argv.slice(2))
  .then(code => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[ERROR] ${message}\n`);
    process.exitCode = EXIT_CODES.GENERAL_ERROR;
  });
