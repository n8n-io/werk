# Feature map

One line per area of `apps/desktop/src/renderer/src/features/`. Mapped areas have a file: the user's path, the
loopctl commands that drive it, the end state that proves it worked, and gotchas. Unmapped areas: drive them from
a snapshot, then write their file.

| Area            | Status  | File                                                                      |
| --------------- | ------- | ------------------------------------------------------------------------- |
| composer        | mapped  | [composer-and-transcript.md](composer-and-transcript.md)                  |
| transcript      | mapped  | [composer-and-transcript.md](composer-and-transcript.md)                  |
| sidebar         | mapped  | [sidebar-threads.md](sidebar-threads.md)                                  |
| home            | mapped  | [sidebar-threads.md](sidebar-threads.md) (new thread, recent threads)     |
| worktrees       | mapped  | [worktrees.md](worktrees.md)                                              |
| changes         | mapped  | [changes-and-commit.md](changes-and-commit.md)                            |
| bots            | mapped  | [bots.md](bots.md) (took Automations' place; its pages live in `hub/`)    |
| artifacts       | not yet |                                                                           |
| browser         | not yet |                                                                           |
| command-palette | not yet | opens with `press Meta+K`, textbox "Search commands and projects…"        |
| conflicts       | not yet |                                                                           |
| context-meter   | not yet | composer button "Context N% full"; script `usage` to move it              |
| find            | not yet |                                                                           |
| mcp             | not yet |                                                                           |
| memory          | not yet | sidebar button "Memory"; memory watch is off in the fake profile          |
| onboarding      | not yet | skipped once a model has a key; `launch --fresh` without seeding shows it |
| panes           | mapped  | [tabs-and-panes.md](tabs-and-panes.md) (split, move, resize)              |
| projects        | not yet | add projects with `seed project`, never the folder picker                 |
| settings        | partial | [terminal.md](terminal.md) covers the Terminal tab                        |
| skills          | not yet |                                                                           |
| tabs            | mapped  | [tabs-and-panes.md](tabs-and-panes.md)                                    |
| terminal        | mapped  | [terminal.md](terminal.md)                                                |
| thread-bundle   | not yet |                                                                           |
| usage           | not yet | sidebar button "Today $0.00 …" (fake model reports no cost)               |

## Missing or ambiguous labels (for phase 4)

- The inline rename field on a thread row has no name; it can only be typed into while focused.
- A thread's title shows both as a tab and a sidebar row with the same name; refs are needed to tell them apart.
- `New thread` exists both as a collapsed menu button and the sidebar button.
