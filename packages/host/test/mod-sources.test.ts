import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {afterEach, test} from 'node:test';

import {fileStorage} from '../src/data/file-storage.ts';
import {KeyCipher} from '../src/key-cipher.ts';
import {changelogSince} from '../src/mods/mod-changelog.ts';
import {ModManager, type ModManagerDeps} from '../src/mods/mod-manager.ts';
import {
  compareVersions,
  parseModSource,
  repositoryKey,
  webPageOf,
} from '../src/mods/mod-sources.ts';
import {ModStore} from '../src/mods/mod-store.ts';

const made: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-sources-test-'));
  made.push(dir);

  return dir;
}

afterEach(() => {
  while (made.length > 0)
    rmSync(made.pop()!, {recursive: true, force: true, maxRetries: 5});
});

/** A repository on disk, which git reads as it would one on a server. */
function repository() {
  const dir = join(tempDir(), 'werk-hello');
  mkdirSync(dir);

  const git = (...args: string[]): string =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'tag.gpgsign=false',
        ...args,
      ],
      {
        cwd: dir,
        encoding: 'utf8',
        env: {...process.env, GIT_TRACE2_EVENT: '0'},
      },
    ).trim();

  git('init', '-q', '-b', 'main');

  return {
    dir,
    git,
    write(files: Record<string, string>): void {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), {recursive: true});
        writeFileSync(join(dir, path), text);
      }
    },
    commit(tag?: string): string {
      git('add', '-A');
      git('commit', '-q', '--allow-empty', '-m', 'change');
      if (tag) git('tag', '-a', tag, '-m', tag);

      return git('rev-parse', 'HEAD');
    },
  };
}

const manifest = (more: Record<string, unknown> = {}): string =>
  JSON.stringify({
    id: 'hello',
    name: 'Hello',
    description: 'Says hello.',
    host: 'host.ts',
    version: '1.0.0',
    ...more,
  });

const says = (text: string): string =>
  `export default {onStart(ctx: any) { ctx.rpc.handle('say', () => ${JSON.stringify(text)}); }};`;

async function werk(extra: Partial<ModManagerDeps> = {}) {
  const dataDir = tempDir();
  const userDir = join(dataDir, 'mods');
  mkdirSync(userDir);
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
    ...extra,
  });

  await mods.start();

  const install = async (source: string, ids?: string[]) => {
    const {bundle, preview} = await mods.inspectSource(source);
    const picked = ids ?? preview.mods.map(mod => mod.id);
    await mods.applyBundle(
      bundle,
      picked.map(id => ({id, enable: true})),
    );

    return preview;
  };

  const update = async (id: string) => {
    const {bundle, preview} = await mods.inspectUpdate(id);
    await mods.applyBundle(bundle, [{id, enable: true}]);

    return preview.mods[0]!;
  };

  return {
    mods,
    store,
    userDir,
    install,
    update,
    see: (id = 'hello') => mods.view().mods.find(mod => mod.id === id),
  };
}

test('reads the ways people write a repository', () => {
  const github = {
    urls: ['https://github.com/a/b.git', 'git@github.com:a/b.git'],
    name: 'a/b',
  };

  for (const text of [
    'a/b',
    ' a/b.git ',
    'github:a/b',
    'https://github.com/a/b',
    'https://github.com/a/b.git',
    'https://github.com/a/b/',
    'https://github.com/a/b?tab=readme-ov-file#install',
  ])
    assert.deepEqual(parseModSource(text), github, text);

  assert.deepEqual(parseModSource('a/b@v1.2.0'), {...github, ref: 'v1.2.0'});
  assert.deepEqual(parseModSource('a/b@feat/new'), {
    ...github,
    ref: 'feat/new',
  });

  assert.deepEqual(
    parseModSource('https://github.com/a/b/tree/main/mods/one'),
    {...github, tree: 'main/mods/one'},
  );

  assert.deepEqual(parseModSource('git@example.com:team/sub/b.git@v1.0.0'), {
    urls: ['git@example.com:team/sub/b.git'],
    name: 'sub/b',
    ref: 'v1.0.0',
  });

  assert.deepEqual(parseModSource('ssh://git@example.com:2222/team/b'), {
    urls: ['ssh://git@example.com:2222/team/b'],
    name: 'team/b',
  });
});

