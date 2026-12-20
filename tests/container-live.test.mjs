import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordId } from '@unfold-lens/core';
import { openLensStore } from '@unfold-lens/store';
import { ContainerRunner, executeWithIntegrity } from '@unfold-lens/runners';

const LIVE_DOCKER_ENABLED = process.env.UNFOLD_LENS_LIVE_DOCKER === '1';
const SKIP_REASON = LIVE_DOCKER_ENABLED
  ? false
  : 'Set UNFOLD_LENS_LIVE_DOCKER=1 to run live Docker/Podman PoC-1 integration tests';
const CONTAINER_IMAGE = process.env.UNFOLD_LENS_DOCKER_IMAGE || 'alpine:3.21';

function runGit(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, '-c', 'core.quotepath=false', ...args], {
    encoding: 'utf8',
  }).trim();
}

function createTempGitRepo(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'unfold-lens-poc1-')));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  runGit(dir, 'init', '-b', 'main');
  runGit(dir, 'config', 'user.email', 'poc1@unfold-lens.local');
  runGit(dir, 'config', 'user.name', 'Unfold Lens PoC-1');
  writeFileSync(join(dir, 'tracked.txt'), 'original-tracked-content\n', 'utf8');
  runGit(dir, 'add', 'tracked.txt');
  runGit(dir, 'commit', '-m', 'initial commit');
  const commit = runGit(dir, 'rev-parse', 'HEAD');
  return { dir, commit };
}

function ensureContainerImage(engine, image) {
  try {
    execFileSync(engine, ['image', 'inspect', image], { stdio: 'pipe' });
  } catch {
    execFileSync(engine, ['pull', image], { stdio: 'inherit', timeout: 120_000 });
  }
}

test(
  'ContainerRunner.probe()는 가용한 Docker/Podman 데몬과 Linux 플랫폼을 감지한다 (PoC-1, UL-RUN-003)',
  { skip: SKIP_REASON },
  async () => {
    const runner = new ContainerRunner();
    const availability = await runner.probe();

    assert.equal(
      availability.kind,
      'container',
      `Expected runner kind 'container', got ${JSON.stringify(availability)}`,
    );
    assert.equal(
      availability.available,
      true,
      `Live Docker/Podman daemon must be reachable when UNFOLD_LENS_LIVE_DOCKER=1: ${JSON.stringify(availability)}`,
    );
    assert.match(availability.platform ?? '', /^linux-/);
    assert.ok(
      availability.details?.engine === 'docker' || availability.details?.engine === 'podman',
      `Unexpected container engine in probe details: ${JSON.stringify(availability.details)}`,
    );
  },
);

