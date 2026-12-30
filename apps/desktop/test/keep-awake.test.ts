import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {beforeEach, mock, test} from 'node:test';

import type {KeepAwakeState} from '@n8n-werk/protocol/host-api/ipc';

/** The blockers held now, and every one ever started, as Electron's `powerSaveBlocker` would hand them out. */
const held = new Set<number>();
const started: string[] = [];

mock.module('electron', {
  exports: {
    powerSaveBlocker: {
      start: (type: string) => {
        started.push(type);
        held.add(started.length);

        return started.length;
      },
      stop: (id: number) => held.delete(id),
    },
  },
});

/** A `caffeinate` that runs nothing: how it was started, and whether it was stopped. */
class FakeChild extends EventEmitter {
  killed = false;
  unreffed = false;

  constructor(
    readonly command: string,
    readonly args: string[],
  ) {
    super();
  }

  kill() {
    this.killed = true;

    return true;
  }

  unref() {
    this.unreffed = true;

    return this;
  }
}

const spawned: FakeChild[] = [];

mock.module('node:child_process', {
  exports: {
    spawn: (command: string, args: string[]) => {
      const child = new FakeChild(command, args);
      spawned.push(child);

      return child;
    },
  },
});

// Loaded after the mocks, so KeepAwake gets the fake blocker and caffeinate.
const load = () => import('../src/main/keep-awake.ts');

const mac = process.platform === 'darwin';

beforeEach(() => {
  held.clear();
  started.length = 0;
  spawned.length = 0;
});

async function keepAwake(saved?: string) {
  const file = join(mkdtempSync(join(tmpdir(), 'loop-keep-awake-')), 'k.json');
  if (saved !== undefined) writeFileSync(file, saved);
  const told: KeepAwakeState[] = [];
  const {KeepAwake} = await load();

  return {file, told, awake: new KeepAwake(file, s => told.push(s))};
}

test('off by default: agents working never keep the computer awake', async () => {
  const {awake, told} = await keepAwake();

  awake.setWorking(true);
  assert.deepEqual(awake.state, {
    mode: 'off',
    active: false,
  });

  assert.equal(held.size, 0);
  assert.deepEqual(told, []);
});

test('while agents work: holds prevent-display-sleep from the first agent working to the last one stopping, telling the window of each change', async () => {
  const {awake, told} = await keepAwake();

  assert.deepEqual(awake.setMode('agents'), {
    mode: 'agents',
    active: false,
  });

  awake.setWorking(true);
  awake.setWorking(true);
  assert.deepEqual(started, ['prevent-display-sleep']);
  assert.equal(held.size, 1);

  awake.setWorking(false);
  assert.equal(held.size, 0);
  assert.deepEqual(told, [
    {mode: 'agents', active: false},
    {mode: 'agents', active: true},
    {mode: 'agents', active: false},
  ]);
});

test('turning it off while agents work lets the computer sleep at once', async () => {
  const {awake} = await keepAwake();

  awake.setMode('agents');
  awake.setWorking(true);
  awake.setMode('off');
  assert.equal(held.size, 0);
  assert.deepEqual(awake.state, {
    mode: 'off',
    active: false,
  });
});

test('always: holds prevent-display-sleep whatever agents do, with one blocker', async () => {
  const {awake} = await keepAwake();

  awake.setMode('always');
  awake.setWorking(true);
  awake.setWorking(false);
  assert.deepEqual(awake.state, {
    mode: 'always',
    active: true,
  });

  assert.deepEqual(started, ['prevent-display-sleep']);
  assert.equal(held.size, 1);
});

test('the choice is saved for the next launch, which holds prevent-display-sleep at once for always', async () => {
  const {awake, file} = await keepAwake();
  awake.setMode('always');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    mode: 'always',
  });

  held.clear();
  started.length = 0;
  const {KeepAwake} = await load();
  const next = new KeepAwake(file, () => {});
  assert.deepEqual(next.state, {
    mode: 'always',
    active: true,
  });

  assert.deepEqual(started, ['prevent-display-sleep']);
  assert.equal(held.size, 1);
});

