# Memory: plan

One memory concept with two layers, stored as records in a `MemoryStore` (not files), built on the host layer so desktop, a headless server and a later cloud/phone client all get it the same way.

- **Thread memory** (exists): observational memory, the Observer and Reflector in `packages/core/src/intelligence/memory/`. Lossy, belongs to one thread, keeps a long thread inside the context window.
- **Long-term memory** (new): a small set of stable facts every future thread sees. Stored as entry records with metadata and links. Cognition's Agent Memory Repo format (Markdown) is only an import/export and prompt rendering, never the source of truth.

The Observer and the memory watch's reviews find candidates, the watch decides what becomes of each, and dreaming (the Reflector across threads) consolidates what was saved. A project's memory saves directly and can be undone; the user's own waits for them unless they let memory save without asking. See "Learning loop" below for how a candidate earns its place and how entries reach the turns that need them.

## What changed since the first draft

Recent commits reshape where things go:

- **Core planes** (`e2373f1`, `a1767dc`): a tool is now `{spec, policy, run}`. Spec is what the model sees, policy is the control plane's approval/display (gets `PolicyContext`), run is execution (gets `RunContext`: the sandbox, no policy). Memory tools must follow this split.
- **Host layer** (`4b3f31b`): `@n8n-werk/host` with `HostEnv` (`dataDir`, `cipher`, `sandboxes`, optional `desktop`), a `Dispatcher` serving the host API contract over any transport, and every call marked `portable` or `local-only` (`packages/protocol/src/host-api/capabilities.ts`). This replaces "main process owns storage": the **host** owns it, and memory calls are `portable`, so a remote client gets them for free.
- **Repo identity** (`repo-identity.ts`): each folder records its canonical remote (`github.com/acme/api`). Project memory is keyed on that, so the same repo shares memory across clones, worktrees and machines.
- **Owner lease and sync cursor** on threads, and **snapshot push** (`pushSnapshots`): patterns to reuse for "one host writes memory at a time" and for syncing it.
- **Saved permission rules** (`control/policy/permission-rules.ts`): auto-approve becomes a permission rule, not a new mechanism.
- **Note ledger** (`intelligence/context/notes.ts`): memory notes in the prompt go through it.
- **KeyCipher**: encryption at rest for hosts without a keychain.

## The planes

| Plane          | Package                                         | Memory's part                                                                                                                                                                      |
| -------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Contract       | `packages/protocol`                             | Entry, proposal and `MemoryStore` types; host-API channels + schemas (`host-api/ipc-channels.ts`, `ipc.ts`), all `portable`; new `memory` domain in `app.ts`                       |
| Intelligence   | `packages/core/src/intelligence`                | Rendering entries for the prompt, `<durable>` extraction in the Observer, dreaming prompt and logic (`memory/longterm.ts`, `memory/dream.ts`), memory context section (`context/`) |
| Control        | `packages/core/src/control`                     | Tool **spec + policy** for `search_memory` and `remember`; origin rules and permission-rule auto-approve (`policy/`); collecting candidates after `observe()` in `loop/session.ts` |
| Execution      | `packages/core/src/execution`                   | Tool **run**: calls the store through an injected handle, never the sandbox. The store is never reachable from the sandbox                                                         |
| Host           | `packages/host` (+ new `packages/memory-store`) | `MemoryStore` implementation on `HostEnv.dataDir`, secret scanner, dreaming scheduler with an owner lease, Dispatcher handlers                                                     |
| Sandbox        | `packages/sandbox`                              | No change. Memory stays outside every `SandboxFactory`                                                                                                                             |
| Client         | `apps/desktop/src/renderer`                     | Memory rail item and view, memory proposal card; talks only to portable host-API calls                                                                                             |
| Electron shell | `apps/desktop/src/main`                         | Only wiring (`app-context.ts`, `electron-env.ts`); no memory logic here                                                                                                            |

## Principles

1. **The host owns memory, in a store.** Core depends only on the `MemoryStore` interface; the host supplies the backend. Same record model everywhere: an embedded database on desktop, Postgres on a cloud host. No code outside a backend knows about files, paths or git.
2. **Every memory call is `portable`.** Nothing needs the machine the user sits at.
3. **Memory is reference, not instructions.** Injected in a labelled block.
4. **Provenance on every entry:** `id`, `source` (thread id), `added`, `confidence` (`observed` | `inferred`), `origin` (`user` | `agent` | `tool`).
5. **No secrets saved.** Scanned before every write.
6. **IDs, not paths.** Entries and proposals have stable ids.

