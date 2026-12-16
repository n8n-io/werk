import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import type {Server} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough, Writable} from 'node:stream';
import {after, before, test} from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

import type {HostClient} from '@n8n-loop/host';

import {parseCliArgs} from '../src/args.ts';
import {chat} from '../src/commands/chat.ts';
import {unattendedAnswer} from '../src/host/cards.ts';
import {connectHost, type HostConnection} from '../src/host/connect.ts';
import {main} from '../src/main.ts';

// Hosts booted here must not read the user's home: MCP servers, themes, the Personal folder.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'loop-cli-home-')));
process.env.HOME = home;
process.env.N8N_LOOP_HOME = join(home, '.n8n-loop');

/** The scripted OpenAI-compatible model the app's verify-loop skill uses. */
const FAKE_SERVER = fileURLToPath(
  new URL(
    '../../../.agents/skills/verify-loop/fake-model/server.mjs',
    import.meta.url,
  ),
);

const dataDir = realpathSync(mkdtempSync(join(tmpdir(), 'loop-cli-data-')));
const work = join(dataDir, 'work');
mkdirSync(work);
// The browser tools' Chromium runs without a window here.
const env = {LOOP_BROWSER_HEADLESS: '1'} as NodeJS.ProcessEnv;
let fake: Server;
let fakeUrl: string;
let booted: HostConnection;

/** Plays `turns` on the fake model from its next request. */
async function script(turns: unknown[]): Promise<void> {
  const res = await fetch(`${fakeUrl}/__fake/script`, {
    method: 'POST',
    headers: {'content-type': 'application/json'},
    body: JSON.stringify({script: {turns}}),
  });

  assert.equal(res.status, 200, await res.text());
}

async function fakeRequests(): Promise<
  {model: string; tools: string[]; last: {text: string}}[]
> {
  const res = await fetch(`${fakeUrl}/__fake/requests`);

  return ((await res.json()) as {requests: never[]}).requests;
}

