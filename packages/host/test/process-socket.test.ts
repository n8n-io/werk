import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {ProcessSocket} from '../src/threads/process-socket.ts';

const dead = async (from: ProcessSocket) => {
  const ids: string[] = [];
  await from.releaseDead(async id => void ids.push(id));

  return ids;
};

async function releasedOnce(t: TestContext, folder: string) {
  const top = mkdtempSync(join(tmpdir(), 'werk-procs-'));
  const dir = join(top, folder);
  t.after(() => rmSync(top, {recursive: true, force: true}));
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
  assert.equal(await mine.alive(id), true);
  assert.equal(await mine.alive(mine.id), true);
  child.kill('SIGKILL');
  await once(child, 'exit');
  assert.equal(await mine.alive(id), false);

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
}

test('a process counts as dead only once it is killed, and is released once', t =>
  releasedOnce(t, ''));

test('also in a folder whose path is too long for a socket', t =>
  releasedOnce(t, 'x'.repeat(120)));

test('a leftover marker whose socket disappeared (e.g. after reboot) counts as dead', async t => {
  const top = mkdtempSync(join(tmpdir(), 'werk-procs-'));
  const dir = join(top, 'x'.repeat(120));
  t.after(() => rmSync(top, {recursive: true, force: true}));
  const mine = await ProcessSocket.open(dir);
  const ghost = 'deadbeefcafe';
  writeFileSync(join(dir, 'procs', `${ghost}.sock`), '');
  assert.deepEqual(await dead(mine), [ghost]);
  assert.deepEqual(await dead(mine), []);
  await mine.close();
  assert.deepEqual(readdirSync(join(dir, 'procs')), []);
});
