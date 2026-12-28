import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  describeTrigger,
  triggerMatches,
} from '@n8n-werk/protocol/host-api/triggers';

import {createHost} from '../src/index.ts';
import {Evidence} from '../src/memory-watch/evidence.ts';
import {testEnv} from './host-env.ts';

test('booting a host on legacy v8 workspace.json, bots.json, usage JSONL, and settings.json migrates everything cleanly', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-migrate-e2e-'));
  const work = path.join(dir, 'repo');
  const dataDir = path.join(dir, 'data');
  const usageDir = path.join(dataDir, 'usage');
  mkdirSync(work, {recursive: true});
  mkdirSync(usageDir, {recursive: true});

  // 1. Legacy v8 workspace.json (projects, activeProjectId, thread.projectId)
  writeFileSync(
    path.join(dataDir, 'workspace.json'),
    JSON.stringify({
      version: 8,
      projects: [
        {
          id: 'ws-legacy-1',
          accountId: 'local',
          name: 'Legacy Repo',
          sources: [{id: 's1', kind: 'folder', name: 'repo', path: work}],
          worktrees: [],
          createdAt: 1000,
        },
      ],
      threads: [
        {
          id: 't-legacy-1',
          projectId: 'ws-legacy-1',
          worktreeId: null,
          title: 'Old chat',
          createdAt: 1000,
          updatedAt: 2000,
        },
      ],
      activeProjectId: 'ws-legacy-1',
      activeThreadId: 't-legacy-1',
    }),
  );

  // 2. Legacy bots.json (projectId and trigger match.project)
  writeFileSync(
    path.join(dataDir, 'bots.json'),
    JSON.stringify({
      bots: [
        {
          id: 'bot-1',
          name: 'Release Bot',
          job: 'Watch releases',
          projectId: 'ws-bot-1',
          threadId: 't-bot-1',
          createdAt: 1000,
          triggers: [
            {
              id: 'tr-1',
              name: 'Watch failed threads',
              prompt: 'Check it',
              enabled: true,
              when: {
                source: 'loop',
                event: 'thread.finished',
                match: {status: ['failed'], project: ['ws-legacy-1']},
              },
            },
          ],
        },
      ],
    }),
  );

  // 3. Legacy usage JSONL (projectId instead of workspaceId)
  writeFileSync(
    path.join(usageDir, '2026-12.jsonl'),
    JSON.stringify({
      v: 1,
      at: Date.UTC(2026, 11, 15),
      feature: 'agent',
      projectId: 'ws-legacy-1',
      threadId: 't-legacy-1',
      modelId: 'anthropic/sonnet',
      modelName: 'Sonnet',
      providerId: 'anthropic',
      apiModel: 'claude-sonnet',
      status: 'ok',
      usage: {
        input: 100,
        noCache: 100,
        cacheRead: 0,
        cacheWrite: 0,
        output: 50,
      },
      price: {input: 3, output: 15},
      cost: 0.01,
    }) + '\n',
  );

  // 4. Legacy settings.json (external rule with project, app rule with scope: 'project')
  writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      rules: [
        {
          decision: 'allow',
          match: {
            kind: 'external',
            directory: '/tmp/ext',
            project: 'ws-legacy-1',
          },
        },
        {
          decision: 'allow',
          match: {kind: 'app', domain: 'memory', scope: 'project'},
        },
      ],
    }),
  );

  const host = await createHost({
    env: testEnv(dataDir),
    loadCatalog: false,
  });

  try {
    const ctx = host.context;

    // WorkspaceStore migrated v8 -> v9
    assert.equal(ctx.store.workspaces.length, 1);
    assert.equal(ctx.store.workspaces[0]?.id, 'ws-legacy-1');
    assert.equal(ctx.store.workspaces[0]?.name, 'Legacy Repo');
    assert.equal(ctx.store.activeWorkspaceId, 'ws-legacy-1');
    assert.equal(ctx.store.activeThreadId, 't-legacy-1');
    assert.equal(ctx.store.thread('t-legacy-1')?.workspaceId, 'ws-legacy-1');

    // Disk workspace.json saved as v9 with canonical keys
    await ctx.store.flush();
    const saved = JSON.parse(
      readFileSync(path.join(dataDir, 'workspace.json'), 'utf8'),
    );

    assert.equal(saved.version, 9);
    assert.equal(saved.workspaces[0].id, 'ws-legacy-1');
    assert.equal(saved.activeWorkspaceId, 'ws-legacy-1');
    assert.equal(saved.threads[0].workspaceId, 'ws-legacy-1');
    assert.equal(saved.projects, undefined);
    assert.equal(saved.activeProjectId, undefined);
    assert.equal(saved.threads[0].projectId, undefined);

    // Bots migrated projectId -> workspaceId and match.project -> match.workspace
    const bot = ctx.bots.ofWorkspace('ws-bot-1');
    assert.ok(bot);
    assert.equal(bot.workspaceId, 'ws-bot-1');
    assert.equal(ctx.bots.ofWorkspace('ws-bot-1')?.id, 'bot-1');
    assert.deepEqual(
      bot.triggers?.[0]?.when.source === 'loop'
        ? bot.triggers[0].when.match?.workspace
        : undefined,
      ['ws-legacy-1'],
    );

    // Usage ledger read legacy projectId as workspaceId
    const entries = await ctx.usage.report();
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.workspaceId, 'ws-legacy-1');

    // Settings migrated legacy external.project -> external.workspace and app.scope 'project' -> 'workspace'
    const rules = ctx.settings.rules;
    assert.equal(rules.length, 2);
    assert.deepEqual(rules[0]?.match, {
      kind: 'external',
      directory: '/tmp/ext',
      workspace: 'ws-legacy-1',
    });

    assert.deepEqual(rules[1]?.match, {
      kind: 'app',
      domain: 'memory',
      scope: 'workspace',
    });
  } finally {
    await host.dispose();
  }
});

