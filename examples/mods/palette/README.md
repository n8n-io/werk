# My palette

A command palette of your own in place of Werk's Cmd+K: compact, with pinned, recent and all commands, aliases,
hidden commands, and a ranking that learns what you run. It lists Werk's commands and other mods'.

Screenshot (not committed): `screenshot.png`, the open palette with a pinned command and an alias.

## Install

Copy this folder into your mods folder as `palette` (Settings → Mods shows where), then Settings → Mods →
Review My palette → "Approve and turn on". Desktop app only, on this computer. `window.js` is all that runs.

## Keys

Cmd is Ctrl off macOS; Option (⌥) is Alt.

| Key               | Does                                                                                         |
| ----------------- | -------------------------------------------------------------------------------------------- |
| Cmd+K             | opens it; pressed again, takes what you typed to Werk's own palette (threads, files, models) |
| Cmd+Shift+K       | opens or closes it, also from a terminal on macOS                                            |
| ↑ ↓, Page Up/Down | move                                                                                         |
| Enter             | run                                                                                          |
| Esc               | close, and put the keyboard back where it was                                                |
| ⌥P                | pin or unpin                                                                                 |
| ⌥H                | hide, or show again                                                                          |
| ⌥S                | list hidden commands, at the end                                                             |
| ⌥A                | give an alias: type it, Enter saves (empty removes), Esc cancels                             |

## Ranking

An exact alias comes first, then the start of an alias, a word in the name, part of the name, a keyword, and last
letters in order. Among equals, what you ran often and lately wins; a run counts half after five days.
Commands that can't run now come last and say why. Pins, aliases, hidden commands and use stay on this computer.

If it fails to open, Werk's own palette opens, and the error is on the mod's page in Settings.

## What it can't do

- It learns only from what you run in it, not from keys or Werk's palette.
- No threads, files or models: press Cmd+K again, and what you typed goes with you.
- Commands with a list under them (Browse files, for one) open in Werk's palette.
- Cmd+, opens Settings under the open palette, which stays; Esc closes it. Cmd+N, Cmd+T and Cmd+P close it.
- In a terminal, Cmd+K clears the screen as before. Off macOS a terminal keeps Ctrl+Shift+K too.

## Change it

The code is in `src/`. `node build.mjs` makes `window.js` with the repository's own esbuild; commit both.
Tests: `node --import tsx --test test/*.test.*`.
