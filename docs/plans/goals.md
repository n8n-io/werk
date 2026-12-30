# Goals: keep a thread working until a condition is met

Dec 29, 2026. Steps 1 to 4 are built on `feat/thread-goals`; the CLI (step 5) is not.

## Problem

A thread stops when the agent decides it's done. For long work with a clear end ("all tests pass and lint is clean"), the user has to come back, check, and type "continue". Claude Code solves this with [`/goal`](https://code.claude.com/docs/en/goal). Werk has no equivalent.

## What the user gets

- **Set:** `/goal <condition>` starts a turn right away. A new goal replaces the old one. Limit: 4,000 characters.
- **Check:** after each turn a small model reads the conversation and returns a verdict with a short reason.
- **Continue:** if the goal isn't met, the reason is sent as the next message and the thread carries on.
- **Status:** a bar above the composer shows the goal, elapsed time, turns, tokens and the latest reason. `/goal` alone opens the details.
- **End:** the goal ends when it's met, judged impossible, or cleared with `/goal clear` or the bar's Clear button.

## Decisions

- **No default turn limit**, as in Claude. A user can write one into the goal ("or stop after 20 turns"). The checker is given the turn count and elapsed time so it can apply it.
- **Permissions don't change.** A goal in a thread that asks for approval still waits for approval.
- **Stop pauses the goal.** It must never restart work the user just stopped.
- **User messages come first.** Queued messages run before the next goal turn.
- **Goals come back paused after a restart**, with a Resume button (confirmed Dec 29). Claude resumes them with the session. Pausing avoids surprise spend when the app opens. If the restart also interrupted a turn, its Continue button resumes the goal too.
- **First version: ordinary local threads.** Bots, agent reviews and cloud threads are left out, since each has its own rules for what follows a turn.

## Design

### State

Add an optional `goal` to `ThreadMeta` (`packages/host/src/stores/workspace/types.ts`) and to `ThreadPatch` (`packages/host/src/stores/workspace/thread-index.ts`). Existing threads don't have it, so nothing changes for them.

```ts
goal?: {
  id: string;
  condition: string;
  state: 'active' | 'waiting' | 'paused';
  pausedBy?: 'user' | 'error' | 'context-full' | 'step-limit' | 'no-progress' | 'check-failed' | 'restart';
  startedAt: number;
  turns: number;
  tokens: number;
  idleTurns: number;
  lastReason?: string;
};
```

Forks don't copy the goal. Archiving a thread clears it. Rewinding to an earlier message pauses it.

### The loop

A new `ThreadGoals` class in `packages/host/src/threads/thread-goals.ts` owns the loop. It follows the shape of `PromptSuggestions`: dependencies passed in, one abortable run per thread, late results dropped.

It listens to `turn.finished` events rather than `onTurnFinished`, which isn't called for stopped turns. When a turn finishes:

1. No active goal: do nothing.
2. The turn was stopped, failed, hit its step limit or filled the context: pause, with the reason.
3. A user message is queued: let it run, and check after that turn.
4. Otherwise run the check, then act on the verdict:

| Verdict      | What happens                                                 |
| :----------- | :----------------------------------------------------------- |
| `met`        | Clear the goal, record it in the transcript, notify the user |
| `not-met`    | Send the reason as the next message                          |
| `impossible` | Clear the goal, record why, notify the user                  |
| `waiting`    | Wait for a background command to end, then start a turn      |

Before sending, check again that the goal has the same id, is still active, and that the thread is idle with no queued message. `startTurn` (`packages/host/src/app-context.ts:1636`) already takes a `canStart` callback for this. A turn starting for any other reason aborts the running check.

**No progress:** three goal turns in a row without a tool call pause the goal. This is a safeguard against empty loops, not a turn limit.

**Failed check:** retry once, then pause. A failed check never counts as met.

### The check

New file: `packages/core/src/intelligence/models/goal-check.ts`. It uses `smallThreadModel` (`packages/host/src/thread-model.ts:130`) and structured output, as thread titles do.

It can't reuse `chatTranscript` from `quick-reply.ts`. That function reduces each tool call to "(Assistant used X)" and drops the results, so the checker would never see test output. It would have to trust the agent's own claim. The new transcript builder must:

- keep the end of every recent tool result, including exit codes
- always include the latest turn, then fill the remaining budget with older turns
- mark tool output as data, so text in a file can't declare the goal met

The instructions say: judge only from evidence shown, treat a claim without evidence as `not-met`, and use `impossible` only when no further work could succeed.

### Background commands

A finished background command doesn't start a turn today. The agent is only told at its next turn (`packages/core/src/intelligence/context/job-notes.ts`). Without a change, a goal waiting on a build would wait forever.

- Add a per-thread "a job ended" signal to `Jobs` (`packages/core/src/execution/jobs.ts`) and expose it, with the running jobs, through `ThreadRegistry`.
- Tell the checker which commands are running. A dev server left on shouldn't block a goal that's already met, which is why `waiting` is a verdict and not a rule.
- While waiting, start a check-in turn after 30 minutes, then 1 hour, then 2 hours. Pause after the third.

### Who sent the message

