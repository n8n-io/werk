# Changes and commit

## Sub-features

- Right panel tabs: Files, Changes. Summary row ("1 file changed +1 −0"), Review changes, Commit, Discard all
  changes, View all, per-file discard.
- Commit form: "Commit message" textbox, "Commit N file(s)", "Agent commit … the agent writes the message", Cancel.
- Commits section with count and Refresh.

## How to get to it (user POV)

After the agent changes files in a thread, the Changes tab lists them. Click "Commit", write a message, click
"Commit 1 file".

## Driving it with loopctl

Make a change first (see composer: `write-file.json` + `send "write a hello file"`), then:

```sh
pnpm loopctl click tab Changes --task t
pnpm loopctl snapshot --interactive --task t
pnpm loopctl click button Commit --task t
pnpm loopctl insert "Add hello file" --task t       # "Commit message" is focused when the form opens
pnpm loopctl click button "Commit 1 file" --task t
git -C "$TMPDIR"/loop-verify/*/repos/demo log --oneline -2
git -C "$TMPDIR"/loop-verify/*/repos/demo status --short
```

End state: `git log` has "Add hello file" and `git status` is clean (the proof); in the panel,
`button "CHANGES 0"` and `button "COMMITS 2"` when those sections are expanded.

Before committing, the panel shows `button "1 file changed +1 −0"`, `button "hello.txt"` and
`button "Discard changes in hello.txt"`; the change survives `reload`.

## Gotchas

- "Commit 1 file" is disabled until the message has text.
- "Agent commit" calls the model; script a turn for it or it answers "(fake model: no scripted turn left)".
- Discard paths are not mapped yet; they ask for confirmation.
