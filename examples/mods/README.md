# Write your own mod for the window

A mod with a `window.js` runs in n8n Werk's own window: it can add keys, commands, panels and themes, and change what's
there. This page takes you from an empty folder to a working one in about 10 minutes, and has a recipe for each part.

For a sidebar panel, a page, a status pill or anything that watches threads, a mod with a `host.ts` alone is simpler and
also works on the web. Ask Werk's agent for one ([below](#let-werks-agent-write-it)).

| Example                                                                        | What it is                                                             | Good to read for                      |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------- |
| [`starter`](starter)                                                           | your prompts, a key away; the mod this page builds                     | the smallest whole mod                |
| [`themes`](themes)                                                             | Babi, Dracula, Gruvbox and One Dark, picked with a preview             | changing colours                      |
| [`palette`](palette)                                                           | a Cmd+K for threads, files and commands                                | commands, a `host.ts` beside a window |
| [`ask`](ask)                                                                   | the agent's questions, one at a time                                   | questions, a panel inside the page    |
| [`vim`](vim)                                                                   | Vim in the whole window                                                | taking every key, settings            |
| [`vim-code`](vim-code)                                                         | motions for the Vim mod: `] c`, `[ c` and `g c`                        | one mod building on another           |
| [`vim-jump`](vim-jump), [`vim-marks`](vim-marks), [`vim-objects`](vim-objects) | more plugins for the Vim mod: jump by two letters, marks, text objects | labels, places that last, selections  |

To use one of these, copy its folder into your mods folder and go on at [step 3](#3-turn-it-on).

## From an empty folder to a working mod

### 1. Find your mods folder

In n8n Werk: **Settings** → **Mods** → the **•••** button (More mod actions) → **Open mods folder**. If Settings has no
Mods, turn it on in Settings → Feature flags.

### 2. Make the mod

In that folder, make a folder `starter` with two files. (Or copy [`starter`](starter) there; these are the same files.)

`mod.json` says what it is. The folder's name, `id`, is lower case with dashes:

```json
{
  "id": "starter",
  "name": "Starter",
  "description": "Prompts you use often: Cmd+Shift+P shows them, a number writes one in the message box.",
  "icon": "list",
  "window": "window.js",
  "permissions": ["window.control"],
  "settings": [
    {
      "key": "prompts",
      "type": "string",
      "multiline": true,
      "label": "Prompts",
      "description": "One a line. The first nine have a number.",
      "default": "Explain what changed and why.\nWrite a test that fails without this change."
    }
  ]
}
```

`window.js` is what runs. `werk` is there by itself, with nothing to import:

```js
// @ts-check
/// <reference path="../.types/werk.d.ts" />

/** The panel while it's open. @type {HTMLElement | undefined} */
let panel;
let back = () => false;

// The app's own colours, corners and font, so that it fits every theme.
werk.ui.style(`.starter {
  position: absolute; inset: 96px auto auto 50%; translate: -50%; width: 420px;
  display: grid; padding: 6px; outline: none; pointer-events: auto;
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong);
  border-radius: var(--radius-card); box-shadow: var(--shadow-lg);
  font: var(--text-small-size) var(--font-sans);
}
.starter button { padding: 8px; border-radius: 6px; text-align: left; }
.starter button:hover { background: var(--color-floor-hover); }`);

function hide() {
  panel?.remove();
  if (panel && !back()) werk.focus.set('composer');
  panel = undefined;
}

function show() {
  if (panel) return hide();
  back = werk.focus.save(); // before the panel takes the keyboard
  panel = document.createElement('div');
  panel.className = 'starter';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', 'Prompts');
  const lines = String(werk.settings.get('prompts') ?? '').split('\n');

  for (const prompt of lines.filter(line => line.trim())) {
    const row = document.createElement('button');
    row.textContent = `${panel.children.length + 1}  ${prompt}`;
    row.onclick = () => (hide(), werk.composer.insert(prompt));
    panel.append(row);
  }

  // While the keyboard is in here, other mods don't get its keys.
  panel.onkeydown = event => {
    const row = /^[1-9]$/.test(event.key) && panel?.children[+event.key - 1];
    if (!row && event.key !== 'Escape') return;
    event.preventDefault(); // or the number is typed where the keyboard goes
    if (row instanceof HTMLElement) row.click();
    else hide();
  };

  werk.ui.root().append(panel);
  panel.focus();
}

werk.keys.on('Cmd+Shift+P', show);
werk.commands.register({id: 'open', title: 'Prompts: write one', run: show});
// What `werk` made goes by itself. This gives the keyboard back too.
werk.onStop(hide);
```

