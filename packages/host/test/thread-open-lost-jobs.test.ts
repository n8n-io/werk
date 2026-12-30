import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import type {CoreEvent} from '@n8n-werk/protocol';
import type {SessionInfo} from '@n8n-werk/protocol/host-api/types';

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

/** Opens a long thread whose last turn left a command running when the app stopped, and waits until that's put right. */
async function open(lastTurn: 'finished' | 'cut off') {
  const sql = await openLocalPostgres();
  await migrate(sql);
  const storage = pgStorage(sql);
  const workspace = new BindingBackend(storage.workspace, hostId(dir));
  const host = await createHost({
    env: {...testEnv(dir), mcp: 'disabled', globalSkills: false},
    storage: {...storage, workspace},
    loadCatalog: false,
  });

  hosts.push(host);
  const {store, threads} = host.context;
  const project = store.createWorkspace({
    name: 'p',
    sources: [{kind: 'folder', path: dir}],
  });

  const {id} = store.createThread(project.id, 't');
  const job = {callId: 'c', jobId: 'j', command: 'serve', startedAt: 1};
  const events = Array.from({length: 300}, (_, i) => [
    {type: 'turn.started', text: `question ${i}`, at: i + 1},
    ...(i === 299
      ? [{type: 'job.updated', ...job, state: 'running', waiting: false}]
      : []),
    {type: 'assistant.delta', text: `answer ${i}`},
    {type: 'turn.finished', status: 'completed', steps: []},
  ])
    .flat()
    .map((e, seq) => ({...e, sessionId: id, seq})) as unknown as CoreEvent[];

  if (lastTurn === 'cut off') events.pop();
  await storage.threadLog.write(id, {history: [], events});
  await store.flush();
  store.setActive(project.id, id);

  const pushes: SessionInfo[] = [];

  host.events.subscribe((name, payload) => {
    if (name === 'sessionChanged') pushes.push(payload as SessionInfo);
  });

  const shown = (await threads.eventTail(id, INITIAL_EVENT_TAIL)).events;
  const loadedAtOnce = threads.cachedEvents(id).length > 0;

  // The thread is there before its command is ended in it.
  const putRight = () =>
    lastTurn === 'cut off'
      ? pushes.length > 0
      : threads
          .cachedEvents(id)
          .some(e => e.type === 'job.updated' && e.state === 'ended');

  for (let i = 0; i < 1_000 && !putRight(); i++) await wait(10);
  await threads.flush(id);
  const kept = (await store.loadThread(id)).events;

  return {shown, kept, loadedAtOnce, pushes, context: host.context};
}

test('a long thread with a lost command shows it ended before it is loaded whole, and keeps that', async () => {
  const {shown, kept, loadedAtOnce, pushes} = await open('finished');
  assert.equal(loadedAtOnce, false);
  assert.ok(shown.length < kept.length);
  const last = shown.at(-1)!;
  assert.ok(last.type === 'job.updated' && last.state === 'ended');
  assert.deepEqual(
    [kept.at(-1)!.type, kept.at(-1)!.seq],
    [last.type, last.seq],
  );

  assert.equal(pushes.length, 0);
});

test('windows are told that what they show is wrong when the turn that left a lost command was cut off itself', async () => {
  const {pushes, context} = await open('cut off');
  assert.deepEqual(
    pushes.map(p => p.eventsChanged),
    [true],
  );

  // Also when a push about something else takes that one's place.
  await Promise.all([
    context.broadcastSession(true, true),
    context.broadcastSession(false),
  ]);

  await context.broadcastSession(false);

  assert.deepEqual(
    pushes.slice(1).map(p => [p.eventsChanged, p.events.length > 0]),
    [
      [true, true],
      [undefined, false],
    ],
  );
});