test('refuses secrets, options and what is no repository', () => {
  assert.throws(
    () => parseModSource('https://me:token@github.com/a/b'),
    /name and token out/,
  );

  assert.throws(
    () => parseModSource('https://ghp_token@github.com/a/b'),
    /name and token out/,
  );

  for (const text of [
    '',
    'hello',
    '--upload-pack=x/y',
    'ext::sh -c whoami',
    '-x@example.com:a/b',
    'git@-x.example.com:a/b',
    'https://github.com/a',
    'a/b@--output=x',
    'a/b@',
    'a/b@x..y',
  ])
    assert.throws(() => parseModSource(text), Error, text);
});

test('knows one repository over https and ssh, and links to the commit on GitHub', () => {
  const keys = [
    'https://github.com/A/b.git',
    'git@github.com:a/b.git',
    'ssh://git@github.com/a/b',
  ].map(repositoryKey);

  assert.deepEqual(new Set(keys), new Set(['github.com/a/b']));
  assert.notEqual(
    repositoryKey('https://gitlab.com/x/a/b'),
    repositoryKey('https://gitlab.com/y/a/b'),
  );

  const at = {name: 'a/b', commit: 'c'.repeat(40), path: 'mods/one'};
  assert.equal(
    webPageOf({...at, url: 'git@github.com:a/b.git'}),
    `https://github.com/a/b/tree/${at.commit}/mods/one`,
  );

  assert.equal(webPageOf({...at, url: 'https://example.com/a/b'}), undefined);
});

test('orders versions by number, and finds the news since one', () => {
  assert.ok(compareVersions('v1.10.0', 'v1.9.3') > 0);
  assert.ok(compareVersions('0.1.96', '0.1.97') < 0);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), 0);

  const log =
    '# Changelog\n\n## [1.2.0]\n- b\n\n## 1.1.0\n- a\n\n## [1.0.0]\n- first\n';

  assert.equal(
    changelogSince(log, '1.0.0'),
    '## [1.2.0]\n- b\n\n## 1.1.0\n- a',
  );

  assert.equal(changelogSince(log, '1.2.0'), null);
  assert.equal(changelogSince(log, '0.9.0'), null);
});

test('installs the newest release as a clean copy that runs, and says where it is from', async () => {
  const repo = repository();
  repo.write({
    'mod.json': manifest(),
    'host.ts': says('one'),
    'README.md': 'Hello',
    '.github/workflows/check.yml': 'on: push',
  });

  repo.commit('v1.9.0');
  repo.write({'host.ts': says('ten')});
  const release = repo.commit('v1.10.0');
  repo.write({'host.ts': says('unfinished')});
  repo.commit('v2.0.0-beta.1');

  const h = await werk();
  const preview = await h.install(repo.dir);
  assert.equal(preview.source?.at, 'v1.10.0');
  assert.equal(preview.mods[0]?.files[1]?.name, 'host.ts');

  const mod = h.see();
  assert.equal(mod?.status, 'active');
  assert.equal(await h.mods.callRpc('hello', 'say', {}), 'ten');
  assert.equal(mod?.source?.follows, 'releases');
  assert.equal(mod?.source?.edited, false);
  assert.equal(h.store.record('hello')?.source?.commit, release);
  assert.deepEqual(readdirSync(join(h.userDir, 'hello')).sort(), [
    'README.md',
    'host.ts',
    'mod.json',
  ]);

  await h.mods.stop();
});

test('shows a repository without running anything in it', async t => {
  const ran = join(tempDir(), 'ran');
  const repo = repository();
  const touch = `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(ran)}, '');`;
  repo.write({
    'mod.json': manifest(),
    'host.ts': `${touch} export default {onStart() {}};`,
    'package.json': '{"scripts": {"prepare": "node host.ts"}}',
  });

  repo.commit();

  const h = await werk();
  t.after(() => h.mods.stop());
  await h.mods.inspectSource(repo.dir);
  assert.equal(existsSync(ran), false);
  assert.equal(h.see(), undefined);
  assert.deepEqual(
    readdirSync(h.userDir).filter(n => !n.startsWith('.')),
    [],
  );
});

