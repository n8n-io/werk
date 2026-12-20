# Loop CLI parity: plan

Make `loop` (the CLI) a third way to run the same host the desktop app and `apps/server` run, so it has the app's defaults and capabilities by construction, and shares threads, settings and accounts with them instead of copying them.

## Where we are

- `packages/host` builds a full host with no Electron (`createHost`). Three places boot it today, each building its own `HostEnv` and startup steps by hand: the desktop's in-process host (`apps/desktop/src/main/electron-env.ts`), the desktop's utility server (`apps/desktop/src/server/index.ts`) and the cloud server (`apps/server/src/env.ts`).
- `apps/cli` doesn't boot a host. It runs core's harness directly (`harnessTools`, `harnessSessionOptions`) with its own model resolution, defaults and JSONL sessions. It has no MCP servers, long-term memory, threads, bots, worktrees, browser, pages, approvals or `ask_user`, and nothing it does shows up in the desktop app.
- Defaults the desktop starts with live in the app (`DESKTOP_FLAG_DEFAULTS` in `apps/desktop/src/main/server-flag.ts`), so other hosts can't share them.

## Principles

1. **One host, several shells.** The desktop, the server and the CLI differ only at the edge: how they show things and which `DesktopShell` features they offer. Everything an agent does comes from `packages/host`.
2. **Defaults live in the host.** A flag the CLI doesn't pass means "whatever the desktop does", not a CLI default.
3. **One data folder, one owner.** The CLI uses the desktop's data folder by default. If a host already holds it, the CLI connects to that host instead of opening a second one.
4. **Parity is tested, not remembered.** A test fails when the CLI's host would differ from the desktop's.

## Phases

### 1. One way to boot a host

- Add `bootHost(edge)` to `packages/host`: picks storage (files, database or account remote storage), sets PATH (`appendBundledBinToPath`, `adoptLoginShellPath`), sets up telemetry, calls `createHost` and starts MCP after the first calls. `edge` gives only what differs: `desktop` shell, `images`, `sandboxes`, `cipher`, `cloudOnly`.
- Move `DESKTOP_FLAG_DEFAULTS` into `packages/host` as the host's defaults; the dev build and cloud server still override what they need.
- Port the desktop's in-process host, utility server and `apps/server` to `bootHost`. No behaviour change.
- Done when all three entry points only build their edge, and `packages/host/test/create-host.test.ts` boots the same way.

### 2. The CLI boots or attaches to a host

- **Data folder:** the desktop's by default (`~/Library/Application Support/n8n Loop` on macOS, `$XDG_DATA_HOME/n8n-loop` on Linux), overridable with `--data-dir` or `LOOP_DATA_DIR`.
- **Attach:** the host serves its existing port RPC (`servePort`, `RpcPeer`) on a Unix socket at `<dataDir>/host.sock`, owner-only. When `tryLockDataDir` says a desktop or server holds the folder, the CLI connects there; otherwise it calls `bootHost` with the CLI edge and holds the lock while it runs.
- **Account:** when signed in (the desktop's stored session, or `loop login` on a machine without the app), the CLI boots with remote storage by default, so its threads sync to the server like the desktop's. `--local` keeps a run on the local data folder only.
- Done when a thread started in `loop` shows up live in the desktop app, and one started in the app can be continued from `loop`.

### 3. The CLI as a host client

- Commands: `loop` (interactive, in the current folder's project), `loop -p "…"` (one run, today's flags and `--output text|json|stream-json` kept), `loop threads`, `loop resume <id>`, `loop bots`, `loop mcp` (list, add, sign in), `loop settings`, `loop login` (account).
- Folder to project: the CLI finds or adds the project for `--cwd` through the project handlers, the same way the app does on Add folder.
- Every call goes through the host's invokes and pushes (`HostClient`): send, stop, approval cards, `ask_user`, MCP sign-in cards, memory approvals. Interactive runs answer them in the terminal; `-p` runs answer by `--policy` and tell the model nobody is there to ask (today's "Working unattended" section becomes a host thread option).
- `--model`, `--effort`, `--policy`, `--context-limit` set the thread's settings through the host. When absent, the thread gets the app's defaults.

### 4. Desktop features without a desktop

