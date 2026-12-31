import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';

import {
  adoptDrafts,
  dropDrafts,
  type FileDraft,
  getDraft,
  MAX_KEPT_CHARS,
  restoreDrafts,
  setDraft,
  startNewFile,
  withDisk,
} from '../src/renderer/src/features/artifacts/file-drafts.ts';
import type {LocalStore} from '../src/renderer/src/lib/local-store.ts';

/** What's on this computer, as a reload would find it. */
const saved = new Map<string, unknown>();
let writes = 0;

const store: LocalStore = {
  all: () => Promise.resolve([...saved]),
  put: (key, value) => {
    writes++;
    saved.set(key, structuredClone(value));

    return Promise.resolve();
  },
  delete: key => {
    saved.delete(key);

    return Promise.resolve();
  },
};

const tooBig: string[] = [];

const allEntries = store.all;

/** Lets the wait between writes run out: what's waiting is written, and the next edit is written at once. */
const settle = (t: TestContext) => {
  t.mock.timers.tick(250);
  t.mock.timers.tick(250);
};

const edit = (text: string): FileDraft => ({base: 'one', text});

test('a store that never answers is given up on, and nothing in it is overwritten', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  saved.set('t9\na.txt', edit('from before'));
  store.all = () => new Promise(() => {});
  const untold: string[] = [];
  const restoring = restoreDrafts(store, path => untold.push(path));
  const failed = assert.rejects(restoring, /in time/);
  t.mock.timers.tick(3000);
  await failed;

  setDraft('t9', 'a.txt', edit('typed since'));
  settle(t);
  assert.deepEqual(saved.get('t9\na.txt'), edit('from before'));
  assert.deepEqual(untold, ['a.txt']);

  setDraft('t9', 'a.txt', null);
  settle(t);
  assert.deepEqual(saved.get('t9\na.txt'), edit('from before'));
  store.all = allEntries;
});

test('with no store, as in a browser, edits are only in memory and nobody is warned', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const told: string[] = [];
  assert.deepEqual(await restoreDrafts(undefined, p => told.push(p)), []);
  setDraft('t8', 'a.txt', edit('two'));
  settle(t);
  assert.equal(getDraft('t8', 'a.txt')?.text, 'two');
  assert.deepEqual(told, []);
  setDraft('t8', 'a.txt', null);
});

test('drafts kept before a reload come back, and one that cannot be read is named', async () => {
  saved.set('t0\na.txt', edit('two'));
  saved.set('t0\nnew.txt', {base: '', text: '', created: true});
  saved.set('t0\njunk', {text: 1});

  assert.deepEqual(await restoreDrafts(store, path => tooBig.push(path)), [
    'junk',
  ]);

  assert.deepEqual(getDraft('t0', 'a.txt'), edit('two'));
  assert.equal(getDraft('t0', 'new.txt')?.created, true);
  assert.equal(getDraft('t0', 'junk'), undefined);
});

test('an edit is stored at once, then at most every so often, and the last one lands', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  writes = 0;

  setDraft('t1', 'a.txt', edit('o'));
  assert.deepEqual(saved.get('t1\na.txt'), edit('o'));

  setDraft('t1', 'a.txt', edit('ok'));
  setDraft('t1', 'a.txt', edit('okay'));
  assert.equal(writes, 1);

  settle(t);
  assert.deepEqual(saved.get('t1\na.txt'), edit('okay'));
  assert.equal(writes, 2);
  settle(t);
});

test('saved or discarded edits are forgotten at once, a waiting write too', t => {
  t.mock.timers.enable({apis: ['setTimeout']});

  setDraft('t2', 'a.txt', edit('two'));
  setDraft('t2', 'a.txt', edit('three'));
  setDraft('t2', 'a.txt', null);
  assert.equal(saved.has('t2\na.txt'), false);

  settle(t);
  assert.equal(saved.has('t2\na.txt'), false);
});

