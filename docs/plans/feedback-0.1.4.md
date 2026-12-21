# Feedback on 0.1.4: proposed fixes

Source: "initial notes - n8n Loop - Version 0.1.4" (one user, working on n8n in a git worktree, Linear connected). 17 points, grouped by area. Each has what happened, why (with the code that does it), the fix, and the work items.

## Summary

| #   | Feedback                                                 | Cause                                                                                                            | Fix                                                                                                     | Size   | Pri |
| --- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------ | --- |
| 1   | Messages queue instead of steer                          | Steer is already the default, but the composer always says "Queue"; while a question is open, a steer can't land | Label by the real mode; ⌘Enter for the other mode; a message sent while questions are open answers them | S      | P0  |
| 2   | Questions hard to read                                   | Prompt at body size, options in small text, answers truncated                                                    | Restyle the question card                                                                               | S      | P1  |
| 3   | History collapsed under "Worked for…" after questions    | `foldTurn` folds everything before the last reply, questions included                                            | Keep questions, and the text before them, outside the fold                                              | S      | P0  |
| 4   | Can't see the code the agent writes                      | Edits sit inside a closed activity group, then a closed row; the diff mounts 2–3 clicks deep                     | Inline, height-capped diff card per edit                                                                | M      | P0  |
| 5   | ⌘-click a file path should open the editor               | Every click opens a menu; no editor setting                                                                      | ⌘-click opens; "Open in editor" with a configurable command and line number                             | S      | P1  |
| 6   | Editor opened the main checkout, not the worktree        | Paths resolve against project folders; an agent-made `git worktree add ../x` is unknown to the app               | `create_worktree` tool: the app makes the worktree, moves the thread and swaps its one sandbox mid-turn | M+     | P1  |
| 7   | Didn't assign the Linear ticket / move it to In Progress | Nothing tells the agent about tracker etiquette                                                                  | Tracker hint in the catalog guidance                                                                    | S      | P2  |
| 8   | Inline `[Image #1]` placeholders                         | Pasted images become chips above the input and are appended after the text                                       | Insert an image chip at the caret; send the image at that spot                                          | M      | P2  |
| 9   | Too eager to implement                                   | The prompt says how to edit, never whether to                                                                    | Prompt rule: change files only when asked; optional Plan mode                                           | S (+M) | P0  |
| 10  | Didn't follow the n8n PR skill                           | The skill had been removed from the repo the day before                                                          | None (discovery rescans every turn)                                                                     | –      | –   |
| 11  | "Memory budget for this thread ran out"                  | Agent writes share a 3-per-thread cap with background suggestions                                                | Don't count explicit agent writes against the background cap                                            | S      | P0  |
| 12  | ⌘F find in thread                                        | Not implemented; no app menu                                                                                     | Find bar over the transcript                                                                            | M      | P1  |
| 13  | Can't add worktree folders under ~/work to a thread      | Folders live on the project only; no thread-level add                                                            | "Add folder…" on the composer's workspace line                                                          | M      | P1  |
| 14  | Bug: folders can't be removed from projects              | X only edits a draft; nothing saves until Save, and leaving drops it silently                                    | Save on remove (or show unsaved state); verify with a real project                                      | S      | P0  |
| 15  | Agent confused by sandbox limits, then does it anyway    | Prompt says "try, and if blocked retry with `outside_sandbox`"; under yolo the retry just runs                   | Mostly solved by 6; badge outside-sandbox runs; hint when the agent runs `git worktree add` anyway      | S      | P1  |

Sizes: S ≤ 1 day, M 2–4 days, M+ 3–4 days.

## Composer and steering

### 1. Messages queue instead of steer

- `messageWhileRunning` defaults to `steer` (`packages/host/src/stores/settings-store.ts:245`), set in Settings → Agent (`apps/desktop/src/renderer/src/features/settings/agent-tab.tsx`).
- But the composer is hard-coded to say queue: placeholder "Queue a message for when the agent is done…", button "Queue (Enter)" (`apps/desktop/src/renderer/src/features/composer/composer.tsx:160-166, 215-218, 266`). So steering looks like queueing.
- A steer is only taken between steps (`packages/core/src/control/loop/session.ts:602, 627, 760-790`). While an `ask_user` card is open the loop is blocked on it, so the message sits as "Steering…" until the user answers. The placeholder even says "Answer the questions above, or queue a message for later". This is the exact situation in the notes: the user wanted to ask about a question, not queue.

