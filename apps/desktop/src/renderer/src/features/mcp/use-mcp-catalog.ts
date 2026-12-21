import type {McpCatalog} from '@n8n-werk/protocol';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

/**
 * Catalog matches for `query`, the entry with `id`, or the logo for a hand-added server's `url`;
 * refreshed as registry results and logos arrive.
 */
export function useMcpCatalog(
  {query, id, url}: {query?: string; id?: string; url?: string},
  enabled = true,
) {
  const [catalog, setCatalog] = useState<McpCatalog | null>(null);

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
        .catch(() => {});

    // Typing shouldn't send a registry search per keystroke.
    const timer = setTimeout(refresh, query ? 250 : 0);
    const off = host.onMcpChanged(refresh);

    return () => {
      current = false;
      clearTimeout(timer);
      off();
    };
  }, [query, id, url, enabled]);

  return catalog;
}
