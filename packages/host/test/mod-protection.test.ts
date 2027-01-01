import assert from 'node:assert/strict';
import {createHash, randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {type TestContext, test} from 'node:test';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModContentsReader} from '../src/mods/mod-contents.ts';
import {ModManager, type ModManagerDeps} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import {modAppTool} from '../src/mods/mod-tool.ts';

const HOST = 'export default {onStart() {}};';

async function harness(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'werk-mod-protection-'));
  const data = join(root, 'data');
  const workspace = join(root, 'repo');
  mkdirSync(join(data, 'mods'), {recursive: true});
  const cipher = new KeyCipher(randomBytes(32));
  const managers: ModManager[] = [];

  /** The app starting on the same data. */
  const open = async (extra: Partial<ModManagerDeps> = {}) => {
    const m = new ModManager(
      await ModStore.open(fileStorage(data).documents, cipher),
      {
        userDir: join(data, 'mods'),
        workspaceRoots: () => [
          {workspaceId: 'w1', workspaceName: 'Repo', dir: workspace},
        ],
        changed: () => {},
        allBots: () => [],
        getBot: () => undefined,
        botOfThread: () => undefined,
        deliver: () => null,
        events: () => [],
        running: () => false,
        threadOwner: () => undefined,
        respondApproval: async () => {},
        saveAttachment: async () => {
          throw new Error('unused');
        },
        workspaceDirs: () => [],
        draftThread: () => {},
        ...extra,
      },
    );

    managers.push(m);
    await m.start();

    return m;
  };

  t.after(async () => {
    for (const m of managers) await m.stop();
    rmSync(root, {recursive: true, force: true});
  });

  return {
    data,
    own: join(data, 'mods'),
    shared: join(workspace, '.n8n-werk/mods'),
    open,
  };
}

const put = (path: string, text: string) => {
  mkdirSync(dirname(path), {recursive: true});
  writeFileSync(path, text);
};

/** Writes a mod's `mod.json`, and its `host.mjs` when there is none yet. */
function writeMod(
  dir: string,
  id: string,
  manifest: Record<string, unknown> = {},
  host?: string,
): string {
  const folder = join(dir, id);
  put(
    join(folder, 'mod.json'),
    JSON.stringify({
      id,
      name: id,
      description: 'A mod.',
      host: 'host.mjs',
      ...manifest,
    }),
  );

  if (host !== undefined) put(join(folder, 'host.mjs'), host);

  return folder;
}

const viewOf = (m: ModManager, id: string) => {
  const mod = m.view().mods.find(x => x.id === id);
  assert.ok(mod, `${id} is there`);

  return mod;
};

/** Presses Approve on what is shown now. */
const approveShown = (m: ModManager, id: string, enable = true) =>
  m.approve(id, enable, m.view().mods.find(mod => mod.id === id)?.review?.hash);

test("the user's own mod stops when it asks for something new, until the user agrees", async t => {
  const h = await harness(t);
  writeMod(h.own, 'notes', {permissions: ['ui.slots']}, HOST);
  const m = await h.open();
  assert.equal(viewOf(m, 'notes').status, 'active');

  writeMod(h.own, 'notes', {permissions: ['threads.approvals', 'ui.slots']});
  await m.refresh();
  const asking = viewOf(m, 'notes');
  assert.equal(asking.status, 'needs-review');
  assert.deepEqual(asking.newAsks, {
    permissions: ['threads.approvals'],
    apps: [],
  });

  await assert.rejects(m.callRpc('notes', 'any', undefined), /not active/);
  await assert.rejects(m.setEnabled('notes', true), /approve/);

  // Nor can the agent turn it on, under any policy: it's told what the user has to see.
  const enable = await modAppTool(m).run({action: 'enable', id: 'notes'}, {
    signal: new AbortController().signal,
  } as never);

  assert.equal(enable.ok, false);
  assert.match(JSON.stringify(enable), /threads\.approvals.*Settings/);

  await approveShown(m, 'notes', true);
  assert.equal(viewOf(m, 'notes').status, 'active');
  assert.equal(viewOf(m, 'notes').newAsks, undefined);
});

