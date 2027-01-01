import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test, type TestContext} from 'node:test';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {ModManager} from '../src/mods/mod-manager.ts';
import {ModStore} from '../src/mods/mod-store.ts';

const made: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'werk-own-repo-test-')));
  made.push(dir);

  return dir;
}

afterEach(() => {
  while (made.length > 0)
    rmSync(made.pop()!, {recursive: true, force: true, maxRetries: 5});
});

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    {cwd, encoding: 'utf8', env: {...process.env, GIT_TRACE2_EVENT: '0'}},
  ).trim();

async function werk(t: TestContext, dataDir = tempDir()) {
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir, {recursive: true});
  const store = await ModStore.open(
    fileStorage(dataDir).documents,
    new KeyCipher(randomBytes(32)),
  );

  const mods = new ModManager(store, {
    userDir,
    workspaceRoots: () => [],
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
      throw new Error('not used');
    },
    workspaceDirs: () => [],
    draftThread: () => {},
    hasWindow: true,
    appVersion: '0.1.97',
  });

  await mods.start();
  t.after(() => mods.stop());
  const see = (id = 'hello') => mods.view().mods.find(mod => mod.id === id);

  return {
    dataDir,
    userDir,
    mods,
    see,
    approve: (id = 'hello') => mods.approve(id, true, see(id)?.review?.hash),
  };
}

const hello = {
  id: 'hello',
  name: 'Hello "you"',
  description: 'Says `hello` for ${nobody}.',
} as const;

