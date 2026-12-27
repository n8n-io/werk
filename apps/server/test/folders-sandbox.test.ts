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

    const cloud = serverEnv({
      dataDir: join(dir, 'data'),
      secretKey: randomBytes(32).toString('base64'),
    });

    assert.equal(cloud.cloudOnly, true);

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
