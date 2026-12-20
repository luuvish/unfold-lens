import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseCliArgs, runCli } from 'unfold-lens';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReview } from './fixtures/reconstruction/shipment-review.mjs';

async function examples(name) {
  const text = await readFile(new URL('../skills/' + name + '/SKILL.md', import.meta.url), 'utf8');
  assert.ok(text.startsWith('---\nname: ' + name + '\ndescription: '));
  assert.match(text, /읽기 전용/);
  assert.match(text, /실행하지 않는다/);
  assert.doesNotMatch(text, /1차 동작|analysis (?:attach|migrate)\b|unfold-lens (?!analysis\b)/);
  // 예시를 셸에 넘기지 않는다. 각 인자는 리터럴 또는 큰따옴표로 감싼 변수다.
  const commands = [...text.matchAll(/^unfold-lens (.+)$/gm)].map(match => {
    const tokens = match[1].split(' ');
    const parsed = parseCliArgs(tokens);
    assert.equal(parsed.command, 'analysis');
    assert.equal(parsed.global.json, true);
    assert.equal(parsed.global.nonInteractive, true);
    assert.equal(parsed.global.target, '"$PROJECT"');
    if (parsed.payload.action === 'run') {
      assert.equal(parsed.payload.format, 'tap');
      assert.deepEqual(parsed.payload.args, ['node', '--test', '--test-reporter=tap', '"$TEST_FILE"']);
    }
    return tokens;
  });
  return {
    analysis: text,
    actions: commands.map(tokens => tokens[1]),
    async execute(index, env) {
      const args = commands[index].map(token => {
        const key = /^"\$([A-Z_]+)"$/.exec(token)?.[1];
        if (!key) return token;
        assert.ok(env[key], key);
        return env[key];
      });
      let stdout = '';
      let stderr = '';
      const code = await runCli(args, {
        stdout: text => { stdout += text; }, stderr: text => { stderr += text; },
        signal: args[1] === 'serve' ? AbortSignal.abort() : undefined,
      });
      assert.equal(code, 0, stderr);
      return JSON.parse(stdout);
    },
  };
}

test('AT-13 네 스킬의 analysis 예시를 CLI로 실행하고 검토·설명·비교 경계를 확인한다', async t => {
  const start = await examples('unfold-lens');
  const review = await examples('unfold-lens-review');
  const explain = await examples('unfold-lens-explain');
  const compare = await examples('unfold-lens-compare');
  assert.deepEqual(start.actions, ['list', 'show', 'scan', 'serve']);
  assert.deepEqual(review.actions, ['show', 'apply', 'run']);
  assert.deepEqual(explain.actions, ['show', 'show']);
  assert.deepEqual(compare.actions, ['diff', 'show', 'show']);
  assert.match(review.analysis, /candidate/);
  assert.match(review.analysis, /confirmed/);
  assert.match(explain.analysis, /denominator/);
  assert.match(compare.analysis, /relationsToReview/);
  const { root, commit } = await makeShipmentRepo(t);
  const temp = await mkdtemp(join(tmpdir(), 'unfold lens review-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const env = { PROJECT: root, REV: commit, REVIEW_JSON: join(temp, 'review.json') };
  const original = await start.execute(2, env);
  env.BASE = env.RESULT = original.id;
  assert.equal((await start.execute(1, env)).id, original.id);
  const view = await review.execute(0, env);
  await writeFile(env.REVIEW_JSON, JSON.stringify(shipmentReview(view)));
  const revised = await review.execute(1, env);
  assert.equal(revised.parent, original.id);
  env.RESULT = revised.id;
  env.ITEM = revised.runs[0].itemId;
  const selected = await explain.execute(0, env);
  assert.equal(selected.selected, env.ITEM);
  assert.deepEqual(selected.evaluation.coverage, revised.evaluation.coverage);
  const report = await explain.execute(1, env);
  assert.equal(report.id, env.RESULT);
  assert.equal(report.format, 'markdown');
  assert.ok(report.content.includes(env.RESULT));
  const diff = await compare.execute(0, env);
  assert.deepEqual(diff.runsAdded, ['E1']);
  assert.deepEqual(diff.before.coverage, (await compare.execute(1, env)).evaluation.coverage);
  assert.deepEqual(diff.after.coverage, (await compare.execute(2, env)).evaluation.coverage);
  assert.deepEqual((await start.execute(0, env)).results, [env.BASE, env.RESULT].sort());
  const server = await start.execute(3, env);
  assert.equal(server.host, '127.0.0.1');
  assert.deepEqual((await start.execute(0, env)).results, [env.BASE, env.RESULT].sort());
  const executed = await review.execute(2, { ...env, RESULT: original.id, TEST_FILE: 'tests/order.test.ts' });
  assert.equal(executed.parent, original.id);
  assert.equal(executed.runs.length, 3);
  assert.ok(executed.runs.every(r => r.status === 'passed'));
  assert.ok(executed.runs.every(r => r.output.startsWith('ok ') && r.observed === undefined));
});
