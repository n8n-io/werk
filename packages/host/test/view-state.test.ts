import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {MemoryDocuments, memoryStorage} from '../src/data/memory-storage.ts';
import {connectInMemory, createHost} from '../src/index.ts';
import {MAX_VIEW_VALUE, VIEW_STATE_DOC, ViewState} from '../src/view-state.ts';
import {testEnv} from './host-env.ts';

const folder = () => realpathSync(mkdtempSync(join(tmpdir(), 'loop-view-')));

test('view state set by one window reaches the others and outlives the host', async () => {
  const dataDir = folder();
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const a = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
    {json: true},
  );

  const b = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
    {json: true},
  );

  const seen: unknown[] = [];
  b.on('viewStateChanged', change => seen.push(change));

  const drafts = {t1: ['half a thought', {url: 'https://example.com'}]};
  await a.invoke('setViewState', 'drafts', drafts);
  await a.invoke('setViewState', 'drafts', drafts);
  await a.invoke('setViewState', 'machineSides', {p1: 'cloud'});
  await a.invoke('setViewState', 'machineSides', null);

  assert.deepEqual(
    seen,
    [
      {key: 'drafts', value: drafts},
      {key: 'machineSides', value: {p1: 'cloud'}},
      {key: 'machineSides', value: null},
    ],
    'one push per real change, none for the same value again',
  );

  assert.deepEqual(await b.invoke('getViewState'), {drafts});

  a.close();
  b.close();
  await host.dispose(1000);

  // Kept by the file backend as its own document.
  assert.deepEqual(
    JSON.parse(readFileSync(join(dataDir, VIEW_STATE_DOC), 'utf8')),
    {drafts},
  );

  const again = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const c = connectInMemory(
    again.dispatcher(() => ({}) as never),
    again.events,
  );

  assert.deepEqual(await c.invoke('getViewState'), {drafts});
  c.close();
  await again.dispose(1000);
});

test('entries changed by one window leave the ones another window removed or added alone', async () => {
  const documents = new MemoryDocuments();
  await documents.write(
    VIEW_STATE_DOC,
    JSON.stringify({drafts: {sent: ['hello'], other: ['keep me']}}),
  );

  const seen: unknown[] = [];
  const state = new ViewState(documents, (_key, value) => seen.push(value));

  // All at once, before the document was read: each builds on the one before.
  await Promise.all([
    state.update('drafts', {sent: null}),
    state.update('drafts', {typed: ['new']}),
    state.set('machineSides', {p1: 'cloud'}),
  ]);

  const drafts = {other: ['keep me'], typed: ['new']};
  assert.deepEqual(await state.all(), {drafts, machineSides: {p1: 'cloud'}});
  assert.deepEqual(JSON.parse((await documents.read(VIEW_STATE_DOC)) ?? ''), {
    drafts,
    machineSides: {p1: 'cloud'},
  });

  await state.update('drafts', {other: null, typed: null});
  assert.equal(seen.at(-1), null, 'nothing left forgets the whole value');
  assert.deepEqual(await state.all(), {machineSides: {p1: 'cloud'}});
});

test('view state lives behind Storage and refuses names and sizes that are not view state', async () => {
  const storage = memoryStorage();
  const host = await createHost({
    env: testEnv(folder()),
    loadCatalog: false,
    storage,
  });

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  await client.invoke('setViewState', 'placeViews', {'p1:local': 't1'});
  assert.match(
    (await storage.documents.read(VIEW_STATE_DOC)) ?? '',
    /p1:local/,
  );

  await assert.rejects(client.invoke('setViewState', '../settings', 1));

  const state = new ViewState(new MemoryDocuments(), () => {});
  await assert.rejects(
    () => state.set('drafts', 'x'.repeat(MAX_VIEW_VALUE)),
    /too big/,
  );

  assert.deepEqual(await state.all(), {});

  client.close();
  await host.dispose(1000);
});
