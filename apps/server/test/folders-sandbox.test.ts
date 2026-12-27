import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {serverEnv} from '../src/env';

test('a server with a folder root runs commands in its folders, and nowhere else', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-sbx-'));
  const root = join(dir, 'workspaces');
  mkdirSync(join(root, 'notes'), {recursive: true});
  writeFileSync(join(root, 'notes', 'a.txt'), 'hello');
  mkdirSync(join(dir, 'outside'));

  try {
    const env = serverEnv({
      dataDir: join(dir, 'data'),
      secretKey: randomBytes(32).toString('base64'),
      foldersRoot: root,
    });

    assert.equal(env.cloudOnly, false);
    const box = env.sandboxes({
      mounts: [{name: 'notes', path: join(root, 'notes')}],
      allowNetwork: false,
    });

    const res = await box.exec('cat a.txt');
    assert.match(res.output, /hello/);

    assert.throws(
      () =>
        env.sandboxes({
          mounts: [{name: 'o', path: join(dir, 'outside')}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    // Not the data folder itself: settings and the device list live there.
    assert.throws(
      () =>
        env.sandboxes({
          mounts: [{name: 'd', path: join(dir, 'data')}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    symlinkSync(join(dir, 'outside'), join(root, 'sneaky'));
    assert.throws(
      () =>
        env.sandboxes({
          mounts: [{name: 's', path: join(root, 'sneaky')}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    // Dangling symlinks pointing outside must also be rejected.
    symlinkSync(join(dir, 'outside', 'not-yet'), join(root, 'dangling'));
    assert.throws(
      () =>
        env.sandboxes({
          mounts: [{name: 'd', path: join(root, 'dangling')}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    assert.throws(
      () =>
        env.sandboxes({
          mounts: [{name: 'd', path: join(root, 'dangling', 'sub')}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    // Defense-in-depth: even if serverEnv is constructed directly with dataDir inside foldersRoot,
    // mounting dataDir or an ancestor containing dataDir is still refused while bots/worktrees work.
    const nestedData = join(root, 'srv-data');
    mkdirSync(join(nestedData, 'bots', 'bot-1'), {recursive: true});
    const overlapping = serverEnv({
      dataDir: nestedData,
      secretKey: randomBytes(32).toString('base64'),
      foldersRoot: root,
    });

    assert.throws(
      () =>
        overlapping.sandboxes({
          mounts: [{name: 'd', path: nestedData}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    assert.throws(
      () =>
        overlapping.sandboxes({
          mounts: [{name: 'r', path: root}],
          allowNetwork: false,
        }),
      /only in folders inside/,
    );

    const botBox = overlapping.sandboxes({
      mounts: [{name: 'b', path: join(nestedData, 'bots', 'bot-1')}],
      allowNetwork: false,
    });

    assert.ok(botBox);

    const cloud = serverEnv({
      dataDir: join(dir, 'data'),
      secretKey: randomBytes(32).toString('base64'),
    });

    assert.equal(cloud.cloudOnly, true);

    // Cloud-only botOnlySandboxes also blocks symlinks inside <dataDir>/bots pointing outside.
    mkdirSync(join(dir, 'data', 'bots'), {recursive: true});
    symlinkSync(join(dir, 'outside'), join(dir, 'data', 'bots', 'escape'));
    assert.throws(
      () =>
        cloud.sandboxes({
          mounts: [{name: 'e', path: join(dir, 'data', 'bots', 'escape')}],
          allowNetwork: false,
        }),
      /only in cloud sandboxes/,
    );

    // An account's host on an accounts' server never gets the server's folders.
    const account = serverEnv(
      {
        dataDir: join(dir, 'data'),
        secretKey: randomBytes(32).toString('base64'),
        foldersRoot: root,
      },
      undefined,
      undefined,
      'acct_1',
    );

    assert.equal(account.cloudOnly, true);
    assert.equal(account.foldersRoot, undefined);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
