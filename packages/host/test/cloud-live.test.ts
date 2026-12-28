import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

/** Reads packages/host/.env.cloud-test (git-ignored). The test is skipped without it or with the fake values. */
function liveEnv(): Record<string, string> | null {
  const file = join(import.meta.dirname, '..', '.env.cloud-test');
  if (!existsSync(file)) return null;
  const env: Record<string, string> = {};

  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]!] = m[2]!;
  }

  const fake = Object.values(env).some(v => /fake|your-name/.test(v));

  return env.DAYTONA_API_KEY && env.GIT_TOKEN && env.CLOUD_TEST_REPO && !fake
    ? env
    : null;
}

const live = liveEnv();
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();

test(
  'Cloud on a real Daytona machine: secrets, branches, worktrees, moving work, reset',
  {skip: !live && 'no real values in .env.cloud-test', timeout: 15 * 60_000},
  async () => {
    const env = live!;
    const dir = mkdtempSync(join(tmpdir(), 'loop-cloud-live-'));
    const work = join(dir, 'app');
    const authed = env.CLOUD_TEST_REPO!.replace(
      'https://',
      `https://x-access-token:${env.GIT_TOKEN}@`,
    );

    execFileSync('git', ['clone', '--quiet', authed, work]);
    git(work, 'remote', 'set-url', 'origin', env.CLOUD_TEST_REPO!);
    writeFileSync(join(work, '.git', 'info', 'exclude'), '.env.local\n');
    writeFileSync(join(work, '.env.local'), 'LIVE_TEST_KEY=abc\n');
    const base = git(work, 'rev-parse', '--abbrev-ref', 'HEAD');

    const host = await createHost({
      env: {...testEnv(join(dir, 'data')), featureFlags: {cloud: true}},
      loadCatalog: false,
    });

    const {handlers: h, context: ctx} = host;
    ctx.settings.update({
      daytonaApiKey: env.DAYTONA_API_KEY,
      ...(env.DAYTONA_API_URL && {daytonaApiUrl: env.DAYTONA_API_URL}),
      gitToken: env.GIT_TOKEN,
    });

    await h.createWorkspace({
      name: 'Live',
      sources: [{kind: 'folder', path: work}],
    });

    const workspaceId = ctx.store.activeWorkspaceId!;

    try {
      const candidates = await h.cloudSecretCandidates(workspaceId);
      assert.ok(candidates.some(c => c.path === '.env.local' && c.ignored));
      ctx.store.updateCloud(workspaceId, {
        state: 'ready',
        secretFiles: ['.env.local'],
      });

      // A real machine starts, clones the repo and gets the secret file outside git.
      const machine = ctx.cloud.machine(workspaceId);
      await machine.ready();
      const out = await machine.exec('cat .env.local; git status --porcelain');
      assert.match(out.output, /LIVE_TEST_KEY=abc/);
      assert.doesNotMatch(out.output, /\.env\.local/);

      // Branch picker reads the machine's branches.
      const branches = await h.listBranches(workspaceId, '', 'cloud');
      assert.ok(
        JSON.stringify(branches).includes(base),
        JSON.stringify(branches),
      );

      // A cloud worktree is made on the machine.
      const cw = await h.createWorktree(workspaceId, {
        branch: `loop-live-${Date.now()}`,
        placement: 'cloud',
      });

      const status = await h.getWorktreeStatus(workspaceId, 'cloud');
      assert.ok(status.worktrees[cw.worktreeId!]);

      // A local worktree with an unpushed commit and a draft file goes to the machine intact.
      const lw = await h.createWorktree(workspaceId, {
        branch: `loop-live-fix-${Date.now()}`,
      });

      const lwPath = ctx.store
        .workspace(workspaceId)!
        .worktrees!.find(w => w.id === lw.worktreeId)!.repos[0]!.path;

      git(lwPath, 'config', 'user.email', 't@t');
      git(lwPath, 'config', 'user.name', 't');
      writeFileSync(join(lwPath, 'loop-live.txt'), 'from laptop\n');
      git(lwPath, 'add', '.');
      git(lwPath, 'commit', '-m', 'live: local commit');
      writeFileSync(join(lwPath, 'loop-draft.txt'), 'draft\n');

      const sent = await h.sendWorktreeToCloud(workspaceId, lw.worktreeId!);
      assert.match(sent.message, /1 unpushed commit/);
      const cloudPath = ctx.store
        .workspace(workspaceId)!
        .worktrees!.find(w => w.id === sent.worktreeId)!.repos[0]!.path;

      const g = ctx.cloud.git(workspaceId).g;
      assert.match(
        await g.git(cloudPath, ['log', '--oneline', '-3']),
        /live: local commit/,
      );

      assert.equal(
        await g.host.readFile(join(cloudPath, 'loop-draft.txt')),
        'draft\n',
      );

      // A commit made on the machine comes back as an ordinary commit.
      await g.git(cloudPath, ['add', '-A']);
      await g.git(cloudPath, [
        '-c',
        'user.email=t@t',
        '-c',
        'user.name=t',
        'commit',
        '-m',
        'live: cloud commit',
      ]);

      const back = await h.openCloudWorktreeLocally(
        workspaceId,
        sent.worktreeId!,
      );

      assert.match(back.message, /Brought \d+ commit/);
      assert.match(git(lwPath, 'log', '--oneline', '-3'), /live: cloud commit/);
    } finally {
      // Always delete the machine, even when an assertion failed. Nothing is pushed to the repo.
      try {
        await h.resetCloud(workspaceId);
      } catch (e) {
        console.error('reset failed', e);
      }

      host.dispose();
    }
  },
);
