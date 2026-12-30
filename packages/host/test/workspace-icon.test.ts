import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {after, test, type TestContext} from 'node:test';

import type {WorkspaceInput} from '@n8n-werk/protocol/host-api/inputs';
import sharp from 'sharp';

import type {AppContext} from '../src/app-context.ts';
import {passthroughImages} from '../src/env.ts';
import {connectInMemory, createHost} from '../src/index.ts';
import {sharpImages} from '../src/node/images.ts';
import {
  identifyNewWorkspaces,
  suggestIcon,
} from '../src/workspace-icon/find-icon.ts';
import {
  findRepoLogo,
  linkedIcons,
  rankLogos,
} from '../src/workspace-icon/repo-logo.ts';
import {testEnv} from './host-env.ts';

const dirs: string[] = [];
after(() => dirs.forEach(d => rmSync(d, {recursive: true, force: true})));

const temp = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'werk-icon-')));
  dirs.push(dir);

  return dir;
};

const svg = (mark: string, box = '0 0 16 16') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${box}"><title>${mark}</title><circle cx="8" cy="8" r="6" fill="#e44"/></svg>`;

const png = (width: number, height = width) =>
  sharp({create: {width, height, channels: 4, background: '#3b82f6'}})
    .png()
    .toBuffer();

/** A real image that can't be compressed: about 3 bytes for every pixel. */
const noise = (side: number) =>
  sharp(randomBytes(side * side * 3), {
    raw: {width: side, height: side, channels: 3},
  })
    .png()
    .toBuffer();

function put(dir: string, files: Record<string, string | Buffer>) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), {recursive: true});
    writeFileSync(join(dir, file), content);
  }
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', args, {cwd: dir, stdio: 'pipe'});

/** A repository at `dir` with `files` tracked; `origin` is its remote. */
function repo(
  dir: string,
  files: Record<string, string | Buffer>,
  origin?: string,
) {
  mkdirSync(dir, {recursive: true});
  git(dir, 'init', '-q', '-b', 'main');
  put(dir, files);
  git(dir, 'add', '-A');
  if (origin) git(dir, 'remote', 'add', 'origin', origin);

  return dir;
}

/** What an icon's data URL holds, as text. */
const decoded = (url: string | null | undefined) =>
  Buffer.from(url?.split(',')[1] ?? '', 'base64').toString();

async function until(what: string, done: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await new Promise(r => setTimeout(r, 10));
  }

  assert.fail(`Timed out waiting for ${what}`);
}

test('the logo that stands for the whole repository comes first', () => {
  // This repository's.
  assert.deepEqual(
    rankLogos([
      'apps/desktop/resources/icon.png',
      'apps/desktop/resources/icon.svg',
      'apps/desktop/src/renderer/src/assets/logo.svg',
      'docs/assets/readme-icon.svg',
    ]),
    ['apps/desktop/resources/icon.svg', 'apps/desktop/resources/icon.png'],
  );

  // An integration's icon deep in the source isn't the project's, and an .ico can't be shown.
  assert.deepEqual(
    rankLogos([
      'docs/public/favicon.png',
      'public/apple-touch-icon.png',
      'public/favicon.ico',
      'public/favicon.png',
      'src/apps/linear/icon.svg',
    ]),
    [
      'public/apple-touch-icon.png',
      'public/favicon.png',
      'docs/public/favicon.png',
    ],
  );

  assert.deepEqual(
    rankLogos([
      'apps/admin/public/icon.svg',
      'apps/web/public/Logo.PNG',
      'packages/button/icon.svg',
      'packages/desktop/build/icon.png',
      'website/art/favicon.svg',
    ]),
    [
      'packages/desktop/build/icon.png',
      'apps/web/public/Logo.PNG',
      'apps/admin/public/icon.svg',
    ],
  );
});

test("a page's icon links lead to files of the repository only", () => {
  const html = `
    <!-- <link rel="icon" href="/old.png"> --><!-- <!-- <link rel="icon" href="/older.png"> -->
    <link rel="stylesheet" href="/style.css">
    <link rel="icon" href="https://cdn.example.com/a.png">
    <link rel="icon" href="data:image/png;base64,AAAA">
    <link rel="icon" type="image/svg+xml" href="/vite.svg">
    <link rel='shortcut icon' href='%PUBLIC_URL%/brand/mark.png?v=2'>`;

  assert.deepEqual(linkedIcons(html, 'src/index.html'), [
    'src/brand/mark.png',
    'public/brand/mark.png',
    'static/brand/mark.png',
    'brand/mark.png',
  ]);
});

