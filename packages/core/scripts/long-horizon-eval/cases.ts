export interface LongHorizonCase {
  id: string;
  title: string;
  prNumber: number;
  parentSha: string;
  targetSha: string;
  /** Packages to typecheck after the agent finishes. */
  typecheckFilters: string[];
  /** Existing regression test command (relative to workspace root) to verify no regressions. */
  existingTests: {cwd: string; files: string[]}[];
  /** Real test files copied from targetSha (git show targetSha:file) to grade fail-to-pass. */
  prTestFiles: {cwd: string; file: string}[];
  /** Self-contained engineering prompt distilled from the real internal thread & PR contract. */
  prompt: string;
}

export const LONG_HORIZON_CASES: readonly LongHorizonCase[] = [
  {
    id: 'LH1-custom-headers-temp-fallback',
    title: 'Custom HTTP headers for credentials & temperature fallback (#382)',
    prNumber: 382,
    parentSha: '4de22f2e4bfce1bfeecfc815d75a84d42131c08c',
    targetSha: '225bbfd034a266fa091f4ee534703cfd9ef9be83',
    typecheckFilters: [
      '@n8n-werk/protocol',
      '@n8n-werk/core',
      '@n8n-werk/host',
    ],
    existingTests: [
      {
        cwd: 'packages/core',
        files: ['test/models/models.test.ts'],
      },
    ],
    prTestFiles: [
      {
        cwd: 'packages/core',
        file: 'packages/core/test/models/custom-headers.test.ts',
      },
      {
        cwd: 'packages/core',
        file: 'packages/core/test/models/temperature-fallback.test.ts',
      },
      {
        cwd: 'packages/host',
        file: 'packages/host/test/settings-store-headers.test.ts',
      },
    ],
    prompt: `Implement custom HTTP headers for provider credentials and automatic temperature fallback across the monorepo (matching how providers, credentials, model discovery, and SettingsStore work in this repo):

1. **Custom headers validation & merging (\`packages/core/src/intelligence/models/custom-headers.ts\`)**:
   - Export \`validateCustomHeaders(headers: Record<string, string>)\`: trims valid header names and values; rejects empty names/values, invalid RFC 7230 token names, forbidden hop-by-hop/host headers (e.g. \`host\`, \`content-length\`, \`transfer-encoding\`, \`connection\`, \`authorization\` if forbidden — check conventions), case-insensitive duplicate names, CR/LF/control chars, non-ByteString values (> U+00FF), and > 32 headers.
   - Export \`mergeHeaders(...layers)\`: merges header layers case-insensitively with later layers overriding earlier ones.
   - Wire custom headers into \`discoverOpenAICompatibleModels\` (\`/models\` and \`/model/info\`), \`discoverBifrostModels\` (\`/openai/v1/models\`), and resolved model connections.

2. **Temperature fallback middleware (\`packages/core/src/intelligence/models/temperature-fallback.ts\`)**:
   - Export \`isUnsupportedTemperatureError(err)\`: detects HTTP 400/422 errors (LiteLLM UnsupportedParamsError, OpenAI reasoning models, Anthropic thinking temperature constraints, decimal temperature messages) while ignoring non-400/422 statuses and unrelated 400/422 errors (including 422s that merely echo \`temperature\` in the request body).
   - Export \`temperatureFallbackMiddleware(cacheKey)\` and \`clearUnsupportedTemperatureCache()\`: wraps \`doGenerate\` and \`doStream\` to retry once without \`temperature\` when rejected; caches the key ONLY when the retry succeeds; skips retry when \`temperature\` was already omitted or \`abortSignal\` is already aborted.

3. **Encrypted persistence in SettingsStore & protocol safety**:
   - Store custom headers encrypted in \`auth.json\` (never in \`settings.json\`), wire them through connection/probe/discovery.
   - Changing an endpoint URL must require re-entering or clearing saved custom headers.
   - Changing custom headers on a Bifrost credential must clear cached \`gatewayModelIds\`.
   - Update \`carriesApiKey\` in \`@n8n-werk/protocol\` so agent proposals carrying custom headers are also rejected as sensitive credentials.

Verify your changes with \`pnpm --filter @n8n-werk/protocol typecheck\`, \`pnpm --filter @n8n-werk/core typecheck\`, \`pnpm --filter @n8n-werk/host typecheck\`, and unit tests.`,
  },
  {
    id: 'LH2-approval-cascade-and-batching',
    title: 'Approval rule cascading & concurrent approval card batching (#366)',
    prNumber: 366,
    parentSha: 'b6cdbefb7dcb6901a72f51826671a19ddba64889',
    targetSha: '81999d212514d3955b98ecc81cbbc920f8b97f6f',
    typecheckFilters: ['@n8n-werk/core', '@n8n-werk/host', '@n8n-werk/desktop'],
    existingTests: [
      {
        cwd: 'packages/core',
        files: ['test/policy/approval-policy.test.ts'],
      },
    ],
    prTestFiles: [
      {
        cwd: 'packages/core',
        file: 'packages/core/test/policy/approval-cascade.test.ts',
      },
      {
        cwd: 'apps/desktop',
        file: 'apps/desktop/test/approval-batch-grouping.test.ts',
      },
    ],
    prompt: `Implement saved approval rule cascading and concurrent approval batching across core and desktop:

1. **Approval cascade in \`packages/core/src/control/policy/approval-flow.ts\`**:
   - When the user responds to an approval request with "Always allow" (saving a permission rule), immediately cascade that newly saved rule to any *other currently waiting* sibling approval requests in \`ApprovalFlow\` that match the saved rule — resolving them automatically and emitting their \`approval.resolved\` events.
   - The cascade MUST respect \`noRemember\` gates (never auto-approve a waiting request whose gate forbids remembering) and MUST respect deny rules (a matching deny rule takes precedence and must not be auto-allowed).

2. **Concurrent approval batching in \`apps/desktop/src/renderer/src/features/transcript/group-items.ts\`**:
   - Update \`groupActivity(items)\` so:
     - A single pending approval stays a standalone \`approval\` item.
     - Consecutive pending approvals fold into a single \`approvals\` batch item.
     - A partially resolved batch stays together in place until every item in that batch is answered.
     - Once every item in a batch is resolved, the whole run folds into the normal activity group.

Verify with typecheck on \`@n8n-werk/core\`, \`@n8n-werk/host\`, and \`@n8n-werk/desktop\`, plus unit tests.`,
  },
  {
    id: 'LH3-mod-bot-triggers',
    title: 'Mods emitting trigger events that bots can listen to (#341)',
    prNumber: 341,
    parentSha: 'ddebaab9d0744e99e1f3fa6f540b6adbda6ad8c2',
    targetSha: 'ac8c7940daa1cec7a82a71e9f426dbc486351139',
    typecheckFilters: ['@n8n-werk/protocol', '@n8n-werk/host'],
    existingTests: [
      {
        cwd: 'packages/host',
        files: ['test/bots.test.ts'],
      },
    ],
    prTestFiles: [
      {
        cwd: 'packages/host',
        file: 'packages/host/test/mod-bot-triggers.test.ts',
      },
    ],
    prompt: `Allow n8n Werk mods to declare and emit custom trigger events that bots can subscribe to, end to end across \`@n8n-werk/protocol\` and \`@n8n-werk/host\`:

1. **Protocol schemas & matching**:
   - In \`@n8n-werk/protocol/host-api/mods\`: export \`ModTriggerEventSpec\` / \`ModTriggerEventSpecSchema\` (describing a mod's trigger event name, label/description, and filterable fields).
   - In \`@n8n-werk/protocol/host-api/triggers\`: add \`ModWhen\` / \`ModWhenSchema\` (a trigger source for \`mod\` events with \`modId\`, \`event\`, and optional field filters), update \`triggerMatches\` to match mod source / modId / event / field filters, and update \`describeTrigger\` to format mod triggers with and without a resolver.

2. **Mod runtime & trigger source (\`packages/host/src/triggers/mod-source.ts\`, \`packages/host/src/mods/mod-manager.ts\`)**:
   - Export \`ModTriggerSource\` in \`packages/host/src/triggers/mod-source.ts\`.
   - Expose \`ctx.triggers\` to mod hosts; enforce the \`bots.triggers\` permission on both register and emit.
   - Validate registered specs, enforce a per-mod cap, reject emits for unregistered events, and clean up registered events when a mod is disabled.
   - Enforce mod workspace restrictions on delivery, discovery, and health.
   - Deliver matching mod events through \`TriggerHub\` to subscribed bots with field filters, event details, self-loop guard, and gather support.

3. **Bot tools & context (\`packages/host/src/bots/bot-settings-tool.ts\`, \`packages/host/src/bots/bot-guidance.ts\`)**:
   - Update \`werk_bots\` (\`events\` lists available mod events alongside app events and surfaces app discovery errors alongside mod events; \`update\` validates and saves mod triggers; detect mod trigger field key changes).
   - Update \`botContext\` to describe subscribed mod triggers clearly.

Verify with \`pnpm --filter @n8n-werk/protocol typecheck\`, \`pnpm --filter @n8n-werk/host typecheck\`, and unit tests.`,
  },
  {
    id: 'LH4-workspace-layout-and-werk-panes',
    title:
      'Workspace layout awareness, werk_panes tool & right-split placement (#334)',
    prNumber: 334,
    parentSha: 'fa680e59aa0c202e368e3f8f7b8a277c6679e59a',
    targetSha: '62790bc02127b4c62968d0d0948cb28c1f366478',
    typecheckFilters: [
      '@n8n-werk/protocol',
      '@n8n-werk/host',
      '@n8n-werk/desktop',
    ],
    existingTests: [
      {
        cwd: 'apps/desktop',
        files: ['test/pane-layout.test.ts'],
      },
    ],
    prTestFiles: [
      {
        cwd: 'packages/host',
        file: 'packages/host/test/panes-layout.test.ts',
      },
      {
        cwd: 'apps/desktop',
        file: 'apps/desktop/test/pane-layout.test.ts',
      },
    ],
    prompt: `Implement agent workspace layout awareness, the \`werk_panes\` tool, and right-split pane placement across protocol, host, and desktop:

1. **Protocol (\`@n8n-werk/protocol/host-api/panes\`)**:
   - Define and export \`ThreadUiLayout\`, \`PaneCommand\`, and related types for describing open panes, sidebars, active mod artifacts, and pane open/move/close commands.

2. **Host layout context & tool**:
   - In \`packages/host/src/panes/layout-context.ts\`: export \`formatWorkspaceLayout\`, \`layoutSignature\`, and \`workspaceLayoutProvider\`. Format panes, sidebars, and active mod artifacts clearly; emit mid-turn layout diff notes ONLY on user-driven changes and suppress the agent's own pane actions.
   - In \`packages/host/src/panes/pane-tool.ts\`: export \`paneAppTool\` implementing \`werk_panes\` (\`open\`, \`move\`, \`close\`). Validate required fields, require approval for browser navigation and closing terminal tabs, and propagate renderer ack errors cleanly.

3. **Desktop pane layout helpers (\`apps/desktop/src/renderer/src/features/panes/layout.ts\`)**:
   - Export \`openInSplit\`, \`besideChat\`, and \`placeTab\` (preserving all existing pane layout exports and invariants):
     - \`openInSplit\`: places a new tab in a new pane on the requested edge and moves an existing tab when requested.
     - \`besideChat\`: reuses any existing right pane even when it holds non-browser tabs (and even if a terminal is stacked above chat).
     - \`placeTab\`: supports explicit pane targeting, split edge, and default right-split placement without stealing focus.

Verify with typecheck on \`@n8n-werk/protocol\`, \`@n8n-werk/host\`, and \`@n8n-werk/desktop\`, plus unit tests.`,
  },
  {
    id: 'LH5-cloud-sync-engine',
    title: 'Local-first CloudSyncEngine & collection document merge (#338)',
    prNumber: 338,
    parentSha: '4d842ef4018dc01f23094f4a7ddaa09d4a3831c6',
    targetSha: 'bd307055e2c057eafaa67c342b7c97be6e88c5ac',
    typecheckFilters: ['@n8n-werk/protocol', '@n8n-werk/host'],
    existingTests: [
      {
        cwd: 'packages/host',
        files: ['test/cloud-sync-fast.test.ts'],
      },
    ],
    prTestFiles: [
      {
        cwd: 'packages/host',
        file: 'packages/host/test/cloud-sync-engine.test.ts',
      },
    ],
    prompt: `Implement local-first background cloud sync (\`CloudSyncEngine\`) and collection-level metadata merge in \`@n8n-werk/host\` and \`@n8n-werk/protocol\`:

1. **Collection document merge in \`packages/host/src/data/sync.ts\`**:
   - Update \`importSyncMeta\` so collection documents (\`bots.json\`, \`todos.json\`, \`mcp/servers.json\`) merge by item \`id\` / key, keeping the entry with the newer \`updatedAt\` rather than wholesale-overwriting the file.

2. **Local-first background sync engine (\`packages/host/src/data/cloud-sync-engine.ts\`)**:
   - Export \`CloudSyncEngine\`, \`type CloudSyncState\`, and \`observeStorage\`.
   - Use \`AccountSyncProgress\` from \`@n8n-werk/protocol/host-api/types\` (add/update \`syncingThreadIds\` and sync state fields if not yet present).
   - Observe local storage mutations via \`observeStorage\`, compute sync diffs against the remote manifest (\`buildSyncManifest\` / \`exportSyncMeta\` / \`importSyncThreadBatch\`), upload local threads in background batches while reporting \`syncingThreadIds\` progress, and transition cleanly back to \`idle\` when complete.

Verify with \`pnpm --filter @n8n-werk/protocol typecheck\`, \`pnpm --filter @n8n-werk/host typecheck\`, and unit tests.`,
  },
];