## Data model and scopes

Records, not files:

- **Scope** `{ id, kind: 'user' | 'repo' | 'project', key, ownerId }`. `repo` is keyed on `RepoIdentity.remote` (`github.com/acme/api`), so clones, worktrees and machines share it; `project` is the fallback for folders without a remote. Later: `team`.
- **Entry** `{ id, scopeId, topic, text, source (thread id), origin: 'user' | 'agent' | 'tool', confidence: 'observed' | 'inferred', status: 'active' | 'stale' | 'pending' | 'rejected', pinned, expires, links: entryId[], createdAt, updatedAt, version }`. `topic` replaces the per-file split (`testing`, `build`…).
- **Revision** `{ entryId, version, before, after, actor, reason, at }`: append-only history, which gives History and revert without git.
- **Proposal** `{ id, scopeId, kind: 'add' | 'update' | 'merge' | 'stale' | 'remove', payload, from (thread / dream run), status }`.

The prompt section is _rendered_ from entries (pinned and most-used first, ~2k token cap), in the same one-line style as the spec:

```
- Tests need `pnpm turbo test --filter desktop` [source: thread:1a54b3ef; added: 2026-11-01]
```

## Phases

**Status (Nov 1, 2026): all five phases have a first version.**

- Phase 2: `memoryTools()` (`packages/core/src/control/capabilities/app/memory-tool.ts`) puts user + project entries in a `<memory>` context section (new `memory` prompt slot) and offers one `memory` tool (search, remember, update, forget); changes are app proposals with a `MemoryProposalCard`. The provider re-reads the store on change, so edits reach running threads at their next turn.
- Phase 3: the Observer's `<durable>` lines come back on the `observed` memory event; the host files them as pending proposals (`apps/desktop/src/main/long-term-memory.ts`), skipping duplicates. The Observer is shown current memory so it doesn't repeat it.
- Phase 4: a **Memory** tab in Settings (rather than a rail button): scopes on the left, search, add, edit, pin, mark stale, forget, per-entry history with revert, and a "Waiting for you" list for pending proposals. Live via the `memoryChanged` push.
- Phase 5: `dream()` in `intelligence/memory/dreaming.ts` proposes merges, stale marks, rewrites and retopics; `Dreamer` (`apps/desktop/src/main/dreaming.ts`) runs it daily on the memory model with a file lease so one copy dreams at a time.
- Not yet: per-project on/off, auto-approve rules, "This thread" observations in the view with promote, dreaming cost in `usage.ts`, promotion to AGENTS.md or skills.

### Phase 1: Contract and store

- `packages/protocol`: types, `MemoryStore` (`read`, `search`, `list`, `propose`, `approve`, `reject`, `update`, `remove`, `history`, `revert`), host-API channels and schemas, all `portable`.
- `packages/memory-store`: backend-neutral pieces (scope resolution from `RepoIdentity`, prompt rendering cap, secret scanner, a shared conformance test suite every backend must pass) plus the first backend. **Decided:** the first backend follows the existing stores (`apps/desktop/src/main/stores/`): `memory/memory.json` written atomically, `memory/history.jsonl` appended durably (`JsonMemoryStore`). A database comes later behind the same interface. Secret scanner (gitleaks-style patterns, provider key formats, stored credential values).
- Dispatcher handlers registered in the host, wired in `app-context.ts`.
- Tests with the headless `testEnv` and `connectInMemory`, proving it works without Electron.

**Done when:** write, read, search, revert and a blocked fake key all pass through an in-memory client, and the conformance suite runs against the backend (and an in-memory fake backend).

### Phase 2: Reading memory

- Context section in `intelligence/context/` rendered from user + repo entries, re-sent as a reminder when it changes.
- `search_memory` tool as `{spec, policy, run}`: policy auto-allows (read-only), run queries the store.
- Per-project on/off setting.

**Done when:** a new thread sees memory, and an edit shows up mid-thread as a reminder.

### Phase 3: Writing memory (merge with observational memory)

- `<durable>` section in `OBSERVER_SYSTEM` (`intelligence/memory/prompts.ts`); the Observer also gets the rendered entries to avoid repeats and flag contradictions.
- Candidates saved with the observation, keyed by thread, so they travel with the thread's sync.
- `remember` tool: spec in control, policy builds a `memory` proposal card, run writes through the store after approval.
- Policy: anything traced to a tool result always needs approval; `observed` + `user` entries can be auto-approved by a saved permission rule.

**Done when:** a preference stated in thread A appears in Pending and, once approved, in thread B.

### Phase 4: Memory view