/** Points the host at the fake model, through the calls the app's Settings page makes. */
async function seedFakeModel(client: HostClient): Promise<void> {
  let s = await client.invoke('addCredential', {
    name: 'Fake',
    providerId: 'custom',
    adapter: 'openai-compatible',
    baseURL: `${fakeUrl}/v1`,
    apiKey: 'fake',
  });

  const credentialId = s.credentials.find(c => c.name === 'Fake')!.id;
  s = await client.invoke(
    'addModels',
    ['fake-main', 'fake-small'].map(modelId => ({
      kind: 'custom' as const,
      name: modelId === 'fake-main' ? 'Fake main' : 'Fake small',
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
    policy: 'auto',
  });
}

function capture() {
  let text = '';

  return {
    stream: new Writable({
      write(chunk, _enc, done) {
        text += String(chunk);
        done();
      },
    }),
    get text() {
      return text;
    },
  };
}

/** Runs `loop` on the host booted here (closing it is the test's job). */
async function loop(
  argv: string[],
  connection: HostConnection = booted,
): Promise<{code: number; stdout: string; stderr: string}> {
  const stdout = capture();
  const stderr = capture();
  const stdin = new PassThrough() as PassThrough & {isTTY?: boolean};
  stdin.isTTY = true;

  const code = await main(argv, {
    stdin,
    stdout: stdout.stream,
    stderr: stderr.stream,
    env,
    cwd: work,
    connect: async () => ({...connection, close: async () => {}}),
  });

  return {code, stdout: stdout.text, stderr: stderr.text};
}

before(async () => {
  const {createFakeModel} = (await import(FAKE_SERVER)) as {
    createFakeModel: () => Server;
  };

  fake = createFakeModel();
  await new Promise<void>(resolve => fake.listen(0, '127.0.0.1', resolve));
  const address = fake.address();
  assert.ok(address && typeof address !== 'string');
  fakeUrl = `http://127.0.0.1:${address.port}`;
  booted = await connectHost({dataDir, env, loadCatalog: false});
  await seedFakeModel(booted.client);
});

after(async () => {
  await booted?.close();
  await new Promise(resolve => fake?.close(resolve));
});

test('loop -p runs one unattended turn in the folder’s project and prints the answer', async () => {
  await script([{expect: 'say hi', say: 'Hello from the fake model.'}]);

  const {code, stdout} = await loop(['-p', 'say hi']);
  assert.equal(code, 0);
  assert.equal(stdout, 'Hello from the fake model.\n');

  const workspace = await booted.client.invoke('getWorkspace');
  const project = workspace.projects.find(p =>
    p.sources.some(s => s.kind === 'folder' && s.path === work),
  );

  assert.ok(project, 'the folder became a project');
  assert.ok(workspace.threads.some(t => t.projectId === project.id));

  // Nobody is there to ask.
  const turn = (await fakeRequests()).find(r => r.model === 'fake-main');
  assert.ok(turn);
  assert.ok(!turn.tools.includes('ask_user'));
});

test('unattended yolo cannot confirm a memory', () => {
  const action = {kind: 'app', proposal: {domain: 'memory'}} as const;
  assert.equal(unattendedAnswer('yolo', action as never).decision, 'reject');
});

test('loop -p answers cards by --policy: refused unless yolo', async () => {
  const writeTurns = (file: string) => [
    {
      expect: `write ${file}`,
      tools: [{name: 'write_file', args: {path: file, content: 'hi\n'}}],
    },
    {say: 'Done.'},
  ];

  await script(writeTurns('asked.txt'));
  const asked = await loop([
    '-p',
    'write asked.txt',
    '--policy',
    'ask',
    '--output',
    'stream-json',
  ]);

  assert.equal(asked.code, 0);
  const events = asked.stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as {type: string; approved?: boolean});

  assert.ok(events.some(e => e.type === 'approval.request'));
  assert.ok(
    events.some(e => e.type === 'approval.resolved' && e.approved === false),
  );

  assert.equal(events.at(-1)?.type, 'cli.result');
  assert.equal(existsSync(join(work, 'asked.txt')), false);

  await script(writeTurns('yolo.txt'));
  const yolo = await loop(['-p', 'write yolo.txt', '--policy', 'yolo']);
  assert.equal(yolo.code, 0);
  assert.equal(readFileSync(join(work, 'yolo.txt'), 'utf8'), 'hi\n');
});

test('loop -p attached to another process’s host still streams its own thread', async () => {
  const attached = await connectHost({dataDir, env});
  assert.equal(attached.mode, 'attached');

  try {
    await script([
      {expect: 'over the socket', say: 'Streamed over host.sock.'},
    ]);

    const {code, stdout} = await loop(['-p', 'over the socket'], attached);
    assert.equal(code, 0);
    assert.equal(stdout, 'Streamed over host.sock.\n');
  } finally {
    await attached.close();
  }
});

test('a host loop boots offers the browser tools, and browser_run drives a page in its Chromium', async t => {
  const page = join(work, 'page.html');
  writeFileSync(page, '<!doctype html><title>Local page</title><h1>Hi</h1>');

  await script([
    {
      expect: 'read the page title',
      tools: [
        {name: 'find_tools', args: {namespace: 'browser'}},
        {
          name: 'call_tool',
          args: {
            namespace: 'browser',
            tool: 'browser_run',
            arguments: {
              title: 'Read the title',
              script: `await page.open(${JSON.stringify(pathToFileURL(page).href)}); return await page.eval(() => document.title);`,
            },
          },
        },
      ],
    },
    {expect: 'Local page', say: 'It says Local page.'},
  ]);

  const {code, stdout} = await loop([
    '-p',
    'read the page title',
    '--policy',
    'yolo',
    '--output',
    'stream-json',
  ]);

  const events = stdout
    .trim()
    .split('\n')
    .map(
      line =>
        JSON.parse(line) as {
          type: string;
          tool?: string;
          ok?: boolean;
          output?: string;
        },
    );

  const [found, run] = events.filter(e => e.type === 'tool.finished');
  if (run?.output?.includes('playwright-core install chromium'))
    return t.skip(run.output);

  assert.equal(code, 0);
  // The browser namespace is in the tool catalog with the app's four tools.
  for (const tool of [
    'browser_open',
    'browser_read',
    'browser_run',
    'browser_screenshot',
  ])
    assert.ok(found?.output?.includes(tool), found?.output);
  assert.ok(
    events.some(e => e.type === 'tool.started' && e.tool === 'browser_run'),
    'shown as the browser tool it called',
  );

  assert.equal(run?.ok, true, run?.output);

  const turn = (await fakeRequests())
    .filter(r => r.model === 'fake-main')
    .at(-1);

  assert.match(turn?.last.text ?? '', /Local page/);
});

test('loop threads lists the folder’s project’s threads, newest first', async () => {
  const {code, stdout} = await loop(['threads', '--output', 'json']);
  assert.equal(code, 0);
  const listed = JSON.parse(stdout) as {id: string; updatedAt: number}[];
  assert.ok(listed.length >= 4);
  assert.deepEqual(
    listed.map(t => t.updatedAt),
    listed.map(t => t.updatedAt).toSorted((a, b) => b - a),
  );

  const text = await loop(['threads']);
  assert.ok(text.stdout.includes(listed[0]!.id));
});

test('loop settings shows and sets settings through the host', async () => {
  const set = await loop(['settings', 'set', 'policy', 'read-only']);
  assert.equal(set.code, 0);
  assert.match(set.stdout, /policy {10}read-only/);
  assert.match(set.stdout, /model {11}Fake main/);
  await loop(['settings', 'set', 'policy', 'auto']);
});

test('loop answers ask_user questions at its prompt', async () => {
  await script([
    {
      expect: 'pick a database',
      tools: [
        {
          name: 'ask_user',
          args: {
            questions: [
              {
                type: 'choice',
                prompt: 'Which database?',
                options: [{label: 'Postgres'}, {label: 'SQLite'}],
              },
            ],
          },
        },
      ],
    },
    {expect: 'SQLite', say: 'Going with SQLite.'},
  ]);

  const lines = ['pick a database', '2', '/exit'];
  const input = new PassThrough();
  let shown = '';
  // A line goes in each time a prompt waits for one, as someone typing would.
  const output = new Writable({
    write(chunk, _enc, done) {
      shown += String(chunk);
      if (/(› |\) )$/.test(String(chunk)) && lines.length)
        setImmediate(() => input.write(`${lines.shift()}\n`));
      done();
    },
  });

  const code = await chat(booted.client, parseCliArgs([], env, work), {
    input,
    output,
  });

  assert.equal(code, 0);
  assert.match(shown, /\? Which database\?/);
  assert.match(shown, /Going with SQLite\./);
});

