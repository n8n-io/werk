import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {createMacHelper} from '../src/main/mac-helper.ts';

/** Answers everything but `act`, which never ends by itself, and takes a moment to go when told to. */
const HELPER = `
const {appendFileSync} = require('node:fs');
const log = line => appendFileSync(process.env.LOG, line + '\\n');
log('start');
process.on('SIGTERM', () => setTimeout(() => { log('end'); process.exit(0); }, 120));
setInterval(() => {}, 1000);
let acting = null;
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const {id, method} = JSON.parse(line);
  log(method);
  const answer = (id, more) => console.log(JSON.stringify({id, ok: true, note: method, changed: false, stopped: false, ...more}));
  if (method === 'act') { acting = id; return; }
  answer(id);
  if (method === 'stop' && acting) answer(acting, {ok: false, stopped: true});
});
`;

async function setup(t: TestContext, answerMs = 5000) {
  const dir = await mkdtemp(join(tmpdir(), 'loop-mac-helper-'));
  const log = join(dir, 'log');
  const children: ReturnType<typeof spawn>[] = [];

  t.after(async () => {
    for (const child of children) child.kill('SIGKILL');
    await rm(dir, {recursive: true, force: true});
  });

  const call = createMacHelper({
    answerMs,
    start: () => {
      const child = spawn(process.execPath, ['-e', HELPER], {
        stdio: 'pipe',
        env: {...process.env, LOG: log},
      });

      children.push(child);

      return child;
    },
  });

  return {
    call,
    children,
    seen: async () => (await readFile(log, 'utf8')).trim().split('\n'),
  };
}

test('a stop reaches the helper while a step is under way', async t => {
  const {call} = await setup(t);
  await call({method: 'start'});
  const step = call({method: 'act', op: 'press'});
  assert.equal((await call({method: 'stop'})).ok, true);
  assert.equal((await step).stopped, true);
});

test(
  'after a timeout the next request waits until the old helper is gone',
  {skip: process.platform === 'win32' && 'Windows has no signal to catch'},
  async t => {
    const {call, seen} = await setup(t, 300);
    await call({method: 'start'});
    await assert.rejects(call({method: 'act', op: 'press'}), /did not answer/);
    assert.equal((await call({method: 'look'})).ok, true);
    assert.deepEqual(await seen(), [
      'start',
      'start',
      'act',
      'end',
      'start',
      'look',
    ]);
  },
);

test('the helper is not started only to stop or tidy up', async t => {
  const {call, children} = await setup(t);
  assert.equal((await call({method: 'stop'})).ok, true);
  assert.equal((await call({method: 'finish'})).ok, true);
  assert.equal(children.length, 0);
});

test('a helper that dies fails what waits for it, and the next call starts another', async t => {
  const {call, children} = await setup(t);
  await call({method: 'start'});
  const step = call({method: 'act', op: 'press'});
  children[0]!.kill('SIGKILL');
  await assert.rejects(step, /n8n Werk Control stopped/);
  assert.equal((await call({method: 'look'})).ok, true);
  assert.equal(children.length, 2);
});
