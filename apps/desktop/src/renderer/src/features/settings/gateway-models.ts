import type {CatalogModelSummary} from '@n8n-loop/protocol/host-api/types';

import {host} from '@/lib/host';

/** Show recent results for this key while the gateway checks access again. */
export async function loadGatewayModels(
  credentialId: string,
  showCached: (models: CatalogModelSummary[]) => void,
): Promise<CatalogModelSummary[]> {
  const cached = await host
    .discoverCredentialModels(credentialId, 'cached')
    .catch(() => undefined);

  if (cached?.length) showCached(cached);

  return host.discoverCredentialModels(credentialId);
}