### 3. Turn it on

A script in the window can see and press everything in it, so none runs before you said yes to its code.

1. Settings → Mods → **•••** → **Rescan folders**. **Starter** is in the list now.
2. Click it. Its code is shown, exactly as it would run. Press **Approve and turn on**.
3. Go back to a thread and press `Cmd+Shift+P` (`Ctrl+Shift+P` on Windows and Linux). Press `1`.

The prompt is in the message box, and nothing was sent. In the command palette (`Cmd+K`) it's **Prompts: write one**.
With a file in front there's no message box, so nothing is written.

### 4. Change it

A changed `window.js` is read when you press **Rescan folders** (or start n8n Werk), and then waits for you to approve it
again. That's in the way while you work on it, so on the mod's page press **Allow changes until I quit**. From then on,
saving the file runs it at once, whoever changed it, until you quit n8n Werk.

Try it: change `width: 420px` to `width: 600px`, save, and press `Cmd+Shift+P`.

A change of `mod.json` always needs **Rescan folders**, and other `permissions` in it your approval again.

### 5. Use its setting

`settings` in `mod.json` are fields on the mod's page, under Settings → Mods. Write other prompts there and press **Save
settings**. `werk.settings.get('prompts')` has them at once, and nothing needs approving. `werk.settings.onChange` tells
you while you're showing one. The kinds are `string` (with `"multiline": true` for several lines), `number`, `boolean`
and `select`.

## When something goes wrong

**It doesn't work.** Open its page in Settings → Mods. What it threw is under **Errors in the window**, with the line, as
`werk-mod://starter/window.js:42:7`. A mistake while it starts stops the whole mod; one later stops only what ran.

**Types while you write.** The first two lines of `window.js` give an editor such as VS Code the types: it completes
`werk.` and marks what's wrong. They point at `.types/werk.d.ts` in your mods folder, which n8n Werk keeps up to date.
To check without an editor, in your mods folder:

```sh
npx -y -p typescript@5 tsc --noEmit --allowJs --strict --target es2022 starter/window.js
```

**It broke the window.** One of these always works:

- Settings → Mods: turn the mod off, or **Pause all mods**.
- Quit n8n Werk and hold **Shift** while it opens: no mod's `window.js` runs until you open it again. (On Linux, use the
  next one.)
- Start it with `--no-window-mods`, which does the same:
  - macOS: `open -a "n8n Werk" --args --no-window-mods`
  - Windows and Linux: add `--no-window-mods` after the program's name
- The window froze: after a few seconds n8n Werk asks. Choose **Reload without mods**.
- Take the mod's folder out of the mods folder.

## Recipes

Each goes in a `window.js`. What you make through `werk` is taken out when the mod stops, so it's never there twice.

### A theme

