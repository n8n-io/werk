# My palette

A Cmd+K of your own in place of Werk's. One search finds threads in every workspace, files, and commands, Werk's and
other mods'. It starts a new thread from what you typed, and learns what you use.

## Install

Copy this folder into your mods folder as `palette` (Settings → Mods shows where), then Settings → Mods →
Review My palette → "Approve and turn on". Desktop app only, on this computer.

## What you see

With nothing typed: threads that wait for you, what you pinned, recent threads, a few commands you're likely to want,
and then every command by its group. Type, and the section with the best match comes first.

| Type or press       | Only                                                    |
| ------------------- | ------------------------------------------------------- |
| `@`                 | threads and workspaces, this workspace's first          |
| `/`                 | files; with nothing typed, those changed since a commit |
| `>`                 | commands                                                |
| Tab, Shift+Tab      | the next or the previous of these                       |
| ⌫ in an empty field | everything again                                        |

The last row, **New thread**, opens one with your words in its message box. Nothing is sent until you send it.

## Keys

Cmd is Ctrl off macOS; Option (⌥) is Alt.

| Key               | Does                                                              |
| ----------------- | ----------------------------------------------------------------- |
| Cmd+K             | opens it; pressed again, takes what you typed to Werk's own       |
| Cmd+Shift+K       | opens or closes it, also from a terminal on macOS                 |
| ↑ ↓, Page Up/Down | move; Ctrl+N and Ctrl+P, or Ctrl+J and Ctrl+K, do too             |
| Enter             | open or run                                                       |
| Esc               | close, and put the keyboard back where it was                     |
| ⌥Enter            | what else can be done with the row; each has a key of its own:    |
| ⌥P                | pin or unpin a command or a thread                                |
| ⌥A                | give a command an alias: Enter saves (empty removes), Esc cancels |
| ⌥H, ⌥S            | hide a command or show it again; list hidden ones at the end      |
| ⌥I                | write a file's path in the message box                            |

Settings → Mods → My palette has **Compact**, for smaller rows.

## Ranking

An exact alias comes first, then the start of an alias, a word in the name, part of the name, a keyword, and for
commands last letters in order (`tgsb`). Among equals, commands you ran often and lately win; a run counts half after
five days. Commands that can't run now show only in a search, last, and say why. Pins, aliases, hidden commands and use
stay on this computer.

If it fails to open, Werk's own palette opens, and the error is on the mod's page in Settings.

## What it can't do

- It learns only from what you run in it, not from keys or Werk's palette.
- Commands with a list under them (›), such as Change model and Search file contents, open in Werk's palette.
- Files are those of the thread on screen. It finds that thread by the sidebar's selected row, which Werk doesn't
  promise to mods: an update could leave files out until the mod follows.
- Cmd+, opens Settings under the open palette, which stays; Esc closes it. Cmd+N, Cmd+T and Cmd+P close it.
- In a terminal, Cmd+K clears the screen as before. Off macOS a terminal keeps Ctrl+Shift+K too.

## Change it

`host.ts` lists threads and files and opens them. The rest is in `src/`: `items.ts` says what is listed and in which
order, `rank.ts` what fits, `view.ts` and `style.ts` how it looks. `node build.mjs` makes `window.js` from `src/` with the
repository's own esbuild; commit both. Tests: `node --import tsx --test test/*.test.*`.

The icons are [Lucide](https://lucide.dev/license)'s (ISC).
