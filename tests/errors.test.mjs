import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CorruptionError,
  EXIT_CODES,
  EnvironmentError,
  IntegrityError,
  SchemaError,
  ToolUnavailableError,
  UnfoldLensError,
  getExitCode,
} from '@unfold-lens/core';

test('5종 오류 계층과 기반 UnfoldLensError의 종료 코드·필드가 명세와 일치한다', () => {
  const base = new UnfoldLensError('general');
  assert.ok(base instanceof Error);
  assert.equal(base.name, 'UnfoldLensError');
  assert.equal(base.code, 'UNFOLD_LENS_ERROR');
  assert.equal(base.exitCode, EXIT_CODES.GENERAL_ERROR);
  assert.equal(getExitCode(base), 1);

  const integrity = new IntegrityError('dirty tree', { changedPaths: ['src/a.ts'] });
  assert.ok(integrity instanceof UnfoldLensError);
  assert.equal(integrity.name, 'IntegrityError');
  assert.equal(integrity.code, 'INTEGRITY_ERROR');
  assert.equal(integrity.exitCode, EXIT_CODES.INTEGRITY_ERROR);
  assert.deepEqual(integrity.changedPaths, ['src/a.ts']);
  assert.equal(getExitCode(integrity), 2);

  const schema = new SchemaError('bad field', { path: 'record.at', violations: ['missing path'] });
  assert.ok(schema instanceof UnfoldLensError);
  assert.equal(schema.name, 'SchemaError');
  assert.equal(schema.code, 'SCHEMA_ERROR');
  assert.equal(schema.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(schema.path, 'record.at');
  assert.deepEqual(schema.violations, ['missing path']);
  assert.equal(getExitCode(schema), 3);

  const corruption = new CorruptionError('hash mismatch', {
    expectedId: 'ev_' + 'a'.repeat(64),
    actualId: 'ev_' + 'b'.repeat(64),
    path: 'records/c/bad.json',
  });
  assert.ok(corruption instanceof UnfoldLensError);
  assert.ok(!(corruption instanceof SchemaError));
  assert.equal(corruption.name, 'CorruptionError');
  assert.equal(corruption.code, 'CORRUPTION_ERROR');
  assert.equal(corruption.exitCode, EXIT_CODES.SCHEMA_ERROR);
  assert.equal(getExitCode(corruption), 3);

  const unavailable = new ToolUnavailableError('scip-typescript missing', { tool: 'scip-typescript' });
  assert.ok(unavailable instanceof UnfoldLensError);
  assert.equal(unavailable.name, 'ToolUnavailableError');
  assert.equal(unavailable.code, 'TOOL_UNAVAILABLE');
  assert.equal(unavailable.exitCode, EXIT_CODES.ENVIRONMENT_ERROR);
  assert.equal(unavailable.tool, 'scip-typescript');
  assert.equal(getExitCode(unavailable), 5);

  const env = new EnvironmentError('plugin version mismatch', { details: { expected: 1, actual: 2 } });
  assert.ok(env instanceof UnfoldLensError);
  assert.equal(env.name, 'EnvironmentError');
  assert.equal(env.code, 'ENVIRONMENT_ERROR');
  assert.equal(env.exitCode, EXIT_CODES.ENVIRONMENT_ERROR);
  assert.deepEqual(env.details, { expected: 1, actual: 2 });
  assert.equal(getExitCode(env), 5);

  assert.equal(getExitCode(new Error('plain')), 1);
  assert.equal(getExitCode('not an error'), 1);
});
