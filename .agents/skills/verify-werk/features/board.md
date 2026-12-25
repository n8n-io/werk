# Board

## Sub-features

- A project's Board (off by default): stages as columns, one card per task, bots that review each stage, gates.
- Tracked cards: with "Track new tasks with a flow" on, a card is backed by a saved work item
  (`packages/host/src/flows/`). It can be paused, retried, and picked up after a crash.

## How to get to it (user POV)

Open a project, click Board in the sidebar, set it up, then "New task". "Board options" (⋯) turns flows on and pauses
tracked tasks.

## Driving it with werkctl

```sh
pnpm werkctl call updateSettings '[{"featureFlags":{"board":true}}]' --task t
pnpm werkctl call enableBoard '[{"projectId":"<id>"}]' --task t    # makes the three stage bots on the main model
pnpm werkctl call openBoard '["<id>"]' --task t
pnpm werkctl click button "Board options" --task t
pnpm werkctl click menuitemcheckbox "Track new tasks with a flow" --task t
pnpm werkctl press Escape --task t
pnpm werkctl model .agents/skills/verify-werk/scripts/board-to-gate.json --task t
pnpm werkctl click button "New task" --task t
pnpm werkctl type textbox "New board task" "Export drops midnight events" --task t
pnpm werkctl click button "Send to board" --task t
```

End state: the card waits in Proof with "Waiting for you" and Approve; `requests` shows all 12 turns with no flags.

## Gotchas

- The "Help us improve" toast covers the Board's buttons at first: `click button "No thanks"`.
- To test a crash, `kill -9` the Electron processes only. The dev script then stops its own Postgres.
- That Postgres lives in `~/Library/Application Support/n8n Werk Dev`, shared by every dev instance on the computer,
  and a second one fails to start with "undefined". Give each run its own with `HOME="$TMPDIR/some-home"` on every
  werkctl command.
- With flows off, a card's stage bots are never asked: the board checks whether the thread is running just before the
  session stops, so it always is. The card then waits in its stage.