Fix

- Composer gets the mode and labels by it: "Steer (Enter)" / "Queue (Enter)" / "Interrupt (Enter)", with a matching placeholder.
- ⌘Enter sends with the other of steer/queue for that one message. `queueMessage` takes an optional `mode` (`packages/protocol/src/host-api/inputs.ts`, `packages/host/src/handlers/thread-handlers.ts:241-257`).
- While questions are open, a sent message resolves the pending `ask_user` as "the user replied instead: <text>" so the agent sees it right away and can answer or re-ask. Placeholder: "Answer above, or reply to the agent…".

| Case                                    | User sees                                                                   | Agent gets                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Steer, agent mid-step                   | Message in queue bar as "Steering…", then in the transcript where it landed | Message at the next step boundary                                           |
| Steer, turn ends before a step boundary | Message moves to "Waiting" (today's behaviour)                              | Message as the next turn                                                    |
| Message while questions are open        | Question card closes as "Replied instead", message in transcript            | Tool result for `ask_user`: the user's message, unanswered questions listed |

Work items

- [ ] Pass `messageWhileRunning` into `Composer`; label button and placeholder by it.
- [ ] `mode?` on `queueMessage`; ⌘Enter flips steer/queue; tooltip lists both keys.
- [ ] Pending-question resolution from a composer message (core: `ask_user` result variant; host: route the message).
- [ ] Check this user's saved setting (they may have `queue`).

### 8. Inline image references

- On paste, files go to `onPasteFiles` and become chips above the input (`apps/desktop/src/renderer/src/features/composer/composer-input.tsx:333-340`, `composer.tsx:195-205`). `userContent` puts the text first and appends every attachment (`packages/core/src/intelligence/attachments.ts:36-65`), so the model can't tell which sentence an image belongs to.

Fix

- Insert an `[Image #N]` chip at the caret, keyed to the attachment. The input already supports inline chips (link chips, `segmentsToText`).
- `userContent` splits the text at the markers and puts each image part right there; images without a marker (picked with the paperclip) stay appended. The transcript shows the thumbnail inline at the same spot.
- Deleting the chip removes the attachment, and the other way round.

Work items

- [ ] Image chip segment in `composer-input.tsx`, numbering per draft.
- [ ] Marker-aware interleaving in `userContent`; tests for markers with no image and images with no marker.
- [ ] Inline thumbnail in the user message row.

## Transcript

### 2. Questions hard to read

`apps/desktop/src/renderer/src/features/transcript/question-card.tsx`: the prompt is an `h3` at body size (`:213`), options are `type-small` (`:521-533`), "Something else…" is a 28px borderless input crammed in the footer (`:593-638`), and answered questions are truncated with the answer capped at 45% width (`:719-733`).

Fix: prompt larger and semibold, with more space around it; options at body size with descriptions below; free text as its own row with a visible field; answered state wraps instead of truncating. Build as a preview with real components (preview skill) and compare before/after first.

- [ ] Preview "Now" vs "Proposed" of pending and answered states.
- [ ] Apply the chosen styles.

### 3. History collapsed under "Worked for…"

`foldTurn` (`apps/desktop/src/renderer/src/features/transcript/group-items.ts:128-162`) folds everything before the turn's last assistant message. A question doesn't end the turn, so once the turn finishes, the question, the answers and the explanation that led to them go into the closed "Worked for" group. Only previews are kept out.

Fix: treat a question as a checkpoint. Keep each `question` item, and the assistant message right before it, in the visible part; fold the work between checkpoints into separate "Worked for" groups. A turn with no questions folds as today.

- [ ] Split `foldTurn` at question items; one `worked` group per segment.
- [ ] Tests in `group-items` for 0, 1 and 2 questions in a turn.

### 4. Show the code

Edits are merged into an "Edited 2 files" activity group (`group-items.ts:237-253`), a closed `<details>` (`activity-group.tsx:25`); each call is another closed row, and the Monaco diff (`EditDiff` → `ChangeCard`) mounts only when opened (`tool-row.tsx:93-99, 168-175`). `write_file` shows raw JSON (`tool-row.tsx:176-179`).

Fix

- Successful `edit_file` / `multi_edit` / `write_file` become their own `edit` item, shown inline as a compact diff: file path, +/- counts, the first ~12 changed lines, "Show all" to expand. Consecutive edits to the same file merge.
- `write_file` of a new file shows as an all-added diff.
- Edits stay visible in the turn's tail when it folds (like previews), so the user sees what changed without opening anything.
- Use a light renderer (pre-rendered hunks with syntax highlighting) for the inline card, and Monaco only on "Open diff", to keep long threads fast.

| Case                          | Shows                                                      |
| ----------------------------- | ---------------------------------------------------------- |
| Edit failed                   | Stays in the activity group as a failed row (no diff card) |
| File later edited again       | Each card shows its own change, not the final file         |
| Very large edit (> 200 lines) | First 12 lines, "+N more lines", Open diff                 |

- [ ] `edit` grouped kind in `groupActivity`; keep in `foldTurn` tail.
- [ ] Lightweight inline diff card; Monaco behind Open diff.
- [ ] Setting "Show edits inline" (on by default) for users who preferred the quiet view.

### 12. ⌘F find in thread

Nothing exists: no `findInPage`, no app menu (`apps/desktop/src/main` never calls `Menu.setApplicationMenu`). Shortcuts are capture-phase listeners in `apps/desktop/src/renderer/src/app/app.tsx:577-604`.

Fix: a find bar over the transcript (⌘F, Enter / ⇧Enter for next/previous, Esc to close) searching the thread's items, not the DOM, so text inside folded groups and closed rows is found; a match opens its group and scrolls to it, highlighting with the CSS Custom Highlight API. Also add Find to the command palette and an Edit menu so ⌘F works when focus is in the composer. `webContents.findInPage` was rejected: it also matches the sidebar and composer and can't see inside closed `<details>`.

- [ ] Search over transcript items (text, tool inputs and outputs).
- [ ] Find bar, keyboard handling, expand-and-scroll to match.
- [ ] App menu with Edit → Find.
- [ ] Check behaviour if the transcript is virtualised.

## Files, editor and worktrees

### 5. ⌘-click file paths

`FileLink` (`apps/desktop/src/renderer/src/components/file-link.tsx:79-171`) opens a menu on every click; `openFile` only knows reveal / default app / browser (`packages/host/src/handlers/file-handlers.ts:330-344`). No editor setting; the line number is thrown away by `stripLocation` (`file-link.tsx:24`).

Fix

- ⌘-click opens in the editor directly; plain click keeps the menu.
- New setting "Editor command", e.g. `code -g {file}:{line}`, `cursor -g …`, `zed {file}:{line}`. Detected on first run from installed apps; falls back to the default app. Don't rely on `$EDITOR`: GUI apps don't inherit the shell's environment, and it's usually a terminal editor.
- New `editor` action on `openFile` (`packages/protocol/src/host-api/ipc.ts:388`), passing the line.

| Case                 | Result                                          |
| -------------------- | ----------------------------------------------- |
| No editor set        | Opens in default app, toast offers "Set editor" |
| Editor command fails | Toast with the error, falls back to default app |

- [ ] Keep line/column in `FileLink`; ⌘-click handler.
- [ ] `editor` action + setting + detection.

### 6. Editor opened the main checkout

`locateFile` (`packages/host/src/locate-file.ts:5-29`) resolves paths against the thread's mounts. A thread only knows about worktrees the app created (`thread.worktreeId`, `packages/host/src/stores/workspace-store.ts:323`). The agent made its own with `git worktree add ../n8n-ast-1974`, so relative paths resolved to the main checkout and the wrong file opened.

The app already has worktree support that does this right. `createWorktree` (`packages/host/src/handlers/worktree-handlers.ts:626-669`) makes them under `<dataDir>/worktrees/<projectId>/<id>`, one per git folder (`packages/host/src/worktrees.ts:164-209`, all rolled back if one fails). A thread on a worktree gets its folders swapped for the worktree's copies (`sandboxMounts`, `packages/host/src/sources.ts:163`; non-git folders stay shared), and the sandbox can write the shared `.git` (`externalGitDirs`, `packages/sandbox/src/seatbelt.ts:80`). Nothing goes in the repo. The agent just has no way to use it.

**Design.** The agent calls `create_worktree`. The host makes an app worktree, moves this thread onto it, and swaps the thread's sandbox folders in place, so the rest of the same turn runs there. Folder names stay the same, so `n8n/src/x.ts` keeps its meaning and now points at the worktree.

Considered instead: end the turn after the tool and continue in a rebuilt session, which is what the host already does when a thread moves (`invalidate` marks it stale, `packages/host/src/thread-registry.ts:589-593`, rebuilt after the turn, `:523`). Rejected: it needs a turn with no user message, splits the work in the transcript, drops allow-once folder grants, and still needs guards 5–7 below because the history holds main-checkout paths. Once a thread has one sandbox (1), swapping in place is the smaller change.

**What has to be true.** Each point was checked in code; the first four are the reason the earlier draft wasn't enough.

1. **One sandbox per thread.** Today a thread has three: the session's (`thread-registry.ts:197`), and a second one `extraTools` builds (`packages/host/src/app-context.ts:301`) for subagents (`:311`) and pages (`:325`). The factory makes a new instance on every call (`packages/sandbox/src/factory.ts:26`). Swapping only the session's would leave subagents on the main checkout. Fix: the registry builds the sandbox once and passes it to `extraTools`. Side benefit: allow-once folder grants (`local-sandbox.ts:49,179`) now reach subagents too.
2. **`retarget(mounts)` on `LocalSandbox`.** `mounts` becomes a private field behind a getter (the `Sandbox` interface already declares it `readonly`, `packages/protocol/src/sandbox.ts:78`). Retarget reuses the constructor's checks (names, duplicates, realpath, `local-sandbox.ts:58-68`). Nothing else needs recomputing: the seatbelt profile, including `externalGitDirs`, is rebuilt on every exec (`local-sandbox.ts:318-341` → `seatbelt.ts:75-121`), and the allowed-folders set doesn't depend on mounts.
3. **Cloud: retarget a view, never the machine.** The machine object is shared by every cloud thread in the project (`packages/host/src/cloud.ts:76-98`), and `prepare()` clones into its mounts (`packages/sandbox/src/cloud-sandbox.ts:338`). A cloud thread's sandbox becomes `machine.view(worktreeMounts(w))` (`cloud.ts:116-136`, `cloud-sandbox.ts:196-198`), and the machine refuses `retarget`.
4. **Readers that capture folders once.** Most code reads mounts on each call (search, list, code guide, file links, the host's `store.mounts`). Two don't:
   - `workspaceWatch` keeps its folder list (`packages/core/src/intelligence/context/workspace-watch.ts:110`), and its git state is keyed by folder name (`:27`), so it would compare the main checkout with the worktree and report "HEAD moved, files changed by the user". Add `reset()` that takes a new baseline, and call it after the swap.
   - Page tools keep `projectDir` and `root` (`packages/host/src/page.ts:203-234`), so pages would still be written to the main checkout. Read them per call.
5. **The main checkout is off-limits for writes while on a worktree.** The model still holds absolute paths from earlier in the turn. After the swap they are outside the workspace (`local-sandbox.ts:160-177`), and an outside-folder approval, automatic under yolo, would write the main checkout again: the original bug in a new form. Retarget records the old roots, and a write or command cwd there is refused with: "That's the main checkout. This thread is on worktree n8n-ast-1974 at <path>; use the same relative path." Reads stay allowed.
6. **Running background jobs keep their old cwd.** The cwd is fixed when the process starts (`packages/core/src/execution/jobs.ts:123-130`). A dev server keeps serving the main checkout. Don't kill anything: the tool result lists the running jobs and says they still run in the main checkout.
7. **The model learns about the swap from the tool result only.** Context is built once per turn (`session.ts:634`), and steering adds none (`:867-897`). So the result has to carry everything: each folder's new path, the branch and its base, what stayed behind, and the jobs from 6. On the next turn, the reminder diffs the Environment (`session.ts:757-784`), so the workspace line itself should name the worktree and branch (`packages/core/src/intelligence/context/context-block.ts:75-82` prints only the path today; the name comes from the store, `workspace-store.ts:290,347-358`).
8. **Moving a running thread.** Every worktree operation refuses while a thread runs (`assertIdle`, `worktree-handlers.ts:147-162`). `moveThread` exempts only the calling thread, and only from inside its own tool call.

**Tools**

- `create_worktree {branch?, from?, existing?, name?}`. This is `CreateWorktreeInput` (`packages/protocol/src/host-api/inputs.ts:180-197`) without `placement`, which comes from the thread. It goes in `appTools`' deferred set (`packages/core/src/control/capabilities/app/app-tools.ts:26-29`), with the thread id added to `AppToolsOptions` (`:13-18`, passed at `app-context.ts:338-341`). It isn't a second `loop` provider, because namespaces with the same name overwrite each other (`tool-catalog.ts:39`).
- `switch_worktree {worktree: id | name | "main"}`: the same move and swap, back to the main checkout or to an existing worktree.
- Order inside the tool: `makeWorktree` → `moveThread` → `sandbox.retarget` → `watch.reset`. If the swap throws, the thread is moved back, the worktree stays, and the result says where it is.
- Approval: always asks the user, under every policy including auto and yolo; refused when read-only. It does not go through `decideWrite` (`approval-policy.ts:42`), which would let it run silently under yolo. The card can't be the generic "Apply <path>" (`approval-card.tsx:72`). It says "Create worktree on riqwan/ast-1974 from master and move this thread there." Declining returns a tool error and nothing changes. `switch_worktree` asks the same way.
- Branch name: the agent picks it from what it knows (a ticket id, the task). The prompt section says so; `rokura/<id8>` stays as the fallback when it passes none.
- Uncommitted edits in the main checkout: when there are any, the same card lists them and asks whether to carry them over (stash and apply in the worktree) or leave them. Nothing is carried without the user's answer. If the apply conflicts, the stash is kept and the result says so.

**Host**

- Split `createWorktree`: lines `:630-657` become `makeWorktree(projectId, input) → {id, repos, name}` with no `activate`. The UI handler calls it and then activates, as today.
- `moveThread(projectId, threadId, worktreeId | null)`: `setThreadsWorktree` (`workspace-store.ts:433-447`), `invalidate`, and the `workspaceChanged` broadcast (`app-context.ts:686`). The renderer already follows that broadcast (`apps/desktop/src/renderer/src/app.tsx:598-601`), so the workspace line, tabs and sidebar update with no new code. File links resolve per call, so they follow too.
- Two gaps in today's create, which an agent will hit:
  - An unknown `from` is silently ignored (`worktrees.ts:52-58`). Make it an error.
  - A detached HEAD falls back to the default branch. The result says which base was used.

| Case                                    | Result                                                                                                                |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Project has no git folder               | Tool error: "This project has no git repository." (`requireRoots`)                                                    |
| Branch already exists                   | Tool error naming the branch; the agent can pass `existing`                                                           |
| Unknown `from`                          | Tool error (today: silently ignored)                                                                                  |
| Another worktree operation running      | Tool error from `exclusive`; nothing changed                                                                          |
| Main checkout has uncommitted changes   | Card asks whether to carry them over; the result says which happened                                                  |
| User declines the card                  | Tool error "The user declined"; nothing created or moved                                                              |
| Multi-repo project, one repo fails      | All rolled back by `addWorktrees`; no move, no swap                                                                   |
| Swap throws after create                | Thread moved back, worktree kept; the result says where it is                                                         |
| Agent writes an old main-checkout path  | Refused with the worktree path to use instead (5)                                                                     |
| Dev server running in the main checkout | Keeps running there; listed in the result (6)                                                                         |
| Subagent started after the switch       | Runs in the worktree (1)                                                                                              |
| User has this thread open               | View stays on the thread; workspace line, tabs and file links switch. Older transcript links open the worktree's copy |
| Worktree folder deleted outside the app | Next session fails with `ProjectError` (`runtime.ts:110-118`), as today; out of scope                                 |
| Agent runs `git worktree add` anyway    | Blocked outside the workspace as today; a step note (15) points at create_worktree                                    |
| Cloud thread                            | Same, on its own view of the machine (3)                                                                              |

**Work, in order**

- [ ] One sandbox per thread, shared by the session, subagents and pages; page tools read their folders per call. No behaviour change; ship alone.
- [ ] `retarget` on `LocalSandbox` and on cloud views. Tests in `packages/sandbox/test/mounts.test.ts` and `seatbelt.test.ts`: resolve and exec cwd follow the new folders, the worktree is writable, the old root is refused, a bad retarget changes nothing, and the machine refuses.
- [ ] `workspaceWatch.reset()`. Test in the style of `packages/core/test/session/reminders.test.ts:126-185`: a swap produces no "HEAD moved" note.
- [ ] `makeWorktree` split, `moveThread`, `from` and detached-HEAD fixes. Tests in `packages/host/test/worktrees.test.ts` and `cloud-place.test.ts`.
- [ ] `create_worktree` and `switch_worktree`, approval card, result text. Test style: `packages/core/test/app/settings-tool.test.ts`.
- [ ] Workspace line in the context names the worktree and branch; prompt section (slot `app`, as in `code-guide.ts:144-150`).
- [ ] UI: "Back to main checkout" on the composer's workspace line; transcript label (`APP_TOOL_LABELS`, `group-items.ts:364`).
- [ ] End-to-end test: in one turn, edit a file in the main checkout, create a worktree, write the same file through a relative path, start a subagent that reads it, and run `git status` with no cwd. The worktree has the new write, the subagent sees it, the main checkout is unchanged since the first edit, and a write to the old absolute path is refused.

Size: M+ (3–4 days), mostly in the first two items.

**Decided**

- Creating or switching a worktree always asks the user, whatever the approval policy.
- The agent names the branch.
- Carrying over uncommitted edits is asked on the card, never automatic.

### 13. Add folders to a thread

Folders belong to the project only (`apps/desktop/src/renderer/src/features/projects/project-page.tsx:319`). A thread can only gain access through an outside-folder approval (`sandbox.allowFolder`, `packages/core/src/control/loop/session.ts:1417`).

For worktrees, 6 makes this unnecessary: a worktree made through the app is the thread's workspace. What's left is folders that really live elsewhere.

Fix: "Add folder…" in the composer's workspace line (`apps/desktop/src/renderer/src/features/composer/workspace-line.tsx`) picks a folder and adds it to this thread: `allowFolder` on the live sandbox, recorded on `ThreadMeta` so it survives a restart, and announced in the next context reminder. A checkbox "Also add to project" saves it to the project.

- [ ] `ThreadMeta.folders`, applied when the thread's sandbox is built (`packages/host/src/runtime.ts:110-121`).
- [ ] Workspace line menu: Add folder…, list and remove thread folders.

### 14. Bug: folders can't be removed from projects

The X button (`project-page.tsx:475-483`) only edits local draft state; nothing is saved until Save (`:382`), and Escape or Cancel throws the change away without a word. The host side handles removal correctly (`packages/host/src/sources.ts:19`). Two more ways it can fail: removing the last folder is refused (`packages/host/src/handlers/project-handlers.ts:30`), and the strict `ProjectInput` schema (`packages/protocol/src/host-api/inputs.ts:132`) can reject a save.

Fix: reproduce with a real project first. Then save removals immediately with an Undo toast (matching how other lists behave), show the reason when the last folder can't go, and surface save errors instead of failing quietly.

- [ ] Reproduce; confirm which of the three it is.
- [ ] Remove saves at once + Undo; disabled X with tooltip on the last folder.
- [ ] Test: remove a folder, reopen the project, it's gone; threads rebuild without it.

### 15. Sandbox limits and worktrees

The seatbelt profile allows writes to the mounts and temp dirs only (`packages/sandbox/src/seatbelt.ts:75-121`). The prompt teaches try first, then retry: `outside_sandbox` "only after the sandbox blocked the command", and the denied hint says to retry (`packages/core/src/control/capabilities/tools/run-command.ts:17-41`). Under yolo the retry is allowed without asking (`packages/core/src/control/policy/approval-policy.ts:60`). So the agent does exactly what it's told, but it reads as confused and careless.

Fix

- With 6, worktrees live in the app's own folder and the sandbox covers them, so the main reason to leave the sandbox goes away.
- A step note (`NoteSource` with `at: ['step']`, the same as `memory-tool.ts:240-248`) spots `git worktree add` in a `run_command` and tells the agent to use create_worktree. Nothing in run_command inspects commands today, so this is new.
- The transcript row for an outside-sandbox command shows an "outside sandbox" badge with the justification, so the user sees it happened.

- [ ] Step note for `git worktree add`.
- [ ] Badge on outside-sandbox command rows.

## Agent behaviour

### 9. Too eager to implement

The system prompt's "How to work" (`packages/core/src/intelligence/context/system-prompt.ts:39-45`) is all about how to change code; nothing separates "look into this" from "change this". There's no plan mode; the only gate is the approval policy.

Fix

- Prompt rule in "How to work": change files only when the user asked for a change. For questions, investigations and "look into X", report what you found and propose the change, then stop. When it's unclear, ask with `ask_user` (one choice question: "Implement it" / "Just the plan").
- Later, if that isn't enough: a Plan mode in the composer (toggle, ⇧Tab) that maps to a policy between `read-only` and `ask`: reads and commands allowed, file writes refused with "Plan mode: propose the change instead".
- Measure: check LangSmith traces for turns where the first write follows a question-shaped message, before and after.

- [ ] Prompt rule + eval cases (question, investigation, explicit "fix it").
- [ ] Plan mode (separate change, only if the rule isn't enough).

### 7. Linear ticket not assigned / moved

MCP servers are only listed by name; the catalog guidance says just "use its tools when a task involves its service" (`packages/core/src/intelligence/context/catalog.ts:12`). Nothing suggests tracker etiquette.

Fix: one line in the catalog guidance: when starting work on an issue from a connected tracker, assign it to the user and move it to In Progress, and link the branch or PR when done; skip if the user said not to. Make it a user setting ("Update tracker issues when I start work", on) since some teams don't want the agent touching tickets. Per-project overrides already work via AGENTS.md.

- [ ] Guidance line, gated by the setting.
- [ ] Setting in Settings → Agent.

### 10. Skill not followed

Not a bug: the n8n PR skill was removed from the repo (n8n-io/n8n#43598) the day before. Discovery rescans every turn (`packages/core/src/control/capabilities/skills/skill-tools.ts:30-34`). No change.

### 11. Memory "budget ran out"

The memory tool's writes go through the same guards as background suggestions (`packages/host/src/memory-watch/index.ts:130-140`). The `budget` guard drops anything past 3 per thread (`packages/host/src/memory-watch/guards.ts:46-56`, `limits.ts:4-5`), counting background and agent writes together, so the observer and idle review can use up the thread's slots before the agent's first deliberate save. `docs/plans/memory.md` never intended a per-thread write cap for the agent.

Fix: the budget guard skips `source === 'agent'` writes (they're deliberate and already pass the quality and duplicate guards); keep the per-day cap as a backstop, raised for agent writes. When a write is dropped, the message tells the user why and offers to save it on a card instead of just "couldn't save it".

| Case                                    | User sees                   | Agent gets                     |
| --------------------------------------- | --------------------------- | ------------------------------ |
| Agent write, background slots used      | Saved                       | Saved                          |
| Agent write past the daily cap          | Card to approve it          | "Shown to the user to approve" |
| Background suggestion past 3 per thread | Nothing (today's behaviour) | –                              |

- [ ] Exempt agent writes in `budget`; separate daily count.
- [ ] Test: three observer writes, then an agent write succeeds.

## Order

1. P0, small: 1 (labels + questions), 3, 9 (prompt rule), 11, 14.
2. P0, medium: 4 (inline edits).
3. P1: 2, 5, 12, 15, then 6 and 13 together (both change how a thread knows its folders).
4. P2: 7, 8.
