# Ask

When the agent asks you something, a panel above the message box takes you through it one question at a time.

![The panel above the message box](screenshot.png)

## Install

Copy `mod.json` and `window.js` into a folder `ask` in your mods folder
(on a Mac, `~/Library/Application Support/n8n Werk/mods/ask/`). Then **Settings → Mods → Review → Approve and turn
on**. It runs in the desktop app only, for threads on this computer.

## Use

One choice, several, yes or no, or your own words. The agent's recommendation comes first and is marked, never picked
for you. With more than one question you see all answers before **Send**, and can go back to any of them.

| Keys, with the keyboard in the panel |                                                                 |
| ------------------------------------ | --------------------------------------------------------------- |
| `1` to `9`                           | Pick that row, or take it back where several may be picked      |
| `↑` `↓`                              | Between rows                                                    |
| `Space`                              | Pick the row you're on                                          |
| `Enter`                              | Pick the row and go on. With several, go on with what's picked  |
| `←` `→`                              | Back and on                                                     |
| `Cmd+Enter`                          | Go on or send, also from a long answer (`Ctrl+Enter` elsewhere) |
| `Esc`                                | Out of a text field; else put the panel away                    |

`Alt+Q` brings the keyboard to the panel from anywhere you aren't typing. The command palette has **Answer the agent's
questions one at a time** while something is asked.

**Answer in the thread** puts the panel away and gives you the app's own card. Half-made answers are kept when you
switch threads or reload the window.

A new question takes the keyboard only when nothing else has it, or the app's card just did (which it does from an
empty message box). A message box with text in it keeps it.

## What it can't do

- Details are shown as plain text, not Markdown, so links in them aren't clickable.
- What you picked here isn't filled in on the app's card, nor the other way round.
- It shows what the thread on screen asks, one card at a time. It never shows approvals.
- It can't skip a whole card: use the app's card for that.
- It finds the message box and the app's card by marks on the page that Werk doesn't promise. If they change, the panel
  doesn't show, or the card stays beside it.

## Work on it

Change `src/`, then `node build.mjs` and commit `window.js` too. Tests: `node --import tsx --test test/*.test.*`.

Modelled on [pi-ask](https://github.com/sudoish/pi-ask) (MIT), the same idea for Pi.
