// Extreme-scale fixture generator & performance benchmark:
// 500 workspaces × 15 worktrees each (7,500 worktrees) × 10 threads per worktree & main branch (80,000 threads)
// with 10k–100k events per thread and real git changes in every repo & worktree.
//
// Usage:
//   node --import tsx scripts/bench-scale.mjs [--regen] [--dir /tmp/loop-scale-bench]
//
// Uses hardlinks from 10 template event logs (10k..100k events) so all 80,000 thread files exist on disk
// with real 10k..100k event payloads while using ~350–500 MB total disk space instead of ~1 TB.

import {execFile} from 'node:child_process';
import {existsSync, linkSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {promisify} from 'node:util';

import {shareStructure} from '../apps/desktop/src/renderer/src/app/share-structure.ts';
import {groupItemsCached} from '../apps/desktop/src/renderer/src/features/transcript/group-items.ts';
import {
  emptyTranscript,
  reduce as reduceTranscript,
} from '../apps/desktop/src/renderer/src/features/transcript/transcript-reducer.ts';
import {byRefs} from '../packages/host/src/git/ref-cache.ts';
import {WorkspaceStore} from '../packages/host/src/stores/workspace-store.ts';
import {FileThreadLog} from '../packages/host/src/stores/workspace/thread-log.ts';
import {
  earlierEventsPage,
  INITIAL_EVENT_TAIL,
  listWorkspaceThreadsView,
  searchThreadsView,
  sessionView,
  workspaceView,
} from '../packages/host/src/views/workspace.ts';
import {
  applyAppStateDelta,
  diffAppState,
} from '../packages/protocol/src/host-api/app-state-delta.ts';

const execFileAsync = promisify(execFile);

const args = process.argv.slice(2);
const regen = args.includes('--regen');
const dirIdx = args.indexOf('--dir');
const BASE_DIR = dirIdx >= 0 ? args[dirIdx + 1] : '/tmp/loop-scale-bench';

const WORKSPACES = 500;
const WORKTREES_PER_WS = 15;
const THREADS_PER_PLACE = 10; // 10 on main branch + 15 * 10 on worktrees = 160 / ws -> 80,000 total
const EVENT_BUCKETS = [
  10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000, 80_000, 90_000,
  100_000,
];

const SNAPSHOT_REFS_ON_WS0 = 500;

const REPOS_DIR = join(BASE_DIR, 'repos');
const DATA_DIR = join(BASE_DIR, 'data');
const THREADS_DIR = join(DATA_DIR, 'threads');
const TEMPLATES_DIR = join(BASE_DIR, 'templates');
const MARKER = join(BASE_DIR, '.ready-v1');

function pad(n, width = 3) {
  return String(n).padStart(width, '0');
}

function fakeUuid(prefix, n) {
  const hex = n.toString(16).padStart(12, '0');

  return `${prefix}-0000-4000-8000-${hex}`;
}

async function runLimit(items, concurrency, fn) {
  let idx = 0;
  const workers = Array.from({length: concurrency}, async () => {
    while (idx < items.length) {
      const cur = idx++;
      await fn(items[cur], cur);
    }
  });

  await Promise.all(workers);
}

async function git(cwd, argv) {
  await execFileAsync('git', argv, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Loop Bench',
      GIT_AUTHOR_EMAIL: 'bench@loop.local',
      GIT_COMMITTER_NAME: 'Loop Bench',
      GIT_COMMITTER_EMAIL: 'bench@loop.local',
    },
  });
}

