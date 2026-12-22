import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {watchDir} from '../src/dir-watch.ts';

const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

// Single files are watched here, not folders: macOS watches a folder through its file events service, which answers
// seconds late under load (the reason watchDir exists), and a file without it. The thread is the same for both.
test('watchDir reports changes from its thread, but not names to ignore, until it is closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'dirwatch-'));
  const file = join(root, 'a.txt');
  const churn = join(root, 'node_modules');
  writeFileSync(file, '');
  writeFileSync(churn, '');
  const seen: (string | null)[] = [];
  const seenChurn: (string | null)[] = [];
  const failed = () => assert.fail('the watch failed');
  const watch = watchDir(file, {recursive: false}, n => seen.push(n), failed);
  const ignoring = watchDir(
    churn,
    {recursive: false, ignore: ['node_modules']},
    n => seenChurn.push(n),
    failed,
  );

  try {
    // A watch can start after a write; write until the change shows (5s at most).
    for (let i = 0; i < 50 && !seen.includes('a.txt'); i++) {
      writeFileSync(churn, String(i));
      writeFileSync(file, String(i));
      await pause(100);
    }

    assert.ok(seen.includes('a.txt'), String(seen));
    assert.deepEqual(seenChurn, []);

    watch.close();
    const before = seen.length;
    writeFileSync(file, 'after');
    await pause(300);
    assert.equal(seen.length, before);
  } finally {
    watch.close();
    ignoring.close();
    rmSync(root, {recursive: true});
  }
});

test('watchDir throws for a folder that is gone', () => {
  assert.throws(() =>
    watchDir(
      '/no/such/folder',
      {recursive: true},
      () => {},
      () => {},
    ),
  );
});
