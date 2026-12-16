# Composer and transcript

## Sub-features

- Sending a prompt, streamed reply, tool rows ("Worked for Ns", file chips like `hello.txt`).
- ask_user cards: choice, confirm, text; answer or Skip.
- Stop while streaming; Continue after a stop or an error.
- Error card after the provider fails (the app retries first).
- Transcript persists across reload.

## How to get to it (user POV)

Open a project (sidebar button "demo"), click "New thread", type into the composer ("Message"), press Enter. The
reply streams in below. While it runs, the send button becomes "Stop".

## Driving it with loopctl

Send and a tool call (`scripts/write-file.json`):

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/write-file.json --task t
pnpm loopctl click button "New thread" --task t
pnpm loopctl send "write a hello file" --task t
pnpm loopctl wait-settle --timeout 60000 --task t
pnpm loopctl snapshot --root main --task t
```

End state: `DisclosureTriangle "Worked for 1s"`, text "Created", `button "hello.txt"`; the file is in
`$TMPDIR/loop-verify/<hash>/repos/demo/hello.txt`. After `reload` the same lines are there.

Copy a fenced block on macOS (`scripts/markdown-copy.json`). This replaces the system clipboard.
Start in a new thread:

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/markdown-copy.json --task t
pnpm loopctl send 'Show a Markdown block' --task t
pnpm loopctl wait-settle --task t
pnpm loopctl snapshot --root main --task t
printf 'clipboard check' | pbcopy
pnpm loopctl click button Copy --task t
pnpm loopctl wait-settle --task t
printf '# Notes\n\n- Keep **bold** and `code`.' | cmp - <(LC_ALL=en_US.UTF-8 pbpaste)
```

`cmp` exits 0 for an exact match. Check the system clipboard, not `navigator.clipboard.readText()`: Loop permits
writes but not reads.

ask_user (`scripts/ask-user.json`):

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/ask-user.json --task t
pnpm loopctl send "pick a database" --task t
pnpm loopctl wait-for heading "Which database?" --task t
pnpm loopctl click button "SQLite Recommended" --task t
pnpm loopctl wait-settle --task t
pnpm loopctl requests --last 1 --task t
```

End state: the card is replaced by "Answered … You answered: SQLite", then the reply "Going with SQLite."; the last
request's tool message is `1. Which database?\n   Answer: SQLite`.

Keep typing when an agent card arrives (`scripts/delayed-proposal.json`). Start with an empty composer in an
existing thread. Run the commands together so the first keys arrive before the card:

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/delayed-proposal.json --task t
pnpm loopctl send "Propose a test bot" --task t
pnpm loopctl press 'a c ArrowLeft' --task t
pnpm loopctl wait-for button 'Make bot' --task t
pnpm loopctl press b --task t
pnpm loopctl eval 'document.activeElement.matches("[data-composer-input]") && document.activeElement.textContent === "abc"' --task t
pnpm loopctl click button Reject --task t
```

End state before Reject: `true`. Use `press`, not `insert` or `type`: inserting text can restore focus and hide a failure.

Stop (`scripts/slow-stream.json`):

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/slow-stream.json --task t
pnpm loopctl send "stream slowly" --task t
pnpm loopctl click button Stop --task t
pnpm loopctl wait-settle --task t
```

End state: partial text of the reply, then "Stopped." and `button "Continue"`.

Error (`scripts/error-500.json`):

```sh
pnpm loopctl model .agents/skills/verify-loop/scripts/error-500.json --task t
pnpm loopctl send "hi" --task t
pnpm loopctl wait-settle --task t
```

End state: an `alert` with "Turn failed", "The provider had an error (500). Try again in a moment." and
`button "Continue"`.

## Gotchas

- The app retries provider errors three times; `error-500.json` has four error turns so the card shows. With
  fewer, a retry eats a later turn.
- `send` sends into whatever thread is open. Click "New thread" first for a clean transcript; `Meta+N` did not
  open one in testing.
- The answer card's textbox ("Filter the answers, or type your own") takes focus; Enter picks the highlighted
  (recommended) option.
- Thread titles come from `fake-small`, so every new thread is called "Fake title".