test('legacy saved file with keepDisplay false still holds prevent-display-sleep', async () => {
  const {awake} = await keepAwake(
    JSON.stringify({mode: 'always', keepDisplay: false}),
  );

  assert.deepEqual(awake.state, {
    mode: 'always',
    active: true,
  });

  assert.deepEqual(started, ['prevent-display-sleep']);
});

test('a broken or unknown saved choice reads as off', async () => {
  for (const saved of ['not json', 'null', '{"mode":"sometimes"}']) {
    const {awake} = await keepAwake(saved);
    assert.equal(awake.state.mode, 'off');
  }
});

test(
  'on a Mac, caffeinate -s runs while it holds, tied to the app, and stops when it lets go',
  {skip: !mac},
  async () => {
    const {awake} = await keepAwake();

    awake.setMode('agents');
    awake.setWorking(true);
    awake.setWorking(true);
    const [child, ...more] = spawned;
    assert.ok(child);
    assert.equal(more.length, 0);
    assert.equal(child.command, '/usr/bin/caffeinate');
    assert.deepEqual(child.args, ['-s', '-w', String(process.pid)]);
    assert.equal(child.unreffed, true);

    awake.setWorking(false);
    assert.equal(child.killed, true);
  },
);

test('deferStart waits for reload before reading disk or holding, and reload follows a switched path', async () => {
  const dir1 = mkdtempSync(join(tmpdir(), 'loop-keep-awake-1-'));
  const dir2 = mkdtempSync(join(tmpdir(), 'loop-keep-awake-2-'));
  const file1 = join(dir1, 'k.json');
  const file2 = join(dir2, 'k.json');
  writeFileSync(file1, JSON.stringify({mode: 'always'}));
  writeFileSync(file2, JSON.stringify({mode: 'off'}));

  let current = file1;
  const told: KeepAwakeState[] = [];
  const {KeepAwake} = await load();
  const awake = new KeepAwake(
    () => current,
    s => told.push(s),
    {
      deferStart: true,
    },
  );

  assert.deepEqual(awake.state, {
    mode: 'off',
    active: false,
  });

  assert.equal(held.size, 0);
  assert.equal(spawned.length, 0);

  assert.deepEqual(awake.reload(), {
    mode: 'always',
    active: true,
  });

  assert.deepEqual(started, ['prevent-display-sleep']);
  assert.equal(held.size, 1);

  current = file2;
  assert.deepEqual(awake.reload(), {
    mode: 'off',
    active: false,
  });

  assert.equal(held.size, 0);
  assert.deepEqual(told, [
    {mode: 'always', active: true},
    {mode: 'off', active: false},
  ]);
});

test('dispose releases the blocker and caffeinate, and ignores later updates', async () => {
  const {awake} = await keepAwake();

  awake.setMode('always');
  assert.equal(held.size, 1);
  const child = spawned[0];

  awake.dispose();
  assert.equal(held.size, 0);
  assert.deepEqual(awake.state, {
    mode: 'always',
    active: false,
  });

  if (mac) assert.equal(child?.killed, true);

  awake.setWorking(true);
  awake.reload();
  assert.equal(held.size, 0);
});

test(
  'a caffeinate that fails leaves the blocker holding',
  {skip: !mac},
  async () => {
    const {awake} = await keepAwake();

    awake.setMode('always');
    const [child] = spawned;
    assert.ok(child);
    child.emit('error', new Error('spawn /usr/bin/caffeinate ENOENT'));
    assert.deepEqual(awake.state, {
      mode: 'always',
      active: true,
    });

    assert.equal(held.size, 1);
  },
);

test('elsewhere, only the blocker holds', {skip: mac}, async () => {
  const {awake} = await keepAwake();

  awake.setMode('always');
  assert.deepEqual(started, ['prevent-display-sleep']);
  assert.equal(held.size, 1);
  assert.equal(spawned.length, 0);
});
