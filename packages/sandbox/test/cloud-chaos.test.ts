import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  type CloudProvider,
  CloudSandbox,
  localBoxes,
  SandboxError,
} from '../src/index.ts';

function makeOriginRepo(): {dir: string; cleanup: () => void} {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-chaos-')));
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {encoding: 'utf8'}).trim();

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  writeFileSync(path.join(dir, 'readme.txt'), 'initial\n');
  git('add', '.');
  git('commit', '-qm', 'init');

  return {
    dir,
    cleanup: () => rmSync(dir, {recursive: true, force: true}),
  };
}

test('transient 502 during wake retries and preserves existing box + dirty files without recreating', async () => {
  const origin = makeOriginRepo();
  const boxDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-box-')));

  try {
    const base = localBoxes(boxDir);
    let createCalls = 0;
    let startAttempts = 0;

    const flaky: CloudProvider = {
      ...base,
      async create(opts) {
        createCalls += 1;

        return base.create(opts);
      },
      async start(id, opts) {
        startAttempts += 1;

        if (startAttempts <= 2) {
          throw new SandboxError('Bad gateway from toolbox proxy (502)', 502);
        }

        return base.start(id, opts);
      },
    };

    const createdIds: string[] = [];
    const sandbox = new CloudSandbox({
      provider: flaky,
      repos: [{name: 'app', origin: async () => ({url: origin.dir})}],
      branch: 'loop/chaos-1',
      onBox: id => createdIds.push(id),
      wakeRetryDelayMs: 5,
    });

    // Initial boot creates box and writes an uncommitted dirty file.
    await sandbox.writeFile('dirty.txt', 'uncommitted work\n');
    assert.equal(createCalls, 1);
    const originalBoxId = createdIds[0]!;

    // Stop box and reopen with the same boxId; first 2 wake attempts fail with 502, 3rd succeeds.
    await sandbox.stop();
    const reopened = new CloudSandbox({
      provider: flaky,
      repos: [{name: 'app', origin: async () => ({url: origin.dir})}],
      branch: 'loop/chaos-1',
      boxId: originalBoxId,
      onBox: id => createdIds.push(id),
      wakeRetryDelayMs: 5,
    });

    assert.equal(await reopened.readFile('dirty.txt'), 'uncommitted work\n');
    assert.equal(
      startAttempts,
      3,
      'retried transient 502 twice then succeeded',
    );

    assert.equal(createCalls, 1, 'never silently recreated the box');
    assert.equal(reopened.box, originalBoxId);
  } finally {
    origin.cleanup();
    rmSync(boxDir, {recursive: true, force: true});
  }
});

test('persistent 503 wake outage throws instead of silently creating a new box and stranding dirty work', async () => {
  const origin = makeOriginRepo();
  const boxDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-box-')));

  try {
    const base = localBoxes(boxDir);
    let createCalls = 0;

    const down: CloudProvider = {
      ...base,
      async create(opts) {
        createCalls += 1;

        return base.create(opts);
      },
      async start() {
        throw new SandboxError('Service unavailable (503)', 503);
      },
    };

    const sandbox = new CloudSandbox({
      provider: down,
      repos: [{name: 'app', origin: async () => ({url: origin.dir})}],
      branch: 'loop/chaos-2',
      boxId: 'existing-box-123',
      wakeRetryDelayMs: 5,
    });

    await assert.rejects(
      () => sandbox.readFile('readme.txt'),
      (err: unknown) => err instanceof SandboxError && err.status === 503,
    );

    assert.equal(createCalls, 0, 'did not silently create a replacement box');
    assert.equal(sandbox.box, 'existing-box-123', 'kept original boxId intact');
  } finally {
    origin.cleanup();
    rmSync(boxDir, {recursive: true, force: true});
  }
});

test('401 unauthorized on wake fails fast without retrying or recreating the box', async () => {
  const origin = makeOriginRepo();
  const boxDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-box-')));

  try {
    const base = localBoxes(boxDir);
    let startAttempts = 0;
    let createCalls = 0;

    const unauth: CloudProvider = {
      ...base,
      async create(opts) {
        createCalls += 1;

        return base.create(opts);
      },
      async start() {
        startAttempts += 1;
        throw new SandboxError('Unauthorized', 401);
      },
    };

    const sandbox = new CloudSandbox({
      provider: unauth,
      repos: [{name: 'app', origin: async () => ({url: origin.dir})}],
      branch: 'loop/chaos-3',
      boxId: 'existing-box-401',
      wakeRetryDelayMs: 5,
    });

    await assert.rejects(
      () => sandbox.readFile('readme.txt'),
      (err: unknown) => err instanceof SandboxError && err.unauthorized,
    );

    assert.equal(startAttempts, 1, 'failed fast on 401');
    assert.equal(createCalls, 0, 'did not create a new box');
  } finally {
    origin.cleanup();
    rmSync(boxDir, {recursive: true, force: true});
  }
});

test('404 gone box cleanly recreates a replacement box and notifies onBox', async () => {
  const origin = makeOriginRepo();
  const boxDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'loop-box-')));

  try {
    const base = localBoxes(boxDir);
    const saved: string[] = [];

    const sandbox = new CloudSandbox({
      provider: base,
      repos: [{name: 'app', origin: async () => ({url: origin.dir})}],
      branch: 'loop/chaos-4',
      boxId: 'deleted-box-id',
      onBox: id => saved.push(id),
      wakeRetryDelayMs: 5,
    });

    assert.equal(await sandbox.readFile('readme.txt'), 'initial\n');
    assert.equal(saved.length, 1);
    assert.notEqual(saved[0], 'deleted-box-id');
  } finally {
    origin.cleanup();
    rmSync(boxDir, {recursive: true, force: true});
  }
});
