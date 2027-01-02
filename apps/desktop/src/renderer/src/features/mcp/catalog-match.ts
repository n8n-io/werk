import type {McpCatalogEntry, McpServerStatus} from '@n8n-werk/protocol';

/**
 * Finds the catalog entry behind a saved server, and the title to show for it. The URL decides first: the name is the
 * user's to change, and may be another entry's.
 */
export function catalogMatcher(entries: readonly McpCatalogEntry[]) {
  const byName = new Map<string, McpCatalogEntry>();
  const byUrl = new Map<string, McpCatalogEntry>();

  for (const entry of entries) {
    byName.set(entry.server, entry);
    if (entry.config.url) byUrl.set(entry.config.url, entry);
  }

  return (
    server: Pick<McpServerStatus, 'name' | 'config'>,
  ): {entry?: McpCatalogEntry; title: string} => {
    const entry =
      (server.config.url ? byUrl.get(server.config.url) : undefined) ??
      byName.get(server.name);

    return {
      entry,
      // A renamed server shows the user's name, not the catalog's.
      title: entry?.server === server.name ? entry.name : server.name,
    };
  };
}
