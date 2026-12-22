import type {McpCatalog} from '@n8n-werk/protocol';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

/**
 * Catalog matches for `query`, the entry with `id`, or the logo for a hand-added server's `url`;
 * refreshed as registry results and logos arrive.
 */
export function useMcpCatalogWithStatus(
  {query, id, url}: {query?: string; id?: string; url?: string},
  enabled = true,
): {catalog: McpCatalog | null; loaded: boolean} {
  const [catalog, setCatalog] = useState<McpCatalog | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    const refresh = () =>
      void host
        .mcpCatalog({
          ...(query ? {query} : {}),
          ...(id ? {id} : {}),
          ...(url ? {url} : {}),
        })
        .then(c => current && setCatalog(c))
        .catch(() => {})
        .finally(() => current && setLoaded(true));

    // Typing shouldn't send a registry search per keystroke.
    const timer = setTimeout(refresh, query ? 250 : 0);
    const off = host.onMcpChanged(refresh);

    return () => {
      current = false;
      clearTimeout(timer);
      off();
    };
  }, [query, id, url, enabled]);

  return {catalog, loaded};
}

export function useMcpCatalog(
  params: {query?: string; id?: string; url?: string},
  enabled = true,
) {
  return useMcpCatalogWithStatus(params, enabled).catalog;
}