function makeEventTemplate(count) {
  const events = Array.from({length: count});
  const baseTs = 1_760_000_000_000;
  let seq = 1;
  let turn = 0;

  for (let i = 0; i < count; i++) {
    const phase = i % 10;
    const ts = baseTs + i * 50;

    if (phase === 0) {
      turn++;
      events[i] = {
        type: 'user.message',
        seq: seq++,
        ts,
        text: `Investigate module ${turn} and fix performance regression`,
      };
    } else if (phase === 1) {
      events[i] = {type: 'turn.started', seq: seq++, ts, turn};
    } else if (phase === 2) {
      events[i] = {
        type: 'tool.started',
        seq: seq++,
        ts,
        id: `call-${i}`,
        name: 'read_file',
        input: {path: `src/mod-${turn % 50}.ts`},
      };
    } else if (phase === 3) {
      events[i] = {
        type: 'tool.output',
        seq: seq++,
        ts,
        id: `call-${i - 1}`,
        chunk: `export function work${turn}() { return ${turn}; }\n`,
      };
    } else if (phase === 4) {
      events[i] = {
        type: 'tool.finished',
        seq: seq++,
        ts,
        id: `call-${i - 2}`,
        output: `read ${turn} bytes`,
        ok: true,
      };
    } else if (phase >= 5 && phase <= 8) {
      events[i] = {
        type: 'assistant.delta',
        seq: seq++,
        ts,
        text: `Step ${phase - 4} of turn ${turn}: analyzed hot path and verified cache hit. `,
      };
    } else {
      events[i] = {
        type: 'turn.finished',
        seq: seq++,
        ts,
        turn,
        status: 'completed',
        usage: {inputTokens: 1200, outputTokens: 350},
      };
    }
  }

  return JSON.stringify({history: [], events});
}

