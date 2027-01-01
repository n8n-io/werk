import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {type TestContext, test} from 'node:test';

import {strFromU8, unzipSync} from 'fflate';
import ts from 'typescript';

import {generateModTypes, MOD_TYPES_FILE} from '../scripts/mod-types.ts';
import type {HostModContext as PublishedContext} from '../skills/mod-author/werk.d.ts';
import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {packModBundle} from '../src/mods/mod-bundle.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';
import type {HostModContext} from '../src/mods/types.ts';

/** Checked by `tsc`: what Werk hands a mod is what the published types promise. */
export const asPublished = (ctx: HostModContext): PublishedContext => ctx;

const SKILL = readFileSync(join(dirname(MOD_TYPES_FILE), 'SKILL.md'), 'utf8');
const exampleMatch = SKILL.replaceAll('\r\n', '\n').match(
  /```ts\n(import type [\s\S]*?)```/,
);

assert.ok(exampleMatch?.[1], 'SKILL.md must include a typed host.ts example');

const EXAMPLE = exampleMatch[1];

async function harness(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'werk-mod-types-'));
  const userDir = join(root, 'data', 'mods');
  const workspace = join(root, 'repo');
  const typesFile = join(root, 'app', 'werk.d.ts');
  mkdirSync(userDir, {recursive: true});
  mkdirSync(workspace);
  mkdirSync(dirname(typesFile));
  writeFileSync(typesFile, readFileSync(MOD_TYPES_FILE));

  const storage = fileStorage(join(root, 'data'));
  const cipher = new KeyCipher(randomBytes(32));
  const store = await ModStore.open(storage.documents, cipher);

  const manager = new ModManager(store, {
    userDir,
    typesFile,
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
  });

  t.after(async () => {
    await manager.stop();
    rmSync(root, {recursive: true, force: true});
  });

  return {
    root,
    userDir,
    workspace,
    workspaceMods: join(workspace, '.n8n-werk', 'mods'),
    typesFile,
    manager,
    status: (id: string) => manager.view().mods.find(m => m.id === id)?.status,
  };
}

function writeMod(modsDir: string, id: string, host: string): string {
  const dir = join(modsDir, id);
  mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, 'host.ts'), host);
  writeFileSync(
    join(dir, 'mod.json'),
    JSON.stringify({
      id,
      name: id,
      description: 'A typed mod.',
      host: 'host.ts',
      permissions: ['ui.slots'],
    }),
  );

  return join(dir, 'host.ts');
}

/** The mistakes an editor marks in a loose `host.ts`, as `line: message`. */
function mistakes(file: string): string[] {
  const program = ts.createProgram([file], {
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    types: [],
  });

  return ts.getPreEmitDiagnostics(program).map(d => {
    const line =
      d.file && d.start !== undefined
        ? d.file.getLineAndCharacterOfPosition(d.start).line
        : -1;

    return `${line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, '\n')}`;
  });
}

/** Presses Approve on what is shown now. */
const approveShown = (m: ModManager, id: string, enable = true) =>
  m.approve(id, enable, m.view().mods.find(mod => mod.id === id)?.review?.hash);

test('the types mod authors get match the real ones', async () => {
  assert.equal(
    readFileSync(MOD_TYPES_FILE, 'utf8').replaceAll('\r\n', '\n'),
    await generateModTypes(),
    'Out of date: run `pnpm --filter @n8n-werk/host mod-types` and commit the result.',
  );
});

test("the skill's example type-checks and runs, and a mistake in it is marked where it is", async t => {
  const h = await harness(t);
  const good = writeMod(h.userDir, 'good', EXAMPLE);
  const wrong = EXAMPLE.replace("tone: 'good', //", "tone: 'great', //");
  assert.notEqual(wrong, EXAMPLE);
  const bad = writeMod(h.userDir, 'bad', wrong);
  await h.manager.start();

  assert.deepEqual(mistakes(good), []);
  assert.equal(h.status('good'), 'active');

  const line = wrong.split('\n').findIndex(l => l.includes("'great'")) + 1;
  assert.deepEqual(mistakes(bad), [
    `${line}: Type '"great"' is not assignable to type 'ModUiTone | undefined'.`,
  ]);
});

test('a mod runs without the types file', async t => {
  const h = await harness(t);
  rmSync(h.typesFile);
  writeMod(h.userDir, 'good', EXAMPLE);
  await h.manager.start();

  assert.ok(!existsSync(join(h.userDir, '.types')));
  assert.equal(h.status('good'), 'active');
});

test('the types are replaced after an update, and are neither a mod nor part of a shared one', async t => {
  const h = await harness(t);
  const types = join(h.userDir, '.types', 'werk.d.ts');
  const host = writeMod(h.userDir, 'good', EXAMPLE);
  await h.manager.start();
  assert.equal(readFileSync(types, 'utf8'), readFileSync(h.typesFile, 'utf8'));

  writeFileSync(h.typesFile, 'export type Newer = true;\n');
  await h.manager.refresh();
  assert.equal(readFileSync(types, 'utf8'), 'export type Newer = true;\n');

  assert.deepEqual(
    h.manager.view().mods.map(m => m.id),
    ['good'],
  );

  const bundle = unzipSync(
    packModBundle([
      {id: 'good', folderPath: dirname(host), groupName: 'General'},
    ]),
  );

  assert.deepEqual(Object.keys(bundle).sort(), [
    'manifest.json',
    'mods/good/host.ts',
    'mods/good/mod.json',
  ]);

  const bundledHost = bundle['mods/good/host.ts'];
  assert.ok(bundledHost);
  assert.equal(strFromU8(bundledHost), EXAMPLE);
});