test('a logo is scaled down, and an SVG is kept as it is', async () => {
  const big = repo(temp(), {'assets/logo.png': await png(1024)});
  const url = await findRepoLogo(big, sharpImages);
  const {width} = await sharp(
    Buffer.from(url!.split(',')[1]!, 'base64'),
  ).metadata();

  assert.equal(width, 128);

  const vector = repo(temp(), {
    'apps/desktop/resources/icon.svg': svg('mine'),
  });

  assert.match(decoded(await findRepoLogo(vector, sharpImages)), /mine/);
});

test('a logo that would not show well is passed over for the next one', async () => {
  const good = {'public/favicon.svg': svg('good')};

  for (const [why, files] of Object.entries<Record<string, string | Buffer>>({
    'a wide wordmark': {'logo.png': await png(400, 80)},
    'a wide vector': {'logo.svg': svg('wide', '0 0 400 80')},
    'a dot': {'icon.png': await png(1)},
    'the page color': {
      'icon.svg': svg('mono').replace('#e44', 'currentColor'),
    },
    'no namespace': {'icon.svg': '<svg viewBox="0 0 16 16"></svg>'},
    'not an image': {'icon.png': 'version https://git-lfs.github.com/spec/v1'},
    'a cut off image': {'icon.png': (await png(64)).subarray(0, 60)},
    'a huge file': {'icon.png': await noise(1000)},
    'a huge vector': {
      'icon.svg': svg('x'.repeat(200_000)),
    },
  })) {
    const dir = repo(temp(), {...files, ...good});
    for (const images of [sharpImages, passthroughImages])
      assert.match(decoded(await findRepoLogo(dir, images)), /good/, why);
    rmSync(join(dir, 'public'), {recursive: true});
    assert.equal(await findRepoLogo(dir, sharpImages), null, why);
  }
});

test('a file made to be slow to read does not hold up the host', async () => {
  const fill = (text: string, size: number) =>
    text.repeat(Math.ceil(size / text.length)).slice(0, size);

  for (const junk of ['<!--', '<svg ', '<link ', '?', ' viewBox="1']) {
    // As large as each may be and still be looked into.
    const dir = repo(temp(), {
      'icon.svg': `<svg xmlns="http://www.w3.org/2000/svg" ${fill(junk, 140_000)}`,
      'index.html': `<link rel="icon" href="${fill(junk, 250_000)}\n">`,
    });

    const started = performance.now();
    assert.equal(await findRepoLogo(dir, passthroughImages), null);
    assert.ok(performance.now() - started < 1000, junk);
  }
});

test('a logo under its own name is found through the page that links to it', async () => {
  const dir = repo(temp(), {
    'index.html': '<link rel="icon" href="/acme.svg">',
    'public/acme.svg': svg('acme'),
  });

  assert.match(decoded(await findRepoLogo(dir, passthroughImages)), /acme/);
});

test('nothing is read through a link that leads out of the repository', async t => {
  const outside = temp();
  put(outside, {
    'secret.svg': svg('secret'),
    'index.html': '<link rel="icon" href="/inside.svg">',
  });

  const dir = temp();

  try {
    symlinkSync(join(outside, 'secret.svg'), join(dir, 'icon.svg'));
    symlinkSync(join(outside, 'index.html'), join(dir, 'index.html'));
  } catch {
    return t.skip('needs permission to make symlinks');
  }

  // Neither by a link's target, nor by a path that climbs out.
  repo(dir, {
    'inside.svg': svg('inside'),
    'src/index.html': `<link rel="icon" href="../../${outside.split(/[\\/]/).at(-1)}/secret.svg">`,
  });

  assert.equal(await findRepoLogo(dir, passthroughImages), null);

  // A link that stays inside is fine.
  symlinkSync(join(dir, 'inside.svg'), join(dir, 'logo.svg'));
  git(dir, 'add', '-A');
  assert.match(decoded(await findRepoLogo(dir, passthroughImages)), /inside/);
});