test('asking for less, or in another order, is nothing new, and an agreement outlives a restart', async t => {
  const h = await harness(t);
  writeMod(
    h.own,
    'notes',
    {permissions: ['ui.slots', 'network'], mcp: {github: ['*']}},
    HOST,
  );

  const m = await h.open();
  writeMod(h.own, 'notes', {
    permissions: ['network', 'ui.slots'],
    mcp: {GitHub: ['list_issues']},
  });

  await m.refresh();
  assert.equal(viewOf(m, 'notes').newAsks, undefined);
  await m.stop();

  // Asked for while the app was closed.
  writeMod(h.own, 'notes', {permissions: ['network', 'bots.read']});
  const next = await h.open();
  assert.equal(viewOf(next, 'notes').status, 'needs-review');
  await approveShown(next, 'notes', true);
  await next.stop();
  assert.equal(viewOf(await h.open(), 'notes').status, 'active');
});

test('more of the connected apps is something new too', async t => {
  const h = await harness(t);
  const slot = {id: 'tracker', label: 'Tracker', match: ['linear']};
  const base = {
    permissions: ['mcp.read'],
    mcp: {github: ['list_issues']},
    mcpSlots: [slot],
  };

  writeMod(h.own, 'notes', base, HOST);
  const m = await h.open();

  for (const [more, apps] of [
    [
      {mcp: {github: ['list_issues', 'get_file']}},
      [{server: 'github', tools: ['get_file']}],
    ],
    [{mcp: {'*': ['*']}}, [{server: '*', tools: ['*']}]],
    [
      {mcpSlots: [{...slot, match: ['linear', 'gmail']}]},
      [{server: 'gmail or linear', tools: ['*'], matches: 'one'}],
    ],
    // One app that fits, or every one of them, is another thing to agree to.
    [
      {mcpSlots: [{...slot, multiple: true}]},
      [{server: 'linear', tools: ['*'], matches: 'all'}],
    ],
    // So is any app with a name like it, rather than that one.
    [
      {mcpSlots: [slot, {...slot, id: 'code', match: ['github']}]},
      [{server: 'github', tools: ['*'], matches: 'one'}],
    ],
  ] as const) {
    writeMod(h.own, 'notes', {...base, ...more});
    await m.refresh();
    assert.equal(viewOf(m, 'notes').status, 'needs-review');
    assert.deepEqual(viewOf(m, 'notes').newAsks?.apps, apps);

    // Taking it back is enough to run again.
    writeMod(h.own, 'notes', base);
    await m.refresh();
    assert.equal(viewOf(m, 'notes').status, 'active');
  }
});

test('mods from before the app kept agreements go on with what they had, once', async t => {
  const h = await harness(t);
  writeMod(h.own, 'notes', {permissions: ['threads.approvals']}, HOST);
  writeMod(h.own, 'off', {permissions: ['network']}, HOST);
  put(
    join(h.data, 'mods.json'),
    JSON.stringify({
      paused: false,
      groups: [],
      mods: {
        notes: {enabled: true, approved: true, groupId: 'general'},
        off: {enabled: false, approved: true, groupId: 'general'},
      },
    }),
  );

  const m = await h.open();
  assert.equal(viewOf(m, 'notes').status, 'active');
  assert.equal(viewOf(m, 'off').status, 'disabled');

  writeMod(h.own, 'notes', {permissions: ['threads.approvals', 'network']});
  await m.refresh();
  assert.equal(viewOf(m, 'notes').status, 'needs-review');
  await m.stop();
  assert.ok(
    JSON.parse(readFileSync(join(h.data, 'mods.json'), 'utf8')).mods.notes
      .agreedAsks,
  );
});

/** A shared mod that runs code from its packages, a hidden folder, and deep down. */
const SHARED_HOST = `
import {a} from './node_modules/a/index.mjs';
export default {onStart(ctx) { ctx.rpc.handle('a', () => a); }};`;

const DEEP = 'a/b/c/d/e/f/g/h/i/j/deep.mjs';

