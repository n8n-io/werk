# Vim marks

A plugin for the [Vim mod](../vim): `m` and a letter remembers the place under the cursor, `'` and the same letter
goes back, as in Vim. A lower case letter is the thread's own. An upper case one is found from any thread, which is
opened first.

![The list of marks over a conversation](marks.png)

## Install

Install the Vim mod first. Then copy this folder to your mods folder (Settings → Mods shows where), and approve it in
Settings → Mods → **Vim: marks**. `m` sets a mark, `'` goes to one, and `Space '` lists them. They also work while you select.

## Keys

| Keys              | What they do                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| `m` then a letter | Marks the line and column under the cursor                                                        |
| `'` then a letter | Goes to the mark; while selecting, the selection goes on to it                                    |
| `'` then `'`      | Goes back to where the last jump was made from                                                    |
| `Space '`         | Lists this thread's marks and the upper case ones: `j k`, `Enter` goes, `d` or `x` deletes, `Esc` |

The list is also **Marks: show and delete** in Cmd+K. A mark is set only by its key: Cmd+K has no cursor. `Esc` gives up after `m` or `'`. A count means nothing here.

Marks are kept over restarts, on this computer. A mark is found again by its turn and its line's words, also when more
was said since, or its paragraph went on. When the line was changed or removed, it says that the place is gone.

## What it can't do

- Only in conversations: not in files, diffs, documents or web pages. A bot's chat has no marks.
- It knows the thread by the sidebar's row, which is there also while the sidebar is hidden or its group folded.
  Where a conversation has no row, it says so and sets no mark.
- An upper case mark's thread is opened by that row too. Without one, such as in another workspace, the palette opens
  with the title typed: pick the thread and press `Enter`. Threads with the same title look alike there.
- Far from where a selection began, the app no longer draws its start, and the selection ends there.
- On a layout where `'` is a dead key (US International), the Vim mod doesn't see it: give `jump` another key.

## Working on it

`src/` is the source, `node build.mjs` makes `window.js`, `node --import tsx --test test/*.test.*` tests it.
