import type {
  ModManifest,
  ModMcpSlotBindingView,
  ModMcpSlotSpec,
  ModPermission,
} from '@n8n-werk/protocol/host-api/mods';

import type {
  HostModContext,
  ModConfirmInput,
  ModMcpCallOptions,
  ModMcpCallResult,
  ModMcpResourceListResult,
  ModMcpResourceResult,
  ModMcpServerStatus,
} from './types';

export interface ModMcpBridge {
  listServers?: () => string[];
  server: (name: string) => ModMcpServerStatus;
  call: (
    server: string,
    tool: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    opts?: {readOnlyOnly?: boolean},
  ) => Promise<ModMcpCallResult>;
  listResources?: (
    server: string,
    signal?: AbortSignal,
  ) => Promise<ModMcpResourceListResult>;
  readResource?: (
    server: string,
    uri: string,
    signal?: AbortSignal,
  ) => Promise<ModMcpResourceResult>;
}

interface CreateModMcpApiOptions {
  modId: string;
  modName: string;
  manifest: ModManifest;
  bridge?: ModMcpBridge;
  defaultTimeoutMs: number;
  hasPerm: (perm: ModPermission) => boolean;
  requirePerm: (perm: ModPermission) => void;
  onChangeRegister: (fn: () => void | Promise<void>) => () => void;
  trackRunning: (abortFn: () => void) => () => void;
  confirmWrite: (input: ModConfirmInput) => Promise<boolean>;
}

function isToolAllowed(allowed: readonly string[], tool: string): boolean {
  return allowed.includes('*') || allowed.includes(tool);
}

function listConfiguredServers(bridge?: ModMcpBridge): string[] {
  const names = bridge?.listServers?.() ?? [];
  if (!bridge) return names;

  // Exclude disabled/not-configured servers and rank connected servers ahead of disconnected ones.
  const connected: string[] = [];
  const other: string[] = [];

  for (const name of names) {
    const st = bridge.server(name);
    if (st.state === 'not-configured') continue;
    if (st.state === 'connected') connected.push(name);
    else other.push(name);
  }

  return [...connected, ...other];
}

function resolveSlotServers(
  slot: ModMcpSlotSpec,
  allServers: readonly string[],
): string[] {
  const patterns = (slot.match ?? [slot.id]).map(p => p.toLowerCase());
  const exact = allServers.filter(s => patterns.includes(s.toLowerCase()));
  const partial = allServers.filter(
    s => !exact.includes(s) && patterns.some(p => s.toLowerCase().includes(p)),
  );

  const matched = [...exact, ...partial];

  if (slot.multiple) return matched;

  return matched.slice(0, 1);
}

/** Resolves a mod's portable `mcpSlots` against the currently configured MCP servers. */
export function resolveModMcpSlotBindings(
  slots: readonly ModMcpSlotSpec[],
  bridge?: ModMcpBridge,
): ModMcpSlotBindingView[] {
  const configured = listConfiguredServers(bridge);

  return slots.map(spec => ({
    spec,
    boundServers: resolveSlotServers(spec, configured),
  }));
}

function formatArgsPreview(args: Record<string, unknown>): string {
  try {
    const json = JSON.stringify(args, null, 2);

    return json.length > 600 ? `${json.slice(0, 600)}…` : json;
  } catch {
    return '(unserializable arguments)';
  }
}

/**
 * Builds the scoped `ctx.mcp` runtime API for a single active mod.
 * Supports static `mcp` allowlists, wildcard `"*"`, portable `mcpSlots`,
 * read-only calls (`mcp.read`), approval-gated write calls (`mcp.write`),
 * and MCP resource reads.
 */
