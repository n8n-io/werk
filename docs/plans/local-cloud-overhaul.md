# Local vs. Cloud Overhaul: Holistic End-to-End Plan & Verification Matrix

## Problem

The local vs. cloud separation currently has three compounding weaknesses across correctness, database performance, and multi-instance scalability:

1. **Correctness & security gaps across the cloud boundary:**
   - `/api/cloud-provider/*` does not verify `boxId` ownership against the caller's `accountId` (cross-account IDOR risk).
   - `RemoteSyncWatcher` parses `event:` SSE headers that `apps/server/src/http.ts` never emits (`http.ts` sends `data: {"name":...}`), leaving desktop live sync silently dead while self-echoes would trigger full cache invalidations once fixed.
   - `RemoteStorage` has read-vs-write cache races (stale in-flight reads overwriting post-write state), returns mutable live references, and misses `threadLog.ids` invalidation.
   - Turn leases use caller `Date.now()` instead of Postgres `NOW()`, swallow renewal loss instead of aborting split-brain turns, and don't fence late writes.
   - Long-lived `exec-stream` / `pty/open` streams lack heartbeats, treat unexpected EOF as exit code `0`, storm one HTTP POST per keystroke, and never re-verify revoked tokens.
2. **Database overhead on both PGlite and Postgres:**
   - **PGlite (`packages/host/src/data/pg/sql.ts`):** Runs default synchronous WAL durability (fsync per commit) and serializes statements one-by-one across `worker_threads`.
   - **Postgres (`packages/host/src/data/pg/server-sql.ts`, `apps/server/src/account-hosts.ts`):** Every tenant-scoped `storageRpc` creates and discards a fresh `pgStorage` handle (throwing away `PgThreadLog`'s `kept` hash and metadata caches so every save re-fetches all row hashes), and every tenant query pays 4 round-trips (`BEGIN` → `set_config` → query → `COMMIT`).
   - **Shared SQL (`packages/host/src/data/pg/pg-storage.ts`, `migrations.ts`):** `rowsOf()` re-stringifies and re-hashes every message/event from index 0 on every save; `thread_events (account_id, thread_id, seq)`, `sync_tombstones (account_id, deleted_at)`, and `thread_leases (expires_at)` lack indexes.
3. **Stateful single-instance coupling on Cloud Run:**
   - Every open Mac app holding `GET /api/events` boots a full `AccountHost` + hydrates GCS blobs onto tmpfs and blocks `evictIdle()` forever (OOM risk).
   - Change notifications only hit in-process `this.hosts.get(accountId)`, breaking multi-instance Cloud Run fanout.
   - Public `GET /healthz` exposes internal pool and memory telemetry.

---

## Benefits

- **Fast on both PGlite and Postgres:** Sub-10ms local PGlite writes (relaxed durability + WeakMap row-hash caching + indexed queries) and 2–4× faster Cloud SQL RPCs (cached lightweight tenant storage handles, indexed tail reads, bounded pools).
- **Multi-tenant & multi-instance safe:** Enforced `boxId` ownership, per-account PTY quotas, idle provider/storage eviction, lightweight `LISTEN/NOTIFY` push hub that never pins `AccountHost`s, and gated `/healthz` diagnostics.
- **Zero silent data loss:** DB-clock fenced turn leases that abort on loss, race-free `RemoteStorage` caching, resilient PTY/exec streaming with heartbeats and token rechecks, and retry-without-recreate sandbox wake.

---

## Holistic 4-Stage Plan

### Stage 1: Correctness, Security & Protocol Hardening

1. **Tenant-scope cloud sandboxes (`apps/server/src/account-hosts.ts`, `packages/sandbox/src/cloud/remote-provider.ts`):**
   - Track and verify `boxId → accountId` ownership on every `/api/cloud-provider/*` RPC, `exec-stream`, and `pty/open` call.
   - Enforce per-account max active PTYs (`RemotePtyRegistry`), evict idle providers and close idle account PTYs in `AccountHosts.evictIdle()`.
   - Add `{type: 'ping'}` heartbeats + periodic session token re-validation on `exec-stream` and `pty/open`, coalesce rapid PTY writes, surface write failures, and treat unexpected stream EOF as error exit `1` (not `0`).
2. **Race-free `RemoteStorage` caching (`packages/host/src/data/remote-storage.ts`):**
   - Track per-key/global cache generations so stale in-flight reads never poison post-write cache.
   - Clone cached mutable values (`structuredClone`) on read/write.
   - Invalidate `threadLog.ids` on write/remove; pass `x-loop-origin` header for self-echo suppression.
3. **Fix `RemoteSyncWatcher` protocol & scoped invalidation (`packages/host/src/data/remote-sync-watcher.ts`, `apps/desktop/src/main/host-runtime.ts`, `apps/desktop/src/server/index.ts`):**
   - Parse `data: {"name":...}` JSON frames (and lightweight `/api/sync/events` frames), ignore self-originated writes, and pass scoped invalidation (`workspace` | `documents` | `{threadId}` | `all`) instead of clearing the entire cache on every push.
4. **Harden turn leases with DB clock & fencing (`packages/host/src/data/pg/pg-storage.ts`, `packages/host/src/app-context.ts`):**
   - Default `acquireLease` / `leaseOwner` to Postgres `NOW()` (still accepting explicit `now` for deterministic unit tests).
   - Abort an active local turn in `AppContext` if lease renewal returns `false`; guarantee lease release on any post-acquire error.
   - Fence `PgThreadLog.write` against active leases held by another owner when `leaseOwner` is provided.
5. **Gate `/healthz` diagnostics (`apps/server/src/http.ts`, `apps/server/src/server.ts`):**
   - Return minimal `{ok: true}` publicly; return detailed `pool` and `memoryMb` only when explicitly authorized or in test/debug mode.

### Stage 2: PGlite & Postgres Performance Overhaul

1. **PGlite fast path (`packages/host/src/data/pg/sql.ts`):**
   - Enable `relaxedDurability: true` for on-disk desktop PGlite databases with explicit `CHECKPOINT` on clean `close()`.
   - Support batched queries inside the PGlite worker to cut `postMessage` overhead.
2. **Postgres & `AccountHosts` fast path (`apps/server/src/account-hosts.ts`, `packages/host/src/data/pg/server-sql.ts`):**
   - Cache lightweight TTL-evicted `pgStorage` instances per account for `storageRpc` (separate from heavy `AccountHost`s) so `PgThreadLog.kept` and `metas` stay warm across RPCs without booting hosts or hydrating GCS blobs.
   - Keep `SharedPgPool` strictly bounded with `connectionTimeoutMillis`, `idleTimeoutMillis`, `allowExitOnIdle`, and multi-instance sizing guidance.
3. **Shared SQL & Schema (Migration 4, expand-only, `packages/host/src/data/pg/migrations.ts`, `packages/host/src/data/pg/pg-storage.ts`):**
   - Add indexes: `thread_events (account_id, thread_id, seq)`, `sync_tombstones (account_id, deleted_at)`, `thread_leases (expires_at)`.
   - Cache serialized JSON + SHA-256 row hashes in a `WeakMap<object, Row>` inside `PgThreadLog` so incremental saves on 500+ message threads are O(changed) instead of O(N) CPU on both PGlite and Postgres.

### Stage 3: Lightweight Multi-Instance Sync Hub (`LISTEN/NOTIFY`)

1. **Lightweight `GET /api/sync/events` SSE endpoint (`apps/server/src/account-gate.ts`, `apps/server/src/account-hosts.ts`):**
   - Subscribe desktop `RemoteSyncWatcher` to a lightweight `AccountChangeHub` backed by Postgres `LISTEN/NOTIFY` (`account_changes`) + in-process fallback.
   - Never boots `AccountHost`, never hydrates GCS blobs, and never blocks `AccountHosts.evictIdle()`.
   - Fans out writes across N Cloud Run instances automatically, tagging each notification with `scope` and `origin` so desktop ignores its own writes.
   - `RemoteSyncWatcher` connects to `/api/sync/events` and falls back to `/api/events` on 404 for backwards compatibility.

### Stage 4: Local-First Desktop Sync & Future UX Parity

- Local PGlite shadow/delta-sync engine for offline-capable signed-in desktop, WebSocket-multiplexed in-sandbox daemon, dirty-worktree auto-checkpointing, and Mac-as-a-Compute-Node (tracked as follow-on milestones on top of Stages 1–3).

---

## End-to-End Verification Matrix (Simple + Complex Seeds)

Every surface is verified with **both Simple Seeds and Very Complex Seeds**:

| Surface                                                  | Simple Seed                            | Very Complex Seed                                                                                                                                                                                                  |
| -------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **PGlite (local embedded DB)**                           | 1 project, 2 threads, 5 messages       | 25 projects, 100 threads, 500-message / 1,000-event thread, incremental tail saves, tombstones, concurrent read/write burst, clean `CHECKPOINT` + reopen                                                           |
| **Postgres / Multi-Tenant RLS**                          | 2 accounts, basic CRUD                 | 10 concurrent accounts, 50 threads/account, concurrent `SharedPgPool` burst (`totalCount <= max`, `waitingCount -> 0`), RLS zero-bleed, Migration 4 index usage                                                    |
| **RemoteStorage & Caching**                              | Single read/write/invalidate           | Concurrent read-vs-write generation race, caller object mutation isolation, 502/503 retries, `threadLog.ids` invalidation, `auth.json` `plainCipher` ↔ `KeyCipher` round-trip                                      |
| **Live Sync (`AccountChangeHub` + `RemoteSyncWatcher`)** | 1 desktop + 1 cloud write              | Multi-client SSE against real `createHttpServer`, self-origin echo suppression, scoped invalidation, idle `AccountHost` eviction while desktop SSE stays connected, disconnect/reconnect catch-up                  |
| **Turn Leases & Fencing**                                | Acquire → reject 2nd device → release  | DB-clock expiry, mid-turn lease loss → automatic turn abort, post-acquire throw cleanup, fenced late write rejection                                                                                               |
| **Cloud Sandbox, Streaming & PTY**                       | 1 box, 1 exec, 1 PTY                   | Cross-account `boxId` IDOR rejection, per-account PTY quota cap, rapid keystroke batching, heartbeat keepalive, unexpected EOF → exit 1, transient 502/503 wake retries preserving dirty files, 404 box recreation |
| **Health & Security**                                    | Public `/healthz` returns `{ok: true}` | Detailed diagnostics gated, revoked token drops active stream/SSE                                                                                                                                                  |