test('files git does not track are not searched', async () => {
  const dir = repo(temp(), {'.gitignore': 'build\n', 'README.md': '# Hi\n'});
  put(dir, {'build/icon.svg': svg('output')});
  assert.equal(await findRepoLogo(dir, passthroughImages), null);
});

/** A host whose requests to GitHub are answered by `answer`, with the addresses asked for in `asked`. */
async function hostWith(
  t: TestContext,
  answer: (url: string, init?: RequestInit) => Response | Promise<Response>,
  env: {cloudOnly?: boolean} = {},
) {
  const home = temp();
  const asked: string[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      asked.push(url);

      return answer(url, init);
    },
  );

  const host = await createHost({
    env: {...testEnv(join(home, 'data')), homeDir: home, ...env},
    loadCatalog: false,
  });

  // Tests keep the host offline, which would keep it from asking GitHub too.
  host.context.catalogPolicy = 'on-demand';

  const client = connectInMemory(
    host.dispatcher(() => ({}) as never),
    host.events,
  );

  t.after(async () => {
    client.close();
    await host.dispose(100);
  });

  const {store} = host.context;
  const icon = (name: string) =>
    store.workspaces.find(w => w.name === name)?.icon;

  /** Waits until the look for `name`'s icon is over, whatever came of it. */
  const settled = (name: string) =>
    until(`${name}'s icon`, () => {
      const workspace = store.workspaces.find(w => w.name === name);

      return !!workspace && !store.awaitsIcon(workspace.id);
    });

  const create = async (
    name: string,
    dir: string,
    more: Partial<WorkspaceInput> = {},
  ) => {
    await client.invoke('createWorkspace', {
      name,
      sources: [{kind: 'folder', path: dir}],
      ...more,
    });

    return store.workspaces.find(w => w.name === name)!;
  };

  return {home, host, client, asked, icon, settled, create};
}

const picture = async () => new Response(new Uint8Array(await png(128)));

test('importing gives each workspace its logo, else its owner’s picture, else a random icon', async t => {
  let answer!: () => void;
  const answered = new Promise<void>(r => (answer = r));
  const {home, client, asked, icon, settled} = await hostWith(t, async () => {
    await answered;

    return picture();
  });

  const at = (name: string) => join(home, 'Projects', name);
  const origin = (name: string) => `git@github.com:acme/${name}.git`;
  const logo = {'public/favicon.svg': svg('own logo')};
  repo(at('with-logo'), logo, origin('with-logo'));
  repo(at('no-logo'), {'README.md': 'x'}, origin('no-logo'));
  repo(at('same-owner'), {'README.md': 'x'}, origin('same-owner'));
  repo(at('elsewhere'), {'README.md': 'x'}, 'git@git.acme.dev:acme/x.git');
  repo(at('no-remote'), {'README.md': 'x'});
  mkdirSync(at('plain'));
  put(at('plain'), logo);
  const names = [
    'with-logo',
    'no-logo',
    'same-owner',
    'elsewhere',
    'no-remote',
    'plain',
  ];

  put(home, {
    '.claude.json': JSON.stringify({
      projects: Object.fromEntries(names.map(n => [at(n), {}])),
    }),
  });

  // The import is over before GitHub answers.
  const result = await client.invoke('runImport', {
    connections: [],
    projects: names.map(at),
    skills: [],
  });

  assert.deepEqual([result.projects, result.problems], [names.length, []]);

  // Windows see the default icon meanwhile, never a random one that then turns into another.
  const shown = async (name: string) =>
    (await client.invoke('getAppState')).workspaces.find(w => w.name === name)
      ?.icon;

  for (const name of ['no-logo', 'same-owner'])
    assert.equal(await shown(name), undefined, name);

  const started = Object.fromEntries(names.map(n => [n, icon(n)]));

  for (const name of names) {
    assert.ok(started[name]?.glyph, name);
    assert.equal(started[name]?.image, undefined, name);
  }

  answer();
  await Promise.all(names.map(settled));
  assert.match(decoded(icon('with-logo')?.image), /own logo/);

  for (const name of ['no-logo', 'same-owner'])
    assert.match(icon(name)?.image ?? '', /^data:image\/png;base64,/, name);
  for (const name of ['elsewhere', 'no-remote', 'plain'])
    assert.deepEqual(icon(name), started[name], name);

  // One owner's picture, asked for once.
  assert.deepEqual(asked, ['https://github.com/acme.png?size=128']);
  for (const name of names) assert.deepEqual(await shown(name), icon(name));
});

