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

/** Whether the words name one app, or find it by a part of its name: then one that fits, or all that do. */
type Reach = 'named' | 'one' | 'all';
const REACHES: readonly Reach[] = ['named', 'one', 'all'];

/** `apps` has more than one when a slot takes whichever it finds: one slot for two apps is less than a slot for each. */
const appAsk = (
  apps: readonly string[],
  tool: string,
  write: boolean,
  reach: Reach,
): string =>
  APP +
  JSON.stringify([
    [...new Set(apps.map(app => app.toLowerCase()))].sort(),
    tool,
    write,
    reach,
  ]);

const parseApp = (ask: string): [string[], string, boolean, Reach] =>
  JSON.parse(ask.slice(APP.length));

export function modAsks(manifest: ModManifest): string[] {
  const permissions = manifest.permissions ?? [];
  const asks = new Set<string>(permissions);
  const writes = permissions.includes('mcp.write');

  for (const [server, tools] of Object.entries(manifest.mcp ?? {}))
    for (const tool of tools) asks.add(appAsk([server], tool, writes, 'named'));

  for (const slot of manifest.mcpSlots ?? [])
    for (const tool of slot.tools ?? ['*'])
      asks.add(
        appAsk(
          slot.match ?? [slot.id],
          tool,
          writes && Boolean(slot.write),
          slot.multiple ? 'all' : 'one',
        ),
      );

  return [...asks].sort();
}

function covers(agreed: string, ask: string): boolean {
  if (agreed === ask) return true;
  if (!agreed.startsWith(APP) || !ask.startsWith(APP)) return false;

  const [apps, tool, write, reach] = parseApp(agreed);
  const [askApps, askTool, askWrite, askReach] = parseApp(ask);
  const same = apps.join('\0') === askApps.join('\0');

  const reaches =
    apps.includes('*') ||
    (same && REACHES.indexOf(reach) >= REACHES.indexOf(askReach)) ||
    // Every app that fits was agreed to, so some of them are too.
    (reach === 'all' && askApps.every(app => apps.includes(app)));

  return reaches && (tool === '*' || tool === askTool) && (write || !askWrite);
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
  const apps = new Map<string, ModNewAsks['apps'][number]>();

  for (const ask of asks) {
    if (!ask.startsWith(APP)) {
      permissions.push(ask as ModPermission);
      continue;
    }

    const [names, tool, write, reach] = parseApp(ask);
    const server = names.join(' or ');
    const key = JSON.stringify([server, write, reach]);
    const app = apps.get(key) ?? {
      server,
      tools: [],
      ...(write ? {write} : {}),
      ...(reach === 'named' ? {} : {matches: reach}),
    };

    apps.set(key, {...app, tools: [...app.tools, tool]});
  }

  return {permissions, apps: [...apps.values()]};
}
