# Memory: redesign after the first week

What a week of real use (Nov 13–17: 212 threads, 187 active entries, 861 watch decisions, 645 recall events) showed, and what changes. The pipeline itself (`docs/plans/memory.md`) stays: Observer and reviews suggest, the watch gates, dreaming consolidates, recall brings entries up. The parts are tuned wrong.

## What goes wrong today

**Writing**

- 44% of the watch's decisions are drops, and 39% of those are the 140-character shape guard. 130 of the 336 shape drops were 141–160 characters: real facts (the release procedure, the integration-test cassettes, the error-workflow publish rule) lost for a few words.
- The day budget (20) runs out by mid-afternoon every day, on whatever came first. Reviews keep running after it's spent and pay for labels nothing can use.
- Messages the app writes for the user (commit, continue) read as the user's words. The canned commit prompt became "the user commits only staged changes", which later made the agent refuse to stage a version bump.
- The feedback loop is open: auto-saves record no proposal, so removing an auto-saved entry never counts against the source that saved it, and three proposals the user already answered are still "open" in `watch.json`.
- Task replies become preferences ("lets do them all — six Reflector improvements in one PR", recalled 29 times). The user's real, repeated corrections ("don't change anything yet, just review", "short and simple") are never kept.
- Near copies and contradictions pile up (read_history twice, Observer threshold 20% vs 15%, the commit rule twice), because a new fact is only compared by exact text or 70% word overlap.

**Reading**

- Recall precision is about 15%: of 74 hand-judged recalled entries, 11 were relevant.
- Three entries make up 17% of all injections, on cues like `git`, `branch`, `status`: a word is "rare" when few _entries_ have it, not when few _moments_ do. 176 of 365 step recalls fired on plain git commands.
- Two shared cues are always enough (`qualifies`), with no rarity check; system entries come up on any of their tool calls.
- The recall pool is read once per session and never refreshed, so a rule saved in this thread can't come up in it.
- Every recalled entry counts as "used" when the turn ends without steering, which is almost every turn; the strength ranking learns nothing.
- Rules that apply at a moment ("after a UI change show a preview", "before releasing…") sit in the block and are ignored: only ~22% of UI-edit turns showed a preview.

**Consolidating**

- Dreaming made 433 edits in a week: 0 merges, 3 rewrites, mostly retopics into invented topics (`ui`, `ui-state`, `ui-design`, `preview-system`). One rewrite appended an unrelated fact; one STALE mark was wrong. It has no timeout and no output cap.

## Principles (from the survey)

- Just-in-time beats always-on: a small, stable block, and the rest brought up at the moment it applies (context-scoped rules and activation triggers).
- Compare before writing: add, update, supersede or skip against the nearest entries, never blind-append.
- Feedback has to close: what's removed or ignored counts against where it came from.
- Measure on recorded threads before tuning (offline replay).

## Changes

### 1. Write path: keep good facts, spend on the best ones

- **Shorten, don't drop.** The shape guard admits up to 280 characters before the classifier; the classifier returns `short`, the same fact in ≤140 characters with every name, command and value kept. The watch swaps it in and runs every guard again on the short text. Still too long after that → dropped as today.
- **Budget by quality.** The day cap stays as a backstop but rises (20 → 40); the thread cap stays at 3. What the user said in their own words is exempt from the day cap too. A background review is skipped when the thread's budget or the day's is already spent, so no tokens go on labels nothing can use.
- **App messages aren't the user.** User messages the app wrote carry an `app` mark with the intent's kind; the Observer transcript and the watch transcript label them `App (for the user, commit)`, and their words never count as the user's.
- **Close the feedback loop.** The ledger records every admitted candidate, auto-saved ones by entry id. When the user removes an auto-saved entry within 30 days it counts as a rejection for its source. Tallies halve every 14 days so a source can recover. Proposals the store no longer has are pruned from `open` at start.

### 2. Recall scoring

- Rarity counts moments, not entries: the host keeps how often each word has appeared in recalled-against moments (user messages and commands), and a word that appears in more than 15% of recent moments is filler for recall, however few entries have it. Seeded with the common git/package-manager verbs so it works on day one.
- `qualifies` needs a rare cue (or a cue plus a rare word) at steps; two common cues are no longer enough.
- System entries come up on a tool call only when they share a word with the call or the message, not on the call alone.
- At most 6 recalled entries per thread per hour of steps, so a long session isn't flooded.
- The pool refreshes when memory changes (`store.watch`), so a rule saved mid-thread can come up in it.

### 3. Rules that fire at the moment

- Entries can carry `when`: `ui-edit` (a file in a renderer/components/pages folder or `.css/.tsx/.vue/.html` was edited), `commit`, `release`, `pr`. The recall source checks the step's calls for these moments and brings up matching entries regardless of words, once per thread per moment.
- The classifier proposes `when` for preferences and conventions that are about a moment; the agent's memory tool accepts it.

### 4. Task vs preference

- The classifier's prompt says a reply to the agent's own question about this work ("do them all", "yes, one PR") is a task detail even when the user said it.
- A user-scope preference not in the user's own words needs two conversations, as today; one in their own words is saved only when it's worded as a rule beyond this task (the classifier's `lasting` flag).

### 5. Compare before saving

- The classifier gets the 12 nearest entries (BM25 over text and cues) per candidate, not the newest 200, and answers `relation`: `new`, `same` (counts as seen again), `updates` (the update replaces the entry's text), `contradicts` (supersedes: proposed to the user as an update, never auto-saved).
- An update the classifier calls `widens`/`narrows` meaning goes to the user instead of saving.

### 6. Dreaming

- Topics come from a fixed list plus the topics already in use with 3+ entries; a new topic needs 3 entries.
- MERGE and STALE become proposals in every scope, never direct deletes; REWRITE that changes meaning (per the same `relation` check) becomes a proposal too.
- Each call has a 90s timeout and an output cap; text with `|` is quoted so parsing doesn't break.

### 7. Measure

- Every memory model call (observer, review, classify, dreaming) is appended to `memory/calls.jsonl`: kind, model, tokens, latency, ok.
- `pnpm memory:replay` replays recorded threads through recall and reports per-entry injection counts, the share of moments with any recall, and the top cues that fired, before and after a change.

### 8. Embeddings

Not now. Only if replay shows misses that steps 2–3 can't fix.

## Testing

- Unit tests for each guard, classifier field, recall rule and ledger change, next to the existing ones (`packages/core/src/intelligence/memory/*.test.ts`, `packages/host/src/memory-watch*.test.ts`).
- Replay over the real threads in the app's data folder, before and after.
- In the app: a dev build against a copy of the real memory, checking that a long fact is shortened and saved, a commit intent isn't read as the user, a UI edit brings up the preview rule, a plain `git status` brings up nothing, and the memory page still shows and edits entries.

## Status (Nov 18)

Steps 1–7 are done. Step 8 waits on replay results.

- Replay over 220 real threads: command-time recalls fell from 714 to 340 moments; the three entries that made up ~17% of all injections no longer fire on plain git commands.
- Clean up on a copy of the real memory: classify runs in batches of 12 and splits a batch that fails to parse; no parse failures after that. Bad suggestions seen in the first run (moving project process into user scope, moving goals) are gone.
- In the app: a rule the user said was "for every project" saved to user scope with its moment; a commit made through the app's button was shown to watch as the app, not the user; `git status` no longer brings up the eval-monitoring entry.
- Still open: whether the agent acts on a moment rule (the UI preview rule) once it comes up needs more threads to judge; the `ignored` tally will show it.
