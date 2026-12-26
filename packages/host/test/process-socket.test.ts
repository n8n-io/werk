import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {ProcessSocket} from '../src/threads/process-socket.ts';

const dead = async (from: ProcessSocket) => {
  const ids: string[] = [];
  await from.releaseDead(async id => void ids.push(id));

  return ids;
};

test('a process counts as dead only once it is killed, and is released once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-procs-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const mine = await ProcessSocket.open(dir);
  const module = new URL('../src/threads/process-socket.ts', import.meta.url);
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      `const {ProcessSocket} = await import(${JSON.stringify(module.href)});
       console.log((await ProcessSocket.open(${JSON.stringify(dir)})).id);
       setInterval(() => {}, 1000);`,
    ],
    {stdio: ['ignore', 'pipe', 'inherit']},
  );

  const [out] = (await once(child.stdout, 'data')) as [Buffer];
  const id = out.toString().trim();
  assert.match(id, /^[0-9a-f]{12}$/);
  assert.deepEqual(await dead(mine), [], 'it runs');
  child.kill('SIGKILL');
  await once(child, 'exit');

  // Not released yet when that failed, as when storage can't be reached.
  await assert.rejects(
    mine.releaseDead(async () => {
      throw new Error('out of reach');
    }),
  );

  assert.deepEqual(await dead(mine), [id]);
  assert.deepEqual(await dead(mine), []);
  await mine.close();
  assert.deepEqual(readdirSync(join(dir, 'procs')), []);
});

test('a folder whose path is too long for a socket still opens', async t => {
  const dir = join(mkdtempSync(join(tmpdir(), 'werk-procs-')), 'x'.repeat(120));
  const log = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = log;
    rmSync(dir, {recursive: true, force: true});
  });

  const mine = await ProcessSocket.open(dir);
  assert.deepEqual(await dead(mine), []);
  await mine.close();
});
