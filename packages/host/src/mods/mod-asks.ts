import type {
  ModManifest,
  ModNewAsks,
  ModPermission,
} from '@n8n-werk/protocol/host-api/mods';

/**
 * What a mod asks for, one string each, as it's saved with what a person agreed to: its permissions, and the tools of
 * connected apps it names. In a mod's slot the server isn't known yet, so there it's the words that find one.
 */
const APP = 'app:';

const appAsk = (server: string, tool: string, write: boolean): string =>
  APP + JSON.stringify([server.toLowerCase(), tool, write]);

export function modAsks(manifest: ModManifest): string[] {
  const permissions = manifest.permissions ?? [];
  const asks = new Set<string>(permissions);
  const writes = permissions.includes('mcp.write');

  for (const [server, tools] of Object.entries(manifest.mcp ?? {}))
    for (const tool of tools) asks.add(appAsk(server, tool, writes));

  for (const slot of manifest.mcpSlots ?? [])
    for (const server of slot.match ?? [slot.id])
      for (const tool of slot.tools ?? ['*'])
        asks.add(appAsk(server, tool, writes && Boolean(slot.write)));

  return [...asks].sort();
}

function covers(agreed: string, ask: string): boolean {
  if (agreed === ask) return true;
  if (!agreed.startsWith(APP) || !ask.startsWith(APP)) return false;

  const parse = (text: string) =>
    JSON.parse(text.slice(APP.length)) as [string, string, boolean];

  const [server, tool, write] = parse(agreed);
  const [askServer, askTool, askWrite] = parse(ask);

  return (
    (server === '*' || server === askServer) &&
    (tool === '*' || tool === askTool) &&
    (write || !askWrite)
  );
}

/** What it asks for beyond what a person agreed to; asking for less, or in another order, is nothing new. */
export function newAsks(
  manifest: ModManifest,
  agreed: readonly string[],
): string[] {
  return modAsks(manifest).filter(ask => !agreed.some(a => covers(a, ask)));
}

/** The same for a person to read. */
export function describeAsks(asks: readonly string[]): ModNewAsks {
  const permissions: ModPermission[] = [];
  const apps = new Map<string, Set<string>>();

  for (const ask of asks) {
    if (!ask.startsWith(APP)) {
      permissions.push(ask as ModPermission);
      continue;
    }

    const [server, tool] = JSON.parse(ask.slice(APP.length)) as string[];
    apps.set(server!, (apps.get(server!) ?? new Set()).add(tool!));
  }

  return {
    permissions,
    apps: [...apps].map(([server, tools]) => ({server, tools: [...tools]})),
  };
}