export function createModMcpApi(
  opts: CreateModMcpApiOptions,
): HostModContext['mcp'] {
  const {
    modId,
    modName,
    manifest,
    bridge,
    defaultTimeoutMs,
    hasPerm,
    requirePerm,
    onChangeRegister,
    trackRunning,
    confirmWrite,
  } = opts;

  const declared = manifest.mcp ?? {};
  const slots = manifest.mcpSlots ?? [];

  const allConfiguredServers = (): string[] => listConfiguredServers(bridge);

  const resolveAllowedTools = (
    server: string,
  ): {tools: string[]; canWrite: boolean} | null => {
    const direct = declared[server];

    if (direct) {
      return {tools: direct, canWrite: hasPerm('mcp.write')};
    }

    for (const slot of slots) {
      const bound = resolveSlotServers(slot, allConfiguredServers());

      if (bound.includes(server)) {
        return {
          tools: slot.tools ?? ['*'],
          canWrite: Boolean(slot.write) && hasPerm('mcp.write'),
        };
      }
    }

    const wildcard = declared['*'];

    if (wildcard) {
      return {tools: wildcard, canWrite: hasPerm('mcp.write')};
    }

    return null;
  };

  const serverStatus = (server: string): ModMcpServerStatus => {
    const access = resolveAllowedTools(server);

    if (!access) {
      throw new Error(
        `Mod "${modId}" must declare "${server}" in mod.json "mcp" or "mcpSlots" to access it.`,
      );
    }

    const raw: ModMcpServerStatus = bridge
      ? bridge.server(server)
      : {
          name: server,
          state: 'not-configured',
          signedIn: false,
          tools: [],
        };

    return {
      ...raw,
      tools: raw.tools.filter(
        t =>
          (t.readOnly || access.canWrite) &&
          isToolAllowed(access.tools, t.name),
      ),
    };
  };

  const withAbort = async <T>(
    label: string,
    options: ModMcpCallOptions | undefined,
    fn: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    const rawTimeout = options?.timeoutMs;
    const timeoutMs =
      typeof rawTimeout === 'number' &&
      Number.isFinite(rawTimeout) &&
      rawTimeout > 0
        ? Math.min(rawTimeout, 120_000)
        : defaultTimeoutMs;

    const timer = setTimeout(
      () =>
        controller.abort(
          new Error(`MCP ${label} timed out after ${timeoutMs}ms.`),
        ),
      timeoutMs,
    );

    timer.unref?.();

    const callerSignal = options?.signal;
    const onCallerAbort = () => controller.abort(callerSignal?.reason);

    if (callerSignal) {
      if (callerSignal.aborted) {
        controller.abort(callerSignal.reason);
      } else {
        callerSignal.addEventListener('abort', onCallerAbort, {once: true});
      }
    }

    const untrack = trackRunning(() =>
      controller.abort(new Error(`Mod "${modId}" stopped.`)),
    );

    try {
      return await fn(controller.signal);
    } finally {
      clearTimeout(timer);
      untrack();
      callerSignal?.removeEventListener('abort', onCallerAbort);
    }
  };

  return {
    servers: () => {
      requirePerm('mcp.read');
      const names = new Set<string>();

      for (const key of Object.keys(declared)) {
        if (key === '*') {
          for (const s of allConfiguredServers()) names.add(s);
        } else {
          names.add(key);
        }
      }

      const configured = allConfiguredServers();

      for (const slot of slots) {
        for (const s of resolveSlotServers(slot, configured)) names.add(s);
      }

      return [...names].map(server => serverStatus(server));
    },

    slot: (slotId: string) => {
      requirePerm('mcp.read');
      const spec = slots.find(s => s.id === slotId);

      if (!spec) {
        throw new Error(
          `Mod "${modId}" has no declared mcpSlot "${slotId}" in mod.json.`,
        );
      }

      return resolveSlotServers(spec, allConfiguredServers());
    },

    status: (server: string) => {
      requirePerm('mcp.read');

      if (typeof server !== 'string' || !server) {
        throw new Error('mcp.status: server name is required.');
      }

      return serverStatus(server);
    },

    call: async (
      server: string,
      tool: string,
      args?: Record<string, unknown>,
      options?: ModMcpCallOptions,
    ): Promise<ModMcpCallResult> => {
      requirePerm('mcp.read');

      if (typeof server !== 'string' || !server) {
        throw new Error('mcp.call: server name is required.');
      }

      if (typeof tool !== 'string' || !tool) {
        throw new Error('mcp.call: tool name is required.');
      }

      if (
        args !== undefined &&
        (typeof args !== 'object' || args === null || Array.isArray(args))
      ) {
        throw new Error('mcp.call: args must be an object.');
      }

      const access = resolveAllowedTools(server);

      if (!access) {
        throw new Error(
          `Mod "${modId}" must declare "${server}" in mod.json "mcp" or "mcpSlots" to call it.`,
        );
      }

      if (!isToolAllowed(access.tools, tool)) {
        throw new Error(
          `Mod "${modId}" must declare "${server}/${tool}" in mod.json "mcp" to call it.`,
        );
      }

      if (!bridge) {
        return {
          ok: false,
          text: '',
          error: 'MCP is not available in this host.',
        };
      }

      // Snapshot a validated JSON copy up front so a mod cannot mutate args while the approval dialog is open.
      let frozenArgs: Record<string, unknown>;

      try {
        frozenArgs = JSON.parse(JSON.stringify(args ?? {})) as Record<
          string,
          unknown
        >;
      } catch {
        throw new Error('mcp.call: args must be JSON-serializable.');
      }

      const rawStatus = bridge.server(server);
      const toolInfo = rawStatus.tools.find(t => t.name === tool);
      const needsWrite = toolInfo ? !toolInfo.readOnly : false;

      if (needsWrite) {
        if (!access.canWrite) {
          return {
            ok: false,
            text: '',
            error: `Tool "${server}/${tool}" is not read-only. Declare "mcp.write" permission in mod.json to request approval for mutating MCP calls.`,
          };
        }

        const approved = await confirmWrite({
          title: `Allow ${modName} to run ${tool}?`,
          message: `Server: ${server}\nArguments:\n${formatArgsPreview(frozenArgs)}`,
          confirmLabel: 'Allow',
          cancelLabel: 'Deny',
        });

        if (!approved) {
          return {
            ok: false,
            text: '',
            error: `User denied MCP write call "${server}/${tool}".`,
          };
        }
      }

      return withAbort(`call ${server}/${tool}`, options, signal =>
        bridge.call(server, tool, frozenArgs, signal, {
          readOnlyOnly: !needsWrite,
        }),
      );
    },

    listResources: async (
      server: string,
      options?: ModMcpCallOptions,
    ): Promise<ModMcpResourceListResult> => {
      requirePerm('mcp.read');

      if (typeof server !== 'string' || !server) {
        throw new Error('mcp.listResources: server name is required.');
      }

      if (!resolveAllowedTools(server)) {
        throw new Error(
          `Mod "${modId}" must declare "${server}" in mod.json "mcp" or "mcpSlots" to list resources.`,
        );
      }

      if (!bridge?.listResources) {
        return {
          ok: false,
          resources: [],
          error: 'MCP resources are not available in this host.',
        };
      }

      return withAbort(`listResources ${server}`, options, signal =>
        bridge.listResources!(server, signal),
      );
    },

    readResource: async (
      server: string,
      uri: string,
      options?: ModMcpCallOptions,
    ): Promise<ModMcpResourceResult> => {
      requirePerm('mcp.read');

      if (typeof server !== 'string' || !server) {
        throw new Error('mcp.readResource: server name is required.');
      }

      if (typeof uri !== 'string' || !uri) {
        throw new Error('mcp.readResource: uri is required.');
      }

      if (!resolveAllowedTools(server)) {
        throw new Error(
          `Mod "${modId}" must declare "${server}" in mod.json "mcp" or "mcpSlots" to read resources.`,
        );
      }

      if (!bridge?.readResource) {
        return {
          ok: false,
          uri,
          error: 'MCP resources are not available in this host.',
        };
      }

      return withAbort(`readResource ${server}`, options, signal =>
        bridge.readResource!(server, uri, signal),
      );
    },

    onChange: (fn: () => void | Promise<void>) => {
      requirePerm('mcp.read');

      return onChangeRegister(fn);
    },
  };
}