```js
werk.ui.style(`
  [data-color-mode="dark"] {
    --color-canvas: #10202b; --color-surface: #18303f; --color-floor: #0c1820;
    --color-ink: #e6f1f5; --color-muted: #9db4bf; --color-primary: #ffb454;
  }
  [data-color-mode="light"] { --color-canvas: #f3f8fa; --color-primary: #a85a00; }
`);
// Code editors and terminals read the colours only now.
werk.theme.changed();
```

The names are in `apps/desktop/src/renderer/src/styles/themes/n8n.css`; [`themes/src/variables.ts`](themes/src/variables.ts)
works all of them out from 12 colours. `werk.theme.mode()` is `'light'` or `'dark'`, and `werk.theme.onChange` tells you
when that changes.

### A key

```js
werk.keys.on('g n', () => werk.commands.run('new-thread'));
werk.keys.on('Cmd+Shift+L', () => werk.focus.set('composer'));
```

`Cmd` is Ctrl off macOS. Keys without Cmd or Ctrl, such as `g n`, aren't taken while you type. The app's own shortcuts
come first (Settings → Shortcuts). To take every key there is, as Vim does, see `werk.keys.capture` in
`.types/werk.d.ts`.

### A panel

```js
const panel = document.createElement('div');
panel.textContent = 'No approval is waiting';
panel.style.cssText = `position: absolute; right: 16px; bottom: 16px; padding: 8px 12px;
  background: var(--color-surface); color: var(--color-ink); font: 13px var(--font-sans);
  border: 1px solid var(--color-hairline-strong); border-radius: var(--radius-control);`;
werk.ui.root().append(panel);

const show = (/** @type {boolean} */ waiting) => {
  panel.textContent = waiting
    ? 'Your approval is waiting'
    : 'No approval is waiting';
};

show(werk.approvals.waiting());
werk.approvals.onChange(show);
```

- `werk.ui.root()` lies over the page and lets clicks through. Set `pointer-events: auto` on what should be clicked.
- Use the app's colours, as here, and it fits every theme.
- **While the keyboard is in your panel, other mods don't get its keys.** That holds for what is in `werk.ui.root()`. If
  you put an element elsewhere in the page, mark it: `element.dataset.werkMod = werk.mod.id`.
- A listener of your own on the whole page has to do the same for others, and be taken out:

```js
const onKeyDown = (/** @type {KeyboardEvent} */ event) => {
  if (!werk.keys.isMine(event)) return;
  if (event.key === 'F6') event.preventDefault();
};

document.addEventListener('keydown', onKeyDown);
werk.onStop(() => document.removeEventListener('keydown', onKeyDown));
```

### A palette command

```js
werk.commands.register({
  id: 'commands',
  title: 'Write what there is to run',
  keywords: 'ids list',
  run() {
    const all = werk.commands.list().map(c => `${c.id}: ${c.title}`);
    werk.composer.insert(all.join('\n'));
  },
});
```

This one is useful itself: it writes the id of every command into the message box, for `werk.commands.run(id)`. That
returns `{ok: false, reason}` when something isn't possible now. `archive-thread` and `close-tab` only run from your own
key or click, not from a timer.

### Talk to `host.ts`

`window.js` has no network and no files. A `host.ts` beside it has both. In `mod.json`, add `"host": "host.ts"`; then:

```ts
import {readdir} from 'node:fs/promises';
import {homedir} from 'node:os';

import type {HostModDefinition} from '../.types/werk.d.ts';

export default {
  onStart(ctx) {
    ctx.rpc.handle('home', () => readdir(homedir()));
  },
} satisfies HostModDefinition;
```

and in `window.js`:

```js
werk.commands.register({
  id: 'home',
  title: 'Write what is in my home folder',
  async run() {
    /** @type {string[]} */
    const files = await werk.host.call('home');
    werk.composer.insert(files.join(', '));
  },
});
```

`ctx.emit('name', data)` in `host.ts` reaches `werk.host.on('name', fn)`. Press **Rescan folders** after a change of
`host.ts` or `mod.json`.

## Let Werk's agent write it

The agent knows how mods work. Settings → Mods → **New mod**, or in any thread:

> Write me a mod with a `window.js`: `g p` opens a panel with the threads that need me. Look at the examples in
> `examples/mods` of the n8n Werk repository first. Tell me when it's ready to approve.

It can write the files and reload the mod, but not approve it: that's yours, in Settings → Mods. Allow changes there
while you work on it together. To change one you have, open its page and press **Ask n8n Werk to change it**.

## Share it

A mod is a git repository with `mod.json` at its top. Ask Werk's agent for a new one, and it makes the whole repository:
the mod, a README, a changelog, a test and a check for GitHub.

1. **Publish it.** Commit, and push it to GitHub, as a public or a private repository. Call it `werk-<name>` and give it
   the topic `werk-mod`, so that others find it.
2. **Others add it** with **Settings** → **Mods** → **Add** → **From GitHub**, and paste `owner/repo`. They see what it
   can do and its code before it runs.
3. **Release a new version.** Raise `version` in `mod.json`, say what is new in `CHANGELOG.md` under the same number, and
   push a tag such as `v1.1.0`. Werk looks once a day and shows people what is new. Nothing updates by itself.

Commit what runs: Werk never builds a mod and never installs packages for it. To work on one you have as a repository
elsewhere, use **Add** → **From a folder you work in**.

The examples here can be added the same way, each by the link to its folder on GitHub.

## Good to know

- **It's all in one file:** `.types/werk.d.ts` in your mods folder has everything `werk` can do, with comments.
- **One plain script,** 2 MB at most: no `import`, no TypeScript. The larger examples join theirs with a `build.mjs`.
- **Nothing from the network,** also no pictures and fonts, and no `eval`. Use `host.ts`.
- **Only these marks in the page stay:** `[data-nav-region="transcript"]`, `[data-nav-region="panel"]`,
  `[data-chrome="sidebar"]`, `[data-composer-input]`, `[data-nav-row]`, `[data-nav-card]`. Class names change.
- **What you add without `werk`,** such as listeners and timers, take out in `werk.onStop`.
- **`werk.storage`** keeps up to 1 MB with the mod on this computer.
- **Only in the desktop app,** for mods on the same computer.