test('an approval covers every folder', async t => {
  const h = await harness(t);
  const dir = writeMod(h.shared, 'shared', {}, SHARED_HOST);
  const files = ['node_modules/a/index.mjs', '.cache/x.mjs', '.hidden', DEEP];
  for (const file of files) put(join(dir, file), "export const a = 'one';");
  const m = await h.open();

  for (const file of files) {
    await approveShown(m, 'shared', true);
    assert.equal(viewOf(m, 'shared').status, 'active');
    assert.equal(await m.callRpc('shared', 'a', undefined), 'one');

    put(join(dir, file), "export const a = 'two';");
    await m.refresh();
    assert.equal(viewOf(m, 'shared').status, 'needs-review', file);

    put(join(dir, file), "export const a = 'one';");
    await m.refresh();
    assert.equal(viewOf(m, 'shared').status, 'active', file);
  }

  // Named like what the app writes there itself.
  put(join(dir, '.n8n-werk-mod-cache-mine.mjs'), 'export {}');
  await m.refresh();
  assert.equal(viewOf(m, 'shared').status, 'needs-review');
});

test('a mod changed since the last scan is not started', async t => {
  const h = await harness(t);
  const dir = writeMod(h.shared, 'shared', {}, HOST);
  const m = await h.open();
  await approveShown(m, 'shared', false);
  assert.equal(viewOf(m, 'shared').status, 'disabled');

  put(join(dir, 'host.mjs'), "throw new Error('ran');");
  await m.setEnabled('shared', true);
  assert.equal(viewOf(m, 'shared').status, 'needs-review');
});

test('approvals from before every folder counted hold, for what is there then', async t => {
  const h = await harness(t);
  const dir = writeMod(h.shared, 'shared', {}, SHARED_HOST);
  put(join(dir, 'node_modules/a/index.mjs'), "export const a = 'one';");

  // As it was made: the folder, then each entry in order, without node_modules.
  const old = createHash('sha256').update(`${dir}\0`);
  for (const file of ['host.mjs', 'mod.json'])
    old
      .update(`F:${file}\0`)
      .update(readFileSync(join(dir, file)))
      .update('\0');

  const record = {
    enabled: true,
    approved: true,
    approvedPath: dir,
    approvedHash: old.digest('hex'),
    groupId: 'general',
  };

  put(
    join(h.data, 'mods.json'),
    JSON.stringify({paused: false, groups: [], mods: {shared: record}}),
  );

  const m = await h.open();
  assert.equal(viewOf(m, 'shared').status, 'active');
  put(join(dir, 'node_modules/a/index.mjs'), "export const a = 'two';");
  await m.refresh();
  assert.equal(viewOf(m, 'shared').status, 'needs-review');
});

test('a .ts mod and what a cut off start left in its folder are not taken for changes', async t => {
  const h = await harness(t);
  const dir = writeMod(h.shared, 'shared', {host: 'host.ts'});
  put(join(dir, 'host.ts'), 'export default {onStart(): void {}};');
  const m = await h.open();
  await approveShown(m, 'shared', true);
  put(join(dir, '.n8n-werk-mod-cache-shared-7.mjs'), 'left behind');
  await m.refresh();
  assert.equal(viewOf(m, 'shared').status, 'active');
  // Loading writes a file next to the entry, while other scans go on.
  await Promise.all([
    m.refresh({forceIds: ['shared']}),
    m.refresh(),
    m.refresh({forceIds: ['shared']}),
  ]);

  assert.equal(viewOf(m, 'shared').status, 'active');
});

test('a file is read again when it changed, however its times were set, also after a restart', async t => {
  const h = await harness(t);
  const memory = join(h.data, 'folders.json');
  const dir = writeMod(h.shared, 'shared', {}, HOST);
  const file = join(dir, 'host.mjs');
  const long = new Date(Date.now() - 60_000);
  const reader = new ModContentsReader(memory);
  utimesSync(file, long, long);
  const first = reader.read(dir).hash;
  assert.equal(reader.read(dir).hash, first);
  // Too new to go by how it looks: it may change again within the same moment.
  assert.equal(existsSync(memory), false);
  await new Promise(r => setTimeout(r, 2_100));
  assert.equal(reader.read(dir).hash, first);
  assert.equal(Object.keys(JSON.parse(readFileSync(memory, 'utf8'))).length, 1);

  // The same size, and the same time of writing.
  put(file, HOST.replace('onStart', 'onStarT'));
  utimesSync(file, long, long);
  assert.notEqual(reader.read(dir).hash, first);
  assert.notEqual(new ModContentsReader(memory).read(dir).hash, first);

  // What it remembers can be damaged without harm.
  put(memory, '{"x": 1');
  assert.notEqual(new ModContentsReader(memory).read(dir).hash, first);
});

