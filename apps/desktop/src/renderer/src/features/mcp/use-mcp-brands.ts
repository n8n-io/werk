import {createContext, useEffect, useState} from 'react';

import {host} from '@/lib/host';

import {brandsByServer, type McpBrand} from './mcp-brands';

export const McpBrandsContext = createContext<Record<string, McpBrand>>({});

async function loadMcpBrands(): Promise<Record<string, McpBrand>> {
  const {servers} = await host.mcp({type: 'mcp.list'});

  return brandsByServer(servers);
}

export function useMcpBrands(): Record<string, McpBrand> {
  const [brands, setBrands] = useState<Record<string, McpBrand>>({});
  useEffect(() => {
    const refresh = () =>
      void loadMcpBrands()
        .then(setBrands)
        .catch(() => {});

    refresh();

    return host.onMcpChanged(refresh);
  }, []);

  return brands;
}