test('legacy trigger match.project continues to match and describe cleanly alongside match.workspace', () => {
  const legacyWhen = {
    source: 'loop' as const,
    event: 'thread.finished' as const,
    match: {status: ['failed'], project: ['ws-1']},
  };

  assert.equal(
    triggerMatches(legacyWhen, {
      source: 'loop',
      type: 'thread.finished',
      at: 1,
      fields: {status: 'failed', workspace: 'ws-1'},
      summary: 'failed',
      details: [],
    }),
    true,
  );

  assert.equal(
    describeTrigger(legacyWhen, id => (id === 'ws-1' ? 'Core' : undefined)),
    'When a thread fails · Core',
  );
});

test('legacy memory/evidence.json with scope "project" and projectId migrates without wiping signals or entry tallies', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-evidence-migrate-'));
  const memDir = path.join(dir, 'memory');
  mkdirSync(memDir, {recursive: true});

  writeFileSync(
    path.join(memDir, 'evidence.json'),
    JSON.stringify({
      version: 1,
      signals: [
        {
          id: 'sig-legacy-1',
          scope: 'project',
          projectId: 'ws-legacy-1',
          text: 'Run pnpm typecheck before committing',
          threads: {'t-1': 2},
          firstAt: 1000,
          lastAt: 2000,
        },
      ],
      entries: {
        'mem-1': {
          threads: ['t-1', 't-2'],
          recalled: 5,
          used: 4,
          ignored: 1,
          corrected: 0,
          dismissed: 0,
          lastAt: 2000,
        },
      },
    }),
  );

  const evidence = await Evidence.open(dir, () => 2500);
  const known = evidence.known(
    {scope: 'workspace', workspaceId: 'ws-legacy-1'},
    new Set(),
  );

  assert.equal(known.length, 1);
  assert.equal(known[0]?.id, 'sig-legacy-1');
  assert.equal(evidence.threads('sig-legacy-1'), 1);

  // Trigger a flush via judged() and confirm the existing mem-1 entry tally was preserved, not wiped
  evidence.judged('sig-legacy-1', 'rule');
  await evidence.flush();

  const onDisk = JSON.parse(
    readFileSync(path.join(memDir, 'evidence.json'), 'utf8'),
  );

  assert.equal(onDisk.signals[0]?.scope, 'workspace');
  assert.equal(onDisk.signals[0]?.workspaceId, 'ws-legacy-1');
  assert.equal(onDisk.entries['mem-1']?.recalled, 5);
  assert.equal(onDisk.entries['mem-1']?.used, 4);
});