test('every way of not getting a picture leaves the random icon', async t => {
  // Requests that hang are given up on; sooner here than in the app.
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', () => timeout(50));

  const answers: Record<
    string,
    (signal: AbortSignal) => Response | Promise<Response>
  > = {
    offline: () => Promise.reject(new TypeError('fetch failed')),
    slow: signal =>
      new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      ),
    missing: () => new Response('Not Found', {status: 404}),
    'a-page': () => new Response('<html>Sign in to the network</html>'),
    huge: () => new Response(new Uint8Array(600 * 1024)),
    'cut-off': async () =>
      new Response(new Uint8Array((await png(128)).subarray(0, 60))),
    empty: () => new Response(null),
  };

  const {home, asked, create, icon, settled} = await hostWith(
    t,
    (url, init) => {
      return answers[/com\/(.+)\.png/.exec(url)![1]!]!(init!.signal!);
    },
  );

  for (const owner of Object.keys(answers)) {
    const dir = repo(
      join(home, owner),
      {'README.md': 'x'},
      `https://github.com/${owner}/x`,
    );

    await create(owner, dir);
    await settled(owner);
    assert.ok(icon(owner)?.glyph, owner);
    assert.equal(icon(owner)?.image, undefined, owner);
  }

  assert.deepEqual(
    asked.map(url => /com\/(.+)\.png/.exec(url)?.[1]),
    Object.keys(answers),
  );
});

test('an icon the user picked is never replaced', async t => {
  let answer!: () => void;
  let answered = new Promise<void>(r => (answer = r));
  const {home, client, asked, create, icon, settled} = await hostWith(
    t,
    async () => {
      await answered;

      return picture();
    },
  );

  const dir = repo(join(home, 'x'), {}, 'https://github.com/acme/x');
  const sources = [{kind: 'folder' as const, path: dir}];
  const mine = {glyph: 'rocket', color: 'blue' as const};

  // Picked, or reset to the default, in the form that makes the workspace.
  await create('picked', dir, {icon: mine});
  await create('default', dir, {icon: null});
  await settled('picked');
  await settled('default');
  assert.deepEqual(icon('picked'), mine);
  assert.equal(icon('default'), undefined);
  assert.deepEqual(asked, []);

  // Picked while the picture downloads: another icon, none, or the very one it would fall back to.
  for (const name of ['another', 'none', 'same']) {
    answered = new Promise<void>(r => (answer = r));
    asked.length = 0;
    const {id} = await create(name, dir);
    const pick = {another: mine, none: null, same: icon(name)!}[name];
    await until('the request', () => asked.length === 1);
    await client.invoke('updateWorkspace', id, {name, sources, icon: pick});
    answer();
    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(icon(name), pick ?? undefined, name);
  }

  // A change to something else meanwhile isn't a pick.
  answered = new Promise<void>(r => (answer = r));
  asked.length = 0;
  const {id} = await create('before', dir);
  await until('the request', () => asked.length === 1);
  await client.invoke('updateWorkspace', id, {name: 'renamed', sources});
  answer();
  await settled('renamed');
  assert.ok(icon('renamed')?.image);
});

test('a pick made in another copy of the app on the same data is kept', async t => {
  let answer!: () => void;
  const answered = new Promise<void>(r => (answer = r));
  const {home, host, asked, create, icon, settled} = await hostWith(
    t,
    async () => {
      await answered;

      return picture();
    },
  );

  const dir = repo(join(home, 'x'), {}, 'https://github.com/acme/x');
  const {id} = await create('shared', dir);
  await until('the request', () => asked.length === 1);
  // As a refresh from disk brings it in: the saved icon changes without a call here.
  host.context.store.workspace(id)!.icon = {glyph: 'rocket', color: 'blue'};
  answer();
  await settled('shared');
  assert.deepEqual(icon('shared'), {glyph: 'rocket', color: 'blue'});
});

