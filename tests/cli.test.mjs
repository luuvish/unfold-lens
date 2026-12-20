import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLI_COMMANDS, CLI_PACKAGE, CliUsageError, EXIT_CODES, parseCliArgs, runCli,
} from 'unfold-lens';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';

const bin = fileURLToPath(new URL('../packages/cli/dist/bin.js', import.meta.url));

function invoke(cwd, args, expected = EXIT_CODES.OK) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [bin, ...args], {
    cwd, encoding: 'utf8', timeout: 30_000, maxBuffer: 16e6,
  });
  assert.ifError(error);
  assert.equal(status, expected, stderr);
  if (expected !== EXIT_CODES.OK) {
    assert.equal(stdout, '');
    return stderr;
  }
  assert.equal(stderr, '');
  return args.includes('--json') ? JSON.parse(stdout) : stdout;
}

test('CLI · 단일 analysis 명령의 도움말과 버전, 폐지한 명령의 오류 출력을 확인한다', async t => {
  const { root } = await makeShipmentRepo(t);
  assert.equal(CLI_PACKAGE, 'unfold-lens');
  assert.deepEqual(CLI_COMMANDS, ['analysis']);
  const help = invoke(root, ['--help']);
  assert.match(help, /unfold-lens analysis/);
  for (const action of ['scan', 'list', 'show', 'apply', 'run', 'diff', 'serve']) {
    assert.ok(help.includes('  ' + action), action);
  }
  assert.deepEqual(invoke(root, ['analysis', '--json', '--help']), { command: 'help', text: help });
  const version = invoke(root, ['--version', '--json']);
  assert.equal(version.name, 'unfold-lens');
  assert.match(version.version, /^\d+\.\d+\.\d+/);
  for (const retired of [
    'init', 'doctor', 'collect', 'export', 'import', 'annotate', 'review', 'explain', 'diff', 'report', 'serve',
  ]) assert.throws(() => parseCliArgs([retired]), CliUsageError, retired);
  for (const args of [['collect'], ['analysis', 'attach'], ['analysis', 'migrate']]) {
    assert.match(invoke(root, [...args, '--json'], EXIT_CODES.GENERAL_ERROR), /CLI_USAGE_ERROR/);
  }
  assert.deepEqual(invoke(root, ['--json', 'analysis', 'list']), { results: [] });
  assert.ok(!(await readdir(root)).includes('.unfold-lens'));
});

test('CLI · 작업별 옵션, 숫자 범위, 중복 값과 실행 명령의 경계를 검사한다', () => {
  const run = ['run', '--result', 'R', '--format', 'tap'];
  for (const args of [
    ['scan', '--level', 'L1'], ['scan', 'extra'], ['scan', '--commit', ' '],
    ['scan', '--target', 'src', '--target=elsewhere'], ['list', '--commit', 'HEAD'],
    ['list', '--', 'node'], ['list', '--json', '--json'], ['show'], ['show', '--result', 'R', '--result', 'Q'],
    ['show', '--result', 'R', '--format', 'tap'],
    ['show', '--result', 'R', '--find', 'text', '--item', 'id'],
    ['apply', '--input', 'patch.json'], ['apply', '--result', 'R'],
    ['diff', '--result', 'R'], ['diff', '--base', 'A'],
    ['serve', '--host', '0.0.0.0'], ['serve', '--port', '65536'], ['serve', '--port', '1.5'],
    ['serve', '--port', '12x'], ['serve', '--commit', 'HEAD'],
    ['run', '--format', 'tap', '--', 'node'], ['run', '--result', 'R', '--', 'node'],
    ['run', '--result', 'R', '--format', 'html', '--', 'node'],
    [...run], [...run, '--'], [...run, '--', ' '], [...run, 'node'],
    [...run, '--timeout', '0', '--', 'node'], [...run, '--timeout', '2147483648', '--', 'node'],
  ]) {
    assert.throws(() => parseCliArgs(['analysis', ...args]), CliUsageError, args.join(' '));
  }
  const args = ['node', 'path with spaces', '--target', 'another folder', '--result', 'Q', '--json', '--'];
  for (const format of ['tap', 'rust', 'python', 'lean']) {
    const parsed = parseCliArgs([
      '--target', 'project', 'analysis', 'run', '--result=R', '--format', format, '--timeout=10',
      '--non-interactive', '--', ...args,
    ]);
    assert.equal(parsed.global.target, 'project');
    assert.equal(parsed.global.json, false);
    assert.equal(parsed.global.nonInteractive, true);
    assert.deepEqual(parsed.payload, { action: 'run', format, args, result: 'R', timeoutMs: 10 });
  }
});

test('CLI · 정적 조사 후 작업 트리가 바뀌어도 저장 결과와 보고서를 JSON 한 건으로 읽는다', async t => {
  const { root, commit } = await makeShipmentRepo(t);
  const scan = invoke(root, ['analysis', 'scan', '--json', '--commit', commit]);
  assert.equal(scan.commit, commit);
  assert.deepEqual(scan.runs, []);
  assert.ok(!('behaviors' in scan));
  assert.ok(!('legacy' in scan));
  await writeFile(join(root, 'src', 'order.ts'), 'throw new Error("changed");\n');
  const show = ['analysis', 'show', '--result', scan.id, '--json'];
  assert.deepEqual(invoke(root, show), scan);
  for (const format of ['html', 'markdown']) {
    const report = invoke(root, [...show, '--format', format]);
    assert.equal(report.id, scan.id);
    assert.equal(report.format, format);
    assert.ok(report.content.includes('reject shortage'));
  }
  const error = invoke(root, [...show, '--item', 'missing'], EXIT_CODES.SCHEMA_ERROR);
  assert.match(error, /SCHEMA_ERROR/);
  assert.deepEqual(invoke(root, ['analysis', 'list', '--json']), { results: [scan.id] });
  assert.deepEqual(await readdir(join(root, '.unfold-lens')), ['analysis']);
});

test('CLI · analysis serve가 루프백에서 읽기 전용 조회를 시작하고 중단 신호로 종료한다', async t => {
  const { root } = await makeShipmentRepo(t);
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  let stdout = '';
  let stderr = '';
  const serving = runCli(['analysis', 'serve', '--port', '0', '--json'], {
    cwd: () => root,
    signal: controller.signal,
    stdout: chunk => { stdout += chunk; ready.resolve(); },
    stderr: chunk => { stderr += chunk; },
  });
  try {
    await Promise.race([ready.promise, serving]);
    assert.equal(stderr, '');
    const { host, port, url } = JSON.parse(stdout);
    assert.equal(host, '127.0.0.1');
    assert.ok(port > 0 && port <= 65535);
    assert.equal(url, 'http://127.0.0.1:' + port);
    const endpoint = url + '/api/v1/results';
    assert.deepEqual(await (await fetch(endpoint)).json(), { results: [] });
    const write = await fetch(endpoint, { method: 'POST' });
    assert.equal(write.status, 405);
    assert.equal(write.headers.get('allow'), 'GET');
  } finally {
    controller.abort();
    assert.equal(await serving, EXIT_CODES.OK, stderr);
  }
  assert.ok(!(await readdir(root)).includes('.unfold-lens'));
});