test('an update is found, shown with its news, and keeps settings and what the mod saved', async t => {
  const repo = repository();
  const setting = {key: 'who', type: 'string', label: 'Who', default: 'you'};
  repo.write({
    'mod.json': manifest({settings: [setting]}),
    'host.ts': says('one'),
    'CHANGELOG.md': '## [1.0.0]\n- First\n',
  });

  repo.commit('v1.0.0');

  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);
  h.mods.setSettings('hello', {who: 'me'});
  writeFileSync(join(h.userDir, 'hello', 'saved.json'), '{"n": 1}');

  await h.mods.checkUpdates();
  assert.equal(h.see()?.source?.update, undefined);
  assert.equal(h.see()?.source?.edited, false);

  repo.write({
    'mod.json': manifest({
      version: '1.1.0',
      settings: [setting],
      permissions: ['network'],
    }),
    'host.ts': says('two'),
    'CHANGELOG.md': '## [1.1.0]\n- Better\n\n## [1.0.0]\n- First\n',
  });

  repo.commit('v1.1.0');

  await h.mods.checkUpdates('hello');
  assert.equal(h.see()?.source?.update, 'v1.1.0');
  assert.equal(await h.mods.callRpc('hello', 'say', {}), 'one');

  const shown = await h.update('hello');
  assert.equal(shown.installedVersion, '1.0.0');
  assert.equal(shown.version, '1.1.0');
  assert.equal(shown.whatsNew, '## [1.1.0]\n- Better');
  assert.deepEqual(shown.newPermissions, ['network']);
  assert.equal(shown.edited, undefined);

  const mod = h.see();
  assert.equal(mod?.status, 'active');
  assert.equal(mod?.source?.at, 'v1.1.0');
  assert.equal(mod?.source?.update, undefined);
  assert.equal(await h.mods.callRpc('hello', 'say', {}), 'two');
  assert.equal(mod?.settings[0]?.value, 'me');
  assert.equal(
    readFileSync(join(h.userDir, 'hello', 'saved.json'), 'utf8'),
    '{"n": 1}',
  );
});

test("an update over the user's own changes says so and keeps them", async t => {
  const repo = repository();
  repo.write({'mod.json': manifest(), 'host.ts': says('one')});
  repo.commit('v1.0.0');
  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);

  writeFileSync(join(h.userDir, 'hello', 'host.ts'), says('mine'));
  await h.mods.refresh();
  assert.equal(h.see()?.status, 'needs-review');
  assert.equal(h.see()?.source?.edited, true);

  for (const [n, text] of ['two', 'three', 'four', 'five'].entries()) {
    repo.write({'host.ts': says(text)});
    repo.commit(`v1.${n + 1}.0`);
    assert.equal((await h.update('hello')).edited, true);
    writeFileSync(join(h.userDir, 'hello', 'host.ts'), says(`mine ${n}`));
    await h.mods.refresh();
  }

  // The oldest are let go of.
  const kept = readdirSync(join(h.userDir, '.replaced'));
  assert.equal(kept.length, 3);
  assert.ok(
    kept.some(name =>
      readFileSync(
        join(h.userDir, '.replaced', name, 'host.ts'),
        'utf8',
      ).includes('mine 2'),
    ),
  );

  assert.equal(h.mods.view().mods.length, 1);
});

