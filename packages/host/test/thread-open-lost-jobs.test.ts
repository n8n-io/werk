import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import type {CoreEvent} from '@n8n-werk/protocol';

import {openLocalPostgres} from '../src/data/pg/local-pg.ts';
import {migrate} from '../src/data/pg/migrations.ts';
import {pgStorage} from '../src/data/pg/pg-storage.ts';
import {BindingBackend, createHost, type Host, hostId} from '../src/index.ts';
import {INITIAL_EVENT_TAIL} from '../src/views/workspace.ts';
import {testEnv} from './host-env.ts';

const dir = mkdtempSync(join(tmpdir(), 'lost-jobs-'));
const hosts: Host[] = [];

after(async () => {
  for (const h of hosts) await h.dispose(1_000);
  rmSync(dir, {recursive: true, force: true, maxRetries: 5});
});

const TURNS = 300;

/** A long thread; the commands that turns `running` left in the background still ran when the app stopped. */
function longThread(id: string, running: readonly number[]): CoreEvent[] {
  const events: object[] = [];
  const add = (e: object) =>
    events.push({...e, sessionId: id, seq: events.length});

  for (let i = 0; i < TURNS; i++) {
    add({type: 'turn.started', text: `question ${i}`, at: i + 1});
    if (running.includes(i))
      add({
        type: 'job.updated',
        callId: `c${i}`,
        jobId: `job-${i}`,
        command: `serve ${i}`,
        state: 'running',
        waiting: false,
        startedAt: i + 1,
      });
    add({type: 'assistant.delta', text: `answer ${i}`});
    add({type: 'turn.finished', status: 'completed', steps: []});
  }

  return events as CoreEvent[];
}

const ended = (events: readonly CoreEvent[]) =>
  events.flatMap(e =>
    e.type === 'job.updated' && e.state === 'ended' ? [[e.jobId, e.seq]] : [],
  );

for (const [name, running, shown, kept] of [
  ['the last turns', [TURNS - 1], ['job-299'], ['job-299']],
  [
    'turns too old to be shown',
    [3, TURNS - 1],
    ['job-299'],
    ['job-3', 'job-299'],
  ],
] as const)
  test(`a long thread opens before it is loaded whole when a command of ${name} was lost`, async () => {
    const sql = await openLocalPostgres();
    await migrate(sql);
    const storage = pgStorage(sql);
    const host = await createHost({
      env: {...testEnv(dir), mcp: 'disabled', globalSkills: false},
      storage: {
        ...storage,
        workspace: new BindingBackend(storage.workspace, hostId(dir)),
      },
      loadCatalog: false,
    });

    hosts.push(host);
    const {store, threads} = host.context;
    const project = store.createWorkspace({
      name: 'p',
      sources: [{kind: 'folder', path: dir}],
    });

    const {id} = store.createThread(project.id, 't');
    const events = longThread(id, running);
    await storage.threadLog.write(id, {history: [], events});
    await store.flush();

    let refreshed = 0;
    const broadcast = host.context.broadcastSession.bind(host.context);
    store.setActive(project.id, id);

    host.context.broadcastSession = withEvents => {
      refreshed++;

      return broadcast(withEvents);
    };

    const tail = await threads.eventTail(id, INITIAL_EVENT_TAIL);
    assert.equal(
      threads.cachedEvents(id).length,
      0,
      'the whole thread is not loaded yet',
    );

    assert.ok(tail.events.length < events.length);
    assert.equal(tail.total, events.length + shown.length);
    assert.deepEqual(
      ended(tail.events).map(([job]) => job),
      shown,
    );

    // What was shown is kept, with every other command that was lost.
    for (let i = 0; i < 200 && threads.cachedEvents(id).length === 0; i++)
      await wait(10);
    await threads.flush(id);
    const saved = ended((await store.loadThread(id)).events);
    assert.deepEqual(
      saved.map(([job]) => job),
      kept,
    );

    // The window is told again only when that numbered the events it shows differently.
    const same = saved.at(-1)![1] === tail.events.at(-1)!.seq;
    assert.equal(same, kept.length === shown.length);
    assert.equal(refreshed > 0, !same);
  });

test('the window is told when the turn that left a lost command was cut off itself', async () => {
  const sql = await openLocalPostgres();
  await migrate(sql);
  const storage = pgStorage(sql);
  const host = await createHost({
    env: {...testEnv(dir), mcp: 'disabled', globalSkills: false},
    storage: {
      ...storage,
      workspace: new BindingBackend(storage.workspace, hostId(dir)),
    },
    loadCatalog: false,
  });

  hosts.push(host);
  const {store, threads} = host.context;
  const project = store.createWorkspace({
    name: 'cut',
    sources: [{kind: 'folder', path: dir}],
  });

  const {id} = store.createThread(project.id, 't');
  const events = longThread(id, [TURNS - 1]).slice(0, -1);
  await storage.threadLog.write(id, {history: [], events});
  await store.flush();
  store.setActive(project.id, id);
  let refreshed = 0;
  const broadcast = host.context.broadcastSession.bind(host.context);

  host.context.broadcastSession = withEvents => {
    refreshed++;

    return broadcast(withEvents);
  };

  const tail = await threads.eventTail(id, INITIAL_EVENT_TAIL);
  for (let i = 0; i < 200 && threads.cachedEvents(id).length === 0; i++)
    await wait(10);
  await threads.flush(id);
  const loaded = threads.cachedEvents(id).slice(-1)[0]!;
  assert.notDeepEqual(
    [loaded.type, loaded.seq],
    [tail.events.at(-1)!.type, tail.events.at(-1)!.seq],
  );

  assert.ok(refreshed > 0);
});
