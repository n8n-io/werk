# Vim: jump

A plugin for the [Vim mod](../vim): jump to anything in sight, as
[flash.nvim](https://github.com/folke/flash.nvim) does. Type `s`, then two letters of where you want to be. Every
place they are gets a label; the label's letter takes the cursor there.

![Labels on every "th" in a conversation](jump-labels.png)

## Install

Copy this folder to the mods folder (Settings → Mods shows where), then open Settings → Mods → Vim: jump → Review →
**Approve and turn on**. It needs the Vim mod. The key works at once.

## Keys

| Keys        | What happens                                                                  |
| ----------- | ----------------------------------------------------------------------------- |
| `s` `t` `h` | labels on every "th" in sight                                                 |
| a label     | the cursor goes to the start of that match; in visual mode the selection does |
| `Esc`       | gives up: the cursor and the selection stay as they were                      |

- With one match the cursor goes at once. With none it says so.
- Lower case finds any case, a capital only itself, as Vim's search does. A space counts as a letter.
- The nearest matches get one letter. With more than 26, the farther ones get two.
- Any other key, a click or a dialog gives up too.
- A count means nothing here, and is ignored.

## What it can't do

- Only the conversation of the pane you're in. In a code file or a document it says that it can't: the Vim mod lends
  plugins no cursor there.
- Only what is in sight. For the rest there is Vim's `/`.
- A letter typed with a dead key, such as `é` on some layouts, gives up.