test('mods of one repository are picked one by one, and only what changed has an update', async t => {
  const repo = repository();
  const mod = (id: string, text: string) => ({
    [`${id}/mod.json`]: manifest({id, name: id}),
    [`${id}/host.ts`]: says(text),
  });

  repo.write({...mod('one', 'one'), ...mod('mods/two', 'two')});
  repo.write({'mods/two/mod.json': manifest({id: 'two', name: 'two'})});
  repo.write({'broken/mod.json': '{'});
  repo.write({'unbuilt/mod.json': manifest({id: 'unbuilt'})});
  repo.commit();

  const h = await werk();
  t.after(() => h.mods.stop());
  const preview = await h.install(repo.dir);
  assert.deepEqual(
    preview.mods.map(m => m.id),
    ['two', 'one'],
  );

  assert.deepEqual(
    preview.skipped?.map(s => s.path),
    ['broken', 'unbuilt'],
  );

  assert.match(preview.skipped?.[1]?.why ?? '', /has to be committed/);
  assert.match(h.see('one')?.source?.at ?? '', /^main at [0-9a-f]{7}$/);

  repo.write({'one/host.ts': says('uno')});
  repo.commit();
  await h.mods.checkUpdates();
  assert.ok(h.see('one')?.source?.update);
  assert.equal(h.see('two')?.source?.update, undefined);
  // It is at the new commit too, as nothing in it changed.
  assert.equal(h.see('two')?.source?.at, h.see('one')?.source?.update);

  // Its author may move it.
  repo.git('mv', 'one', 'mods/one');
  repo.commit();
  await h.update('one');
  assert.equal(h.store.record('one')?.source?.path, 'mods/one');

  // Also when something of it stays behind that can't be used.
  repo.git('mv', 'mods/one', 'uno');
  repo.write({'mods/one/mod.json': manifest({id: 'one', host: 'gone.ts'})});
  repo.commit();
  await h.update('one');
  assert.equal(h.store.record('one')?.source?.path, 'uno');

  repo.git('rm', '-rq', 'mods/two');
  repo.commit();
  await h.mods.checkUpdates('two');
  assert.match(h.see('two')?.source?.problem ?? '', /no longer has this mod/);
  assert.equal(h.see('two')?.status, 'active');
});

test('a tag or commit stays, a branch is followed, and a first release takes over from the default branch', async t => {
  const repo = repository();
  repo.write({'mod.json': manifest(), 'host.ts': says('one')});
  const first = repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);
  assert.equal(h.see()?.source?.follows, 'branch');

  repo.write({'host.ts': says('two')});
  repo.commit('v1.0.0');
  repo.write({'host.ts': says('next')});
  repo.commit();
  await h.mods.checkUpdates();
  assert.equal(h.see()?.source?.update, 'v1.0.0');
  await h.update('hello');
  assert.equal(h.see()?.source?.follows, 'releases');
  assert.equal(await h.mods.callRpc('hello', 'say', {}), 'two');

  // A release that is taken back takes nobody back.
  repo.write({'host.ts': says('three')});
  repo.commit('v1.1.0');
  await h.update('hello');
  repo.git('tag', '-d', 'v1.1.0');
  await h.mods.checkUpdates();
  assert.equal(h.see()?.source?.update, undefined);

  // Nor does taking back all of them move anyone to unreleased code.
  repo.git('tag', '-d', 'v1.0.0');
  await h.mods.checkUpdates();
  assert.equal(h.see()?.source?.update, undefined);
  await assert.rejects(h.update('hello'), /no release any more/);
  repo.git('tag', 'v1.0.0', first);

  const url = `file://${repo.dir}`;
  const pinned = {urls: [url], name: 'x'};
  const {resolveModSource} = await import('../src/mods/mod-sources.ts');
  assert.equal(
    (await resolveModSource({...pinned, ref: first})).follows,
    'fixed',
  );

  assert.equal(
    (await resolveModSource({...pinned, ref: 'v1.0.0'})).follows,
    'fixed',
  );

  assert.equal(
    (await resolveModSource({...pinned, ref: 'main'})).follows,
    'branch',
  );

  repo.git('branch', 'feat/new');
  const linked = await resolveModSource({
    ...pinned,
    tree: 'feat/new/mods/one',
  });

  assert.deepEqual([linked.ref, linked.path], ['feat/new', 'mods/one']);
  await assert.rejects(
    resolveModSource({...pinned, ref: 'nope'}),
    /no tag, branch or full commit/,
  );
});

