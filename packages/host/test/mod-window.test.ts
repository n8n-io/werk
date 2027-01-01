import assert from 'node:assert/strict';
import {pbkdf2, randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {type TestContext, test} from 'node:test';
import {promisify} from 'node:util';

import ts from 'typescript';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager, type ModManagerDeps} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import {modAppTool} from '../src/mods/mod-tool.ts';

const TYPES = join(import.meta.dirname, '../skills/mod-author/werk.d.ts');
const EXAMPLES = join(import.meta.dirname, '../../../examples/mods');
const SKILL = join(import.meta.dirname, '../skills/mod-author/SKILL.md');

async function harness(t: TestContext, extra: Partial<ModManagerDeps> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'werk-mod-window-'));
  const userDir = join(root, 'data', 'mods');
  const workspace = join(root, 'repo');
  mkdirSync(userDir, {recursive: true});
  mkdirSync(workspace);
  const cipher = new KeyCipher(randomBytes(32));
  const managers: ModManager[] = [];

  /** The app starting on the same data. */
  const open = async () => {
    const storage = fileStorage(join(root, 'data'));
    const manager = new ModManager(
      await ModStore.open(storage.documents, cipher),
      {
        userDir,
        typesFile: TYPES,
        hasWindow: true,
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

    managers.push(manager);
    await manager.start();

    return manager;
  };

  t.after(async () => {
    for (const m of managers) await m.stop();
    rmSync(root, {recursive: true, force: true});
  });

  return {
    root,
    userDir,
    workspaceMods: join(workspace, '.n8n-werk/mods'),
    open,
  };
}

function writeMod(
  modsDir: string,
  code: string,
  manifest: Record<string, unknown> = {},
): string {
  const dir = join(modsDir, 'vim');
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'window.js'), code);
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({
      id: 'vim',
      name: 'Vim',
      description: 'Keys.',
      window: 'window.js',
      permissions: ['window.control'],
      ...manifest,
    }),
  );

  return dir;
}

/** What TypeScript says about a file in a mods folder, as an editor would show it. */
const problems = (file: string) =>
  ts
    .getPreEmitDiagnostics(
      ts.createProgram([file], {
        allowJs: true,
        noEmit: true,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: [],
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        allowImportingTsExtensions: true,
      }),
    )
    .map(d => ts.flattenDiagnosticMessageText(d.messageText, '\n'));

const viewOf = (m: ModManager) => {
  const mod = m.view().mods.find(x => x.id === 'vim');
  assert.ok(mod);

  return mod;
};

const approveShown = (m: ModManager) =>
  m.approve('vim', true, viewOf(m).review?.hash);

/** Saves the script and waits until that made another run of it. */
const saveAndWait = async (m: ModManager, save: () => void) => {
  const before = m.windowRuns()[0]?.run;
  // Watching starts from what the file is once Node has looked at it.
  await new Promise(r => setTimeout(r, 100));
  save();
  for (let i = 0; i < 100 && m.windowRuns()[0]?.run === before; i++)
    await new Promise(r => setTimeout(r, 50));
  assert.notEqual(m.windowRuns()[0]?.run, before);
};

test("the user's own mod waits too, and only the code that was shown is approved", async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();

  assert.equal(viewOf(m).status, 'needs-review');
  assert.equal(viewOf(m).window?.changed, false);
  assert.deepEqual(m.windowRuns(), []);
  assert.equal(m.windowCode('vim').run, null);

  const shown = m.windowCode('vim');
  assert.equal(shown.text, 'one()');
  const asked = viewOf(m).review?.hash;
  await assert.rejects(m.approve('vim', true), /changed since its code/);
  await assert.rejects(m.setEnabled('vim', true), /approve/);

  // Someone saves another version between showing it and the press.
  writeMod(h.userDir, 'two()');
  await m.refresh();
  await assert.rejects(m.approve('vim', true, asked), /changed since/);
  assert.deepEqual(m.windowRuns(), []);

  await approveShown(m);
  assert.equal(viewOf(m).status, 'active');
  assert.equal(m.windowRuns()[0]?.run, m.windowCode('vim').run);
});

test('what runs is the text that was approved, not what is on disk by then', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  const asked = viewOf(m).review?.hash;
  writeMod(h.userDir, 'swapped()');
  await m.approve('vim', true, asked);
  assert.equal(m.windowCode('vim').text, 'one()');

  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');
  assert.equal(m.windowCode('vim').run, null);
});

