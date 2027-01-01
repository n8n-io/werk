---
name: mod-author
description: Build, edit, reload, and debug n8n Werk mods (custom sidebar panels, icon-rail pages, status pills, composer banners, thread badges/menus, Cmd+K commands, bot integrations, and automations). Use whenever the user asks to create, customize, or fix an n8n Werk mod or custom UI panel/sidebar.
---

A **mod** is a folder containing a `mod.json` manifest and a `host.ts` entrypoint (plus optional HTML files for custom UI). No build step or `package.json` is needed — n8n Werk strips TypeScript types and loads `host.ts` directly on Node.

## Workflow (on-demand reload, no file watcher)

1. Call `werk_mods` (in the tool catalog's `werk` namespace) with `action: "list"` first. This gives you the exact `userDir` path on this machine and lists existing mods, their ids, folders, statuses, and errors.
2. Start a new mod with `werk_mods` `action: "new"` (`id`, `name`, `description`, `starter: "host" | "window"`). It makes a git repository in the standard layout, so that the mod can be shared later; see [A mod is a repository](#a-mod-is-a-repository). Pass `folder` only when the user names a place of their own. Then create or edit files in:
   - **User mod** (personal, active across all workspaces): `<userDir>/<id>/`. A new one stays in `needs-review` until the user approves it in Settings → Mods, and so does one whose code changed: tell the user, and that **Approve and allow changes until I quit** there lets you go on editing without asking each time. You can't approve it, and must not try. What a mod keeps in its folder as data (`.json`, `.log`, `.sqlite`, images) is no change to its code; `ctx.storage` is still the better place.
   - **Workspace mod** (shared in a repo): `<workspace>/.n8n-werk/mods/<id>/` (legacy `.n8n-loop/mods/<id>/` is also scanned; stays in `needs-review` until the user approves it in Settings → Mods).
3. Call `werk_mods` with `action: "reload"` (and optional `id`) right after writing or editing files. n8n Werk rescans disk, hot-reloads changed or previously errored mods, and returns the live status, registered UI slots, and any load/runtime error.
4. If the mod is `disabled`, call `werk_mods` with `action: "enable"` and `id` (optionally pass `workspaceIds: ["<id>", ...]` to scope to specific workspaces, or `null` for all workspaces); one in `needs-review` needs the user's approval first.
5. Smoke-test any RPC handler with `werk_mods` `action: "rpc"` (`id`, `method`, `payload`).
6. Verify any panel, rail page, or artefact tab with `werk_mods` `action: "check"` (`id`, optional `kind: "panel" | "rail" | "artifact"`, `slotId`, `theme: "dark" | "light" | "both"`, and interactive `steps: [{click?, fill?, waitFor?, eval?}]`). It wires a live RPC bridge to your mod's real `ctx.rpc` handlers, waits for initial RPCs to settle, runs any interactive steps, checks for JS/asset errors and unknown `<werk-icon>` fallbacks, and captures dark/light PNG screenshots — inspect the screenshots to verify native visual fit in both themes, and never spin up a throwaway localhost server.
7. Read runtime logs and HTML iframe errors with `werk_mods` `action: "logs"` (`id`, optional `limit`, `clear`) instead of adding temporary debug RPC methods.
8. Once verified, you can open a rail page or panel directly for the user with `werk_mods` `action: "open"` (`id`, optional `kind`, `slotId`). If reload, RPC, check, or logs report an error, fix the file and reload again in the same turn.

## A mod is a repository

One mod, one git repository, with `mod.json` at its top. `action: "new"` writes the whole layout: `mod.json`, `host.ts` or `window.js`, `README.md`, `CHANGELOG.md`, `LICENSE`, `test/mod.test.mjs` and a CI check.

- **Install:** the user opens Settings → Mods → Add → From GitHub and pastes `owner/repo`, a link to a folder in a repository, or `owner/repo@v1.2.0` to stay at a version. Private ones work with git's sign-in on their computer. Only the user can add or update a mod. When they ask you to install one, tell them this; don't clone it into the mods folder.
- **Commit what runs:** Werk never builds a mod and never runs `npm install`. Commit the built `window.js` or `host.ts` with no packages to import. Put the build in `build.mjs`: `npm test` then checks that the committed file is what it makes.
- **Release:** raise `version` in `mod.json`, add a `## [x.y.z]` heading to `CHANGELOG.md` with what is new for users, commit, and tag `vx.y.z`. People get the newest such tag, or the newest commit when there is none. They see those changelog entries before they update.
- **Run `npm test` before you commit.** Commit in the mod's own repository. Push, or make the repository on GitHub, only when the user asks; suggest the name `werk-<id>` and the topic `werk-mod`.
- **Several mods in one repository** also work, each in a folder at its top or in `mods/`.
- **A mod from someone else's repository** (`from:` in `list`): a change to its files is replaced by the next update, with a copy kept in `.replaced`. Say so before you change it. The user can press "Make it my own" on its page first.

## Manifest (`mod.json`)

```json
{
  "id": "rig-panel",
  "name": "Local n8n Rig",
  "description": "Start, stop, and inspect local n8n instances from a sidebar panel.",
  "icon": "terminal",
  "group": "Workspace",
  "version": "1.2.0",
  "werk": ">=0.1.97",
  "host": "host.ts",
  "permissions": ["ui.slots", "workspace.read"],
  "secrets": [
    {
      "key": "API_TOKEN",
      "label": "API token",
      "placeholder": "Optional token",
      "required": false
    }
  ]
}
```

- `id`: lowercase kebab-case (`/^[a-z0-9][a-z0-9-]{0,63}$/`).
- `version` (optional): the mod's own, as in its newest changelog entry and tag.
- `werk` (optional): the oldest n8n Werk it runs in, written `>=x.y.z`. An older one says so rather than failing.
- `requires` (optional): mods it does nothing without, as `[{"id": "vim", "from": "owner/werk-vim"}]`. The user is told which they lack.
- `icon`, here and on every panel, rail page, command, menu item, badge, pill and banner: any Lucide icon's kebab-case name from lucide.dev/icons (e.g. `git-branch`, `chart-line`, `tree-palm`). A name Lucide doesn't have shows a generic blocks icon.
- `permissions`: declare everything the mod uses — **enforced at runtime**. Declare them all from the start: when a mod asks for one more (or for more in `mcp` or `mcpSlots`), it stops until the user agrees in Settings → Mods, and you can't agree for them. Valid values: `ui.slots`, `app.control`, `browser.open`, `workspace.read`, `mcp.read`, `mcp.write`, `agent.tools`, `threads.events`, `threads.deliver`, `threads.draft`, `threads.create`, `threads.prompt`, `threads.approvals`, `threads.attachments`, `bots.read`, `bots.events`, `bots.prompt`, `bots.triggers`, `tasks.read`, `tasks.write`, `network`, `window.control` (only for `window`, below).
- `window`: optional script that runs in the app's own window; see "A script in the window".
- `settings`: optional array of declarative settings (`type: "string" | "number" | "boolean" | "select"`; a string with `multiline: true` gets a field of several lines) rendered automatically in **Settings → Mods** and read via `ctx.settings.get(key)` / `ctx.settings.onChange(fn)`, in `window.js` via `werk.settings`.
- `mcp` / `mcpSlots` (optional, used with `mcp.read` and optional `mcp.write`):
  - Prefer portable `mcpSlots` (`[{id, label, match?: ["n8n"], required?, multiple?, tools?: ["*"], write?: true}]`) over hardcoded personal server names so the mod can be shared cleanly as a `.werkmod` bundle.
  - `mcp` also accepts static server maps or `{"*": ["*"]}` for dynamic discovery. Mutating MCP tools require `mcp.write` and automatically prompt the user for approval via Werk's native confirm dialog.
- `secrets`: keys must match `/^[A-Z][A-Z0-9_]{0,63}$/`. **Never** ask the user to paste secrets into chat or hardcode them in files. Declare them in `mod.json`, read them via `ctx.secrets.get('KEY')`, and tell the user to enter them in **Settings → Mods** (where they are stored encrypted).

## Host entrypoint (`host.ts`)

Export a default object with `onStart(ctx)` and optional `onStop()`, typed as below so an editor completes `ctx` and marks mistakes. Always clean up timers, child processes, and subscriptions in `onStop()`. Standard Node built-ins (`node:child_process`, `node:fs`, `node:path`, `fetch`, etc.) are available.

```ts
import type {HostModDefinition} from '../.types/werk.d.ts';

export default {
  async onStart(ctx) {
    // Persistent key-value state (scoped to this mod)
    const saved = ctx.storage.get<number>('count') ?? 0;
    ctx.storage.set('count', saved);

    // RPC methods callable from ViewSpec buttons, sandboxed HTML, or werk_mods
    ctx.rpc.handle('ping', async payload => {
      ctx.emit('updated', {at: Date.now()});
      return {ok: true, payload};
    });

    // Right/bottom sidebar panel tab
    ctx.ui.registerPanel({
      id: 'main',
      title: 'Rig',
      icon: 'terminal',
      when: 'always', // 'always' | 'thread' | 'git'
      render: async context => ({
        title: 'Local n8n Rig',
        icon: 'code',
        spec: {
          root: 'stack',
          elements: {
            stack: {type: 'Stack', props: {}, children: ['stats', 'btn']},
            stats: {
              type: 'Stats',
              props: {
                items: [{label: 'Status', value: 'Running', tone: 'good'}],
              },
            },
            btn: {
              type: 'Button',
              props: {label: 'Refresh'},
              on: {
                press: {action: 'rpc', params: {method: 'ping'}},
              },
            },
          },
        },
      }),
    });

    // Status pill in 'windowbar' | 'composer' | 'sidebar-footer' | 'bots'
    // ('bots' is the Bots overview, which only people who show Bots in the rail have)
    ctx.ui.setStatusPill('status', {
      slot: 'windowbar',
      label: 'n8n :5678',
      detail: 'Click to ping',
      icon: 'terminal',
      tone: 'good', // 'neutral' | 'good' | 'warn' | 'bad'
      rpcMethod: 'ping',
    });

    // Cmd+K command
    ctx.ui.registerCommand({
      id: 'refresh',
      title: 'Refresh Rig Status',
      icon: 'terminal',
      run: async () => {
        ctx.emit('updated', {at: Date.now()});
      },
    });
  },
  onStop() {
    // Clean up intervals, watchers, or child processes here
  },
} satisfies HostModDefinition;
```

### Types

- n8n Werk writes `.types/werk.d.ts` beside the mods in `<userDir>`, and in a workspace's mods folder once it holds a mod (after a `reload`). It updates them with the app. Don't edit, copy or commit them; git ignores the folder.
- They are for editors and type checks only: a mod runs the same without them. Always write `import type`, as a plain `import` of that file stops the mod from loading.
- `werk.d.ts` beside this skill is the same file. Look there for the exact shape of an argument, result or event.
- What `ctx.storage` and an RPC payload hold is `unknown` until you say: `ctx.storage.get<number>('count')`.
- Without an editor, check a mod with TypeScript when it's available: `npx -y -p typescript@5 tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --allowImportingTsExtensions <mod folder>/host.ts`. Errors about `node:` modules or `process` only mean Node's own types (`@types/node`) aren't installed there; the mod still runs.

## Available `ctx` API

- `ctx.app.run(id)` (needs `app.control`): run one of the app's own actions, see [Running the app's actions](#running-the-apps-actions)
- `ctx.storage`: `get(key)`, `set(key, val)`, `delete(key)`, `all()`, `forWorkspace(workspaceId)` (isolated per-workspace storage bucket)
- `ctx.secrets`: `get(key)`, `has(key)`
- `ctx.settings`: `get(key, workspaceId?)` (workspace override → global value → manifest default), `all(workspaceId?)`, `forWorkspace(workspaceId)`, `onChange((changed, workspaceId?) => ...)` (fires live when the user edits global or per-workspace settings in Settings → Mods, without restarting the mod)
- `ctx.tools.register({name, description, inputSchema?, readOnly?, run})` (needs `agent.tools`): register first-class agent tools exposed in the tool catalog under namespace `mod:<modId>` (callable via `find_tools`/`call_tool` and `run_script`'s `call('mod:<id>', name, args)`; `readOnly: true` runs without approval, mutating tools follow the thread's approval policy)
- `ctx.rpc.handle(method, fn, {peopleOnly?})`: register an RPC handler. Agents and bots can call every one without a question, so pass `{peopleOnly: true}` for what only the user should do, such as sending, deleting or approving: then only the mod's own buttons, pages and window script reach it, and you can't test it with `rpc` or `check` (callable from UI slots, regular threads, and bots via `werk_mods` `action: "rpc"` — pair with `ctx.extendBotPrompt` to tell a bot which mod id, method, and payload shape to call)
- `ctx.triggers` (needs `bots.triggers`): expose custom events that bots can subscribe to as triggers (discoverable in Bot Settings and via `werk_bots` `action: "events"`):
  - `ctx.triggers.register({id, label, description?, fields?: [{key, label, any?, options?: [{value, label}], projects?}], example?})`: register an event type (returns an unregister callback).
  - `ctx.triggers.emit(eventId, {summary, details?: [{label, value}], fields?: Record<string, string>, threadId?})`: fire a registered event to all matching bot triggers (rate-limited to 60/min per mod).
- `ctx.emit(event, data?)`: push a live update to mounted UI slots (automatically re-renders declarative `render()` panels and delivers to `window.n8nWerkMod.onEvent` in HTML slots)
- `ctx.ui`:
  - `registerPanel({id, title, icon?, badge?, order?, when?, surfaces?, railPage?, render? | htmlFile? | renderHtml?})`: right/bottom sidebar panel (set `railPage: '<pageId>'` to scope a contextual right sidebar panel to a full-page rail view). It shows beside regular threads only; pass `surfaces: ['thread', 'bot']` to show it in bot chats too, next to Requests and Folders, or `['bot']` for bot chats alone. `context.threadId` is the bot's conversation there; `ctx.bots.ofThread(threadId)` (needs `bots.read`) says which bot
  - `registerRailPage({id, title, icon?, badge?, order?, leftSidebar?, headerActions?, render? | htmlFile? | renderHtml?})`: full-page rail view with optional native left sidebar (`leftSidebar: {mode: 'nav', nav: {title?, searchPlaceholder?, headerActions?, sections}}` or custom ViewSpec/HTML slot), live `ctx.ui.setRailSidebar(pageId, nav | null)`, `ctx.ui.setRailHeaderActions(pageId, actions)`, and embedded native Werk threads via `ctx.ui.setRailThread(pageId, threadId | null)`
  - `registerArtifact({id, title, description?, icon?, order?, when?, render? | htmlFile? | renderHtml?})`: thread-scoped center artefact tab listed on the New artefact page, splittable side-by-side with Chat, openable with parameterized instances via `ctx.ui.openArtifact(artifactId, {title?, instanceKey?, params?, split?})`
  - `registerCommand({id, title, subtitle?, icon?, group?, run})`: also what a key can run. A mod can't take keys itself; with Vim-style navigation on, the user gives the command one in `keymap.json` (Settings → Editor → Keyboard): `"map": {"Space m r": "mod:<mod id>/<command id>"}`
  - `registerThreadMenu({id, label, icon?, run})`: a thread's right-click menu
  - `registerWorkspaceMenu({id, label, icon?, run})`: the workspace's ••• menu; `run` gets `{workspaceId, workspacePath}` (`projectId` is also provided as a deprecated alias)
  - `registerWorktreeMenu({id, label, icon?, run})`: the local worktree header’s ••• menu below Reveal in Finder/file manager. `run` gets `{workspaceId, workspacePath, branch}` for the clicked worktree (first repository for multi-repo worktrees), plus the deprecated `projectId` alias, without a `threadId`. Needs `ui.slots`. Use `ctx.ui.registerWorktreeMenu?.(...)` to support older builds.
  - `registerSourceControlMenu({id, label, run})`: the menu beside Commit in Source Control, without an icon; `run` gets `{workspaceId, threadId?, branch?}` (`projectId` is also provided as a deprecated alias). For the folder, use `ctx.threads.workspaceDirs(threadId)`, since a thread can work in a worktree. It can't stop or change a commit
  - `setThreadBadge(threadId, {id?, label, icon?, tone?, tooltip?} | null)`: on the thread's sidebar row and its board card. The sidebar has room for one, the most urgent by `tone`, then "+2", so keep labels short
  - `setStatusPill(id, {slot, label, detail?, icon?, tone?, workspaceId?, rpcMethod?, rpcPayload?} | null)` (pass `workspaceId` to target a single workspace)
  - `setComposerBanner(id, {text, detail?, icon?, tone?, threadId?, workspaceId?, action?: {label, rpcMethod, rpcPayload?}} | null)`: a message above the message box, for something that needs the user now (pass `threadId` or `workspaceId` to target it). Clear it with `null` once it's dealt with; the button doesn't clear it. The method receives `rpcPayload` with `threadId` and `workspaceId` added (`projectId` is also mirrored for backwards compatibility).
  - `notify({id?, title, detail?, tone?, durationMs?, action?: {label, rpcMethod, rpcPayload?}})`: show a native toast notification (works anytime, including timers and event hooks)
  - `openThread(threadId)`, `openFile(path, {line?, column?}?)`, `openPanel(panelId)`, `closePanel()`, `openRailPage(pageId)`, `openArtifact(artifactId, opts?)`, `openExternal(url)` (always the user's default browser, cross-platform — never shell out to `/usr/bin/open`; for a link the user clicks, use a real link or a view's `open` action, which follow their "Open web links in" setting)
  - `confirm({title, message?, confirmLabel?, cancelLabel?, destructive?})` → `Promise<boolean>`, `pick({title, message?, placeholder?, options})` → `Promise<string | null>`, `prompt({title, message?, placeholder?, defaultValue?, confirmLabel?})` → `Promise<string | null>`: native interactive dialogs
  - These dialogs, `openThread`, `openFile`, `openPanel`, `closePanel`, `openRailPage`, `openExternal` and `ctx.threads.draft` work only inside the handler of a command, menu item or RPC call, until it returns. A timer or a loop started in `onStart` can't use them, also not while some handler runs: `await` them in the handler itself.
- `ctx.workspace`: `workspaces()` / `list()` (id, name, dirs; legacy alias `projects()`), `threads(workspaceId?)` (id, title, workspaceId, branch, running, waiting: stopped for the user's approval or answer, updatedAt), `enabledIds()` (`string[] | null`, `null` = all workspaces), `isEnabled(workspaceId)`, `onEnabledChange((ids: string[] | null) => ...)`
- `ctx.mcp` (needs `mcp.read`, plus `mcp.write` for approval-gated writes): `servers()`, `slot(slotId)` (resolves server names bound to a portable `mcpSlots` entry), `status(server)`, `call(server, tool, args?, {timeoutMs?, signal?})`, `listResources(server)`, `readResource(server, uri)`, `onChange(fn)`
- `ctx.onThreadEvent(fn)`, `ctx.onTurnFinished(fn)`, `ctx.onBotEvent(fn)`, `ctx.extendBotPrompt(fn)`, `ctx.extendThreadPrompt(fn)` (needs `threads.prompt`: injects dynamic context into threads)
- `ctx.bots`: `all()`, `get(id)`, `ofThread(threadId)`, `deliver(threadId, {text, attachments?, external?})`
- `ctx.threads`: `events(threadId)`, `running(threadId)`, `owner(threadId)`, `respondApproval(threadId, msg)`, `saveAttachment(threadId, input)`, `workspaceDirs(threadId)`, `create({title?, workspaceId?, groupKey?, modelId?, mcpServers?, systemPrompt?})` (needs `threads.create`), `listMine(groupKey?)`, `draft({prompt, workspaceId?, threadId?})` (defaults to the most recent workspace when `workspaceId`/`threadId` are omitted; legacy `projectId` also accepted) (needs `threads.draft`: opens a new thread's page with `prompt` in its box; the user reads, edits and sends it, so it runs with their usual model and access. Pass the command/menu `context.threadId` to open it where that thread works, or a `workspaceId` for that workspace's main checkout. Only works while handling a command, menu item or RPC call. It returns nothing, as no thread exists until the user sends. Does nothing in the CLI)
- `ctx.tasks` (needs `tasks.read`, plus `tasks.write` for mutations; linked `thread.summary` requires `threads.events`): `list(filter?)`, `get(id)`, `forThread(threadId)`, `create(input)` (`runInLoop` is rejected; use `ctx.threads.create` + `ctx.tasks.linkThread`), `update(id, patch)`, `linkThread(taskId, threadId)`, `unlinkThread(taskId)`, `onChange(fn)`
- `ctx.log`: `info(...)`, `warn(...)`, `error(...)`

## Running the app's actions

`ctx.app.run(id)` does what the command palette would, in the window the user pressed in. Declare `app.control` in `mod.json`.

```ts
ctx.ui.registerCommand({
  id: 'side-by-side',
  title: 'Side by side',
  run: async () => {
    const result = await ctx.app.run('split-right');
    // {ok: true}, or {ok: false, reason: 'Open a thread first.'}
    if (!result.ok) ctx.ui.notify({title: result.reason, tone: 'warn'});
  },
});
```

| `id`                 | Palette row        |
| -------------------- | ------------------ |
| `new-thread`         | New thread         |
| `new-sub-thread`     | New sub-thread     |
| `next-needy`         | Next unread thread |
| `new-worktree`       | New worktree…      |
| `manage-worktrees`   | Manage worktrees…  |
| `workspace-settings` | Workspace settings |
| `new-tab`            | New artefact tab   |
| `new-browser`        | New browser tab    |
| `next-tab`           | Next tab           |
| `prev-tab`           | Previous tab       |
| `toggle-terminal`    | Toggle terminal    |
| `split-right`        | Split right        |
| `split-down`         | Split down         |
| `toggle-panel`       | Toggle side panel  |
| `toggle-sidebar`     | Toggle sidebar     |
| `nav-back`           | Back               |
| `nav-forward`        | Forward            |
| `settings`           | Settings           |

- **Only while handling the user's press:** a command (palette or key), a menu item, a status pill, a banner, header, sidebar or notification button, a panel's `rpc` button, or a press in the mod's own HTML frame. A timer, an event handler, or an agent calling your method with `werk_mods` gets `{ok: false}`, as does anything left running after your handler returns. `await` it inside the handler.
- **From your own frame,** call it as soon as the `rpc` arrives: the frame's press is only good for about 2 seconds, and one press is spent on either a link or actions. A press only counts for calls the frame makes after it. In a browser, the next press for an action counts from 5 seconds after the last.
- **`archive-thread` and `close-tab` can't be run:** they can end running work, so only the user does that.
- **It may not apply where the user is.** `reason` is the sentence the palette shows; show it or act on it rather than retrying.

## Choosing between ViewSpec and sandboxed HTML

- **Prefer declarative `render(context)` (ViewSpec)** for compact status panels, KPIs, lists, and action buttons — it matches n8n Werk's native chrome automatically. Buttons invoke mod RPC via element-level `on: {press: {action: 'rpc', params: {method: '...', payload: ...}}}`. For a web link, use `on: {press: {action: 'open', params: {url: 'https://...'}}}`: it opens where the user's "Open web links in" setting says (default browser, tab, or side by side with the chat).
- **Use `htmlFile: 'panel.html'` or `renderHtml(context)`** when you need custom layouts, dense multi-pane dashboards (like a tmux-style sidebar or interactive controls), or live streaming updates without full re-renders.
  - **Local static assets work out of the box**: relative paths like `<link rel="stylesheet" href="styles.css">`, `<script src="app.js">`, or `<img src="assets/logo.webp">` are served from the mod's folder (relative to `htmlFile`, or the mod root for `renderHtml`). Keep CSS, JS, and images in separate files instead of inlining giant monoliths or base64-encoding images into JSON. (`mod.json`, `.ts`/`.tsx` files, the host entrypoint, dot-files, and `node_modules` are never served to the iframe.)
  - n8n Werk injects `window.n8nWerkMod` (with `window.n8nLoopMod` kept as a legacy alias) with:
    - `window.n8nWerkMod.context` (`{workspaceId, threadId, workspacePath, branch}` — `projectId` is also mirrored for backwards compatibility)
    - `await window.n8nWerkMod.rpc(method, payload)`
    - `await window.n8nWerkMod.openBrowserTab(url)` requires `browser.open`. Use it on a user action: it opens or focuses a tab in the current local desktop thread using the signed-in browser session without another prompt. Only HTTP(S) URLs on `localhost`, `127.0.0.1` or `[::1]` without credentials are accepted. Feature-detect the method and handle navigation errors.
    - `window.n8nWerkMod.onEvent((event, data) => { ... })`
  - **Web links just work**: write `<a href="https://...">` with no click handler and no `browser.open`. A click or Enter opens it where the user's "Open web links in" setting says, like a link in the chat; a modifier key, middle click or `download` uses their default browser. Only absolute http(s) addresses without credentials open, and only after a real press in your frame: one press opens one link, and `link.click()` from a timer or event is refused (logged in the frame's console). To handle a click yourself, call `event.preventDefault()`. `#anchors` and relative links stay in your frame.
  - **Built-in Werk UI Kit, Inter Variable font & Lucide icons**: HTML slots automatically load the bundled `Inter Variable` font and include `.werk-page`, `.werk-toolbar`, `.werk-title`, `.werk-eyebrow`, `.werk-caption`, `.werk-stats`, `.werk-stat`, `.werk-stat-value`, `.werk-stat-label`, `.werk-list`, `.werk-row`, `.werk-row-actions`, `.werk-btn`, `.werk-btn-primary`, `.werk-btn-ghost`, `.werk-btn-danger`, `.werk-btn-sm`, `.werk-btn-icon`, `.werk-input`, `.werk-select`, `.werk-textarea`, `.werk-card`, `.werk-badge`, `.werk-badge-good`, `.werk-badge-info`, `.werk-badge-warn`, `.werk-badge-bad`, `.werk-tabs`, `.werk-tabs-line`, `.werk-tab`, `.werk-modal`, `.werk-empty`, `.werk-skeleton`, `.werk-kbd`, `.werk-divider`, plus `window.n8nWerkMod.icon(name, {size?})` and `<werk-icon name="workflow"></werk-icon>` (160+ Lucide icons built in; `werk_mods check` flags unknown icon names).
  - Style using n8n Werk's injected CSS variables so light and dark themes work automatically: `--color-canvas`, `--color-floor`, `--color-floor-hover`, `--color-surface`, `--color-surface-soft`, `--color-surface-card`, `--color-surface-strong`, `--color-ink`, `--color-body`, `--color-prose`, `--color-muted`, `--color-muted-soft`, `--color-hairline`, `--color-hairline-soft`, `--color-hairline-strong`, `--color-focus-ring`, `--color-primary`, `--color-on-primary`, `--color-attention-ink`, `--color-selected`, `--color-on-selected`, `--color-danger`, `--color-success-ink`, `--color-success-soft`, `--color-info-ink`, `--color-info-soft`, `--color-warning-ink`, `--color-warning-soft`, `--color-error-ink`, `--color-error-soft`, `--shadow-sm`, `--shadow-card-edge`, `--radius-xs`, `--radius-control`, `--radius-card`, `--radius-pill`, `--text-h3-size`, `--text-body-size`, `--text-small-size`, `--text-caption-size`, `--font-sans`, `--font-mono`. Never hardcode colours.

### Designing native-fitting HTML mods

Mods should look indistinguishable from built-in n8n Werk panels — quiet, minimal, hairline-based chrome:

1. **Monochrome primary actions, quiet brand accent**: Primary buttons use `.werk-btn-primary` (monochrome ink on surface). Reserve `--color-attention-ink` / `--color-primary` for tiny accents or active indicators, never for big fills, hero headers, or buttons.
2. **Flat, hairline-based hierarchy**: Prefer `.werk-list` + `.werk-row` (borderless hover rows separated by `--color-hairline-soft`) over wrapping every item in a bordered `.werk-card`. Use an inline `.werk-stats` strip for summary metrics instead of boxed KPI tiles. Avoid gradients, heavy drop shadows, and glassmorphism.
3. **Zero hardcoded colours**: Never write hex, `rgb()`, `hsl()`, or raw colour names in CSS or HTML — use only Werk's semantic `var(--color-*)` tokens so light and dark modes stay balanced.
4. **Quiet typography & visual restraint**: Use the inherited `Inter Variable` font everywhere (reserve `--font-mono` strictly for code, hashes, ports, or SHAs — never for UI labels or section headings). Keep font sizes restrained (`13px` body, `12px` `.werk-caption`, `11px` `.werk-eyebrow`, max `20–24px` medium weight for key figures — avoid giant bold hero numbers or crowded multi-section dashboards in narrow sidebars). Prefer whitespace and `.werk-tabs-line` (underline tabs matching built-in panels) over stacked horizontal divider lines and chunky boxed controls. Always use `<werk-icon name="..." size="14"></werk-icon>` — never emojis.
5. **Match the host slot's chrome and layout**:
   - **Right-sidebar panels** (~260–280px wide, flush edge-to-edge): keep headers, stat strips, and placeholders concise so nothing wraps or clips.
   - **Full-page rail views**: wrap content in `.werk-page` (centered `max-width: 920px` with generous padding and whitespace between sections instead of stacked full-width horizontal divider bars). Never repeat the page icon/title below Werk's window bar — put tabs, search, or primary actions on one quiet top bar (or use `registerRailPage`'s `headerActions`). Prefer switching between distinct datasets with `.werk-tabs` in a clean single-column list rather than cramming two dense lists side by side, and put per-row action buttons inside `.werk-row-actions` so they appear quietly on hover instead of cluttering every row.
6. **Compose from `.werk-*` primitives first**: Keep custom CSS minimal (layout only) rather than re-inventing buttons, badges, tabs, or rows:

```html
<header class="werk-toolbar">
  <div style="display:flex;align-items:center;gap:6px;min-width:0">
    <werk-icon name="git-branch" size="14"></werk-icon>
    <span class="werk-title">main</span>
  </div>
  <button class="werk-btn werk-btn-ghost werk-btn-icon" title="Refresh">
    <werk-icon name="refresh-cw" size="13"></werk-icon>
  </button>
</header>

<div class="werk-stats">
  <div class="werk-stat">
    <span class="werk-stat-value">4</span
    ><span class="werk-stat-label">Open</span>
  </div>
  <div class="werk-stat">
    <span class="werk-stat-value" style="color:var(--color-error-ink)">1</span
    ><span class="werk-stat-label">Failing</span>
  </div>
</div>

<div class="werk-list" style="padding:4px">
  <div class="werk-row">
    <div style="flex:1;min-width:0">
      <div class="werk-title">Fix webhook retry backoff</div>
      <div class="werk-caption">#412 · anna · 14m ago</div>
    </div>
    <span class="werk-badge werk-badge-good">Passed</span>
  </div>
</div>
```

## Runtime & Sandbox Constraints

- **Iframe sandbox & CSP**: HTML slots run inside `<iframe sandbox="allow-scripts allow-forms">` with CSP `default-src werk-preview: data: blob: 'unsafe-inline' 'unsafe-eval'`. Direct `fetch()` calls to external URLs from the HTML iframe are blocked — do all network/API calls in `host.ts` and expose them via `ctx.rpc.handle(...)`.
- **Storage**: Because the iframe has an opaque origin, `localStorage` and `sessionStorage` are in-memory shims that reset on reload. Persist state in `host.ts` with `ctx.storage`.
- **Keyboard shortcuts**: Keys work inside a focused HTML iframe as normal DOM events. Global app shortcuts require `ctx.ui.registerCommand` (and optional user bindings in `keymap.json`).
- **Writing files to `userDir`**: The personal mods folder (`<userDir>`, e.g. `~/Library/Application Support/n8n Werk/mods/`) is outside the workspace shell sandbox, so shell commands like `cp` or `mkdir` into it may be blocked or prompt for approval. Prefer `fs.write` / `fs.edit` to create and update files in `<userDir>/<id>/`.
- **Multi-file reloads**: `werk_mods` `action: "reload"` tracks sibling `.ts`/`.js`/`.json` files in the mod folder and force-restarts the mod when `id` is passed.

## A script in the window (`window.js`)

For what no slot can do: keys anywhere in the app, moving the keyboard, a theme, a command palette or question card of your own. **Prefer the slots above** when one fits: they need no approval and also work in the web version. A script in the window can see and press everything, so it runs only in the desktop app, for mods on the same computer, and only once the user approved it.

```json
{
  "id": "tab-keys",
  "name": "Tab keys",
  "description": "g t goes to the next tab.",
  "window": "window.js",
  "permissions": ["window.control"],
  "settings": [
    {"key": "keys", "type": "string", "label": "Keys", "default": "g t"}
  ]
}
```

```js
// @ts-check
/// <reference path="../.types/werk.d.ts" />

let count = Number(werk.storage.get('count') ?? 0);

const badge = document.createElement('div');
badge.className = 'tab-keys-badge';
werk.ui.root().append(badge);
werk.ui.style(`.tab-keys-badge {
  position: absolute; right: 12px; bottom: 12px;
  color: var(--color-muted-ink); font: 12px var(--font-sans);
}`);

function nextTab() {
  const result = werk.commands.run('next-tab');
  badge.textContent = result.ok ? `Tab ${++count}` : result.reason;
  werk.storage.set('count', count);
}

let off = () => {};

function bind() {
  off();
  off = werk.keys.on(String(werk.settings.get('keys') || 'g t'), nextTab);
}

bind();
werk.settings.onChange(bind);
werk.commands.register({id: 'next', title: 'Next tab, counted', run: nextTab});

// What you add to the page yourself, you also remove.
const timer = setInterval(() => (badge.textContent = ''), 10_000);
werk.onStop(() => clearInterval(timer));
```

- **One plain script,** at most 2 MB: no `import`, no TypeScript. Join several files yourself. With or without a `host.ts`.
- **`werk` is all in `.types/werk.d.ts`** (`WerkWindow`): `commands`, `keys`, `focus`, `composer`, `ui`, `theme`, `palette`, `questions`, `approvals`, `settings`, `storage`, `host`, `onStop`. `werk.commands.list()` says what there is to run, in which `group`, from which `mod`, and whether it `opensList`.
- **`archive-thread` and `close-tab`** only run while handling the user's own key or click, never from a timer or after an `await`.
- **Let the user change it with `settings`** in `mod.json`, not with constants in the code: `werk.settings.get(key)` and `werk.settings.onChange(changed => …)`. A change needs no new approval. It's the value for all workspaces.
- **A panel** goes in `werk.ui.root()`, with `pointer-events: auto` on what can be clicked. Take `const back = werk.focus.save()` before it gets the keyboard and call `back()` when it closes; false means that place is gone (then `werk.focus.set('composer')`).
- **Keys belong to who has the focus.** While the keyboard is in one mod's part of the page, no other mod's `keys` run. That's what is in its `ui.root()`; mark an element you put elsewhere with `element.dataset.werkMod = werk.mod.id`. In a `keydown` listener of your own on the page, first `if (!werk.keys.isMine(event)) return;`.
- **`werk.keys.capture(event => taken)`** is for mods with modes, such as Vim: every key press the app's shortcuts left, before the page, also while typing. Return true to take it. For single keys use `keys.on`.
- **Colours:** after changing the app's variables with `ui.style`, call `werk.theme.changed()`, or code editors and terminals keep the old ones. `werk.theme.mode()` and `onChange` say light or dark.
- **`werk.palette.open(query?)`** opens Werk's own palette, also from inside `palette.replace`. **`werk.approvals.waiting()`** and `onChange` say whether something waits for the user's yes; a mod can't answer it.
- **It has a context of its own:** the page's elements, but not the app's code or `window.n8nWerk`. No network, no `eval`, no remote images or fonts. Put that in `host.ts` and use `werk.host.call(method, payload)` and `werk.host.on(event, fn)`.
- **Find parts of the page** by `[data-nav-region="transcript"]`, `[data-nav-region="panel"]`, `[data-chrome="sidebar"]`, `[data-composer-input]`, `[data-nav-row]` and `[data-nav-card]`. Class names and everything else change without notice.
- **Only the user can approve it,** in Settings → Mods, and again after every change to its code or permissions. You can't, and must not try. After writing it, `reload`, then tell the user it waits there. While you work on it together they can turn on "Allow changes until I quit"; then a save starts it again.
- **A reload stops the old copy first.** What you registered through `werk` goes by itself; `onStop` is for listeners, timers and observers you added. When `onStop` throws, the window has to be reloaded.
- **Never block:** an endless loop freezes the whole window. Errors are caught, and shown on the mod's page and by `werk_mods` `action: "logs"`.
- **Locked out?** Holding Shift while the app opens, or `--no-window-mods`, starts none of these scripts.

## Good practices

- Use a composer banner sparingly and a status pill for everything else. Only one banner shows at a time across all mods: the most urgent `tone` first, then one for the open thread. A dismissed banner stays away until its `text` or `tone` changes, or it is cleared and set again, so put changing numbers in `detail`. Set `threadId` when it's about one thread. Banners don't show in bot chats or while the thread has merge conflicts.
- Keep `host.ts` resilient: wrap shell/CLI calls in `try/catch` with timeouts so a missing binary shows a clear status message instead of throwing (mods auto-disable after 3 unhandled errors in a row from the same panel, method or handler).
- Answer quickly: `render`/`renderHtml` has 5 seconds, and `rpc`, command and menu handlers have 30. For longer work, start it, return, and report progress with `ctx.emit` or a status pill. A menu item or command that takes more than a moment shows a notice while it runs and can't be started twice; turning the mod off ends the wait.
- The app shows the mod's name beside its menu items and in front of its errors, so leave it out of labels and messages.
- Labels, titles, details and tooltips must be plain text, and `rpcPayload` and `ctx.emit` data plain data (no functions). Long text is shortened. An item that can't be shown is left out, and `werk_mods` `action: "list"` shows why under `error`.
- Per mod: 3 status pills per slot, 20 composer banners, 3 badges per thread, 10 panels, 5 rail pages, 10 items per menu, 50 commands.
- When running local CLIs (e.g. `rig`, `git`, `docker`), prefer `execFile` over `exec` with shell interpolation.
- After editing a mod, always call `werk_mods` `action: "reload"` and verify `status === "active"` before reporting back to the user. On `needs-review`, say what they have to approve and where.