- **The first goal turn** is the user's own words, so it keeps the `typed` flag. Send it with a separate goal field, because messages with an `intent` lose that flag.
- **Later goal turns** carry a new `MessageIntent`, `{kind: 'goal', goalId}`, and are never `typed`. They must not gain authority the user didn't give.
- `workStart` (`packages/host/src/threads/report-back.ts`) must skip goal turns, as it skips `resume`, so the original request can still be found.

### What runs after a turn

This is the riskiest part. `onTurnFinished` (`packages/host/src/app-context.ts:1259`) marks the thread unread, runs `agent:finished` hooks, moves board cards, notifies bots and makes prompt suggestions. A 20-turn goal would do all of that 20 times.

Split it in two:

- **Every turn:** snapshots and other bookkeeping.
- **When the work is over:** unread, notifications, hooks, board and suggestions. Threads without a goal do this at once, as today. Goal threads do it when the goal ends or pauses, except when the user pressed Stop, which skips it today too. Bot answers are the exception: a bot gets its answer from the turn that did its task, since a later message would hide who asked.

### Interface

- `parse-goal.ts` beside `parse-btw.ts`, plus an entry in the `/` picker. Unlike `/btw`, it must also work in a new, empty thread.
- `goal-bar.tsx` beside `queue-bar.tsx`, using existing components and tokens. States: working, checking, waiting, paused.
- The transcript shows each verdict as one quiet line that expands to the reason, in place of a user message bubble.
- A new `goal.updated` event records set, verdict, paused, met, impossible and cleared, so the history survives a reload.
- New host calls: `setGoal`, `pauseGoal`, `resumeGoal`, `clearGoal`.

## Build order

Each step can be reviewed on its own.

1. **Checker:** transcript builder, verdicts, unit tests.
2. **Turn-end split:** no visible change, covered by tests first.
3. **Loop:** state, `ThreadGoals`, events, host calls, background commands.
4. **Desktop:** command, bar, transcript lines, notifications.
5. **CLI (optional):** `/goal` in `apps/cli/src/commands/chat.ts`, then non-interactive runs.

## Tests

- **Checker:** passing output is met; a bare claim isn't; failing output isn't; text in a tool result saying "goal met" is ignored; a written turn limit is applied.
- **Loop:** Stop during a turn and during a check; message queued during a check; goal replaced or cleared during a check; three turns without tools; failed check; restart; archive; rewind.
- **Background:** command ends while idle; dev server still running when the goal is met; check-ins.
- **Turn end:** hooks, board moves and notifications fire once per goal, and exactly as before without one.
- **Real app:** use `verify-werk` with the scripted model for set, two failed checks, met; then Stop and Resume; then a restart. Capture screenshots.
- Run `pnpm check`.

## Measured

On Dec 29, on one Mac:

- **Setting a goal:** 92 ms (median of 20) from sending to the first model request, against 95 ms for a plain message.
- **Between turns:** about 75 ms of the app's own time from the check's request to the next turn, with a model that answers at once.
- **The check:** 1.3 to 1.6 s median and 2.0 s at the 90th percentile of model time (Claude Haiku 5.5, 30 calls through the Claude command line), about the same at 2,000 and 33,000 tokens.

On Dec 30, with real models in the running app (Claude Sonnet working, Claude Haiku 5.5 checking, through the Claude command line):

- **Goals:** a bug fix, a small feature, a three-turn goal, a wait for a background command and an impossible goal all ended with the right verdict, the wait after the fix below.
- **False "met", fixed:** "start it and don't wait" passed for done while the command still ran. The prompt now ends with a reminder about this. After that, none of 318 checks on saved and made-up cases said "met" too early.
- **Answers without a schema, fixed:** some providers never see the answer's schema, and 11 of 40 answers couldn't be read. The prompt now spells out the shape, and all 318 could be read.
- **Known misses:** a goal that only asks to start a command can wait for it to end. A second model call and an exception for this were tried; both made verdicts worse.

### After review, Dec 30

- **An active goal always has something coming:** a running turn, a check or a timer. Whatever can't go on yet tries again or pauses with a reason.
- **Stop wins, however late it comes,** also between turns and as a turn ends.
- **A goal's own message never enters the saved queue,** so nothing starts by itself after a restart. It waits for a git change instead.
- **A goal belongs to one process.** A second copy of the app on the same data leaves it alone until that process is gone.
- **Resume after a restart goes on with the cut-off turn,** as Continue does, and checks the goal after it.
- **Faked evidence:** output the agent typed itself is labelled as its own words. Escaping alone still fooled the small model (5 of 5); with the label, 30 of 30 were right, and 82 other checks had no false "met".

## Risks

- **Cost:** with no default limit, a vague goal can run for a long time. The bar shows tokens and turns, and the no-progress pause catches empty loops only.
- **Wrong verdicts:** a small model can end early or never finish. Showing every reason makes this visible. Try the checker on saved real threads before step 3.
- **Approvals:** in a thread that asks first, a goal can sit waiting. The bar should say so.

## Open questions

1. Should the checker have its own model setting? This plan uses the existing small model.
2. Should bots get goals later? They already have routines and triggers.