- **Images:** a Node `ImageCodec` (sharp) so attachments are resized as in the app instead of `passthroughImages`.
- **Browser:** a Playwright-backed `BrowserControl` (headed locally, headless elsewhere) so the browser tools exist.
- **Pages and views:** `inspectPage` via Playwright; `show_page` writes to the thread's pages folder and prints its path or a local URL; `show_view` renders as text.
- **Notifications:** terminal bell, or `osascript` on macOS.
- **MCP OAuth:** the local `127.0.0.1` callback works on a laptop; on a remote machine, print the URL and return through the account server's OAuth proxy (`ExternalOAuthCallback`).
- Pickers and the other `local-only` calls the CLI doesn't need stay refused, as for any remote client.

### 5. Running it elsewhere

- **Sandbox:** not in the first release. On Linux, `localSandboxes('auto')` runs without OS isolation and the CLI says so once at startup. A bubblewrap backend in `packages/sandbox` comes later.
- **Packaging:** `pnpm cli:package` builds `apps/cli/out/loop-cli-<version>.tgz`: the esbuild bundle with the canvas kit and the host's skills beside it, and ripgrep, PGlite, embedded Postgres, sharp and Playwright as real dependencies, so npm installs their platform binaries (`npm install -g loop-cli-<version>.tgz`, Node 24). CI installs it on Linux and runs `apps/cli/scripts/smoke.mjs`. Linux amd64 and macOS arm64 first.
- **Secrets:** `plainCipher` on a laptop, as the desktop; `KeyCipher` with `LOOP_SECRET_KEY` on shared machines.

### 6. Keeping the three in sync

**Done.** `apps/cli/test/parity.test.ts` boots the desktop's edge (as `HostRuntime.bootLocal` builds it, Electron's pieces stood in) and the CLI's (`cliEdge`) on one data folder and fake model, and compares flags, thread defaults, skills, tools offered, system prompt and context (tool catalog included); only `DesktopShell` pickers, trash and `notify` may differ. Turbo's tag rules are transitive (`host` depends on `core`), so the boundary is `apps/cli` not depending on `@n8n-werk/core`/`@n8n-werk/sandbox` (`turbo boundaries` fails an undeclared import) plus a `no-restricted-imports` override in `.oxlintrc.json`. The Mac release builds the CLI tarball at the same version and attaches it to the GitHub release. The version handshake is tested in `apps/cli/test/connect.test.ts`.

- **Parity test:** boot a host with the desktop edge and with the CLI edge on the same data folder and fake model; compare feature flags, the tool catalog, prompt sections, skills and thread defaults. Any difference fails, except an explicit allowlist (e.g. no pickers in the CLI).
- **Boundaries:** `apps/cli` may import `@n8n-werk/host` and `@n8n-werk/protocol`, not `@n8n-werk/core`, so a second harness can't grow back.
- **Version handshake:** attaching over the socket or to a server checks the protocol version and says which side to update.
- **One release:** `pnpm release` builds and versions the CLI with the desktop and server.
- **CI:** smoke-test the packaged CLI on Linux (boot, one `-p` run against the fake model, attach to a running host).

### 7. Retire the old CLI

**Done**, but for comparing scores. The standalone harness is gone; `-p` adds `--model <provider>/<model>` (or `LOOP_MODEL`) to a fresh `--data-dir` as Settings would, keyed by the provider's env var, through `--base-url` when given. The Terminal-Bench adapter installs the packaged tarball in the task container and calls `loop -p … --base-url <proxy>/v1`; the Vertex proxy now also takes the Anthropic API. Old JSONL sessions aren't imported: `loop` points to `~/.n8n-loop/cli/sessions` once per data folder.

Left: a real Terminal-Bench run to compare scores; the adapter's in-container `npm install` needs the npm registry; the old `--memory-model` has no flag (the host picks the observer model).

- Remove `apps/cli/src/model.ts`, `run.ts` and `sessions.ts` once `-p` runs on the host; import old JSONL sessions into threads once.
- Move the Terminal-Bench harness onto the new `-p` path and check its scores don't drop.

## Decisions

- The CLI uses the desktop's data folder by default; `--data-dir` or `LOOP_DATA_DIR` overrides it.
- Linux sandboxing isn't needed for the first release.
- A signed-in `loop` uses the account (remote storage) by default; `--local` opts out.