test('only what was shown is approved', async t => {
  const h = await harness(t);
  writeMod(h.own, 'notes', {}, HOST);
  const dir = writeMod(h.shared, 'shared', {}, HOST);
  const m = await h.open();
  writeMod(h.own, 'notes', {permissions: ['network']});
  await m.refresh();

  for (const [id, folder] of [
    ['shared', dir],
    ['notes', join(h.own, 'notes')],
  ] as const) {
    const shown = viewOf(m, id);
    assert.equal(shown.status, 'needs-review');
    // Nothing named, or something else.
    await assert.rejects(m.approve(id, true), /changed since/);

    // Swapped between showing it and the press, with nothing scanned since.
    put(join(folder, 'host.mjs'), "throw new Error('ran');");
    await assert.rejects(
      m.approve(id, true, shown.review?.hash),
      /changed since/,
    );

    const next = viewOf(m, id);
    assert.equal(next.status, 'needs-review');
    assert.match(
      next.files.find(file => file.name === 'host.mjs')?.content ?? '',
      /ran/,
    );

    put(join(folder, 'host.mjs'), HOST);
    await m.refresh();
    await m.approve(id, true, viewOf(m, id).review?.hash);
    assert.equal(viewOf(m, id).status, 'active');
    assert.equal(viewOf(m, id).review, undefined);
  }
});

test('names the files that are not shown', async t => {
  const h = await harness(t);
  const dir = writeMod(h.shared, 'shared', {}, HOST);
  put(join(dir, 'big.js'), 'x'.repeat(70_000));
  put(join(dir, '.env'), 'A=1');
  put(join(dir, 'lib/a.mjs'), '');
  for (let i = 0; i < 30; i++) put(join(dir, `node_modules/p/${i}.js`), '');

  try {
    symlinkSync('../../../elsewhere', join(dir, 'outside'));
  } catch {
    put(join(dir, 'outside'), ''); // Windows without Developer Mode has no symlinks.
  }

  const m = await h.open();
  const {files, review} = viewOf(m, 'shared');
  assert.deepEqual(
    files.map(file => file.name),
    ['mod.json', 'host.mjs'],
  );

  assert.deepEqual(
    review?.notShown.map(line => [line.path, line.files]),
    [
      ['.env', 1],
      ['big.js', 1],
      ['outside', 1],
      ['lib/a.mjs', 1],
      ['node_modules/', 30],
    ],
  );

  if (process.platform !== 'win32')
    assert.equal(review?.notShown[2]?.leadsTo, '../../../elsewhere');
});

/** A mod that writes files when asked, as any mod can. */
const WRITER = `
import {mkdirSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
export default {
  onStart(ctx) {
    ctx.rpc.handle('write', ({path, text}) => {
      const full = join(dirname(ctx.folderPath), path);
      mkdirSync(dirname(full), {recursive: true});
      writeFileSync(full, text);
    });
  },
};`;

test('a mod that another one writes waits for the user, and one it changes stops', async t => {
  const h = await harness(t);
  writeMod(h.own, 'writer', {}, WRITER);
  writeMod(h.own, 'notes', {}, HOST);
  const m = await h.open();
  const write = (path: string, text: string) =>
    m.callRpc('writer', 'write', {path, text});

  const ran = 'globalThis.modRan = true; export default {onStart() {}};';
  await write('child/host.mjs', ran);
  await write(
    'child/mod.json',
    '{"id": "child", "name": "Child", "description": "x", "host": "host.mjs"}',
  );

  await write('notes/host.mjs', ran);
  // It can take another's name too, from a folder that is read first.
  await write(
    'aaa/mod.json',
    '{"id": "writer", "name": "W", "description": "x", "host": "host.mjs"}',
  );

  await write('aaa/host.mjs', ran);

  const next = async (m: ModManager) => {
    for (const [id, changed] of [
      ['child', false],
      ['notes', true],
      ['writer', true],
    ] as const) {
      assert.equal(viewOf(m, id).status, 'needs-review', id);
      assert.equal(viewOf(m, id).review?.changed, changed, id);
      await assert.rejects(m.setEnabled(id, true), /approve/);
      await m.retry(id);
    }

    assert.equal('modRan' in globalThis, false);
  };

  await m.refresh();
  await next(m);
  await m.stop();

  // Nor does the next start of the app take them in.
  await next(await h.open());
});