test(
  'PoC-1 실 컨테이너 검증: :ro /workspace 보호, :rw .unfold-lens 쓰기·권한, --network none 차단, git status 청결 및 executeWithIntegrity() (UL-RUN-003, UL-RUN-006, UL-SAFE-004)',
  { skip: SKIP_REASON },
  async t => {
    const { dir, commit } = createTempGitRepo(t);
    const store = openLensStore(dir);
    await store.init();

    const runner = new ContainerRunner();
    const probe = await runner.probe();
    assert.equal(
      probe.available,
      true,
      `Container daemon unavailable: ${JSON.stringify(probe)}`,
    );

    const engine = probe.details?.engine === 'podman' ? 'podman' : 'docker';
    ensureContainerImage(engine, CONTAINER_IMAGE);

    // (a) :ro /workspace 마운트 강제 — 추적 파일 수정 및 루트 신규 파일 생성 모두 차단되어야 한다.
    const roTrackedResult = await executeWithIntegrity({
      kind: 'run',
      store,
      runner,
      commit,
      scenario: 'poc1-ro-tracked',
      containerImage: CONTAINER_IMAGE,
      timeoutMs: 30_000,
      command: ['sh', '-c', 'echo mutated > /workspace/tracked.txt'],
    });

    assert.equal(roTrackedResult.targetRuntimeFailure, true);
    assert.notEqual(roTrackedResult.execution.exitCode, 0);
    assert.match(readFileSync(roTrackedResult.execution.stderrPath, 'utf8'), /read-only/i);
    assert.equal(readFileSync(join(dir, 'tracked.txt'), 'utf8'), 'original-tracked-content\n');
    assert.equal(roTrackedResult.record.kind, 'run');
    assert.equal(roTrackedResult.record.at.environment.runner, 'container');
    assert.equal(roTrackedResult.record.at.environment.os, 'linux');
    assert.match(roTrackedResult.record.at.environment.containerImage ?? '', /@sha256:[0-9a-f]{64}$/);
    assert.equal(roTrackedResult.recordId, recordId(roTrackedResult.record));

    const roNewFileResult = await executeWithIntegrity({
      kind: 'run',
      store,
      runner,
      commit,
      scenario: 'poc1-ro-untracked',
      containerImage: CONTAINER_IMAGE,
      timeoutMs: 30_000,
      command: ['sh', '-c', 'echo escape > /workspace/untracked-escape.txt'],
    });
    assert.equal(roNewFileResult.targetRuntimeFailure, true);
    assert.notEqual(roNewFileResult.execution.exitCode, 0);
    assert.equal(existsSync(join(dir, 'untracked-escape.txt')), false);

    // (b) :rw /workspace/.unfold-lens 마운트 — runs/... 아래 쓰기 가능 및 호스트 읽기·소유권 확인
    const runId = 'poc1-rw-check';
    const artifactRelInsideLens = `runs/${commit}/poc1-rw-write/${runId}/nested/container-artifact.txt`;
    const rwScript = [
      'set -eu',
      'cat /workspace/tracked.txt >/dev/null',
      `mkdir -p "/workspace/.unfold-lens/runs/${commit}/poc1-rw-write/${runId}/nested"`,
      `printf "written-from-container:%s:%s\\n" "$(id -u)" "$(id -g)" > "/workspace/.unfold-lens/${artifactRelInsideLens}"`,
      'echo "POC1_RW_OK"',
    ].join('\n');

    const rwResult = await executeWithIntegrity({
      kind: 'run',
      store,
      runner,
      commit,
      scenario: 'poc1-rw-write',
      runId,
      containerImage: CONTAINER_IMAGE,
      timeoutMs: 30_000,
      env: {
        CUSTOM_POC_FLAG: 'poc1-ok',
        GITHUB_TOKEN: 'ghp_123456789012345678901234567890',
      },
      allowedEnvKeys: ['CUSTOM_POC_FLAG', 'GITHUB_TOKEN'],
      command: ['sh', '-eu', '-c', rwScript],
    });

    assert.equal(rwResult.targetRuntimeFailure, false);
    assert.equal(rwResult.execution.exitCode, 0);
    assert.equal(readFileSync(rwResult.execution.stdoutPath, 'utf8').trim(), 'POC1_RW_OK');
    assert.equal(rwResult.record.at.env.CUSTOM_POC_FLAG, 'poc1-ok');
    assert.equal('GITHUB_TOKEN' in rwResult.record.at.env, false);

    const hostArtifactPath = join(rwResult.outputDir, 'nested', 'container-artifact.txt');
    assert.equal(existsSync(hostArtifactPath), true, `Missing container-written artifact: ${hostArtifactPath}`);
    accessSync(hostArtifactPath, fsConstants.R_OK | fsConstants.W_OK);
    const artifactText = readFileSync(hostArtifactPath, 'utf8').trim();
    assert.match(artifactText, /^written-from-container:\d+:\d+$/);

    if (
      process.platform === 'linux' &&
      typeof process.getuid === 'function' &&
      typeof process.getgid === 'function'
    ) {
      const st = statSync(hostArtifactPath);
      assert.equal(st.uid, process.getuid(), 'Container artifact UID must match Linux host UID');
      assert.equal(st.gid, process.getgid(), 'Container artifact GID must match Linux host GID');
    }

    const storedRwRecord = await store.getRecord(commit, rwResult.recordId);
    assert.ok(storedRwRecord);
    assert.equal(storedRwRecord.id, rwResult.recordId);

    // (c) --network none 기본 강제 — 아웃바운드 네트워크 및 비-루프백 인터페이스 차단 확인
    const netCheckScript = [
      'set -eu',
      'non_lo=$(ls /sys/class/net | grep -v "^lo$" || true)',
      'if [ -n "$non_lo" ]; then',
      '  echo "UNEXPECTED_NET_IFACES=$non_lo" >&2',
      '  exit 10',
      'fi',
      'if command -v wget >/dev/null 2>&1; then',
      '  if wget -T 2 -qO- http://1.1.1.1 >/dev/null 2>&1; then',
      '    echo "OUTBOUND_WGET_SUCCEEDED" >&2',
      '    exit 11',
      '  fi',
      'elif command -v nc >/dev/null 2>&1; then',
      '  if nc -z -w 2 1.1.1.1 80 >/dev/null 2>&1; then',
      '    echo "OUTBOUND_NC_SUCCEEDED" >&2',
      '    exit 12',
      '  fi',
      'elif command -v curl >/dev/null 2>&1; then',
      '  if curl -fsS --max-time 2 http://1.1.1.1 >/dev/null 2>&1; then',
      '    echo "OUTBOUND_CURL_SUCCEEDED" >&2',
      '    exit 13',
      '  fi',
      'fi',
      'echo "NETWORK_NONE_VERIFIED"',
    ].join('\n');

    const netResult = await executeWithIntegrity({
      kind: 'run',
      store,
      runner,
      commit,
      scenario: 'poc1-network-none',
      containerImage: CONTAINER_IMAGE,
      timeoutMs: 30_000,
      command: ['sh', '-eu', '-c', netCheckScript],
    });

    assert.equal(netResult.targetRuntimeFailure, false);
    assert.equal(netResult.execution.exitCode, 0);
    assert.equal(readFileSync(netResult.execution.stdoutPath, 'utf8').trim(), 'NETWORK_NONE_VERIFIED');

    // (d) 호스트 git status --porcelain --ignored 가 오직 `!! .unfold-lens/` 만 출력해야 한다.
    assert.equal(runGit(dir, 'status', '--porcelain'), '');
    assert.equal(runGit(dir, 'status', '--porcelain', '--ignored'), '!! .unfold-lens/');
    assert.equal(existsSync(join(dir, '.unfold-lens', '.lock')), false);

    // (e) 저장된 run 레코드 4건 모두 무결성 ID 검증 통과
    const loaded = await store.loadCommitRecords(commit);
    assert.equal(loaded.records.length, 4);
    for (const rec of loaded.records) {
      assert.equal(rec.id, recordId(rec));
    }
  },
);