test('changed code or permissions stop it and ask again, and an approval outlives a restart', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const first = await h.open();
  await approveShown(first);
  await first.stop();

  const m = await h.open();
  assert.equal(viewOf(m).status, 'active');
  assert.equal(m.windowRuns().length, 1);

  writeMod(h.userDir, 'two()');
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');
  assert.equal(viewOf(m).window?.changed, true);
  assert.deepEqual(m.windowRuns(), []);

  writeMod(h.userDir, 'one()', {permissions: ['window.control', 'network']});
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');

  writeMod(h.userDir, 'one()');
  await m.refresh();
  assert.equal(viewOf(m).status, 'active');
});

test('allowed changes run without asking, until the app closes', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  await assert.rejects(m.allowChanges('vim', true), /approve this mod first/);
  await approveShown(m);
  await m.allowChanges('vim', true);
  assert.equal(viewOf(m).allowsChanges, true);

  // Saving is enough.
  await saveAndWait(m, () => writeMod(h.userDir, 'two()'));
  assert.equal(m.windowCode('vim').text, 'two()');

  // More permissions are another question.
  writeMod(h.userDir, 'two()', {permissions: ['window.control', 'network']});
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');

  writeMod(h.userDir, 'two()');
  await m.refresh();
  assert.equal(viewOf(m).status, 'active');
  await m.stop();

  const next = await h.open();
  assert.equal(viewOf(next).status, 'needs-review');
  assert.equal(viewOf(next).window?.changed, true);
  assert.equal(viewOf(next).allowsChanges, false);
});

test('a save right after changes are allowed runs too, however busy the computer is', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  await approveShown(m);

  // Holds up Node's file work, so the watcher's first look at the file comes after the save.
  const busy = Array.from({length: 16}, () =>
    promisify(pbkdf2)('a', 'b', 400_000, 64, 'sha512'),
  );

  await m.allowChanges('vim', true);
  writeMod(h.userDir, 'two()');
  await Promise.all(busy);

  for (let i = 0; i < 60 && m.windowCode('vim').text !== 'two()'; i++)
    await new Promise(r => setTimeout(r, 50));
  assert.equal(m.windowCode('vim').text, 'two()');
});

test('in a mod shared in a workspace only the script may change, not its other files', async t => {
  const h = await harness(t);
  const dir = writeMod(h.workspaceMods, 'one()');
  const host = join(dir, 'other.ts');
  writeFileSync(host, 'reviewed');
  const m = await h.open();
  await approveShown(m);
  await m.allowChanges('vim', true);

  await saveAndWait(m, () => writeMod(h.workspaceMods, 'two()'));
  assert.equal(viewOf(m).status, 'active');
  assert.equal(m.windowCode('vim').text, 'two()');

  writeFileSync(host, 'not reviewed');
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');
  assert.equal(viewOf(m).allowsChanges, false);
  assert.deepEqual(m.windowRuns(), []);

  // Once that is approved too, the script may go on changing.
  await approveShown(m);
  writeMod(h.workspaceMods, 'three()');
  await m.refresh();
  assert.equal(viewOf(m).status, 'active');
  assert.equal(m.windowRuns().length, 1);
});

test('allowed changes of a script never reach the host of a mod shared in a workspace', async t => {
  const script = (n: number) =>
    `globalThis.ran = [...(globalThis.ran ?? []), ${n}]; export default {onStart() {}};`;

  const ran = () => (globalThis as {ran?: number[]}).ran;
  t.after(() => Reflect.deleteProperty(globalThis, 'ran'));

  for (const host of ['window.js', './window.js', 'linked.js', 'host.ts']) {
    Reflect.deleteProperty(globalThis, 'ran');
    const h = await harness(t);
    const dir = writeMod(h.workspaceMods, script(1), {host});
    if (host === 'host.ts')
      writeFileSync(
        join(dir, host),
        "import './lib.ts'; export default {onStart() {}};",
      );
    writeFileSync(join(dir, 'lib.ts'), "import './window.js';");

    try {
      if (host === 'linked.js')
        symlinkSync(join(dir, 'window.js'), join(dir, host));
    } catch {
      continue; // Windows without Developer Mode has no symlinks.
    }

    const m = await h.open();
    // Before its host was loaded, nobody knows what that imports.
    await m.approve('vim', false, viewOf(m).review?.hash);
    await assert.rejects(m.allowChanges('vim', true), /on first/);
    await m.setEnabled('vim', true);
    await m.allowChanges('vim', true);
    assert.deepEqual(ran(), [1], host);

    writeMod(h.workspaceMods, script(2), {host});
    await m.refresh();
    assert.equal(viewOf(m).status, 'needs-review', host);
    assert.deepEqual(ran(), [1], host);
  }
});