async function generateFixture() {
  const t0 = performance.now();

  if (regen && existsSync(BASE_DIR)) {
    rmSync(BASE_DIR, {recursive: true, force: true});
  }

  mkdirSync(REPOS_DIR, {recursive: true});
  mkdirSync(THREADS_DIR, {recursive: true});
  mkdirSync(TEMPLATES_DIR, {recursive: true});

  console.log(`[gen] Generating 10 event-log templates (10k..100k events)...`);
  const templatePaths = EVENT_BUCKETS.map(count => {
    const p = join(TEMPLATES_DIR, `events-${count}.json`);
    if (!existsSync(p)) writeFileSync(p, makeEventTemplate(count));

    return p;
  });

  console.log(
    `[gen] Creating ${WORKSPACES} git workspaces × ${WORKTREES_PER_WS} worktrees (${WORKSPACES * WORKTREES_PER_WS} worktrees) with git changes...`,
  );

  const projects = Array.from({length: WORKSPACES});
  const threads = [];
  const now = Date.now();
  let threadCounter = 0;

  const indices = Array.from({length: WORKSPACES}, (_, i) => i);
  await runLimit(indices, 12, async wsIdx => {
    const wsId = fakeUuid('10000000', wsIdx + 1);
    const wsName = `workspace-${pad(wsIdx)}`;
    const wsRoot = join(REPOS_DIR, wsName);
    const repoPath = join(wsRoot, 'main');
    mkdirSync(repoPath, {recursive: true});

    await git(repoPath, ['init', '-q', '-b', 'main']);
    writeFileSync(
      join(repoPath, 'index.ts'),
      `export const ws = "${wsName}";\nexport function run(n: number) { return n * 2; }\n`,
    );

    writeFileSync(join(repoPath, 'README.md'), `# ${wsName}\n`);
    await git(repoPath, ['add', '.']);
    await git(repoPath, ['commit', '-q', '-m', 'initial commit']);

    // Add real git changes on main branch (unstaged + untracked)
    writeFileSync(
      join(repoPath, 'index.ts'),
      `export const ws = "${wsName}";\nexport function run(n: number) { return n * 3; } // dirty\n`,
    );

    writeFileSync(
      join(repoPath, 'untracked-main.ts'),
      `export const dirty = true;\n`,
    );

    // Add 500 snapshot turn refs on workspace 0 to test ref-cache.ts under real ref load
    if (wsIdx === 0) {
      const head = (
        await execFileAsync('git', ['rev-parse', 'HEAD'], {cwd: repoPath})
      ).stdout.trim();

      const refsDir = join(
        repoPath,
        '.git',
        'refs',
        'rokura-turns',
        'thread-0',
      );

      mkdirSync(refsDir, {recursive: true});

      for (let r = 0; r < SNAPSHOT_REFS_ON_WS0; r++) {
        writeFileSync(join(refsDir, `turn-${r}`), head + '\n');
      }
    }

    const worktrees = [];

    for (let wtIdx = 0; wtIdx < WORKTREES_PER_WS; wtIdx++) {
      const wtId = fakeUuid('20000000', wsIdx * WORKTREES_PER_WS + wtIdx + 1);
      const branch = `feat/wt-${pad(wtIdx, 2)}`;
      const wtPath = join(wsRoot, `wt-${pad(wtIdx, 2)}`);
      await git(repoPath, [
        'worktree',
        'add',
        '-q',
        '-b',
        branch,
        wtPath,
        'HEAD',
      ]);

      // Real git changes in every worktree (unstaged + untracked + staged on even worktrees)
      writeFileSync(
        join(wtPath, 'index.ts'),
        `export const ws = "${wsName}";\nexport const wt = "${branch}";\n`,
      );

      if (wtIdx % 2 === 0) {
        await git(wtPath, ['add', 'index.ts']);
        writeFileSync(
          join(wtPath, 'index.ts'),
          `export const ws = "${wsName}";\nexport const wt = "${branch}"; // unstaged\n`,
        );
      }

      writeFileSync(
        join(wtPath, `wip-${wtIdx}.ts`),
        `export const wip = ${wtIdx};\n`,
      );

      worktrees.push({
        id: wtId,
        name: branch,
        createdAt: now - (wsIdx * 20 + wtIdx) * 1000,
        repos: [
          {
            sourceId: fakeUuid('30000000', wsIdx + 1),
            repoRoot: repoPath,
            path: wtPath,
            branch,
            baseBranch: 'main',
          },
        ],
      });
    }

    projects[wsIdx] = {
      id: wsId,
      name: wsName,
      sources: [
        {
          id: fakeUuid('30000000', wsIdx + 1),
          kind: 'folder',
          name: 'main',
          path: repoPath,
        },
      ],
      worktrees,
    };

    if ((wsIdx + 1) % 100 === 0) {
      console.log(`[gen]   ${wsIdx + 1}/${WORKSPACES} workspaces created...`);
    }
  });

  console.log(
    `[gen] Creating ${WORKSPACES * (1 + WORKTREES_PER_WS) * THREADS_PER_PLACE} threads + hardlinking 10k..100k event logs...`,
  );

  for (let wsIdx = 0; wsIdx < WORKSPACES; wsIdx++) {
    const p = projects[wsIdx];
    const places = [null, ...p.worktrees.map(w => w.id)];

    for (let placeIdx = 0; placeIdx < places.length; placeIdx++) {
      const worktreeId = places[placeIdx];

      for (let t = 0; t < THREADS_PER_PLACE; t++) {
        const idx = threadCounter++;
        const id = fakeUuid('40000000', idx + 1);
        const bucketIdx = idx % EVENT_BUCKETS.length;
        const createdAt = now - (80_000 - idx) * 1000;
        threads.push({
          id,
          projectId: p.id,
          ...(worktreeId ? {worktreeId} : {}),
          title: `${p.name} ${worktreeId ? `wt-${pad(placeIdx - 1, 2)}` : 'main'} thread ${t + 1} (${EVENT_BUCKETS[bucketIdx] / 1000}k events)`,
          createdAt,
          updatedAt: createdAt + 500,
          modelId: 'anthropic:claude-sonnet-4-6',
        });

        const dst = join(THREADS_DIR, `${id}.json`);
        if (!existsSync(dst)) linkSync(templatePaths[bucketIdx], dst);
      }
    }
  }

  const workspaceJson = {
    version: 3,
    projects,
    threads,
    activeProjectId: projects[0].id,
    activeThreadId: threads[9].id, // 100k-event thread
  };

  writeFileSync(
    join(DATA_DIR, 'workspace.json'),
    JSON.stringify(workspaceJson),
  );

  writeFileSync(MARKER, new Date().toISOString());
  console.log(
    `[gen] Done in ${((performance.now() - t0) / 1000).toFixed(2)}s (${projects.length} workspaces, ${WORKSPACES * WORKTREES_PER_WS} worktrees, ${threads.length} threads).`,
  );
}