test('a mod made here is connected to its repository without losing anything', async t => {
  const repo = repository();
  repo.write({'mod.json': manifest(), 'host.ts': says('one')});
  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  mkdirSync(join(h.userDir, 'hello'));
  writeFileSync(join(h.userDir, 'hello', 'mod.json'), manifest());
  writeFileSync(join(h.userDir, 'hello', 'host.ts'), says('one'));
  await h.mods.refresh();
  assert.equal(h.see()?.status, 'needs-review');

  const preview = await h.install(repo.dir);
  assert.equal(preview.mods[0]?.conflict?.kind, 'connect');
  assert.equal(h.see()?.status, 'active');
  assert.equal(h.see()?.source?.name, 'werk-hello');
  assert.equal(existsSync(join(h.userDir, '.replaced')), false);

  const again = await h.mods.inspectSource(repo.dir);
  assert.equal(again.preview.mods[0]?.conflict?.kind, 'identical');

  h.mods.forgetSource('hello');
  assert.equal(h.see()?.source, undefined);
  assert.equal(h.see()?.status, 'active');
});

test("refuses another repository's mod of the same name, a git folder, and what needs a newer Werk", async t => {
  const mine = repository();
  mine.write({'mod.json': manifest(), 'host.ts': says('mine')});
  mine.commit();
  const other = repository();
  other.write({'mod.json': manifest(), 'host.ts': says('other')});
  other.commit();

  const h = await werk({appVersion: '0.1.96'});
  t.after(() => h.mods.stop());
  await h.install(mine.dir);
  const {preview} = await h.mods.inspectSource(other.dir);
  assert.match(preview.mods[0]?.blocked ?? '', /already have a mod called/);
  await assert.rejects(h.install(other.dir), /already have a mod called/);
  assert.equal(await h.mods.callRpc('hello', 'say', {}), 'mine');

  mkdirSync(join(h.userDir, 'hello', '.git'));
  await assert.rejects(h.install(mine.dir), /git repository of its own/);
  assert.ok(existsSync(join(h.userDir, 'hello', '.git')));
  rmSync(join(h.userDir, 'hello', '.git'), {recursive: true});

  mine.write({'mod.json': manifest({werk: '>=0.2.0'})});
  mine.commit();
  await assert.rejects(h.update('hello'), /Needs n8n Werk 0\.2\.0 or newer/);

  mkdirSync(join(h.userDir, 'late'));
  writeFileSync(
    join(h.userDir, 'late', 'mod.json'),
    manifest({id: 'late', werk: '>=9.0.0'}),
  );

  await h.mods.refresh();
  assert.match(h.see('late')?.error ?? '', /Needs n8n Werk 9\.0\.0/);
});

test('a script for the window is shown whole, approved with the rest, and runs', async t => {
  const repo = repository();
  const script = `// ${'x'.repeat(200_000)}\nvoid 0;`;
  repo.write({
    'mod.json': manifest({
      host: undefined,
      window: 'window.js',
      permissions: ['window.control'],
      requires: [{id: 'vim', from: 'a/werk-vim'}],
    }),
    'window.js': script,
    'src/a.ts': '',
  });

  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  const preview = await h.install(repo.dir);
  assert.equal(
    preview.mods[0]?.files.find(file => file.name === 'window.js')?.content,
    script,
  );

  assert.deepEqual(preview.mods[0]?.needs, [{id: 'vim', from: 'a/werk-vim'}]);
  assert.equal(h.see()?.status, 'active');
  assert.equal(h.mods.windowRuns().length, 1);
});

test('says plainly what went wrong', async t => {
  const h = await werk();
  t.after(() => h.mods.stop());
  await assert.rejects(
    h.mods.inspectSource(join(tempDir(), 'missing')),
    /Can’t open missing\. Check the name/,
  );

  const repo = repository();
  await assert.rejects(h.mods.inspectSource(repo.dir), /is empty/);
  repo.write({'README.md': 'nothing here'});
  repo.commit();
  await assert.rejects(h.mods.inspectSource(repo.dir), /There is no mod in/);
  repo.write({'mod.json': manifest({id: 'Not Good'})});
  repo.commit();
  await assert.rejects(h.mods.inspectSource(repo.dir), /problem in "id"/);
});

