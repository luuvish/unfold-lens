import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { analysisView, applyAnalysisReview } from '@unfold-lens/core';
import { scanAnalysis } from '@unfold-lens/app';
import { saveAnalysis, listAnalysisIds } from '@unfold-lens/store';
import { renderAnalysisHtml, renderAnalysisMarkdown, startExplorerServer } from '@unfold-lens/explorer';
import { makeShipmentRepo } from './reconstruction-helpers.mjs';
import { shipmentReview, shipmentReport2 } from './fixtures/reconstruction/shipment-review.mjs';

async function prepared(t) {
  const { root } = await makeShipmentRepo(t);
  const source = await scanAnalysis(root);
  const review = shipmentReview(source);
  review.reason += '\\n</title><script>alert(1)</script> ![img](https://example.invalid/img)';
  const a1 = applyAnalysisReview(source, review);
  await saveAnalysis(root, a1);
  return { root, a1, v1: a1.runs[0].itemId };
}

test('AT-13 HTML·Markdown은 계획과 판본을 유지하고 필터가 전체 분모를 바꾸지 않는다', async t => {
  const { a1, v1 } = await prepared(t);
  const a2 = applyAnalysisReview(a1, shipmentReport2(a1));
  const view = analysisView(a1, v1);
  const html = renderAnalysisHtml(view);
  const md = renderAnalysisMarkdown(view);
  assert.ok(html.includes('<svg'));
  assert.ok(html.includes('href="#' + v1 + '"'));
  assert.ok(html.includes('id="' + v1 + '"'));
  for (const text of [html, md]) {
    for (const evidence of [a1.id, a1.commit, v1, a1.runs[0].report, '사건 12', 'docs/rules.md:7',
      '절차 미연결', '수행 미확인', '시험 통과', '1/1', '검증 의무 충족', '1/3', '작업 완료', '0/2']) {
      assert.ok(text.includes(evidence), evidence);
    }
    assert.doesNotMatch(text, /<script/i);
    assert.match(text, /&lt;script&gt;/);
  }
  assert.ok(!md.includes('![img]('));
  for (const render of [renderAnalysisHtml, renderAnalysisMarkdown]) {
    const text = render(analysisView(a2));
    for (const evidence of [a2.id, '보고서 9번', '사건 4', '2/2', '2/3', '1/2', '진입 가능']) {
      assert.ok(text.includes(evidence), evidence);
    }
  }
});

test('AT-13·14 GET 결과·항목·현황판은 같은 결과를 읽고 HTTP 쓰기와 잘못된 주소를 거부한다', async t => {
  const { root, a1, v1 } = await prepared(t);
  const server = await startExplorerServer({ analysisRoot: root });
  t.after(() => server.close());
  const api = server.url + '/api/v1/results';
  const page = server.url + '/results/' + a1.id;
  const before = await listAnalysisIds(root);
  const files = before.map(id => join(root, '.unfold-lens', 'analysis', id + '.json'));
  const originals = await Promise.all(files.map(path => readFile(path, 'utf8')));
  assert.deepEqual(await (await fetch(api)).json(), { results: before });
  const index = await (await fetch(server.url + '/results')).text();
  for (const field of [a1.id, a1.createdAt, a1.commit, '수행 기록 1건']) assert.ok(index.includes(field));
  assert.doesNotMatch(index, /<script/i);
  assert.equal((await fetch(server.url + '/results?page=0')).status, 400);
  const search = await (await fetch(api + '/' + a1.id + '?q=reject%20shortage')).json();
  assert.deepEqual(search.items.map(i => i.id), [v1]);
  const group = analysisView(a1).diagnosis.groups.find(g => g.aspect === 'feature' && g.name === 'ship');
  const focused = await (await fetch(api + '/' + a1.id + '?group=' + group.id)).json();
  assert.deepEqual(focused, JSON.parse(JSON.stringify(analysisView(a1, undefined, undefined, group.id))));
  assert.ok(focused.items.some(i => i.id === v1));
  assert.match(await (await fetch(page + '?group=' + group.id)).text(), /적용 기준과 공백/);
  assert.equal((await fetch(page + '?group=' + group.id + '&q=ship')).status, 400);
  const htmlSearch = await (await fetch(page + '?q=reject%20shortage')).text();
  assert.ok(htmlSearch.includes('/items/' + v1));
  for (const item of [undefined, v1]) {
    const suffix = item ? '/items/' + item : '';
    const view = analysisView(a1, item);
    const response = await fetch(api + '/' + a1.id + suffix);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), JSON.parse(JSON.stringify(view)));
    const html = await fetch(page + suffix);
    assert.match(html.headers.get('content-type'), /text\/html/);
    assert.match(html.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(await html.text(), renderAnalysisHtml(view, true));
  }
  for (const url of [page, api, api + '/' + a1.id]) {
    const response = await fetch(url, { method: 'POST', body: '{}' });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
  }
  for (const [path, status] of [
    ['/wrong', 400], ['/..%2fsecret', 400], ['/result_' + 'f'.repeat(64), 404],
    ['/' + a1.id + '/items/item_' + 'a'.repeat(64), 404],
    ['/' + a1.id + '/items/%2Fgit', 400], ['/' + a1.id + '/files/README.md', 404],
  ]) assert.equal((await fetch(api + path)).status, status, path);
  assert.deepEqual(await listAnalysisIds(root), before);
  assert.deepEqual(await Promise.all(files.map(path => readFile(path, 'utf8'))), originals);
  await writeFile(files[before.indexOf(a1.id)], '{"invalid":"truncated');
  const damaged = await fetch(api + '/' + a1.id);
  assert.equal(damaged.status, 400);
  assert.ok(!(await damaged.text()).includes('truncated'));
});

test('AT-14 · 루프백 이외의 주소를 거부하고 이전 커밋·비교 API를 노출하지 않는다', async t => {
  const { root, a1 } = await prepared(t);
  await assert.rejects(startExplorerServer({ analysisRoot: root, host: '0.0.0.0' }), /루프백/);
  const server = await startExplorerServer({ analysisRoot: root });
  t.after(() => server.close());
  const api = server.url + '/api/v1/';
  for (const path of ['commits', 'commits/' + a1.commit + '/view-model', 'diff?base=' + a1.commit + '&head=' + a1.commit]) {
    const response = await fetch(api + path);
    assert.equal(response.status, 404, path);
    assert.equal((await response.json()).error.code, 'NOT_FOUND');
  }
  const index = await (await fetch(api + 'results')).json();
  assert.ok(index.results.includes(a1.id));
});