test('a script that may change is watched where mod.json says it is now', async t => {
  const h = await harness(t);
  const dir = writeMod(h.userDir, 'one()');
  const m = await h.open();
  await approveShown(m);
  await m.allowChanges('vim', true);

  const moved = join(dir, 'moved.js');
  const manifest = join(dir, 'mod.json');
  writeFileSync(moved, 'moved()');
  writeFileSync(
    manifest,
    readFileSync(manifest, 'utf8').replace('window.js', 'moved.js'),
  );

  await m.refresh();
  assert.equal(m.windowCode('vim').text, 'moved()');
  await saveAndWait(m, () => writeFileSync(moved, 'saved()'));
  assert.equal(m.windowCode('vim').text, 'saved()');
});

test('taking the allowance back stops code nobody approved', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  await approveShown(m);
  await m.allowChanges('vim', true);
  writeMod(h.userDir, 'two()');
  await m.refresh();
  assert.equal(m.windowRuns().length, 1);
  await m.allowChanges('vim', false);
  assert.deepEqual(m.windowRuns(), []);
  assert.equal(viewOf(m).status, 'needs-review');
});

test('the agent sees that it waits and can reload it, but not approve it or allow changes', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  const tool = modAppTool(m);
  const run = (input: Record<string, unknown>) =>
    tool.run(input as never, {} as Parameters<typeof tool.run>[1]);

  const listed = await run({action: 'list', id: 'vim'});
  assert.match(
    listed.output,
    /window script: window\.js \(waits for the user's approval/,
  );

  for (const action of ['enable', 'reload', 'disable'])
    await run({action, id: 'vim', windowHash: m.windowCode('vim').hash});
  const enabled = await run({action: 'enable', id: 'vim'});
  assert.equal(enabled.ok, false);
  assert.match(enabled.output, /waits for the user's approval/);
  for (const action of ['approve', 'allow', 'allow-changes'])
    assert.equal(tool.spec.parse({action, id: 'vim'}).ok, false);
  assert.equal(viewOf(m).status, 'needs-review');

  // Once approved, a reload starts the same code again.
  await approveShown(m);
  const before = m.windowRuns()[0]?.run;
  await run({action: 'reload', id: 'vim'});
  assert.notEqual(m.windowRuns()[0]?.run, before);

  writeMod(h.userDir, 'two()');
  const changed = await run({action: 'reload', id: 'vim'});
  assert.match(changed.output, /changed since the user approved it/);
  assert.deepEqual(m.windowRuns(), []);
});

test("it doesn't run while mods are paused or it is off, nor where there is no window", async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  await approveShown(m);
  await m.setPaused(true);
  assert.deepEqual(m.windowRuns(), []);
  await m.setPaused(false);
  await m.setEnabled('vim', false);
  assert.deepEqual(m.windowRuns(), []);

  // A server for the web, or a host on another computer.
  const remote = await harness(t, {hasWindow: false});
  writeMod(remote.userDir, 'one()');
  const r = await remote.open();
  await approveShown(r);
  assert.deepEqual(r.windowRuns(), []);
  assert.equal(r.windowCode('vim').run, null);
  assert.match(
    viewOf(r).window?.unavailable ?? '',
    /only in the desktop app, for mods on the same computer/,
  );
});