test('a fork that kept its name shows the original’s owner; a renamed one its own', async t => {
  const {home, asked, create, settled} = await hostWith(t, picture);

  for (const [name, upstream] of [
    ['api', 'https://github.com/acme/API.git'],
    ['my-api', 'https://github.com/acme/api.git'],
    ['mirror', 'https://git.acme.dev/acme/mirror.git'],
  ] as const) {
    const dir = repo(join(home, name), {}, `git@github.com:sam/${name}.git`);
    git(dir, 'remote', 'add', 'upstream', upstream);
    await create(name, dir);
    await settled(name);
  }

  assert.deepEqual(
    asked.map(url => /com\/(.+)\.png/.exec(url)?.[1]),
    ['acme', 'sam', 'sam'],
  );
});

test('a workspace that is a repository with no folder here, as in the cloud, gets the owner’s picture', async t => {
  const {host, asked} = await hostWith(t, picture);
  const {store} = host.context;
  const {id} = store.createWorkspace(
    {
      name: 'api',
      sources: [
        {kind: 'repo', url: 'https://user:tok3n@github.com/acme/api.git'},
      ],
    },
    {findsIcon: true},
  );

  await identifyNewWorkspaces(host.context, [id]);
  assert.ok(store.workspace(id)?.icon?.image);
  assert.deepEqual(asked, ['https://github.com/acme.png?size=128']);
});

test('the form is told the icon a workspace would get, before there is one', async t => {
  const {home, host, client, asked, create, icon, settled} = await hostWith(
    t,
    picture,
  );

  const suggest = (path: string) =>
    client.invoke('suggestWorkspaceIcon', {kind: 'folder', path});

  const github = 'https://github.com/acme/x';
  const logo = {'icon.svg': svg('own logo')};
  const withLogo = repo(join(home, 'with-logo'), logo, github);
  const without = repo(join(home, 'without'), {'README.md': 'x'}, github);
  const plain = join(home, 'plain');
  put(plain, logo);

  assert.match(decoded(await suggest(withLogo)), /own logo/);
  assert.deepEqual(asked, []);
  assert.match((await suggest(without)) ?? '', /^data:image\/png/);
  assert.match(
    (await client.invoke('suggestWorkspaceIcon', {
      kind: 'repo',
      url: 'git@github.com:acme/x.git',
    })) ?? '',
    /^data:image\/png/,
  );

  assert.equal(await suggest(plain), null);
  assert.equal(await suggest(join(home, 'gone')), null);
  assert.equal(host.context.store.workspaces.length, 0);

  // The same one it gets when it's made without the form.
  await create('made', withLogo);
  await settled('made');
  assert.equal(icon('made')?.image, await suggest(withLogo));

  // A server looks in folders inside its root only, and a cloud host in none.
  const from = (env: object) =>
    suggestIcon(
      {
        env: {...host.context.env, ...env},
        settings: host.context.settings,
        catalogPolicy: 'on-demand',
      } as AppContext,
      {kind: 'folder', path: withLogo},
    );

  assert.ok(await from({foldersRoot: home}));
  assert.equal(await from({foldersRoot: plain}), null);
  assert.equal(await from({cloudOnly: true}), null);
});

test('a link inside a server’s folder root does not lead the look out of it', async t => {
  const {home, host} = await hostWith(t, picture);
  const root = join(home, 'root');
  const outside = repo(
    join(home, 'outside'),
    {'sub/x': 'x'},
    'https://github.com/acme/x',
  );

  mkdirSync(root);

  try {
    symlinkSync(join(outside, 'sub'), join(root, 'link'));
  } catch {
    return t.skip('needs permission to make symlinks');
  }

  const ctx = {
    env: {...host.context.env, foldersRoot: root},
    settings: host.context.settings,
  } as AppContext;

  // By the link itself, and by going up from where it leads.
  for (const path of [`${root}/link`, `${root}/link/..`])
    assert.equal(await suggestIcon(ctx, {kind: 'folder', path}), null, path);
});

test('GitHub is not asked with internet access blocked, or by a host kept offline', async t => {
  const {home, host, asked, create, icon, settled} = await hostWith(t, picture);
  const dir = repo(join(home, 'x'), {}, 'https://github.com/acme/x');

  host.context.settings.update({network: 'off'});
  await create('blocked', dir);
  await settled('blocked');

  host.context.settings.update({network: 'full'});
  host.context.catalogPolicy = 'offline';
  await create('offline', dir);
  await settled('offline');

  assert.deepEqual(asked, []);
  assert.equal(icon('blocked')?.image, undefined);
  assert.equal(icon('offline')?.image, undefined);
});
