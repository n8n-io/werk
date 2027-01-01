import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, it} from 'node:test';

import mod, {findFiles} from '../host';

const root = mkdtempSync(join(tmpdir(), 'palette-'));
after(() => rmSync(root, {recursive: true, force: true}));

const write = (dir: string, path: string, text = '') => {
  mkdirSync(join(root, dir, path, '..'), {recursive: true});
  writeFileSync(join(root, dir, path), text);
};

/** What it registers, called as the window does. */
function start(dirs: string[]) {
  const handlers = new Map<string, (payload: unknown) => unknown>();
  const open: string[] = [];
  const drafts: unknown[] = [];
  mod.onStart({
    rpc: {
      handle: (
        name: string,
        fn: (payload: unknown) => unknown,
        options?: {peopleOnly?: boolean},
      ) => {
        assert.equal(options?.peopleOnly, true, name);
        handlers.set(name, fn);
      },
    },
    threads: {
      workspaceDirs: () => dirs.map(name => ({name, path: join(root, name)})),
      draft: async (input: unknown) => void drafts.push(input),
    },
    workspace: {
      workspaces: () => [{id: 'shop', name: 'storefront', dirs: []}],
      threads: () => [
        {id: 'a', workspaceId: 'shop', updatedAt: 1},
        {id: 'bot', workspaceId: 'bots', updatedAt: 3},
        {id: 'b', workspaceId: 'shop', updatedAt: 2},
      ],
    },
    ui: {openFile: async (path: string) => void open.push(path)},
  } as never);

  return {
    ask: async (name: string, payload?: unknown) =>
      handlers.get(name)?.(payload),
    open,
    drafts,
  };
}

it('has threads last used first, without the bots’ own', async () => {
  const {threads} = (await start([]).ask('everything')) as {
    threads: {id: string}[];
  };

  assert.deepEqual(
    threads.map(t => t.id),
    ['b', 'a'],
  );
});

const gitIn =
  (dir: string) =>
  (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@t',
        '-C',
        join(root, dir),
        ...args,
      ],
      {stdio: 'ignore'},
    );

it('starts a thread beside the one on screen, or where an unsent one would', async () => {
  const {ask, drafts} = start([]);
  await ask('draft', {prompt: 'Hi', thread: 'a'});
  await ask('draft', {prompt: 'Hi', thread: 'new:shop:local'});
  await ask('draft', {prompt: 'Hi', thread: 'new:shop:tree/a'});
  await ask('draft', {prompt: 'Hi'});

  assert.deepEqual(drafts, [
    {prompt: 'Hi', threadId: 'a'},
    {prompt: 'Hi', workspaceId: 'shop'},
    {prompt: 'Hi', workspaceId: 'shop'},
    {prompt: 'Hi'},
  ]);
});

it('has every file as changed before the first commit, and none removed with git', async () => {
  const git = gitIn('fresh');
  const changed = () => start(['fresh']).ask('files', {thread: 't', query: ''});
  write('fresh', 'staged.ts', 'a');
  git('init');
  git('add', '.');
  write('fresh', 'new.ts', 'b');
  assert.deepEqual(await changed(), ['staged.ts', 'new.ts']);

  git('add', '.');
  git('commit', '-m', 'first', '--no-gpg-sign');
  git('rm', 'staged.ts');
  write('fresh', 'new.ts', 'c');
  assert.deepEqual(await changed(), ['new.ts']);
});

it('finds files as git sees them, and the changed ones with nothing typed', async () => {
  const git = gitIn('repo');

  write('repo', '.gitignore', 'out/\n');
  write('repo', 'src/cart.ts', 'a');
  write('repo', 'src/gone cart.ts', 'a');
  write('repo', 'out/cart.js');
  git('init');
  git('add', '.');
  git('commit', '-m', 'first', '--no-gpg-sign');
  write('repo', 'src/cart.ts', 'b');
  write('repo', 'new.ts');
  rmSync(join(root, 'repo/src/gone cart.ts'));
  const {ask} = start(['repo']);
  assert.deepEqual(await ask('files', {thread: 't', query: 'cart'}), [
    'src/cart.ts',
  ]);

  assert.deepEqual(await ask('files', {thread: 't', query: ''}), [
    'src/cart.ts',
    'new.ts',
  ]);

  assert.deepEqual(await ask('files', {query: 'cart'}), []);
});

it('names the folder first when there are several, one without git too', async () => {
  write('plain', 'docs/cart.md');
  write('plain', 'node_modules/cart/index.js');
  const found = await start(['repo', 'plain']).ask('files', {
    thread: 't',
    query: 'cart',
  });

  assert.deepEqual(found, ['repo/src/cart.ts', 'plain/docs/cart.md']);
});

it('puts the file’s own name before its folders', () => {
  const paths = [
    'cart/index.ts',
    'src/shopping-cart.ts',
    'src/cart.ts',
    'other.ts',
  ];

  assert.deepEqual(findFiles(paths, 'Cart', 9), [
    'src/cart.ts',
    'src/shopping-cart.ts',
    'cart/index.ts',
  ]);

  assert.deepEqual(findFiles(paths, 'src cart.ts', 1), ['src/cart.ts']);
});
