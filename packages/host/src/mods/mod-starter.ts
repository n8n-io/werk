/** What a new mod starts with: a panel and a command, or a script in the app's window. */
export type ModStarter = 'host' | 'window';

interface NewMod {
  id: string;
  name: string;
  description: string;
  starter: ModStarter;
}

/** The files of a new mod's repository, by path: a mod that runs, and what it takes to share it. */
export function starterFiles(
  mod: NewMod,
  appVersion?: string,
): Record<string, string> {
  const version = /^\d+\.\d+\.\d+/.exec(appVersion ?? '')?.[0];
  const json = (value: unknown): string =>
    `${JSON.stringify(value, null, 2)}\n`;

  return {
    'mod.json': json({
      id: mod.id,
      name: mod.name,
      description: mod.description,
      icon: 'blocks',
      version: '0.1.0',
      ...(version ? {werk: `>=${version}`} : {}),
      ...(mod.starter === 'window'
        ? {window: 'window.js', permissions: ['window.control']}
        : {host: 'host.ts', permissions: ['ui.slots']}),
    }),
    ...(mod.starter === 'window'
      ? {'window.js': windowScript(mod)}
      : {'host.ts': hostScript(mod)}),
    'README.md': readme(mod),
    'CHANGELOG.md':
      '# Changelog\n\nn8n Werk shows people what is new here before they update.\n\n## [0.1.0]\n\n- The first version\n',
    LICENSE: license(mod),
    'package.json': json({
      name: `werk-${mod.id}`,
      private: true,
      type: 'module',
      license: 'MIT',
      engines: {node: '>=24'},
      scripts: {test: 'node --test'},
    }),
    '.gitignore':
      'node_modules/\n.DS_Store\n# n8n Werk writes these beside a mod.\n.types/\n.n8n-werk-mod-cache-*\n',
    'test/mod.test.mjs': CHECK,
    '.github/workflows/check.yml': WORKFLOW,
  };
}

const hostScript = (
  mod: NewMod,
): string => `import type {HostModDefinition} from './.types/werk.d.ts';

export default {
  onStart(ctx) {
    const count = () => ctx.storage.get<number>('count') ?? 0;

    ctx.rpc.handle('add', () => {
      ctx.storage.set('count', count() + 1);
      ctx.emit('changed');
    });

    ctx.ui.registerPanel({
      id: 'main',
      title: ${JSON.stringify(mod.name)},
      icon: 'blocks',
      render: () => ({
        title: ${JSON.stringify(mod.name)},
        spec: {
          root: 'stack',
          elements: {
            stack: {type: 'Stack', props: {}, children: ['stats', 'add']},
            stats: {
              type: 'Stats',
              props: {items: [{label: 'Presses', value: String(count())}]},
            },
            add: {
              type: 'Button',
              props: {label: 'Press me'},
              on: {press: {action: 'rpc', params: {method: 'add'}}},
            },
          },
        },
      }),
    });

    ctx.ui.registerCommand({
      id: 'open',
      title: ${JSON.stringify(`Open ${mod.name}`)},
      icon: 'blocks',
      run: () => ctx.ui.openPanel('main'),
    });
  },
} satisfies HostModDefinition;
`;

const windowScript = (mod: NewMod): string => `// @ts-check
/// <reference path="./.types/werk.d.ts" />

// Runs in the app's window. What is registered through "werk" goes by itself when the mod stops.
werk.ui.style(\`.${mod.id} {
  position: absolute; right: 16px; bottom: 16px; padding: 8px 12px;
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-radius: var(--radius-control);
  font: var(--text-small-size) var(--font-sans); box-shadow: var(--shadow-lg);
}\`);

const note = document.createElement('div');
note.className = ${JSON.stringify(mod.id)};
note.textContent = ${JSON.stringify(`${mod.name} is here`)};
note.hidden = true;
werk.ui.root().append(note);

werk.commands.register({
  id: 'toggle',
  title: ${JSON.stringify(`Show or hide ${mod.name}`)},
  run: () => {
    note.hidden = !note.hidden;
  },
});
`;

