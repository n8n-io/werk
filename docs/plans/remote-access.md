# Remote-ready, part 2: plan

Follow-up to `remote-ready.md`. Finish the preparation it left half done so that a later headless host and mobile client can be added without reshaping the code. Like part 1, this builds no server, network transport, pairing or mobile app; every step ships value on desktop alone and keeps the app working the same way.

## Where we are

- Done: `@n8n-werk/host` (HostEnv, dispatcher, memory transport, host id, snapshots), the `HostApi` contract with `portable` / `local-only` capabilities, pluggable sandboxes, portable worktree paths, `owner` and `lastSyncedSeq` on thread records.
- Broken: `pnpm boundaries` fails with 79 issues because desktop's `@shared/*` alias points into `packages/protocol/src/host-api` (`electron.vite.config.ts`, `tsconfig.web.json`). `pnpm check` is red.
- Half done: runtime, registry, recovery, stores, memory watch and the portable IPC handlers still live in `apps/desktop/src/main`. They run on HostEnv but can't be reused by another app.
- Missing: a guard against `electron` imports in shared packages.

## Principles

Same as `remote-ready.md`, plus: each phase ends with `pnpm check` green and desktop behaving exactly as before.

## Phases

### 0. Fix the groundwork (small, do first)

- Replace `@shared/*` imports with `@n8n-werk/protocol/host-api/*` and drop the alias from `electron.vite.config.ts` and `tsconfig.web.json`. Done when `pnpm boundaries` and `pnpm check` pass.
- Add a guard: a test (or oxlint `no-restricted-imports` override) failing if anything under `packages/` imports `electron`.

### 1. Finish extracting the host

- Move into `packages/host`: `runtime.ts`, `thread-registry.ts`, `thread-recovery.ts`, the `thread-*` helpers, `worktrees.ts`, `branch-sync.ts`, `fork.ts`, `git.ts`, `turn-history.ts`, `message-queue.ts`, `usage.ts`, `long-term-memory.ts`, `memory-watch/`, `stores/*`, and the portable handlers in `ipc/*` (all but terminal, dev-data and window/preview glue).
- `createHost({ env, sandboxFactory })` returns `{ dispatch, events, dispose }` covering every portable `HostApi` call.
- Desktop's `main/index.ts` becomes: build `electron-env`, `createHost`, attach `ipcAdapter`, then register local-only handlers (terminals, tabs, dialogs, preview).
- Done when: desktop runs unchanged and a Node test boots `createHost` with a temp `dataDir` and runs a full turn against a fake model through the memory transport.

### 2. Make the renderer a capability-aware client

- The renderer reaches the host only through a typed `HostClient` built on `window.rokura`, never through ad-hoc preload calls.
- The client reads each call's capability; UI for `local-only` features (terminal, preview, file dialogs, reveal in Finder) checks a `canUse(capability)` flag. On desktop it is always true, so nothing changes visibly.
- Done when: a renderer test with `canUse('local-only') = false` renders threads without the local-only UI and without errors.

### 3. Resumable event stream

- Give every pushed host event a per-thread sequence number taken from the journal.
- Add `HostApi` call `threadEventsSince(threadId, seq)` that replays from the journal.
- The renderer tracks the last seq per thread and uses the replay on reload (useful today: no lost state after a renderer reload).
- Done when: a memory-transport test drops the subscriber mid-turn, resubscribes with its last seq and ends with identical thread state.

### 4. No host paths across the contract

- Audit `HostApi` for calls that send or return absolute host paths (attachments, file reads, locate-file, previews); replace with ids or project-relative paths resolved by the host.
- Done when: a test scans `HostApi` schemas / recorded traffic in the host test and finds no absolute paths outside `local-only` calls.

## Explicitly not now

Headless server (`apps/server`), WebSocket transport, auth and pairing, mobile/PWA client, cloud containers, Linux sandbox, sync backend.

## Order and size

0 is a few hours and unblocks CI. 1 is the largest (mostly mechanical moves). 2, 3 and 4 are small to medium and can run in parallel after 1.

## Open questions

- Should `threadEventsSince` replay raw journal entries or the derived events the renderer already consumes?
- Which renderer components should later move into a shared UI package, and should phase 2 already split them out?