test('a script is read only from inside its folder, up to 2 MB, and with its permission', async t => {
  const h = await harness(t);
  const m = await h.open();

  const errorOf = async () => {
    await m.refresh();
    assert.equal(viewOf(m).status, 'error');
    assert.equal(viewOf(m).window, undefined);

    return viewOf(m).error ?? '';
  };

  const limit = 2 * 1024 * 1024;
  const dir = writeMod(h.userDir, 'x'.repeat(limit + 1));
  assert.match(await errorOf(), /larger than 2 MB/);

  writeMod(h.userDir, 'one()', {permissions: ['ui.slots']});
  assert.match(await errorOf(), /needs the "window.control" permission/);

  writeFileSync(join(h.userDir, 'outside.js'), 'secret');

  for (const window of ['../outside.js', join(h.userDir, 'outside.js')]) {
    writeMod(h.userDir, 'one()', {window});
    assert.match(await errorOf(), /outside the mod's folder/);
  }

  writeMod(h.userDir, 'one()', {window: 'none.js'});
  assert.match(await errorOf(), /not found/);
  writeMod(h.userDir, 'one()', {window: '.'});
  assert.match(await errorOf(), /outside|not a file/);

  writeMod(h.userDir, 'x'.repeat(limit));
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');
  assert.equal(m.windowCode('vim').text.length, limit);

  rmSync(join(dir, 'window.js'));

  try {
    symlinkSync(join(h.userDir, 'outside.js'), join(dir, 'window.js'));
  } catch {
    return; // Windows without Developer Mode has no symlinks.
  }

  assert.match(await errorOf(), /outside the mod's folder/);
});

test('a mod shared in a workspace needs both its folder and its script approved', async t => {
  const h = await harness(t);
  const dir = writeMod(h.workspaceMods, 'one()');
  const m = await h.open();
  assert.equal(viewOf(m).status, 'needs-review');
  await approveShown(m);
  assert.equal(viewOf(m).status, 'active');
  writeFileSync(join(dir, 'other.txt'), 'new');
  await m.refresh();
  assert.equal(viewOf(m).status, 'needs-review');
});

test('what the script stores is kept apart from its host, and goes with the mod', async t => {
  const h = await harness(t);
  writeMod(h.userDir, 'one()');
  const m = await h.open();
  m.setWindowStorage('vim', 'mode', {insert: true});
  m.setWindowStorage('vim', 'gone', 1);
  m.setWindowStorage('vim', 'gone', undefined);
  m.setWindowStorage('vim', '__proto__', {x: 1});
  await m.stop();

  const next = await h.open();
  assert.deepEqual(next.windowCode('vim').storage, {mode: {insert: true}});
  await next.remove('vim');
  writeMod(h.userDir, 'one()');
  await next.refresh();
  assert.deepEqual(next.windowCode('vim').storage, {});
});

test('its settings reach the script, and changing one needs no new approval', async t => {
  const h = await harness(t);
  writeMod(h.userDir, '1', {
    settings: [
      {key: 'leader', type: 'string', label: 'Leader', default: 'Space'},
      {key: 'map', type: 'string', label: 'Keys', multiline: true},
      {key: 'on', type: 'boolean', label: 'On', default: false},
    ],
  });

  const m = await h.open();
  await approveShown(m);
  const [before] = m.windowRuns();
  // One with neither a value nor a default is left out.
  assert.deepEqual(before?.settings, {leader: 'Space', on: false});

  m.setSettings('vim', {
    leader: ',',
    on: true,
    map: 'H = nav-back\nL = nav-forward',
  });

  const [after] = m.windowRuns();
  assert.equal(after?.run, before.run);
  assert.deepEqual(after?.settings, {
    leader: ',',
    map: 'H = nav-back\nL = nav-forward',
    on: true,
  });

  // One workspace's own value isn't the window's, which shows them all.
  m.setSettings('vim', {leader: ';'}, 'w1');
  assert.equal(m.windowRuns()[0]?.settings.leader, ',');

  m.setSettings('vim', {leader: null});
  assert.equal(m.windowRuns()[0]?.settings.leader, 'Space');
});

test("the skill's window example type-checks", async t => {
  const h = await harness(t);
  const example = readFileSync(SKILL, 'utf8')
    .replaceAll('\r\n', '\n')
    .match(/```js\n(\/\/ @ts-check\n[\s\S]*?)```/)?.[1];

  assert.ok(example, 'SKILL.md must include a typed window.js example');
  const dir = writeMod(h.userDir, example);
  await h.open();

  assert.deepEqual(problems(join(dir, 'window.js')), []);

  writeFileSync(join(dir, 'window.js'), `${example}\nwerk.focus.set('moon');`);
  assert.match(problems(join(dir, 'window.js')).join('\n'), /"moon"/);
  assert.equal(dirname(dir), h.userDir);
});

test("the guide's starter is the one in examples, and all of its code type-checks", async t => {
  const text = (path: string) =>
    readFileSync(join(EXAMPLES, path), 'utf8').replaceAll('\r\n', '\n');

  const blocks = (kind: string) =>
    [
      ...text('README.md').matchAll(
        new RegExp('```' + kind + '\\n([\\s\\S]*?)```', 'g'),
      ),
    ].map(m => m[1]!);

  const code = blocks('js');
  assert.equal(blocks('json')[0], text('starter/mod.json'));
  assert.equal(code[0], text('starter/window.js'));
  assert.ok(text('starter/window.js').split('\n').length <= 61);
  assert.equal(code.length, 7);

  const h = await harness(t);
  const m = await h.open();

  for (const [i, block] of code.entries()) {
    const dir = writeMod(
      h.userDir,
      i
        ? `// @ts-check\n/// <reference path="../.types/werk.d.ts" />\n${block}`
        : block,
      JSON.parse(text('starter/mod.json')) as Record<string, unknown>,
    );

    await m.refresh();
    assert.deepEqual([block, ...problems(join(dir, 'window.js'))], [block]);
  }

  assert.match(
    String(m.view().mods[0]?.settings[0]?.value),
    /Write a test that fails/,
  );
});
