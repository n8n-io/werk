// Exercise the actual read-only FUSE mount, the sandboxed renderer and the default
// local server. Run on a disposable Linux runner under xvfb, never against a user's profile.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

import {createFakeModel} from '../.agents/skills/verify-werk/fake-model/server.mjs';
import {
  appTarget,
  Cdp,
  targets,
} from '../.agents/skills/verify-werk/lib/cdp.mjs';
import {call, seedFake} from '../.agents/skills/verify-werk/lib/seed.mjs';
import {freePort} from '../.agents/skills/verify-werk/lib/state.mjs';

assert.equal(process.platform, 'linux');
assert.equal(process.argv.length, 3);
const image = resolve(process.argv[2]);
const home = mkdtempSync(join(tmpdir(), 'werk-linux-'));
const folder = join(home, 'project');
const marker = join(folder, 'isolated');
const fake = createFakeModel().listen(0, '127.0.0.1');
await once(fake, 'listening');
const port = fake.address().port;

async function launch(restart) {
  const debug = await freePort(9370);
  const child = spawn(
    image,
    [
      '--user-data-dir=' + join(home, 'data'),
      '--remote-debugging-port=' + debug,
      '--disable-gpu',
      '--password-store=basic',
    ],
    {
      cwd: home,
      stdio: 'inherit',
      env: {
        PATH: process.env.PATH,
        DISPLAY: process.env.DISPLAY,
        XAUTHORITY: process.env.XAUTHORITY,
        HOME: home,
        SHELL: '/bin/bash',
        LANG: 'C.UTF-8',
        USER: process.env.USER,
        N8N_WERK_SERVER: '1',
        TELEMETRY_DISABLED: '1',
        WERK_TEST: '1',
        WERK_UPDATE_FEED: 'http://127.0.0.1:' + port,
        WERK_UPDATE_FIRST_CHECK_MS: '600000',
      },
    },
  );

  const exited = once(child, 'exit');
  let cdp;

  async function until(label, check) {
    const end = Date.now() + 45000;

    while (Date.now() < end) {
      assert(
        child.exitCode === null && !child.signalCode,
        'Werk exited during ' + label,
      );

      const result = await check();
      if (result) return result;
      await delay(250);
    }

    throw new Error('Timed out waiting for ' + label);
  }

  try {
    const page = await until('renderer', async () =>
      appTarget(await targets(debug)),
    );

    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    await until('preload', () => cdp.evaluate('!!window.n8nWerk'));
    const workspace = await call(cdp, 'getWorkspace');

    if (restart) {
      assert(workspace.workspaces.some(p => p.name === 'Smoke'));
      console.log('Project persisted across AppImage restart');

      return;
    }

    console.log('Renderer and local server ready');
    await seedFake(cdp, port);
    await call(cdp, 'updateSettings', [{sandbox: true, network: 'git'}]);
    await call(cdp, 'createWorkspace', [
      {name: 'Smoke', sources: [{kind: 'folder', path: folder}]},
    ]);

    const {id: projectId} = (await call(cdp, 'getWorkspace')).workspaces.find(
      p => p.name === 'Smoke',
    );

    const place = {workspaceId: projectId, worktreeId: null};
    const tab = await call(cdp, 'openTerminalTab', [place, 'new:' + projectId]);
    // As in the renderer, the first size report starts the PTY.
    await call(cdp, 'terminalResize', [tab.terminalId, 100, 30]);
    await call(cdp, 'terminalWrite', [
      tab.terminalId,
      'echo pty-ok > terminal-proof\r',
    ]);

    try {
      await until('terminal output', () =>
        existsSync(join(folder, 'terminal-proof')),
      );
    } catch (error) {
      console.error(await call(cdp, 'terminalSnapshot', [tab.terminalId]));
      throw error;
    }

    assert.equal(
      readFileSync(join(folder, 'terminal-proof'), 'utf8').trim(),
      'pty-ok',
    );

    await call(cdp, 'closeTab', [place, tab.id]);
    console.log('Integrated terminal wrote to the project');
    const command =
      'test ! -e "$HOME/outside" && grep -q "NoNewPrivs:.*1" /proc/self/status && echo sandbox-ok > isolated';

    const turns = [
      {
        tools: [
          {
            name: 'run_script',
            args: {
              title: 'Verify command isolation',
              code: 'return await sh(' + JSON.stringify(command) + ')',
            },
          },
        ],
      },
      {say: 'Done.'},
    ];

    const response = await fetch(
      'http://127.0.0.1:' + port + '/__fake/script',
      {method: 'POST', body: JSON.stringify({script: {turns}})},
    );

    assert(response.ok, await response.text());
    const id = await call(cdp, 'startThread', [
      {
        workspaceId: projectId,
        text: 'Verify command isolation',
        attachments: [],
      },
    ]);

    try {
      await until('sandboxed agent command', () => existsSync(marker));
      assert.equal(readFileSync(marker, 'utf8').trim(), 'sandbox-ok');
    } catch (error) {
      console.error(
        JSON.stringify(await call(cdp, 'threadEventsSince', [id, -1])).slice(
          -2500,
        ),
      );

      throw error;
    }

    console.log(
      'Sandboxed command persisted its output without seeing the private home file',
    );
  } finally {
    cdp?.close();
    if (child.exitCode === null && !child.signalCode) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);

    try {
      await exited;
    } finally {
      clearTimeout(timer);
    }
  }
}

try {
  mkdirSync(folder);
  writeFileSync(join(home, 'outside'), 'private');
  await launch(false);
  await launch(true);
} finally {
  fake.close();
  rmSync(home, {recursive: true, force: true});
}
