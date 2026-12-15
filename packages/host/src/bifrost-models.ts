import {createHash} from 'node:crypto';

import {discoverBifrostModels, type Catalog} from '@n8n-loop/core';
import type {CatalogModelSummary} from '@n8n-loop/protocol/host-api/types';

import {catalogModelSummary} from './catalog-model-summary';
import type {SettingsStore} from './stores/settings-store';

const MAX_AGE = 5 * 60_000;
const MAX_GATEWAYS = 8;

interface GatewayList {
  models?: CatalogModelSummary[];
  expires: number;
  pending?: Promise<CatalogModelSummary[]>;
}

// Keep recent gateway lists per host in memory only. Never store the key or write the list to disk.
const lists = new WeakMap<SettingsStore, Map<string, GatewayList>>();

export async function gatewayModels(
  settings: SettingsStore,
  baseURL: string,
  apiKey: string,
  catalog: Catalog,
  mode?: 'cached',
): Promise<CatalogModelSummary[]> {
  const identity = createHash('sha256')
    .update(JSON.stringify([baseURL, apiKey]))
    .digest('hex');

  let byGateway = lists.get(settings);
  let entry = byGateway?.get(identity);

  if (!entry) {
    if (mode === 'cached') return [];

    if (!byGateway) {
      byGateway = new Map();
      lists.set(settings, byGateway);
    }

    entry = {expires: 0};
    byGateway.set(identity, entry);

    if (byGateway.size > MAX_GATEWAYS) {
      const oldest = byGateway.keys().next().value;
      if (oldest && oldest !== identity) byGateway.delete(oldest);
    }
  }

  if (mode === 'cached')
    return entry.models?.length && entry.expires > Date.now()
      ? entry.models
      : [];

  // A quick return to setup can overlap the first request.
  if (entry.pending) return entry.pending;
  entry.pending = discoverBifrostModels(baseURL, apiKey, catalog).then(models =>
    models.map(catalogModelSummary),
  );

  try {
    entry.models = await entry.pending;
    entry.expires = Date.now() + MAX_AGE;

    return entry.models;
  } catch (error) {
    if (byGateway?.get(identity) === entry) byGateway.delete(identity);
    throw error;
  } finally {
    entry.pending = undefined;
  }
}