const readme = (mod: NewMod): string => `# ${mod.name}

${mod.description}

A mod for [n8n Werk](https://github.com/n8n-io/werk).

## Install

In n8n Werk, open **Settings → Mods → Add → From GitHub** and paste:

\`\`\`text
you/werk-${mod.id}
\`\`\`

You see what it does and its code before it runs, and its updates after that.

## Work on it

1. Clone this repository. In n8n Werk, open **Settings → Mods → Add → From a folder** and pick it.
2. Approve it with **Approve and allow changes until I quit**.
3. Change something, then choose **Rescan folders** in the ••• menu of Mods, or ask n8n Werk's agent to reload it.

\`npm test\` checks that n8n Werk can read it. Nothing has to be installed for that.

## Release it

1. Raise \`version\` in \`mod.json\`, and say what is new in \`CHANGELOG.md\` under the same number.
2. Commit, tag it and push both: \`git tag v0.1.0 && git push --follow-tags origin main v0.1.0\`

People get the newest tag such as \`v0.1.0\`. Without one they get the newest commit.

n8n Werk never builds a mod and never installs packages for it. So commit what runs, also when you build it from other
files: put the build in \`build.mjs\`, and \`npm test\` checks that what you committed is what it makes.

Give the repository the topic \`werk-mod\` on GitHub, so that others can find it.
`;

const license = (mod: NewMod): string => `MIT License

Copyright (c) ${new Date().getFullYear()} the authors of ${mod.name}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

const WORKFLOW = `name: Check

on:
  push:
    branches: [main]
    tags: ['v*']
  pull_request:

permissions:
  contents: read

jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: if [ -f package-lock.json ]; then npm ci --ignore-scripts; fi
      - run: npm test
`;

/** The same in every mod's repository, so nothing in it is about one mod. */
const CHECK = `// Checks that n8n Werk can read and run this repository as it is committed. Put your own tests beside it.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {Script} from 'node:vm';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const mod = JSON.parse(read('mod.json'));

test('mod.json says what it is and names files that are here', () => {
  assert.match(mod.id, /^[a-z0-9][a-z0-9-]{0,63}$/);
  assert.ok(mod.name && mod.name.length <= 80, 'a name of at most 80 characters');
  assert.ok(
    mod.description && mod.description.length <= 240,
    'a description of at most 240 characters',
  );
  assert.match(mod.version, /^\\d+\\.\\d+\\.\\d+$/);
  if (mod.werk) assert.match(mod.werk, /^>=\\d+\\.\\d+\\.\\d+$/);
  assert.ok(mod.host || mod.window, 'a "host" or a "window"');

  for (const file of [mod.host, mod.window].filter(Boolean))
    assert.ok(existsSync(new URL(file, root)), file);

  if (mod.window) assert.ok(mod.permissions?.includes('window.control'));
});

test('the changelog and the tag are about this version', () => {
  const newest = /^## \\[?v?([\\d.]+)/m.exec(read('CHANGELOG.md'))?.[1];
  assert.equal(newest, mod.version);
  if (process.env.GITHUB_REF_TYPE === 'tag')
    assert.equal(process.env.GITHUB_REF_NAME, \`v\${mod.version}\`);
});

test('what runs is what the build makes', {skip: !existsSync(new URL('build.mjs', root))}, () => {
  const files = [mod.host, mod.window].filter(Boolean);
  const before = files.map(read);
  execFileSync(process.execPath, ['build.mjs'], {cwd: fileURLToPath(root)});
  assert.ok(
    files.every((file, i) => read(file) === before[i]),
    'run "node build.mjs" and commit what it makes',
  );
});

test('the script for the window is one plain script', {skip: !mod.window}, () => {
  const text = read(mod.window);
  assert.ok(Buffer.byteLength(text) <= 2 * 1024 * 1024, 'at most 2 MB');
  new Script(text, {filename: mod.window});
});

test('the host loads', {skip: !mod.host}, async () => {
  const {default: host} = await import(new URL(mod.host, root));
  assert.equal(typeof host?.onStart, 'function');
});
`;
