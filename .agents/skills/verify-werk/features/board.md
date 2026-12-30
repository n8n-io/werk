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
pnpm werkctl call enableBoard '[{"workspaceId":"<id>"}]' --task t    # makes the three stage bots on the main model
pnpm werkctl call openBoard '["<id>"]' --task t
pnpm werkctl click button "Board options" --task t
pnpm werkctl click menuitemcheckbox "Track new tasks with a flow" --task t
pnpm werkctl press Escape --task t
pnpm werkctl model .agents/skills/verify-werk/scripts/board-to-gate.json --task t
pnpm werkctl click button "New task" --task t
pnpm werkctl type textbox "New board task" "Export drops midnight events" --task t
pnpm werkctl click button "Send to board" --task t
```

End state: the card waits in Proof with "Waiting for you" and Review; `requests` shows all 12 turns with no flags.

Review opens the question with its evidence. To see a stale approval refused, change a file in the card's worktree
(`getWorkspace` has its path) while it's open, then `click button "Continue to Prepare PR"`.

The evaluator: "Board options" → "Evaluator…" → `click switch "Ask it at every gate"`. It runs on the card's own model
unless another is picked, so give the script one more turn after the gate, whose `say` is its answer as JSON:
`{"choiceId":"more-evidence:proof","rationale":"…","gaps":[],"reliedOn":[]}`. With `firstTokenDelayMs` on that turn you
can decide before it answers, and watch the answer arrive. Nothing in a snapshot may mention it before the decision.

The drawing: `click button "Flow"` shows the steps, what happens in each and the tasks on them. Click a tracked task there
to see its path; send one back first, so there is a line back to look for. `click button "Board"` returns to the columns.

A task an agent stopped to ask about reads "Waiting for you" too: end a script with an `ask_user` call to get one.

To see a task picked up after a crash, give a turn `firstTokenDelayMs: 25000`, `force-quit` while it waits, then
`launch --model` with the turns that are left. The thread must hold each "[Board: …]" message once.

Checks: with "Track new tasks with a flow" on, a step's settings have "Checks before moving on", one command per line.
Give one that fails until the script's second turn fixes a file: the card reads "Running checks", the thread shows
"Checks failed", and the card moves on by itself once they pass. A step whose turn ends without a `move` gets one
"Asked to go on" message, so a script needs a turn for it.

Mods: turn on `mods` next to `board`, put a mod's folder in the instance's `data/mods/`, then `call modsRefresh`. One that
declares `flows.setup`, `flows.send` and `flows.read` can be driven through its commands (`press Meta+K`, `insert`, `press
Enter`). `setUp` opens a dialog with every step and, over an existing flow, "What changes". A card it sent says "Sent by the
mod …" in its thread, "Asked for by the mod …" in its question, and is told so in `requests`. Send, `force-quit` halfway, and
send again: every key has one card. `logs` shows what the mod was told through `flows.onChange` if it logs it.

## Gotchas

- The "Help us improve" toast covers the Board's buttons at first: `click button "No thanks"`.
- A card's "Back" button shares its name with the toolbar's: take its ref from `snapshot --root main --interactive`.
- To test a crash, `kill -9` the Electron processes only. The dev script then stops its own Postgres.
- That Postgres lives in `~/Library/Application Support/n8n Werk Dev`, shared by every dev instance on the computer,
  and a second one fails to start with "undefined". Give each run its own with `HOME="$TMPDIR/some-home"` on every
  werkctl command.
