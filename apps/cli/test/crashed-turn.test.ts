import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {AppContext, fileStorage} from '@n8n-werk/host';

import {connectHost} from '../src/host/connect.ts';

// Hosts booted here must not read the user's home: MCP servers, themes, the Personal folder.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-cli-home-')));
process.env.HOME = home;
process.env.N8N_LOOP_HOME = join(home, '.n8n-loop');

const HOST = fileURLToPath(new URL('../../../packages/host/', import.meta.url));

test('a turn the app crashed in is left for the app, not run by the command line', async () => {
  const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'werk-crash-')));

  try {
    // The app is killed in the middle of a turn.
    const app = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--import',
        join(HOST, 'raw-loader.mjs'),
        join(HOST, 'test/crash-child.ts'),
        dataDir,
        'files',
        '14',
        'schema',
        'account',
      ],
      {cwd: HOST},
    );

    assert.equal(app.signal, 'SIGKILL');

    let calls = 0;

    AppContext.prototype.runtime = () =>
      ({
        model: {
          specificationVersion: 'v4',
          provider: 'fake',
          modelId: 'fake',
          supportedUrls: {},
          // Still thinking when the command line is done.
          doStream: ({abortSignal}: {abortSignal?: AbortSignal}) => {
            calls++;

            return new Promise((_, reject) => {
              abortSignal?.addEventListener('abort', () =>
                reject(abortSignal.reason),
              );
            });
          },
        },
        sandbox: {mounts: []},
        inputs: {image: true, pdf: false},
        label: 'fake',
      }) as never;

    // What `werk -p` or `werk` opens while the app is closed.
    const cli = await connectHost({
      dataDir,
      local: true,
      env: {},
      loadCatalog: false,
    });

    assert.equal(cli.mode, 'booted');
    await wait(1_500);
    await cli.close();

    assert.equal(calls, 0, 'the command line ran the turn');
    const [open] = await fileStorage(dataDir).threadLog.runs.open();
    assert.ok(open!.run.tries < 5, 'the app goes on with the turn by itself');
    assert.equal(open!.run.owner, null, 'the crashed app still has the thread');
  } finally {
    rmSync(dataDir, {recursive: true, force: true});
  }
});
