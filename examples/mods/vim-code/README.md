# Vim: code blocks

Three motions for the [Vim mod](../vim), and an example of a plugin for it: to the next and previous code block, and one
that selects the block, to copy (`y`) or quote (`q`).

## Install

Copy this folder and `vim` to the mods folder, then turn both on in Settings → Mods. Its keys work at once:

| Keys        | What happens                       |
| ----------- | ---------------------------------- |
| `] c` `[ c` | to the next or previous code block |
| `g c`       | selects the code block             |

They hold in visual mode too, where `] c` and `[ c` move the end of the selection. `3 ] c` goes three blocks on.

## What a block is

- **In a conversation, a document or a preview:** a code block as you see it.
- **In Markdown's source:** what stands between two fences (` ``` ` or `~~~`).
- **In a code file:** a function, a class, the imports: from a line that isn't indented to the empty line before the next
  one.

Where there is none, it says so beside the mode.

## What it can't do

- In a conversation it knows the turns that are drawn, about 20 around where you are.
- A block without a closing fence isn't one.