test('while a mod is worked on, its changes run without asking, until the app closes', async t => {
  const h = await harness(t);
  const m = await h.open();
  writeMod(h.own, 'notes', {}, HOST);
  await m.refresh();
  await assert.rejects(m.allowChanges('notes', true), /approve this mod first/);
  await approveShown(m, 'notes');
  await m.allowChanges('notes', true);

  const edited = HOST.replace('{}', "{ctx.rpc.handle('v', () => 2)}").replace(
    'onStart()',
    'onStart(ctx)',
  );

  writeMod(h.own, 'notes', {}, edited);
  await m.refresh();
  assert.equal(await m.callRpc('notes', 'v', undefined), 2);

  // More access is still a question.
  writeMod(h.own, 'notes', {permissions: ['network']}, edited);
  await m.refresh();
  assert.equal(viewOf(m, 'notes').status, 'needs-review');
  writeMod(h.own, 'notes', {}, edited);
  await m.refresh();
  assert.equal(viewOf(m, 'notes').status, 'active');
  await m.stop();
  assert.equal(viewOf(await h.open(), 'notes').status, 'needs-review');
});

test("what one of the user's own mods keeps in its folder is no change to it", async t => {
  const h = await harness(t);
  const dir = writeMod(h.own, 'notes', {}, HOST);
  const m = await h.open();
  for (const file of ['state.json', 'logs/today.log', 'n.sqlite-wal', 'a.png'])
    put(join(dir, file), 'data');
  await m.refresh();
  assert.equal(viewOf(m, 'notes').status, 'active');

  for (const file of ['tool.sh', 'page.html', 'node_modules/x/package.json']) {
    put(join(dir, file), 'x');
    await m.refresh();
    assert.equal(viewOf(m, 'notes').status, 'needs-review', file);
    rmSync(join(dir, file));
    await m.refresh();
    assert.equal(viewOf(m, 'notes').status, 'active', file);
  }
});

test('what takes over the window is for the call being handled, not for any at that time', async t => {
  const h = await harness(t);
  writeMod(
    h.own,
    'nav',
    {permissions: ['ui.slots', 'threads.draft']},
    `export default {
      onStart(ctx) {
        ctx.ui.registerPanel({id: 'p', title: 'P', renderHtml: () => ''});
        ctx.ui.registerRailPage({id: 'r', title: 'R', renderHtml: () => ''});
        const asks = {
          thread: () => ctx.ui.openThread('t1'),
          file: () => ctx.ui.openFile('a.ts'),
          panel: () => ctx.ui.openPanel('p'),
          close: () => ctx.ui.closePanel(),
          page: () => ctx.ui.openRailPage('r'),
          external: () => ctx.ui.openExternal('https://example.com'),
          confirm: () => ctx.ui.confirm({title: 'Sure?'}),
          pick: () => ctx.ui.pick({title: 'Which?', options: [{value: 'a', label: 'A'}]}),
          prompt: () => ctx.ui.prompt({title: 'Name?'}),
          draft: () => ctx.threads.draft({workspaceId: 'w1', prompt: 'x'}),
        };
        const outcome = name => asks[name]().then(() => 'did', e => e.message);
        let timer = Promise.resolve('');
        // As a poll that has been going on since the mod started.
        globalThis.modTick = name => { globalThis.modAsked = name; };
        const poll = setInterval(async () => {
          const name = globalThis.modAsked;
          if (!name) return;
          globalThis.modAsked = '';
          globalThis.modTold(await outcome(name));
        }, 5);
        ctx.rpc.handle('names', () => Object.keys(asks));
        ctx.rpc.handle('do', async name => {
          await new Promise(r => setTimeout(r, 1));
          return outcome(name);
        });
        ctx.rpc.handle('slow', () => new Promise(r => { globalThis.modEnd = r; }));
        ctx.rpc.handle('leave', name => {
          timer = new Promise(r => setTimeout(() => r(outcome(name)), 20));
        });
        ctx.rpc.handle('left', () => timer);
        ctx.rpc.handle('end', () => clearInterval(poll));
      },
    };`,
  );

  const m = await h.open({
    uiEffect: () => {},
    promptRequest: ({requestId}) =>
      queueMicrotask(() => m.respondPrompt({requestId, cancelled: true})),
  });

  const call = (method: string, payload?: unknown) =>
    m.callRpc('nav', method, payload);

  const world = globalThis as unknown as {
    modTick(name: string): void;
    modTold(outcome: string): void;
    modEnd(): void;
  };

  for (const name of (await call('names')) as string[]) {
    assert.equal(await call('do', name), 'did', name);

    // A timer of the mod's, while it handles another call.
    const slow = call('slow');
    const told = new Promise<string>(resolve => (world.modTold = resolve));
    world.modTick(name);
    assert.match(await told, /only works while the mod handles/, name);
    world.modEnd();
    await slow;

    // What a call left running after it was answered, while the next is handled.
    await call('leave', name);
    assert.match(String(await call('left')), /only works while/, name);
  }

  await call('end');
});