test('large-data cross-OS v8 upgrade preserves workspaces, threads, bots, usage, and cross-OS paths idempotently', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'werk-large-migrate-'));
  const dataDir = path.join(dir, 'data');
  const usageDir = path.join(dataDir, 'usage');
  const memDir = path.join(dataDir, 'memory');
  mkdirSync(usageDir, {recursive: true});
  mkdirSync(memDir, {recursive: true});

  const samplePaths = [
    '/Users/alice/Projects/app',
    '/home/bob/work/service',
    'C:\\Users\\carol\\Projects\\desktop',
    '\\\\fileserver\\engineering\\monorepo',
    '\\\\wsl$\\Ubuntu\\home\\dave\\repo',
  ];

  const WORKSPACE_COUNT = 50;
  const THREAD_COUNT = 1500;
  const BOT_COUNT = 100;

  const projects = Array.from({length: WORKSPACE_COUNT}, (_, i) => ({
    id: `ws-${i}`,
    accountId: 'local',
    name: `Workspace ${i}`,
    sources: [
      {
        id: `src-${i}`,
        kind: 'folder',
        name: `repo-${i}`,
        path: `${samplePaths[i % samplePaths.length]}-${i}`,
      },
    ],
    worktrees: [],
    createdAt: 1000 + i,
  }));

  const threads = Array.from({length: THREAD_COUNT}, (_, i) => ({
    id: `t-${i}`,
    projectId: `ws-${i % WORKSPACE_COUNT}`,
    worktreeId: null,
    title: `Thread ${i}`,
    createdAt: 2000 + i,
    updatedAt: 3000 + i,
  }));

  writeFileSync(
    path.join(dataDir, 'workspace.json'),
    JSON.stringify({
      version: 8,
      projects,
      threads,
      activeProjectId: 'ws-42',
      activeThreadId: 't-1492',
    }),
  );

  writeFileSync(
    path.join(dataDir, 'bots.json'),
    JSON.stringify({
      bots: Array.from({length: BOT_COUNT}, (_, i) => ({
        id: `bot-${i}`,
        name: `Bot ${i}`,
        job: 'Monitor',
        projectId: `ws-bot-${i}`,
        threadId: `t-bot-${i}`,
        routines: [],
        createdAt: 1000 + i,
      })),
    }),
  );

  writeFileSync(
    path.join(usageDir, '2026-12.jsonl'),
    Array.from({length: 500}, (_, i) =>
      JSON.stringify({
        v: 1,
        at: Date.UTC(2026, 11, 15) + i * 1000,
        feature: 'agent',
        projectId: `ws-${i % WORKSPACE_COUNT}`,
        threadId: `t-${i}`,
        modelId: 'anthropic/sonnet',
        modelName: 'Sonnet',
        providerId: 'anthropic',
        apiModel: 'claude-sonnet',
        status: 'ok',
        usage: {
          input: 100,
          noCache: 100,
          cacheRead: 0,
          cacheWrite: 0,
          output: 50,
        },
        price: {input: 3, output: 15},
        cost: 0.01,
      }),
    ).join('\n') + '\n',
  );

  writeFileSync(
    path.join(memDir, 'evidence.json'),
    JSON.stringify({
      version: 1,
      signals: Array.from({length: 200}, (_, i) => ({
        id: `sig-${i}`,
        scope: 'project',
        projectId: `ws-${i % WORKSPACE_COUNT}`,
        text: `Signal ${i}`,
        threads: {[`t-${i}`]: 1},
        firstAt: 1000,
        lastAt: 2000,
      })),
      entries: {
        'mem-keep': {
          threads: ['t-1'],
          recalled: 12,
          used: 9,
          ignored: 3,
          corrected: 0,
          dismissed: 0,
          lastAt: 2000,
        },
      },
    }),
  );

  // First boot: full v8 -> v9 migration
  const t0 = performance.now();
  const host1 = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const firstBootMs = performance.now() - t0;

  try {
    assert.equal(host1.context.store.workspaces.length, WORKSPACE_COUNT);
    assert.equal(host1.context.store.threads.length, THREAD_COUNT);
    assert.equal(host1.context.store.activeWorkspaceId, 'ws-42');
    assert.equal(host1.context.store.activeThreadId, 't-1492');

    // Verify all 5 cross-OS path shapes survived intact
    for (let i = 0; i < samplePaths.length; i++) {
      const src = host1.context.store.workspaces[i]?.sources[0];
      assert.equal(src?.kind, 'folder');
      assert.equal(src.path, `${samplePaths[i]}-${i}`);
    }

    assert.equal(host1.context.bots.all().length, BOT_COUNT);
    assert.equal((await host1.context.usage.report()).length, 500);

    const ev = await Evidence.open(dataDir, () => 2500);
    assert.equal(ev.threads('sig-0'), 1);
    assert.equal(ev.threads('sig-199'), 1);
    assert.ok(
      firstBootMs < 10_000,
      `migration took ${Math.round(firstBootMs)}ms`,
    );
  } finally {
    await host1.dispose();
  }

  // Second boot: verify 100% idempotent reload
  const host2 = await createHost({env: testEnv(dataDir), loadCatalog: false});

  try {
    assert.equal(host2.context.store.workspaces.length, WORKSPACE_COUNT);
    assert.equal(host2.context.store.threads.length, THREAD_COUNT);
    assert.equal(host2.context.store.activeWorkspaceId, 'ws-42');
    assert.equal(host2.context.bots.all().length, BOT_COUNT);
  } finally {
    await host2.dispose();
  }
});