- `'memory'` in `RailView` and a third rail button in `app/app-rail.tsx`.
- Scopes and topics list + search; entries with metadata badges, link to the source thread, edit / delete / pin / forget.
- Tabs: **Long-term** (User / This repo), **Pending**, **Stale**, **History** (revert).
- **This thread**: current observations, read-only, with "promote".
- Uses only portable calls, so it works against a remote host. Prototype with the `preview` skill first.

### Phase 5: Dreaming

- Scheduler in the host (idle, after N threads, or daily), not in Electron, so a headless or cloud host runs it too.
- Owner lease per memory scope (same idea as the thread lease) so only one host dreams at a time.
- Input: `<durable>` candidates + the store. Output: proposals only (new, merge, `stale`, promote to AGENTS.md or a skill).
- Runs on the memory model from `runtime.ts`; cost under the memory line in `usage.ts`.

## Learning loop (Nov 14, 2026)

Why: on the live store, 544 of 623 candidates in a day were dropped by a first-come budget before being looked at, a preference restated seven times counted once, 23 of 31 saved entries were facts the code already answers, and every turn got the same recency-ordered index whatever the work was.

| Step       | What happens                                                                                                                                                                                                                                                                 | Where                                                               |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Capture    | Every background candidate that passes the safety and shape guards is a sighting. A copy of an entry strengthens it. What the budget holds back is kept as a signal, not dropped; the budget takes the best known of a batch first and never holds back the user's own words | `packages/host/src/memory-watch/evidence.ts`, `index.ts` (`gate`)   |
| Promote    | Kept on first sight: what the user said, a correction, a fail-then-pass command, a gotcha, anything else seen or read. A guess, and a fact about where code lives, wait until `repeatThreads` (2) conversations show them                                                    | `ready()` in `packages/host/src/memory-watch/index.ts`              |
| Infer      | The Observer and reviews may suggest a habit the user shows without stating it (`[user]` without `[said]`). It is a signal until a second conversation shows it, then saved marked inferred (or sent to the inbox when "ask me first" is on)                                 | `prompts.ts`, `review.ts`, `policy.ts` (`shownAgain`)               |
| Cue        | The classifier gives each entry 3 to 6 `cues`: words a request or command would contain when it matters. Dreaming fills them in for entries that have none (`CUES`)                                                                                                          | `classify.ts`, `dreaming.ts`, `MemoryFields.cues`                   |
| Recall     | At each turn's start (with the user's message) and after each step (commands run, MCP servers called), entries are scored on cues, topic, text and details, rare words counting more, times strength. Up to 3 per turn and 2 per step are told in a reminder, once a thread  | `packages/core/src/intelligence/memory/recall.ts`, `memory-tool.ts` |
| Strengthen | Per entry: the conversations that showed it and how often it was recalled, fading over 90 days. Used to rank recall and shown to dreaming (`[seen in N conversations]`) for the core set                                                                                     | `strengthOf()` in `evidence.ts`                                     |
| Summarise  | Dreaming writes one `profile` entry in the user's own memory (2 to 4 sentences from their entries), always core                                                                                                                                                              | `PROFILE` in `dreaming.ts`                                          |
| Feedback   | Rejecting a proposal or removing an entry by hand tombstones its text; approving one carries its sightings to the entry                                                                                                                                                      | `memory-handlers.ts`, `MemoryWatch.removedByUser`                   |

Failure contracts: memory stays a side effect. A recall or evidence error never reaches the turn (note sources are caught by the ledger; the watch logs and moves on). Losing `memory/evidence.json` loses counts only. Signals are stored only after the secrets and personal-data scans pass.

Not done yet: a view of signals in the Memory page, a real-model eval over saved threads (`replayThreads`), embeddings (see below).

One-time import: `importLegacyMemory` (`packages/host/src/memory-import.ts`) takes in the memory of a data folder the rename left behind and moves entries to a repository's new remote.

## Precision, feedback and tidying (Nov 14, 2026, second pass)

Why: replaying recall over 52 real threads (`pnpm memory:replay` in `packages/host`), 38% of messages brought something up and about a quarter of it, judged by hand on a sample, had to do with the message. Messages the app writes (retry, continue, commit) were scored like the user's, two shared common words were enough, a long paste matched whatever it happened to contain, and every path in a command matched every entry that names a file. None of the 143 entries had cues and 141 sat under `general`.

