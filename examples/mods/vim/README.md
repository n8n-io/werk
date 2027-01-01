# Vim keys in the whole window

Normal, insert and visual mode for n8n Werk: a cursor in conversations and files, panes, tabs and threads by
keyboard, link hints, a Space menu and search. A port of [pi-vim](https://github.com/sudoish/pi-vim) (MIT).

## Install

Copy this folder to the mods folder (Settings → Mods shows where), then open Settings → Mods → Vim → Review →
**Approve and turn on**. Press `Esc` and then `j`. Turn Werk's own Vim-style navigation (Settings → Editor) off:
while it is on, this mod says so and stays off. **Vim: turn keys on or off** in Cmd+K always works.

## Keys

| Where          | Keys                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Text and files | `h j k l`, `w b e`, `0 ^ $`, `gg G`, `( )` by paragraph, `{ }` by message, counts such as `5j`, `Enter` opens what is under the cursor, `yy` copies |
| Selecting      | `v`, `V`, `o` swaps ends, `y` copies, `q` or `c` quotes into the message box, `Esc` stops                                                           |
| Search         | `/`, then `n` and `N`; lower case finds any case                                                                                                    |
| Writing        | `i a A`; `Esc` or `C-[` goes back. In a file or document editor only `C-[` does                                                                     |
| Moving         | `C-h C-j C-k C-l` between sidebar, panes, side panel and message box; `g t` `g T` tabs; `H` `L` threads; `g s` sidebar (`j k`, `Enter`)             |
| Anything       | `f` labels what you can press, `:` or `Space Space` opens the palette, `Space` your menu, `?` every key here                                        |
| Scrolling      | `C-d C-u`, `C-f C-b`, `C-e C-y`                                                                                                                     |

`C-` is Ctrl; off macOS the `C-h j k l f b` keys are Alt's. Cmd keys are never read.

## Your own keys

Settings → Mods → Vim. A change works at once, with nothing to approve. **Your own keys** holds one a line: where,
the keys, `=`, what they run, and a name for the menu if you like:

```
normal Leader z = werk:settings (Settings)
normal H = session.previous
text = = werk:split-right | werk:new-tab
```

What they run is one of the mod's actions (`src/keymap.ts`) or `werk:<command id>`; with `|` between several commands,
the first that can. **Keys to leave out** has lines such as `normal C-e`. Where: `normal`, `text`, `visual`, `rail`,
`tree`, `sheet`, `menu`, `insert`, `field`, `overlay`, `editor` or `approval`. A mistake is left out and shown beside
the mode.

Coming from a version with `VIM_SETTINGS` at the top of `window.js`? Copy yours into these fields.

## Plugins: motions of your own

A plugin is another mod with a command. It brings the keys for it too, one a line: where, the keys, the command, and a
name for the menu. They work once the plugin is approved:

```js
werk.commands.register({id: 'next', title: 'Vim: next code block', run: next});
werk.ui.root().dataset.vimKeys = 'text ] c = next (Next code block)';
```

**Your own keys** come first, then Vim's, then the plugins'. A plugin's key that is taken is left out, which is said
beside the mode. To use another key, write it in **Your own keys** as `text ] b = werk:mod:vim-code/next`; to free a key,
name it in **Keys to leave out**: one of Vim's is the plugin's then. A plugin can only name commands of its own.

`text` holds in visual mode too; `visual` is for keys that mean something only there.

When a key runs a mod's command, the page's selection is the cursor, for both sides:

- **Where it is:** `getSelection()` is collapsed on the cursor. In visual mode it's what is selected.
- **Moving it:** `getSelection().collapse(node, offset)`. In visual mode this moves the end of the selection.
- **Selecting:** `getSelection().setBaseAndExtent(…)` starts visual mode, as a text object does.
- **A count,** as in `3 ] c`, is in `document.documentElement.dataset.vimCount`.
- **Later,** such as after another letter was typed: move the selection, then `document.dispatchEvent(new Event('vim-follow'))`.
- **Saying why nothing happened:** `document.dispatchEvent(new CustomEvent('vim-note', {detail: 'No link here'}))`.

**In the code editor** only the lines in view are on the page, so there Vim lends the file as a text field, and the
selection in that is the cursor:

```js
const file = document.querySelector('textarea[data-vim-file]'); // null: use the page's selection
const next = file?.value.indexOf('TODO', file.selectionStart + 1) ?? -1;
if (next !== -1) file.setSelectionRange(next, next); // two different places select
```

`file.value` is the whole text, with edits not saved yet; writing to it changes nothing. `file.dataset.vimFile` is its
language, such as `markdown`. In visual mode the end that moves is at `selectionStart` when `selectionDirection` is
`'backward'`. The field is there while your command starts: keep it if you go on later, and then send `vim-follow`.

[`vim-code`](../vim-code) is one to copy. It works in conversations, documents and files.

## What it can't do

- A plugin can't learn a file's path, where a place in the code editor is on the screen, or change the text.
- What the app hasn't drawn isn't copied: a selection over turns far apart is refused with a note, never cut short.
- No motions inside the message box or an editor, and no cursor in diffs or web pages.
- A terminal, an embedded frame and another mod's panel keep every key. Questions of the agent are answered through `f`.
- It never presses an approval. When the app puts the keyboard on **Allow**, the mod takes it back to the
  conversation, so a stray `Enter` allows nothing: click, or `Tab` to the button.
- It finds things by Werk's page, so an update of the app can break parts of it.

## Working on it

`src/` is the source, `node build.mjs` makes `window.js`, `node --import tsx --test test/*.test.ts` tests it.
