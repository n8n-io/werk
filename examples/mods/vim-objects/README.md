# Vim: text objects

Text objects for the [Vim mod](../vim): press `v`, then `i` (inner) or `a` (around) and what you want. Then `y`
copies exactly that, and `q` quotes it into the message box. The same keys again take the next bigger thing, and a
count works: `v 2 i (`. It works in conversations.

![A code block selected with v i c](text-objects.png)

## Install

Copy this folder to the mods folder, then Settings → Mods → Vim: text objects → Review → **Approve and turn on**.
Its keys work at once.

| After `i` or `a` | Selects        | After `i` or `a`    | Selects                        |
| ---------------- | -------------- | ------------------- | ------------------------------ |
| `p`              | the paragraph  | `"` `'` `` ` ``     | what is between those quotes   |
| `c`              | the code block | `(` `)` `[` `{` `<` | what is between those brackets |
| `m`              | the message    | `t`                 | the table cell                 |
| `s`              | the sentence   | `l`                 | the list item                  |

`a p` takes the heading above, `a c` the line that introduces the block (copied as fenced Markdown), `a m` your
message with its answer, `a s` the blank after, `a t` the row, `a l` the item with its nested ones and marker.

Not in documents, files or the code editor, which keep their own cursor, and not from Cmd+K. `i m` goes only as far as the
app has drawn, and relies on marks an app update may change.

`src/` is the source, `node build.mjs` makes `window.js`, `node --import tsx --test test/*.test.ts` tests it.