| Step     | What happens                                                                                                                                                                                                                                                                                                                                | Where                                                               |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Measure  | `pnpm memory:replay` replays every user message (or, with `--steps`, every command and tool call) of the app's saved threads through today's scoring and prints how often anything is recalled, which entries come up in many unrelated threads, and a sample with the shared words. Reads the data folder, writes nothing                  | `packages/host/scripts/memory-replay.ts`                            |
| Recall   | Only what the user typed is scored (no app-written messages, no fenced pastes). A cue qualifies an entry; without one, the shared words must include a rare one and be a real share of both the entry (`cover`) and the message (`focus`). A command counts for what it does (`git commit`, `pnpm test`), not its paths                     | `recall.ts` (`qualifies`, `commandActions`), `session.ts`           |
| Subject  | A message too short to say what it is about is read with the thread's title, at a lower weight                                                                                                                                                                                                                                              | `RecallInput.context`, `memoryTools({subject})`                     |
| Feedback | A turn an entry was recalled in that runs to its end counts for it; one the user interrupts or stops counts against it a little; the user's "Not relevant" counts against it a lot. Being recalled earns nothing by itself                                                                                                                  | `MemoryWatch.follow`, `strengthOf()` in `evidence.ts`               |
| Show     | `memory.recalled` events say what a turn was given; the turn's footer shows "Used N memories" (each with "Not relevant") and "Learned N things" (each with "Undo", which also stops it being suggested again)                                                                                                                               | `memory-marks.tsx`, `memoryLearned` / `memoryUndo` in the host      |
| Tidy     | Dreaming files every entry under `general` into a real topic and gives cues to every entry without them (both applied directly, also in the user's memory), is told which entries name code the repository no longer has (`git grep`), and proposes retiring user entries that were features or one-off requests. "Tidy memory" runs it now | `dreaming.ts`, `goneFromCode` in `memory-source.ts`, `Dreamer.tidy` |
| Capture  | What the user wants built or changed in a product is a task detail, not a preference; a task detail labelled as the user's is kept as the project's goal, so it doesn't follow them into other projects                                                                                                                                     | `classify.ts`, `prompts.ts`, `review.ts`, `policy.ts`               |
| Check    | `pnpm memory:eval` in `packages/core` runs the classifier on a real model over statements whose label is known (needs `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`)                                                                                                                                                                              | `packages/core/scripts/memory-classify-eval.ts`                     |

After the recall changes, on the same threads: 7% of messages bring something up, and roughly four in five of those, judged by hand, have to do with the message. That is with no cues at all, so it is the floor: most entries can only be found through their own words until a tidy run gives them cues. Rerun the replay after one.

Embeddings: not added. The misses left are entries without cues, which tidying fixes without a model call per turn. Worth another look only if the replay still shows clear misses once entries have cues.

## Cloud and mobile

- A cloud host plugs in a Postgres `MemoryStore` with the same record model and the same conformance suite (rows + revisions + full-text search, encrypted with `KeyCipher`, row-level access per owner/team). Moving to cloud is a backend swap plus a one-time upload of local records, not a format migration.
- Export/import to the Agent Memory Repo Markdown format stays available for portability and for people who want memory in a git repo.
- The phone is just another client over the Dispatcher's transport: Pending as swipe-to-approve, search, forget, push notifications for proposals.
- Desktop caches memory offline and syncs proposals in batches, reusing the sync-cursor and snapshot-push patterns. Conflicts go to Pending.
- Team memory: a shared scope with read/approve permissions.

## Risks and safeguards

| Risk                          | Safeguard                                                                            |
| ----------------------------- | ------------------------------------------------------------------------------------ |
| Wrong facts drift in          | Provenance, confidence, Pending, dreaming marks `stale`, `expires`                   |
| Prompt injection              | `origin` tracking; tool-derived text always needs approval; reference-only block     |
| Secret leaks                  | Scanner on every write; encryption at rest on cloud hosts                            |
| Token cost                    | Rendered-section cap, search on demand, candidates from the Observer's existing call |
| Two hosts writing at once     | Owner lease per scope; proposals, not direct writes                                  |
| Overlap with AGENTS.md/skills | Rules vs procedures vs learned facts; dreaming suggests promotions                   |

## Open questions

- How the approval card's answer travels back to the session under the new `{spec, policy, run}` split (not traced).
- Naming: `@n8n-werk/host` already has `memory-transport.ts` (in-memory transport). Pick names that don't collide, e.g. `MemoryStore` → `RecallStore`, or keep and document.
- Rail icon and label.
- Local backend: `node:sqlite` (built in, needs Node 22.5+ in Electron and headless hosts) vs a dependency like `better-sqlite3`. Nothing in the repo uses SQLite yet.