test('loop -p on a fresh --data-dir runs --model <provider>/<model> at --base-url, as Terminal-Bench calls it', async () => {
  const fresh = realpathSync(mkdtempSync(join(tmpdir(), 'loop-cli-tb-')));
  // Sessions the old harness left: pointed to once.
  mkdirSync(join(home, '.n8n-loop', 'cli', 'sessions'), {recursive: true});
  // With no small model, background jobs (the title) ask the run's model too, in any order.
  const solved = () =>
    script(Array.from({length: 4}, () => ({say: 'Solved.'})));

  await solved();

  const run = async () => {
    const stdout = capture();
    const stderr = capture();
    const stdin = new PassThrough() as PassThrough & {isTTY?: boolean};
    stdin.isTTY = true;

    const code = await main(
      [
        '-p',
        'solve the task',
        '--model',
        'custom/fake-main',
        '--policy',
        'yolo',
        '--output',
        'stream-json',
        '--data-dir',
        fresh,
        '--base-url',
        `${fakeUrl}/v1`,
      ],
      {
        stdin,
        stdout: stdout.stream,
        stderr: stderr.stream,
        env,
        cwd: work,
        connect: options => connectHost({...options, loadCatalog: false}),
      },
    );

    return {code, stdout: stdout.text, stderr: stderr.text};
  };

  const first = await run();
  assert.equal(first.code, 0, first.stderr);
  const events = first.stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line) as {type: string; text?: string});

  // The shape the adapter keeps: CoreEvents, then the result.
  assert.ok(events.some(e => e.type === 'assistant.delta'));
  assert.deepEqual(
    {...events.at(-1), sessionId: '', usage: {}, durationMs: 0},
    {
      type: 'cli.result',
      sessionId: '',
      status: 'completed',
      text: 'Solved.',
      usage: {},
      durationMs: 0,
    },
  );

  assert.match(first.stderr, /cli\/sessions; they weren't imported/);

  // The connection and model are kept, not added again, and the notice isn't repeated.
  await solved();
  const second = await run();
  assert.equal(second.code, 0, second.stderr);
  assert.doesNotMatch(second.stderr, /weren't imported/);

  const again = await connectHost({dataDir: fresh, env, loadCatalog: false});

  try {
    const settings = await again.client.invoke('getSettings');
    assert.equal(settings.credentials.length, 1);
    assert.deepEqual(
      settings.models.map(m => m.modelId),
      ['fake-main'],
    );
  } finally {
    await again.close();
  }
});
