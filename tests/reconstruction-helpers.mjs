import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 원본만 복사한다. 보고서와 기대값은 조사 대상 Git 트리에 넣지 않는다.
export async function makeShipmentRepo(t) {
  const root = await mkdtemp(join(tmpdir(), 'unfold-lens-shipment-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(new URL('./fixtures/reconstruction/shipment/', import.meta.url), root, { recursive: true });
  const date = '2026-12-20T00:00:00Z';
  const git = (...args) => execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'shipment@unfold-lens.local');
  git('config', 'user.name', 'Unfold Lens Shipment');
  git('config', 'commit.gpgSign', 'false');
  git('config', 'core.autocrlf', 'input');
  git('add', '--force', 'docs', 'src', 'tests');
  git('commit', '-m', 'Shipment rules and implementation');
  return { root, commit: git('rev-parse', 'HEAD') };
}