test("discarded edits the store fails to delete are deleted by the next try, unless there's a newer edit", async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  t.mock.method(console, 'error', () => {});
  const remove = store.delete;
  let tries = 0;

  const failing = () => {
    tries++;

    return Promise.reject(new Error('aborted'));
  };

  const answered = () => new Promise(resolve => setImmediate(resolve));
  setDraft('t5', 'a.txt', edit('two'));
  settle(t);

  store.delete = failing;
  setDraft('t5', 'a.txt', null);
  await answered();
  assert.equal(saved.has('t5\na.txt'), true);
  store.delete = remove;
  settle(t);
  assert.equal(saved.has('t5\na.txt'), false);

  // A store that keeps failing isn't asked over and over.
  setDraft('t5', 'a.txt', edit('three'));
  settle(t);
  store.delete = failing;
  tries = 0;
  setDraft('t5', 'a.txt', null);

  for (let i = 0; i < 5; i++) {
    await answered();
    settle(t);
  }

  assert.equal(tries, 2);
  store.delete = remove;
  setDraft('t5', 'a.txt', edit('newer'));
  settle(t);
  assert.deepEqual(saved.get('t5\na.txt'), edit('newer'));
});

test("a new thread's drafts move with its tabs, and a deleted thread's go", t => {
  t.mock.timers.enable({apis: ['setTimeout']});

  startNewFile('new:w', 'n.txt');
  adoptDrafts('new:w', 't3');
  assert.equal(saved.has('new:w\nn.txt'), false);
  assert.equal(saved.has('t3\nn.txt'), true);

  setDraft('t30', 'a.txt', edit('two'));
  dropDrafts('t3');
  assert.equal(getDraft('t3', 'n.txt'), undefined);
  assert.equal(saved.has('t3\nn.txt'), false);
  assert.equal(getDraft('t30', 'a.txt')?.text, 'two');
  settle(t);
});

test('a draft past the limit is not stored, no older text stays, and the user hears it once', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const huge = 'x'.repeat(MAX_KEPT_CHARS);

  setDraft('t4', 'big.txt', edit('small'));
  settle(t);
  setDraft('t4', 'big.txt', edit(huge));
  settle(t);
  setDraft('t4', 'big.txt', edit(`${huge}y`));
  settle(t);

  assert.equal(saved.has('t4\nbig.txt'), false);
  assert.equal(getDraft('t4', 'big.txt')?.text.length, MAX_KEPT_CHARS + 1);
  assert.deepEqual(tooBig, ['big.txt']);
});

test('edits are set against the file on disk, so a change there is never lost', () => {
  const draft = edit('mine');
  assert.equal(withDisk(draft, 'one'), draft);
  assert.equal(withDisk(draft, 'mine'), null);

  const conflict = withDisk(draft, 'theirs');
  assert.ok(conflict);
  assert.equal(conflict.base, 'one');
  assert.equal(conflict.text, 'mine');
  assert.equal(conflict.theirs, 'theirs');
  assert.ok(!conflict.created);
  assert.equal(withDisk(conflict, 'theirs'), conflict);
  assert.equal(withDisk(conflict, 'later')?.theirs, 'later');
  assert.equal(withDisk(conflict, 'one')?.theirs, undefined);
});

test('a file that goes away under unsaved edits and comes back is the same file', () => {
  const gone = withDisk(edit('mine'), null);
  assert.ok(gone);
  assert.equal(gone.created, true);
  assert.equal(gone.text, 'mine');
  assert.equal(withDisk(gone, null), gone);

  const back = withDisk(gone, 'one');
  assert.ok(back);
  assert.ok(!back.created);
  assert.equal(back.theirs, undefined);
  assert.equal(back.base, 'one');

  const changed = withDisk(gone, 'other');
  assert.equal(changed?.theirs, 'other');
  assert.ok(!changed?.created);
});

test('an empty file that goes away under unsaved edits is not taken for a new one', () => {
  const gone = withDisk({base: '', text: 'mine'}, null);
  assert.equal(gone?.created, true);
  assert.ok(!gone.isNew);
  assert.ok(!withDisk(gone, 'other')?.created);

  startNewFile('t7', 'n.txt');
  const made = getDraft('t7', 'n.txt');
  assert.ok(made?.isNew);
  assert.ok(withDisk({...made, text: 'mine'}, 'other')?.isNew);
  setDraft('t7', 'n.txt', null);
});

test('a new file the agent made too asks which to keep, as one it created', () => {
  const made: FileDraft = {
    base: '',
    text: 'mine',
    created: true,
    isNew: true,
  };

  const conflict = withDisk(made, 'theirs');
  assert.equal(conflict?.theirs, 'theirs');
  assert.equal(conflict?.created, true);
  assert.equal(withDisk(made, 'mine'), null);
  assert.equal(withDisk(conflict!, null)?.theirs, undefined);
});