test("a types file someone wrote themselves is kept, and git isn't told to ignore it", async t => {
  const h = await harness(t);
  const own = '/** My own types. */\nexport type Mine = true;\n';

  for (const modsDir of [h.userDir, h.workspaceMods]) {
    const types = join(modsDir, '.types');
    writeMod(modsDir, modsDir === h.userDir ? 'good' : 'shared', EXAMPLE);
    mkdirSync(types);
    writeFileSync(join(types, 'werk.d.ts'), own);
  }

  await h.manager.start();
  await h.manager.refresh();

  for (const modsDir of [h.userDir, h.workspaceMods]) {
    const types = join(modsDir, '.types');
    assert.deepEqual(readdirSync(types), ['werk.d.ts']);
    assert.equal(readFileSync(join(types, 'werk.d.ts'), 'utf8'), own);
  }

  assert.equal(h.status('good'), 'active');

  // Out of the way, the app's own takes its place.
  const mine = join(h.userDir, '.types', 'werk.d.ts');
  renameSync(mine, join(h.userDir, '.types', 'mine.d.ts'));
  await h.manager.refresh();
  assert.equal(readFileSync(mine, 'utf8'), readFileSync(h.typesFile, 'utf8'));
});

test('a workspace gets the types once it has a mod, out of sight of git, and keeps its approval', async t => {
  const h = await harness(t);
  const git = (...args: string[]) =>
    execFileSync('git', args, {cwd: h.workspace, encoding: 'utf8'});

  git('init', '-q');
  mkdirSync(h.workspaceMods, {recursive: true});
  await h.manager.start();
  assert.deepEqual(readdirSync(h.workspaceMods), []);

  const host = writeMod(h.workspaceMods, 'shared', EXAMPLE);
  await h.manager.refresh();
  assert.deepEqual(mistakes(host), []);
  assert.equal(
    git('status', '--porcelain', '-uall'),
    '?? .n8n-werk/mods/shared/host.ts\n?? .n8n-werk/mods/shared/mod.json\n',
  );

  // An unrelated file already in .types stays visible to git (the .gitignore only ignores Werk's files).
  writeFileSync(join(h.workspaceMods, '.types', 'custom.d.ts'), 'export {};\n');
  assert.equal(
    git('status', '--porcelain', '-uall'),
    '?? .n8n-werk/mods/.types/custom.d.ts\n?? .n8n-werk/mods/shared/host.ts\n?? .n8n-werk/mods/shared/mod.json\n',
  );

  rmSync(join(h.workspaceMods, '.types', 'custom.d.ts'));

  await approveShown(h.manager, 'shared');
  await h.manager.setEnabled('shared', true);
  writeFileSync(h.typesFile, 'export type Newer = true;\n');
  await h.manager.refresh();
  assert.equal(h.status('shared'), 'active');
});

test('a repository cannot make the types land somewhere else', async t => {
  const h = await harness(t);
  const elsewhere = join(h.root, 'elsewhere');
  const file = join(elsewhere, 'file.txt');
  const types = join(h.workspaceMods, '.types');
  mkdirSync(elsewhere);
  // Taken for the app's own by its heading, so the link is replaced and must not be written through.
  const mine = '/** n8n Werk writes this file, says the repository. */\n';
  writeFileSync(file, mine);
  writeMod(h.workspaceMods, 'shared', EXAMPLE);

  try {
    symlinkSync(elsewhere, types, 'dir');
  } catch {
    t.skip('Windows without Developer Mode has no symlinks.');

    return;
  }

  // The folder itself is a link.
  await h.manager.start();
  assert.deepEqual(readdirSync(elsewhere), ['file.txt']);

  // The folder is real, and holds links where the app writes, or could be guessed to.
  rmSync(types);
  mkdirSync(types);
  for (const name of ['werk.d.ts', `werk.d.ts.${process.pid}.tmp`])
    symlinkSync(file, join(types, name));

  await h.manager.refresh();
  assert.equal(readFileSync(file, 'utf8'), mine);
  assert.equal(
    readFileSync(join(types, 'werk.d.ts'), 'utf8'),
    readFileSync(h.typesFile, 'utf8'),
  );
});

test('a workspace gets the types only inside itself, wherever its folders link to', async t => {
  const h = await harness(t);
  const outside = join(h.root, 'outside');
  writeMod(join(outside, 'mods'), 'shared', EXAMPLE);

  const link = (target: string, path: string) => {
    mkdirSync(dirname(path), {recursive: true});
    symlinkSync(target, path, 'dir');
  };

  try {
    link(outside, join(h.root, 'can-link'));
  } catch {
    t.skip('Windows without Developer Mode has no symlinks.');

    return;
  }

  for (const name of ['.n8n-werk', '.n8n-loop']) {
    const appDir = join(h.workspace, name);

    for (const [target, path] of [
      [outside, appDir],
      [join(outside, 'mods'), join(appDir, 'mods')],
    ] as const) {
      link(target, path);
      await h.manager.refresh();
      assert.equal(h.status('shared'), 'needs-review', path);
      assert.deepEqual(readdirSync(join(outside, 'mods')), ['shared'], path);
      rmSync(appDir, {recursive: true});
    }
  }

  // A link that stays in the workspace is fine, and so is reaching the workspace itself through one.
  const real = join(h.root, 'real');
  renameSync(h.workspace, real);
  link(real, h.workspace);
  writeMod(join(real, 'tools', 'mods'), 'shared', EXAMPLE);
  link(join(real, 'tools'), join(real, '.n8n-werk'));
  await h.manager.refresh();
  assert.ok(existsSync(join(real, 'tools', 'mods', '.types', 'werk.d.ts')));
});
