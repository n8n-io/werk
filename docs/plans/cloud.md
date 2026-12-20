# Cloud: plan

Use Rokura away from the Mac (browser now, iOS later) without keeping the Mac on. A small always-on **cloud host** runs the agent loop, threads and settings; every thread it runs works in a **cloud sandbox**. The desktop app stays local by default and can also run a single thread in a cloud sandbox.

Builds on [remote-ready](./remote-ready.md) and [remote-access](./remote-access.md) (host extracted, capability-aware renderer, resumable events, no host paths in the contract). Takes the Daytona part of [takeover](./takeover.md) and makes it the base instead of a takeover target.

## Shape

| Where the user is  | Host runs                  | Thread's files and commands                           |
| ------------------ | -------------------------- | ----------------------------------------------------- |
| Desktop app        | Electron main process      | Local (seatbelt) by default, cloud sandbox per thread |
| Browser, later iOS | Cloud host (`apps/server`) | Always a cloud sandbox                                |

- In the UI and in code it is a "cloud sandbox". Daytona is the first provider, behind an adapter; no screen says "Daytona".
- The cloud host never runs agent commands on its own machine. That's why it needs no Linux sandbox: everything goes to the cloud sandbox.
- Desktop and cloud host are separate hosts with their own data at first: no thread moves between them, no settings sync.
- No Tailscale, VPN or LAN setup. For now the cloud host runs as a local server on the dev machine (`localhost`); threads still run in cloud sandboxes. Deploying it to a cloud platform on the public internet comes later and needs no code changes beyond config.

## Principles

1. **The thread's workspace is wherever its sandbox is.** Nothing reads or runs git on a thread's files except through its `Sandbox` and `GitHost`.
2. **One code path.** A cloud thread on desktop and one on the cloud host run the same code; desktop is how it gets tested first.
3. **The provider is an adapter.** `CloudSandbox` implements `Sandbox`/`GitHost` on a small provider interface; Daytona is one implementation.
4. **Cloud threads start from git.** A cloud sandbox clones the project's remote and works on a branch; local-only folders can't run in the cloud.

## Phases

### 1. Cloud sandbox (desktop only, behind the per-thread choice)

- `packages/sandbox/src/cloud/`: `CloudSandbox` implementing `Sandbox` and `GitHost` over a `CloudProvider` interface (create, start, stop, delete, exec, read/write files, list, stat). `daytona.ts` implements it with the Daytona SDK.
- Creation is async; the factory hands back a sandbox that creates or resumes its box on first use and reports progress as thread events ("Starting cloud sandbox…").
- Workspace: clone the project's remote at the base commit, branch `rokura/<thread>`; the git token from settings is passed in, never written into the repo.
- Lifecycle: box id stored on the thread record and reused; stops when idle (provider's auto-stop), deleted when the thread is archived or deleted.
- Settings: the existing `daytona` fields become "Cloud sandbox" in the UI (API key, URL, git token). The stored field name can stay; nothing user-facing says Daytona.
- Done when: a test with a fake provider runs a full turn (read, edit, exec, git) in a `CloudSandbox`; a manual run against Daytona does the same.

### 2. Thread placement: local or cloud

- `placement: 'local' | 'cloud'` on the thread record, chosen when the thread is created (composer or new-thread menu: "Local" / "Cloud sandbox"), fixed after.
- Everything the host does to a thread's files goes through its sandbox and `GitHost` instead of the host disk: `git.ts`, `thread-repos`, commit flow, diffs, conflicts, `findFile`/`readFile`, snapshots, turn diffs, previews, attachments the agent writes.
- Features that don't work in a cloud sandbox yet are hidden for cloud threads, using the same capability approach as remote clients (e.g. terminals, open in Finder, worktrees).
- Done when: on desktop a cloud thread runs a turn, shows its changes, commits and pushes its branch; the existing local tests still pass unchanged; a test fails if host code touches a cloud thread's files on the host disk.

### 3. Cloud host (`apps/server`)

- Node entry point: `createHost()` with `KeyCipher` (key from `ROKURA_SECRET_KEY`), `passthroughImages`, no desktop shell, and a sandbox factory that only makes cloud sandboxes. Every thread is a cloud thread.
- MCP: stdio servers would run on the host machine, so the cloud host allows remote (URL) servers only at first. Running stdio servers inside the cloud sandbox comes later.
- Projects are added from a git URL (and branch), not a folder.
- Runs locally for now: `pnpm --filter server dev` (or `start`) with a local data folder and config from env. No deploy, no Dockerfile yet.
- Done when: the server boots locally, and a test drives it through `connectInMemory` to run a turn against a fake model and a fake provider.

### 4. Network transport

- Node `http` plus `ws`, no framework. Numbered request/response frames, pushes with their `seq`, the dispatcher in `remote` mode, reconnect with `threadEventsSince`.
- Done when: `event-resume` and `host-paths` tests pass over a real socket, plus a drop-and-reconnect test.

### 5. Auth and pairing

- Ships with the transport, not after it, even while the server only runs locally, so nothing changes when it's deployed. Locally it serves plain HTTP on `localhost`; once deployed it's on the public internet with TLS from the platform.
- Single user: an admin token set at deploy unlocks pairing; each device gets its own token (stored hashed, revocable, listed in settings). Rate-limit failed attempts.
- Done when: tests show missing, wrong and revoked tokens are refused, and nothing but pairing is reachable without a token.

### 6. Web client

- A browser build of the existing renderer with a socket-backed `window.rokura`, `capabilities: {local: false}`. The cloud host serves the built files.
- Done when: in a real browser you can pair, add a project from a git URL, run a cloud thread, reload partway through and catch up, and terminals and the folder picker are hidden.

## Status (Nov 3, 2026)

All six phases have code and tests; none has been tried against real Daytona or on a deployed server yet.

- Transport is plain HTTP: calls are `POST /api/call`, pushes are server-sent events on `GET /api/events` rather than a
  WebSocket (no dependency, and reconnecting is the same `threadEventsSince` catch-up either way).
- Pairing: the server prints a six-digit code at startup (`POST /api/pairings` makes more); each device gets its own
  token, stored hashed in `devices.json`, revocable with `DELETE /api/devices/:id`. Any paired device can pair or
  revoke others: one user per server.
- Run it: `pnpm --filter @n8n-werk/desktop build:web`, then
  `ROKURA_SECRET_KEY=$(openssl rand -base64 32) ROKURA_WEB_DIR=apps/desktop/out/web pnpm --filter @n8n-werk/server dev`.

## Later

Deploying the cloud host (Dockerfile, persistent volume, a platform, TLS), iOS client (on phases 4 and 5), terminals in cloud sandboxes (Daytona has PTYs), stdio MCP inside the sandbox, preview links from the sandbox, moving threads between desktop and cloud ([takeover](./takeover.md)), settings sync, more providers.

## Order and size

1 and 2 are the core and the biggest: all host-side git and file access has to go through the thread's sandbox. They ship value on desktop alone. 3 is small once 2 is done. 4 and 5 go together. 6 is small because the renderer is already capability-aware.

## Open questions

- Deploy target for the cloud host when it's deployed (Fly.io, Render, a VPS)?
- Cost limits: max running sandboxes, idle stop time, whether archived threads delete their box at once.
- Cloud threads on desktop: should they appear on the cloud host too? (Not at first: separate hosts.)
- What the agent may reach over the network from a cloud sandbox (the local `network` setting has no direct equivalent yet).