for (const starter of ['host', 'window'] as const) {
  test(`a new ${starter} mod is a repository that runs once approved and passes its own check`, async t => {
    const h = await werk(t);
    const {folder} = await h.mods.create({...hello, starter});
    assert.equal(folder, join(h.userDir, 'hello'));
    assert.equal(git(folder, 'branch', '--show-current'), 'main');

    // Whoever made it, also an agent, the user is asked.
    assert.equal(h.see()?.status, 'needs-review');
    await h.approve();
    assert.equal(h.see()?.status, 'active');
    assert.equal(h.see()?.version, '0.1.0');

    if (starter === 'host') {
      assert.equal(h.mods.uiSnapshot().panels[0]?.title, hello.name);
      await h.mods.callRpc('hello', 'add', {});
    } else assert.equal(h.mods.windowRuns().length, 1);

    const check = (env: Record<string, string> = {}): string => {
      const clean = {...process.env, ...env};
      // Else the run inside takes itself for a part of this one.
      delete clean.NODE_TEST_CONTEXT;
      delete clean.NODE_OPTIONS;

      return execFileSync(process.execPath, ['--test'], {
        cwd: folder,
        encoding: 'utf8',
        env: clean,
      });
    };

    assert.match(check(), /fail 0/);
    assert.match(
      check({GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v0.1.0'}),
      /fail 0/,
    );

    assert.throws(() =>
      check({GITHUB_REF_TYPE: 'tag', GITHUB_REF_NAME: 'v9.0.0'}),
    );

    writeFileSync(
      join(folder, 'build.mjs'),
      `import {appendFileSync} from 'node:fs'; appendFileSync('${starter === 'host' ? 'host.ts' : 'window.js'}', '// new');`,
    );

    assert.throws(() => check());
  });
}

test("what git does in a mod's folder asks nobody, and nothing git keeps can run", async t => {
  const h = await werk(t);
  const {folder} = await h.mods.create({...hello, starter: 'host'});
  await h.approve();
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'one');
  git(folder, 'gc', '-q');
  await h.mods.refresh();
  assert.equal(h.see()?.status, 'active');

  writeFileSync(join(folder, '.git', 'x.ts'), 'export const x = 1;');
  writeFileSync(
    join(folder, 'host.ts'),
    `import {x} from './.git/x.ts'; export default {onStart() { void x; }};`,
  );

  await h.mods.refresh();
  assert.equal(h.see()?.status, 'needs-review');
  await h.approve();
  assert.match(h.see()?.error ?? '', /as git keeps it/);

  writeFileSync(
    join(folder, 'mod.json'),
    JSON.stringify({...hello, host: './.git/x.ts'}),
  );

  await h.mods.refresh();
  assert.match(h.see()?.error ?? '', /in git's own folder/);
});

test('removing a mod never deletes a repository', async t => {
  const h = await werk(t);
  const {folder} = await h.mods.create({...hello, starter: 'host'});
  assert.equal(h.see()?.repository, true);
  await h.mods.remove('hello');
  assert.equal(existsSync(folder), false);
  const [kept] = readdirSync(join(h.userDir, '.replaced'));
  assert.ok(existsSync(join(h.userDir, '.replaced', kept!, '.git')));
  await h.mods.refresh();
  assert.equal(h.see(), undefined);
});

test('a mod made elsewhere runs from there, also after a restart, and is left there when removed', async t => {
  const h = await werk(t);
  const folder = join(tempDir(), 'werk-hello');
  await h.mods.create({...hello, starter: 'host', folder});
  await h.approve();
  assert.equal(h.see()?.status, 'active');
  assert.equal(h.see()?.linked, true);
  assert.deepEqual(
    readdirSync(h.userDir).filter(name => !name.startsWith('.')),
    [],
  );

  await h.mods.stop();
  const again = await werk(t, h.dataDir);
  assert.equal(again.see()?.status, 'active');
  assert.equal(again.see()?.folderPath, folder);

  await assert.rejects(
    again.mods.inspectUpdate('hello'),
    /wasn't installed from a repository/,
  );

  await again.mods.remove('hello');
  assert.equal(again.see(), undefined);
  assert.ok(existsSync(join(folder, 'mod.json')));
  await again.mods.refresh();
  assert.equal(again.see(), undefined);
});

test('an author goes from the installed copy to their own folder, and keeps the settings', async t => {
  const author = await werk(t);
  const folder = join(tempDir(), 'werk-hello');
  await author.mods.create({...hello, starter: 'host', folder});
  git(folder, 'add', '-A');
  git(folder, 'commit', '-qm', 'one');

  const h = await werk(t);
  const {bundle} = await h.mods.inspectSource(folder);
  await h.mods.applyBundle(bundle, [{id: 'hello', enable: true}]);
  await h.mods.callRpc('hello', 'add', {});

  await h.mods.linkFolder(folder);
  const mod = h.see();
  assert.equal(mod?.linked, true);
  assert.equal(mod?.source, undefined);
  // Nobody was shown what is in this folder.
  assert.equal(mod?.status, 'needs-review');
  await h.approve();
  assert.deepEqual(h.see()?.status, 'active');
  const panel = await h.mods.renderUi({
    modId: 'hello',
    kind: 'panel',
    slotId: 'main',
  });

  assert.match(JSON.stringify(panel), /"value":"1"/);
  assert.equal(readdirSync(join(h.userDir, '.replaced')).length, 1);

  const {preview} = await h.mods.inspectSource(folder);
  assert.match(preview.mods[0]?.blocked ?? '', /You run this mod from/);
  await assert.rejects(h.mods.linkFolder(folder), /from that folder already/);
});

test('refuses a folder with something in it, one without a mod, and a name that is taken', async t => {
  const h = await werk(t);
  const full = tempDir();
  writeFileSync(join(full, 'notes.txt'), 'mine');
  await assert.rejects(
    h.mods.create({...hello, starter: 'host', folder: full}),
    /isn't empty/,
  );

  assert.deepEqual(readdirSync(full), ['notes.txt']);
  await assert.rejects(h.mods.linkFolder(full), /no mod\.json/);
  await assert.rejects(
    h.mods.create({...hello, starter: 'host', folder: 'relative'}),
    /whole path/,
  );

  await h.mods.create({...hello, starter: 'host'});
  await assert.rejects(
    h.mods.create({...hello, starter: 'host'}),
    /already a mod/,
  );

  await assert.rejects(
    h.mods.linkFolder(join(h.userDir, 'hello')),
    /in the mods folder already/,
  );

  // Its folder went away: it says so, and can be taken off the list.
  const gone = join(tempDir(), 'gone');
  await h.mods.create({...hello, id: 'other', starter: 'host', folder: gone});
  rmSync(gone, {recursive: true});
  await h.mods.refresh();
  assert.equal(h.see('gone')?.status, 'error');
  await h.mods.remove('gone');
  assert.equal(h.see('gone'), undefined);
  assert.match(readFileSync(join(full, 'notes.txt'), 'utf8'), /mine/);
});
