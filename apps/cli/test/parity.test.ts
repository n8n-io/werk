import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync, mkdtempSync, realpathSync, writeFileSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

import {
  bootHost,
  type BrowserControl,
  connectInMemory,
  type DesktopShell,
  type HostClient,
  type HostEdge,
  plainCipher,
} from '@n8n-werk/host';
import {localSandboxes, nodeShell, sharpImages} from '@n8n-werk/host/node';

import {parseCliArgs} from '../src/args.ts';
import {runPrint} from '../src/commands/print.ts';
import {cliEdge, connectHost} from '../src/host/connect.ts';
import {followTurn} from '../src/host/turn.ts';
import {ensureWorkspace} from '../src/host/workspace.ts';

/**
 * Parity (docs/plans/cli-parity.md, phase 6): the host `loop` boots must be the desktop app's. Both edges boot in turn
 * on one data folder and the fake model, and what an agent gets from each must be the same: feature flags, new-thread
 * defaults, skills, and a thread's first request to the model (tools offered, system prompt, and the context with the
 * tool catalog). Only the shell calls in ALLOWED_SHELL_GAPS may differ, none of which an agent sees.
 */

/** `DesktopShell` calls the app offers and `loop` doesn't, and why. */
const ALLOWED_SHELL_GAPS: Record<string, string> = {
  // The app's save and open dialogs: `local-only` calls a terminal refuses, as any remote client does.
  pickSaveFile: 'picker',
  pickOpenFile: 'picker',
  // Moving files to the Trash from the app's file explorer, which a terminal doesn't have.
  trashItem: 'file explorer',
  // `loop` passes a notifier only when someone sits at its prompt (`loop`, `loop resume`), not for a `-p` run.
  notify: 'interactive only',
};

/** `loop`'s own: closes its Chromium when it exits. */
const CLI_ONLY_SHELL = ['dispose'];

const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-parity-home-')));
process.env.HOME = home;
process.env.N8N_LOOP_HOME = join(home, '.n8n-loop');

const FAKE_SERVER = fileURLToPath(
  new URL(
    '../../../.agents/skills/verify-werk/fake-model/server.mjs',
    import.meta.url,
  ),
);

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-parity-data-')));
const work = join(dataDir, 'work');
mkdirSync(work);
const env = {LOOP_BROWSER_HEADLESS: '1'} as NodeJS.ProcessEnv;
const APP_SKILLS_DIR = fileURLToPath(
  new URL('../skills', import.meta.resolve('@n8n-werk/host')),
);

let fake: Server;
let fakeUrl: string;
/** In front of the fake model, which keeps only the start of each request: the main model's requests in full. */
let recorder: Server;
let recorderUrl: string;
let recorded: {
  messages: {role: string; content: unknown}[];
  tools?: {function: {name: string}}[];
}[] = [];

const unused = (): never => {
  throw new Error('Not called by the parity test.');
};

/**
 * The desktop app's edge, as `HostRuntime.bootLocal` (apps/desktop/src/main/host-runtime.ts) builds it from
 * `electronEnv` (apps/desktop/src/main/electron-env.ts). Electron's pieces can't load here, so they're stand-ins with
 * the same shape: every `DesktopShell` call the app offers, its built-in browser, and an image codec.
 */
function desktopShell(): DesktopShell {
  return {
    browser: {
      forThread: () => new Proxy({} as BrowserControl, {get: () => unused}),
    },
    openPath: unused,
    showItemInFolder: unused,
    openExternal: unused,
    trashItem: unused,
    pickFolders: unused,
    pickSaveFile: unused,
    pickOpenFile: unused,
    notify: () => {},
    inspectPage: unused,
    openInBrowser: unused,
  };
}

function desktopEdge(desktop = desktopShell()): HostEdge {
  return {
    storage: 'files',
    env: {
      dataDir,
      homeDir: home,
      app: {version: '0.0.0', electron: '0.0.0'},
      appSkillsDir: APP_SKILLS_DIR,
      cipher: plainCipher,
      images: sharpImages,
      sandboxes: localSandboxes('auto'),
      desktop,
    },
    startMcpAfterMs: 1_000,
    loadCatalog: false,
  };
}

