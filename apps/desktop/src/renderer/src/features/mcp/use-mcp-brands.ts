import type {McpServerStatus} from '@n8n-werk/protocol';
import {createContext, useEffect, useState} from 'react';

import {host} from '@/lib/host';

export type McpBrand = Pick<McpServerStatus, 'icon' | 'catalogName'>;

export const McpBrandsContext = createContext<Record<string, McpBrand>>({});

export function useMcpBrands(): Record<string, McpBrand> {
  const [brands, setBrands] = useState<Record<string, McpBrand>>({});
  useEffect(() => {
    const refresh = () =>
      void host
        .mcp({type: 'mcp.list'})
        .then(view =>
          setBrands(
            Object.fromEntries(
              view.servers.map(({name, icon, catalogName}) => [
                name,
                {icon, catalogName},
              ]),
            ),
          ),
        )
        .catch(() => {});

    refresh();

    return host.onMcpChanged(refresh);
  }, []);

  return brands;
}