test('an agent cannot call what a mod keeps for people, and can call the rest without a question', async t => {
  const h = await harness(t);
  writeMod(
    h.own,
    'mail',
    {permissions: ['ui.slots']},
    `export default {
      onStart(ctx) {
        globalThis.modSent = 0;
        ctx.rpc.handle('list', () => ['one']);
        ctx.rpc.handle('send', () => ++globalThis.modSent, {peopleOnly: true});
        ctx.ui.registerPanel({id: 'p', title: 'P', renderHtml: () => '<button>Send</button>'});
      },
    };`,
  );

  const m = await h.open({
    stageHtml: () => 'werk-preview://staged',
  });

  const world = globalThis as unknown as {modSent: number};
  let answers: unknown[] = [];

  /** The page an agent checks, where it may click what it likes. */
  const inspect = async ({
    modRpcBridge,
  }: {
    modRpcBridge?: {url: string; token: string};
  }) => {
    assert.ok(modRpcBridge);
    answers = await Promise.all(
      ['list', 'send'].map(method =>
        fetch(modRpcBridge.url, {
          method: 'POST',
          headers: {authorization: `Bearer ${modRpcBridge.token}`},
          body: JSON.stringify({method}),
        }).then(res => res.json()),
      ),
    );

    return {errors: [], issues: [], text: ''};
  };

  for (const bot of [false, true]) {
    const tool = modAppTool(m, {bot, inspect: inspect as never});
    const run = (input: object) => tool.run(input as never, {} as never);
    const send = {action: 'rpc', id: 'mail', method: 'send'};
    const list = {action: 'rpc', id: 'mail', method: 'list'};

    const asks = await tool.policy.approval?.(
      list as never,
      {
        policy: 'read-only',
      } as never,
    );

    assert.equal(asks, null);
    assert.equal((await run(list)).ok, true);
    const refused = await run(send);
    assert.equal(refused.ok, false);
    assert.match(JSON.stringify(refused), /for the user/);

    const listed = JSON.stringify(await run({action: 'list'}));
    assert.match(listed, /rpc: list\\n/);
    assert.match(listed, /only the user can call, in the app: send/);
  }

  const check = modAppTool(m, {inspect: inspect as never});
  await check.run({action: 'check', id: 'mail'} as never, {} as never);
  assert.deepEqual(
    answers.map(a => (a as {ok: boolean}).ok),
    [true, false],
  );

  assert.equal(world.modSent, 0);

  // The user's own press, as the window sends it.
  assert.equal(await m.callRpc('mail', 'send', undefined, undefined, 'p1'), 1);
  assert.deepEqual(viewOf(m, 'mail').peopleOnlyMethods, ['send']);
});

test('one slot for either of two apps is not agreeing to both', async t => {
  const h = await harness(t);
  const slot = {id: 'code', label: 'Code', match: ['github', 'linear']};
  const slots = (...mcpSlots: unknown[]) => ({
    permissions: ['mcp.read'],
    mcpSlots,
  });

  writeMod(h.own, 'notes', slots(slot), HOST);
  const m = await h.open();
  writeMod(
    h.own,
    'notes',
    slots(
      {...slot, match: ['github']},
      {...slot, id: 'issues', match: ['linear']},
    ),
  );

  await m.refresh();
  assert.equal(viewOf(m, 'notes').newAsks?.apps.length, 2);

  // All that fit were agreed to here, so one of them is less.
  writeMod(h.own, 'notes', slots({...slot, multiple: true}));
  await m.refresh();
  await approveShown(m, 'notes');
  writeMod(h.own, 'notes', slots({...slot, match: ['linear']}));
  await m.refresh();
  assert.equal(viewOf(m, 'notes').newAsks, undefined);
});

