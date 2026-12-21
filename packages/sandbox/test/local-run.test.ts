import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '../src/index.ts';

const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-run-')));
const sandbox = new LocalSandbox({root, isolation: 'none'});

test('aborting a run of a missing binary never signals this process', async () => {
  let terms = 0;
  const onTerm = () => terms++;
  process.on('SIGTERM', onTerm);

  try {
    for (let i = 0; i < 50; i++) {
      const ac = new AbortController();
      const run = sandbox.run('loop-no-such-binary', ['--files'], {
        cwd: root,
        signal: ac.signal,
      });

      ac.abort();
      await run.then(
        () => assert.fail('should reject'),
        (err: {code?: unknown; name?: unknown}) =>
          assert.ok(err.code === 'ENOENT' || err.name === 'AbortError'),
      );
    }

    await new Promise(r => setTimeout(r, 100));
  } finally {
    process.off('SIGTERM', onTerm);
  }

  assert.equal(terms, 0);
});

test('aborting a running command rejects with AbortError and stops it', async () => {
  const ac = new AbortController();
  const started = Date.now();
  const run = sandbox.run('sleep', ['5'], {cwd: root, signal: ac.signal});
  setTimeout(() => ac.abort(), 50);
  await assert.rejects(run, {name: 'AbortError'});
  assert.ok(Date.now() - started < 2000);
});

test('an already aborted signal rejects without spawning', async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    sandbox.run('sleep', ['5'], {cwd: root, signal: ac.signal}),
    {name: 'AbortError'},
  );
});

test('missing binary still rejects with ENOENT', async () => {
  await assert.rejects(sandbox.run('loop-no-such-binary', [], {cwd: root}), {
    code: 'ENOENT',
  });
});