async function seedFakeModel(client: HostClient): Promise<void> {
  let s = await client.invoke('addCredential', {
    name: 'Fake',
    providerId: 'custom',
    adapter: 'openai-compatible',
    baseURL: `${recorderUrl}/v1`,
    apiKey: 'fake',
  });

  const credentialId = s.credentials.find(c => c.name === 'Fake')!.id;
  s = await client.invoke(
    'addModels',
    ['fake-main', 'fake-small'].map(modelId => ({
      kind: 'custom' as const,
      name: modelId,
      modelId,
      credentialId,
      contextWindow: 200_000,
      reasoning: [],
    })),
  );

  const id = (modelId: string) => s.models.find(m => m.modelId === modelId)!.id;
  await client.invoke('selectModel', id('fake-main'));
  await client.invoke('updateSettings', {
    smallModelId: id('fake-small'),
    subagentModelId: id('fake-small'),
    observerModelId: id('fake-small'),
  });
}

/** What an agent gets from a host booted with `edge`. */
async function snapshot(edge: HostEdge, seed: boolean) {
  const host = await bootHost(edge);
  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  try {
    if (seed) await seedFakeModel(client);
    const settings = await client.invoke('getSettings');
    const project = await ensureWorkspace(client, work);
    const skills = await client.invoke('skills', {workspaceId: project.id});

    recorded = [];
    await fetch(`${fakeUrl}/__fake/script`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({script: {turns: [{say: 'Hi.'}]}}),
    });

    const threadId = randomUUID();
    const turn = followTurn(client, threadId, {answer: () => null});
    await client.invoke('startThread', {
      workspaceId: project.id,
      id: threadId,
      text: 'say hi',
      attachments: [],
    });

    const finished = await turn.done;
    assert.equal(finished.status, 'completed', finished.error);
    const request = recorded[0];
    assert.ok(request, 'the thread called the main model');
    const text = (role: string) =>
      request.messages
        .filter(m => m.role === role)
        .map(m =>
          JSON.stringify(m.content)
            .replaceAll(threadId, '<thread>')
            // Both boot within seconds, but may straddle midnight.
            .replace(/Today's date: [^\\]*/, "Today's date: <date>"),
        );

    return {
      featureFlags: settings.featureFlags,
      threadDefaults: {
        model: settings.defaultModelId,
        policy: settings.policy,
        network: settings.network,
        sandbox: settings.sandbox,
        maxSteps: settings.maxSteps,
        startThreadsIn: settings.startThreadsIn,
      },
      skills: skills.skills.map(s => s.name).toSorted(),
      tools: (request.tools ?? []).map(t => t.function.name).toSorted(),
      system: text('system'),
      user: text('user'),
    };
  } finally {
    client.close();
    await host.dispose(1_000);
  }
}

before(async () => {
  const {createFakeModel} = (await import(pathToFileURL(FAKE_SERVER).href)) as {
    createFakeModel: () => Server;
  };

  fake = createFakeModel();
  await new Promise<void>(resolve => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  assert.ok(address && typeof address !== 'string');
  fakeUrl = `http://127.0.0.1:${address.port}`;

  recorder = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const json = JSON.parse(body.toString() || '{}') as {model?: string};
    if (json.model === 'fake-main') recorded.push(json as never);
    const upstream = await fetch(fakeUrl + req.url, {
      method: req.method,
      headers: {'content-type': 'application/json'},
      ...(req.method === 'POST' && {body}),
    });

    res.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'text/plain',
    });

    res.end(Buffer.from(await upstream.arrayBuffer()));
  });

  await new Promise<void>(resolve => recorder.listen(0, '127.0.0.1', resolve));
  const recorderAddress = recorder.address();
  assert.ok(recorderAddress && typeof recorderAddress !== 'string');
  recorderUrl = `http://127.0.0.1:${recorderAddress.port}`;
});

