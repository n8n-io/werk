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

/** Lets the wait between writes run out: what's waiting is written, and the next edit is written at once. */
const settle = (t: TestContext) => {
  t.mock.timers.tick(250);
  t.mock.timers.tick(250);
};

const edit = (text: string): FileDraft => ({base: 'one', text});

test('drafts kept before a reload come back, and junk does not', async () => {
  saved.set('t0\na.txt', edit('two'));
  saved.set('t0\nnew.txt', {base: '', text: '', created: true});
  saved.set('t0\njunk', {text: 1});

  await restoreDrafts(store, path => tooBig.push(path));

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
  assert.deepEqual(conflict, {base: 'one', text: 'mine', theirs: 'theirs'});
  assert.equal(withDisk(conflict, 'theirs'), conflict);
  assert.equal(withDisk(conflict, 'later')?.theirs, 'later');
  assert.equal(withDisk(conflict, 'one')?.theirs, undefined);
});