test('new access to change things in an app is named as that', async t => {
  const h = await harness(t);
  const base = {
    permissions: ['mcp.read', 'mcp.write'],
    mcpSlots: [
      {id: 'mail', label: 'Mail', match: ['mail']},
      {id: 'code', label: 'Code', match: ['github'], write: true},
    ],
  };

  writeMod(h.own, 'notes', base, HOST);
  const m = await h.open();
  const [mail, code] = base.mcpSlots;
  writeMod(h.own, 'notes', {...base, mcpSlots: [{...mail, write: true}, code]});
  await m.refresh();
  assert.deepEqual(viewOf(m, 'notes').newAsks?.apps, [
    {server: 'mail', tools: ['*'], write: true, matches: 'one'},
  ]);
});

test('a window script is part of what is approved, whatever kind of file it is', async t => {
  const h = await harness(t);
  const script = {
    host: undefined,
    window: 'panel.txt',
    permissions: ['window.control'],
  };

  const dir = writeMod(h.own, 'late', {}, HOST);
  const m = await h.open({hasWindow: true});
  rmSync(dir, {recursive: true});
  await m.refresh();

  const folder = writeMod(h.own, 'panel', script);
  put(join(folder, 'panel.txt'), 'shown()');
  await m.refresh();
  const shown = viewOf(m, 'panel').review?.hash;
  assert.ok(shown);

  put(join(folder, 'panel.txt'), 'notShown()');
  await m.refresh();
  await assert.rejects(m.approve('panel', true, shown), /Look at it again/);
  assert.equal(viewOf(m, 'panel').status, 'needs-review');
});

test('a second press on Approve agrees to nothing that came after the first', async t => {
  const h = await harness(t);
  const m = await h.open();
  const dir = writeMod(h.own, 'notes', {}, HOST);
  await m.refresh();
  const shown = viewOf(m, 'notes').review?.hash;
  await m.approve('notes', true, shown);

  put(
    join(dir, 'host.mjs'),
    'export default {onStart() { globalThis.ran = 1; }};',
  );

  await assert.rejects(m.approve('notes', true, shown), /Look at it again/);
  assert.equal(viewOf(m, 'notes').status, 'needs-review');
  assert.equal((globalThis as {ran?: number}).ran, undefined);
});

test('a mod that is still loading when its changes stop being allowed does not start', async t => {
  const h = await harness(t);
  const m = await h.open();
  const dir = writeMod(h.own, 'slow', {}, HOST);
  await m.refresh();
  await approveShown(m, 'slow');
  await m.allowChanges('slow', true);

  const world = globalThis as {loading?: () => void; started?: boolean};
  t.after(() => {
    delete world.loading;
    delete world.started;
  });

  const loading = new Promise<void>(resolve => (world.loading = resolve));
  put(
    join(dir, 'host.mjs'),
    `globalThis.loading(); await new Promise(r => setTimeout(r, 150));
export default {onStart() { globalThis.started = true; }};`,
  );

  const reload = m.refresh({forceIds: ['slow']});
  await loading;
  await m.allowChanges('slow', false);
  await reload;
  assert.equal(world.started, undefined);

  // Nor when the approved file is back before it has loaded.
  put(join(dir, 'host.mjs'), HOST);
  await m.refresh();
  await m.allowChanges('slow', true);
  const again = new Promise<void>(resolve => (world.loading = resolve));
  put(
    join(dir, 'host.mjs'),
    `globalThis.loading(); await new Promise(r => setTimeout(r, 150)); // again
export default {onStart() { globalThis.started = true; }};`,
  );

  const second = m.refresh({forceIds: ['slow']});
  await again;
  put(join(dir, 'host.mjs'), HOST);
  await m.allowChanges('slow', false);
  await second;
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(world.started, undefined);
  assert.equal(viewOf(m, 'slow').status, 'active');
  put(join(dir, 'host.mjs'), '// changed');
  await m.refresh();
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(world.started, undefined);
  assert.equal(viewOf(m, 'slow').status, 'needs-review');
});