after(async () => {
  await new Promise(resolve => recorder?.close(resolve));
  await new Promise(resolve => fake?.close(resolve));
});

test('desktop can continue a redacted export after the ephemeral host has closed', async () => {
  const file = join(home, 'ci.loopthread');
  const edge = desktopEdge({...desktopShell(), pickOpenFile: async () => file});
  const host = await bootHost({
    ...edge,
    env: {...edge.env, dataDir: join(home, 'import-data')},
  });

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  try {
    await seedFakeModel(client);
    const project = await ensureWorkspace(client, work);
    const key = 'sk-ant-api03-' + 'a'.repeat(90);
    await fetch(`${fakeUrl}/__fake/script`, {
      method: 'POST',
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({
        script: {
          turns: [
            {
              tools: [
                {
                  name: 'run_script',
                  args: {title: 'List files', code: 'return await fs.list();'},
                },
              ],
            },
            {say: 'First response.'},
            {say: 'Continued.'},
          ],
        },
      }),
    });

    const options = parseCliArgs(
      ['-p', 'check', '--ephemeral', '--export-session', file],
      env,
      work,
    );

    writeFileSync(join(work, 'AGENTS.md'), 'Keep the workspace instructions.');
    const task = await connectHost({...options, env, loadCatalog: false});
    let result;

    try {
      await seedFakeModel(task.client);
      result = await runPrint(
        task.client,
        options,
        `check ANTHROPIC_API_KEY=${key}`,
        {
          env,
          stdout: () => {},
          stderr: () => {},
        },
      );
    } finally {
      await task.close();
    }

    assert.equal(result.status, 'completed', result.error ?? '');
    const request = recorded.at(-1);
    assert.ok(request);
    assert.match(
      JSON.stringify(request.messages),
      /Keep the workspace instructions/,
    );

    assert.doesNotMatch(JSON.stringify(request.messages), /<memory>/);
    assert.ok(!request.tools?.some(t => t.function.name === 'memory'));
    const preview = await client.invoke('openThreadImport');
    assert.equal(preview?.turns, 1);
    assert.ok(preview?.runtime);
    await client.invoke('importThread', preview.token, project.id);
    const id = (await client.invoke('getAppState')).activeThreadId;
    assert.ok(id && id !== result.sessionId);
    const {events} = await client.invoke('threadEventsSince', id, -1);
    assert.equal(events.at(-1)?.type, 'turn.finished');
    assert.ok(events.some(e => e.type === 'tool.finished'));
    assert.ok(!JSON.stringify(events).includes(key));
    const turn = followTurn(client, id, {answer: () => null});
    await client.invoke('messageThread', id, {
      text: 'continue',
      attachments: [],
    });

    assert.equal((await turn.done).status, 'completed');
    const history = JSON.stringify(recorded.at(-1)?.messages);
    assert.match(history, /First response/);
    assert.match(history, /<memory>/);
    assert.ok(!history.includes(key));
  } finally {
    client.close();
    await host.dispose(1000);
  }
});

test('loop’s shell offers what the app’s does, but for the allowed gaps', async () => {
  const shell = nodeShell({dataDir, env});
  const app = Object.keys(desktopShell());
  const cli = Object.keys(shell);

  assert.deepEqual(
    app.filter(k => !cli.includes(k)).toSorted(),
    Object.keys(ALLOWED_SHELL_GAPS).toSorted(),
  );

  assert.deepEqual(
    cli.filter(k => !app.includes(k)),
    CLI_ONLY_SHELL,
  );

  await shell.dispose();
});

test('the host loop boots is the desktop app’s host', async () => {
  const app = await snapshot(desktopEdge(), true);
  const shell = nodeShell({dataDir, env});

  try {
    const cli = await snapshot(
      cliEdge(dataDir, shell, {local: true, env, loadCatalog: false}),
      false,
    );

    assert.deepEqual(cli, app);
    assert.ok(
      app.user.some(u => u.includes('- browser (')),
      'the tool catalog was compared, with the browser tools',
    );
  } finally {
    await shell.dispose();
  }
});