test('the code that runs is always shown, also of a kind that usually is not', async t => {
  const repo = repository();
  repo.write({
    'mod.json': manifest({host: './main.cjs'}),
    'main.cjs': 'module.exports = {onStart() {}};',
  });

  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  const {preview} = await h.mods.inspectSource(repo.dir);
  assert.ok(preview.mods[0]?.files.some(file => file.name === 'main.cjs'));
});

test('an update takes along what a mod saves as it stops', async t => {
  const repo = repository();
  const saves = `import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const at = fileURLToPath(new URL('last.json', import.meta.url));
export default {onStart() {}, onStop() { writeFileSync(at, '"bye"'); }};`;

  repo.write({'mod.json': manifest(), 'host.ts': saves});
  repo.commit('v1.0.0');
  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);
  repo.write({'host.ts': says('two')});
  repo.commit('v1.1.0');
  await h.update('hello');
  assert.equal(
    readFileSync(join(h.userDir, 'hello', 'last.json'), 'utf8'),
    '"bye"',
  );
});

test('a repository with too much in its mods is refused, and what else it holds does not count', async t => {
  const repo = repository();
  const big = 'x'.repeat(4 * 1024 * 1024);

  for (let n = 0; n < 7; n++) {
    repo.write({
      [`mods/m${n}/mod.json`]: manifest({id: `m${n}`}),
      [`mods/m${n}/host.ts`]: says('hi'),
      [`mods/m${n}/data.txt`]: big + n,
      [`other/${n}.txt`]: big + n,
    });
  }

  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  await assert.rejects(h.mods.inspectSource(repo.dir), /is too large/);
  repo.git('rm', '-rq', ...[2, 3, 4, 5, 6].map(n => `mods/m${n}`));
  repo.commit();
  const {preview} = await h.mods.inspectSource(repo.dir);
  assert.equal(preview.mods.length, 2);
});

test('adding a mod again without a version lets go of the one it stayed at', async t => {
  const repo = repository();
  repo.write({'mod.json': manifest(), 'host.ts': says('one')});
  repo.commit('v1.0.0');
  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);
  const source = h.store.record('hello')!.source!;
  h.store.updateRecord('hello', {
    source: {...source, follows: 'fixed', chosen: true},
  });

  const preview = await h.install(repo.dir);
  assert.equal(preview.mods[0]?.conflict?.kind, 'connect');
  assert.equal(h.see()?.source?.follows, 'releases');
});

test('one mod of a repository with very many is installed by its folder, and updated', async t => {
  const repo = repository();
  const files: Record<string, string> = {};

  for (let n = 0; n <= 100; n++) {
    files[`mods/m${n}/mod.json`] = manifest({id: `m${n}`});
    files[`mods/m${n}/host.ts`] = says(`${n}`);
  }

  repo.write(files);
  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  await assert.rejects(h.mods.inspectSource(repo.dir), /at most 100 mods/);

  const {readModSource} = await import('../src/mods/mod-bundle.ts');
  const {resolveModSource} = await import('../src/mods/mod-sources.ts');
  const one = async () =>
    readModSource(
      await resolveModSource({
        urls: [repo.dir],
        name: 'many',
        path: 'mods/m7',
      }),
    );

  await h.mods.applyBundle(await one(), [{id: 'm7', enable: true}]);
  repo.write({'mods/m7/host.ts': says('new')});
  repo.commit();
  await h.mods.checkUpdates();
  assert.ok(h.see('m7')?.source?.update);
  await h.update('m7');
  assert.equal(await h.mods.callRpc('m7', 'say', {}), 'new');
});

test('a branch that was chosen is let go of when the mod is added again without one', async t => {
  const repo = repository();
  repo.write({'mod.json': manifest(), 'host.ts': says('one')});
  repo.commit();
  const h = await werk();
  t.after(() => h.mods.stop());
  await h.install(repo.dir);
  const source = h.store.record('hello')!.source!;
  h.store.updateRecord('hello', {source: {...source, chosen: true}});
  const preview = await h.install(repo.dir);
  assert.equal(preview.mods[0]?.conflict?.kind, 'connect');
  assert.equal(h.store.record('hello')?.source?.chosen, false);
});
