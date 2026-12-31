import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {type TestContext, test} from 'node:test';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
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
  const open = async () => {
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

  await m.approve('notes', true);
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
  assert.equal(viewOf(m, 'notes').status, 'active');
  await m.stop();

  // Asked for while the app was closed.
  writeMod(h.own, 'notes', {permissions: ['network', 'bots.read']});
  const next = await h.open();
  assert.equal(viewOf(next, 'notes').status, 'needs-review');
  await next.approve('notes', true);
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
      [{server: 'gmail', tools: ['*']}],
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