function measure(label, fn) {
  const t0 = performance.now();
  const res = fn();
  const ms = performance.now() - t0;

  return {label, ms, res};
}

async function measureAsync(label, fn) {
  const t0 = performance.now();
  const res = await fn();
  const ms = performance.now() - t0;

  return {label, ms, res};
}

async function runBenchmarks() {
  const results = [];

  const record = (name, ms, note = '') => {
    results.push({name, ms: Number(ms.toFixed(2)), note});
    console.log(
      `  ${name.padEnd(54)} ${ms.toFixed(2).padStart(9)} ms  ${note}`,
    );
  };

  console.log(
    '\n=== LOOP EXTREME-SCALE BENCHMARK (500 ws / 7,500 wt / 80,000 threads / 10k-100k events) ===\n',
  );

  // 1. Boot: WorkspaceStore.open (WorkspaceFile + DataStore.open + journal scan)
  const boot = await measureAsync(
    '1. Boot: WorkspaceStore.open (files + 80k scan)',
    async () => {
      const store = await WorkspaceStore.open(null, DATA_DIR);

      return {store};
    },
  );

  const {store} = boot.res;
  record(
    boot.label,
    boot.ms,
    `${store.workspaces.length} ws, ${store.threads.length} threads`,
  );

  // 2. ThreadIndex linear lookups
  const lookup1 = measure(
    '2a. ThreadIndex.get(id) × 1,000 (worst-case tail)',
    () => {
      const target = store.threads[store.threads.length - 1].id;
      let found;
      for (let i = 0; i < 1000; i++) found = store.thread(target);

      return found;
    },
  );

  record(lookup1.label, lookup1.ms);

  const lookup2 = measure('2b. ThreadIndex.inProject(id) × 50', () => {
    const pid = store.workspaces[499].id;
    let list;
    for (let i = 0; i < 50; i++) list = store.threadIndex.inProject(pid);

    return list.length;
  });

  record(lookup2.label, lookup2.ms, `${lookup2.res} threads/project`);

  // 3. workspaceView() (includes 23k+ FS syscalls + 80k thread sort)
  const fakeCtx = {
    store,
    threads: {
      status: () => 'idle',
      lastTurnStatus: () => undefined,
    },
    env: {cloudOnly: false},
    cloud: {available: false},
    gitQueue: {list: () => []},
    cloudHidden: () => false,
    queue: {list: () => []},
  };

  const view1 = measure(
    '3a. workspaceView() [cold FS cache + 80k -> capped]',
    () => workspaceView(fakeCtx),
  );

  record(
    view1.label,
    view1.ms,
    `${view1.res.workspaces.length} ws, ${view1.res.threads.length}/${view1.res.totalThreadCount ?? view1.res.threads.length} threads (truncated=${Boolean(view1.res.threadsTruncated)})`,
  );

  const viewWarm = measure('3b. workspaceView() [warm FS + view cache]', () =>
    workspaceView(fakeCtx),
  );

  record(viewWarm.label, viewWarm.ms);

  const searchSample = store.workspaces[42]?.name ?? 'workspace';
  const hostSearch = measure(
    `3c. searchThreadsView("${searchSample}", limit=50) [80k threads]`,
    () => searchThreadsView(fakeCtx, searchSample, {limit: 50}),
  );

  record(hostSearch.label, hostSearch.ms, `${hostSearch.res.length} matches`);

  const listProj = measure(
    '3d. listWorkspaceThreadsView(wid, limit=50) [80k threads]',
    () =>
      listWorkspaceThreadsView(fakeCtx, store.workspaces[499].id, {limit: 50}),
  );

  record(
    listProj.label,
    listProj.ms,
    `${listProj.res.threads.length}/${listProj.res.total} (hasMore=${listProj.res.hasMore})`,
  );

  // 4. Single thread mutation: DataStore.commit() + WorkspaceFile.write()
  // Note: mutate 1 thread updatedAt (typical turn start/end)
  const oldestThread = store.threads[0];
  const commit = await measureAsync(
    '4. 1-thread update -> DataStore.commit + save',
    async () => {
      store.updateThread(oldestThread.id, {updatedAt: Date.now() + 1000});
      if (typeof store.flush === 'function') await store.flush();
    },
  );

  record(commit.label, commit.ms);

  // 5. diffWorkspace() after 1 thread moved to top
  const view2 = workspaceView(fakeCtx);
  const diff = measure('5. diffAppState(prev, next) [1 thread reordered]', () =>
    diffAppState(view1.res, view2),
  );

  record(
    diff.label,
    diff.ms,
    `put=${diff.res?.threads?.put.length ?? 0}, orderLen=${diff.res?.threads?.order?.length ?? 0}`,
  );

  // 6. applyWorkspaceDelta()
  const apply = measure('6. applyAppStateDelta(ws, delta)', () =>
    applyAppStateDelta(view1.res, diff.res),
  );

  record(apply.label, apply.ms);

  // 7a. OLD path: structuredClone(full workspace) + shareStructure()
  const cloneAndShare = measure(
    '7a. [OLD] structuredClone(full) + shareStructure',
    () => {
      const cloned = structuredClone(apply.res);

      return shareStructure(view1.res, cloned);
    },
  );

  record(cloneAndShare.label, cloneAndShare.ms);

  // 7b. NEW path: structuredClone(delta only) + applyWorkspaceDelta in renderer
  const deltaBridge = measure(
    '7b. [NEW] structuredClone(delta) + apply in renderer',
    () => {
      const clonedDelta = structuredClone(diff.res);

      return applyAppStateDelta(view1.res, clonedDelta);
    },
  );

  record(deltaBridge.label, deltaBridge.ms);

  // 8. ref-cache byRefs() cache hit on repo with 500 snapshot turn refs
  const ws0Repo = store.workspaces[0].sources[0].path;
  await byRefs(ws0Repo, 'bench', async () => 'ok'); // warm
  const refHit = await measureAsync(
    '8. ref-cache byRefs() × 20 cache hits (500 refs)',
    async () => {
      for (let i = 0; i < 20; i++) {
        await byRefs(ws0Repo, 'bench', async () => 'ok');
      }
    },
  );

  record(refHit.label, refHit.ms, `${(refHit.ms / 20).toFixed(2)} ms/call`);

  // 9. FileThreadLog.read() on 100k-event thread
  const log = new FileThreadLog(THREADS_DIR);
  const thread100kId = fakeUuid('40000000', 10); // bucketIdx = 9 -> 100,000 events
  const read100k = await measureAsync(
    '9. FileThreadLog.read() [100,000 events]',
    () => log.read(thread100kId),
  );

  record(read100k.label, read100k.ms, `${read100k.res.events.length} events`);

  // 10a. TranscriptReducer full load on 100k events (baseline)
  const load100k = measure('10a. reduceTranscript(load 100,000 events)', () =>
    reduceTranscript(emptyTranscript, {
      type: 'load',
      events: read100k.res.events,
    }),
  );

  record(load100k.label, load100k.ms, `${load100k.res.items.length} items`);

  // 10b. Tail-first sessionView() + reduceTranscript on 100k-event thread
  const fakeSessionCtx = {
    settings: {
      modelFor: () => null,
      model: () => null,
    },
    store: {
      activeThreadId: thread100kId,
      activeWorkspaceId: store.workspaces[0].id,
      thread: id => store.thread(id),
      workspace: id => store.workspace(id),
    },
    threads: {
      events: async () => read100k.res.events,
    },
    queue: {
      list: () => [],
      botQueueState: () => undefined,
    },
    runtime: {
      resolve: async () => null,
    },
    catalog: {
      get: () => undefined,
    },
    usage: {
      isLoaded: true,
      load: async () => {},
      peekSpend: () => null,
    },
  };

  const tailSession = await measureAsync(
    `10b. sessionView() tail-first (100k -> ~${INITIAL_EVENT_TAIL}) + reduce`,
    async () => {
      const info = await sessionView(fakeSessionCtx, true);
      const tx = reduceTranscript(emptyTranscript, {
        type: 'load',
        events: info.events,
      });

      return {info, tx};
    },
  );

  record(
    tailSession.label,
    tailSession.ms,
    `${tailSession.res.info.events.length}/${tailSession.res.info.totalEventCount} events, ${tailSession.res.tx.items.length} items, hasEarlier=${Boolean(tailSession.res.info.hasEarlierEvents)}`,
  );

  // 10c. earlierEventsPage() + reduceTranscript(prepend)
  const prependPage = measure(
    '10c. earlierEventsPage() + reduceTranscript(prepend)',
    () => {
      const page = earlierEventsPage(
        read100k.res.events,
        tailSession.res.info.earliestSeq,
      );

      const tx = reduceTranscript(tailSession.res.tx, {
        type: 'prepend',
        events: page.events,
      });

      return {page, tx};
    },
  );

  record(
    prependPage.label,
    prependPage.ms,
    `+${prependPage.res.page.events.length} events -> ${prependPage.res.tx.items.length} items, hasMore=${prependPage.res.page.hasMore}`,
  );

  // 11. TranscriptReducer streaming: 20 frames of 2 events on 100k-event transcript
  let curT = load100k.res;
  const stream20 = measure(
    '11. reduceTranscript(batch 2 events) × 20 frames',
    () => {
      const baseSeq = 200_000;

      for (let f = 0; f < 20; f++) {
        curT = reduceTranscript(curT, {
          type: 'events',
          events: [
            {
              type: 'assistant.delta',
              seq: baseSeq + f * 2,
              ts: Date.now(),
              text: 'token ',
            },
            {
              type: 'tool.output',
              seq: baseSeq + f * 2 + 1,
              ts: Date.now(),
              id: 'call-99992',
              chunk: 'out\n',
            },
          ],
        });
      }

      return curT;
    },
  );

  record(
    stream20.label,
    stream20.ms,
    `${(stream20.ms / 20).toFixed(2)} ms/frame`,
  );

  // 12. groupItemsCached on 100k-event transcript (warm + 1 streamed frame)
  const gCache = {current: null};
  groupItemsCached(load100k.res.items, gCache); // warm
  const groupFrame = measure(
    '12. groupItemsCached() [1 streamed frame, 100k]',
    () => groupItemsCached(curT.items, gCache),
  );

  record(groupFrame.label, groupFrame.ms, `${groupFrame.res.length} groups`);

  // 13. CommandPalette filter over 80,000 threads (simulating keystroke "a")
  const allThreads = view1.res.threads;
  const paletteSort = measure(
    '13a. CommandPalette sort 80,000 threads (localeCompare)',
    () => {
      return allThreads
        .filter(t => !t.archivedAt)
        .sort(
          (x, y) =>
            x.workspaceId.localeCompare(y.workspaceId) ||
            y.updatedAt - x.updatedAt,
        );
    },
  );

  record(paletteSort.label, paletteSort.ms);

  const mem = process.memoryUsage();
  console.log(
    `\nHeap used: ${(mem.heapUsed / 1024 / 1024).toFixed(1)} MB | RSS: ${(mem.rss / 1024 / 1024).toFixed(1)} MB\n`,
  );
}

if (regen || !existsSync(MARKER)) {
  await generateFixture();
} else {
  console.log(
    `[gen] Reusing existing fixture at ${BASE_DIR} (pass --regen to rebuild).`,
  );
}

await runBenchmarks();
