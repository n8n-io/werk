import type {McpCatalogSecret} from '@n8n-werk/protocol';

import {host} from '@/lib/host';

/** A secret to ask for: its `${NAME}`, and what it is and where to get it when the catalog knows. */
export type SecretAsk = Pick<McpCatalogSecret, 'name'> &
  Partial<McpCatalogSecret>;

/** Saves the typed secrets on the host, before the config that refers to them. */
export async function saveSecrets(
  asks: SecretAsk[],
  values: Record<string, string>,
): Promise<void> {
  for (const {name} of asks) {
    await host.mcp({
      type: 'mcp.setSecret',
      name,
      value: values[name]!.trim(),
    });
  }
}
