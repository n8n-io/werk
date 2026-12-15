import type {
  AppSettings,
  CatalogModelSummary,
  CatalogProviderSummary,
} from '@n8n-loop/protocol/host-api/types';
import {useMemo, useSyncExternalStore} from 'react';

import {host} from '@/lib/host';
import {viewState} from '@/lib/view-state';

import {usableKey} from './credential-auth';
import {loadGatewayModels} from './gateway-models';
import {
  modelLibrary,
  type ModelLibrary,
  type ModelPreferences,
} from './model-library';

const KEY = 'modelPicker';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
viewState.subscribe(KEY, emit);

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function preferences(value: unknown): ModelPreferences {
  const prefs = value as Partial<ModelPreferences> | undefined;
  const ids = (values?: string[]) =>
    Array.isArray(values) ? values.filter(id => typeof id === 'string') : [];

  return {favorites: ids(prefs?.favorites), recent: ids(prefs?.recent)};
}

const snapshot = () => viewState.get(KEY);

export function useModelPreferences(): ModelPreferences {
  const data = useSyncExternalStore(subscribe, snapshot);

  return useMemo(() => preferences(data), [data]);
}

export function toggleFavorite(id: string): void {
  const {favorites, recent} = preferences(snapshot());
  viewState.set(KEY, {
    recent,
    favorites: favorites.includes(id)
      ? favorites.filter(item => item !== id)
      : [id, ...favorites],
  });

  emit();
}

export function rememberModel(id: string): void {
  const {favorites, recent} = preferences(snapshot());
  viewState.set(KEY, {
    favorites,
    recent: [id, ...recent.filter(item => item !== id)].slice(0, 3),
  });

  emit();
}

export interface ModelResults extends ModelLibrary {
  loading: boolean;
  failed: string[];
}

/** Each connection can fill its rows without waiting for other gateways. */
export async function loadLibrary(
  settings: AppSettings,
  show: (result: ModelResults) => void,
): Promise<void> {
  let catalog: CatalogProviderSummary[] = [];
  const gateways = new Map<string, CatalogModelSummary[]>();
  const keys = settings.credentials.filter(
    c => c.providerId === 'bifrost' && usableKey(c),
  );

  const failed = new Set<string>();
  let pending = keys.length + 1;

  function publish() {
    show({
      ...modelLibrary(settings, catalog, gateways),
      loading: pending > 0,
      failed: [...failed],
    });
  }

  const requests = keys.map(async key => {
    try {
      const models = await loadGatewayModels(key.id, cached => {
        gateways.set(key.id, cached);
        publish();
      });

      gateways.set(key.id, models);
    } catch {
      gateways.delete(key.id);
      failed.add(key.name || key.providerName);
    }
  });

  requests.push(
    host.getCatalog().then(
      result => {
        catalog = result;
      },
      () => {
        failed.add('model catalog');
      },
    ),
  );

  await Promise.all(
    requests.map(async request => {
      await request;
      pending--;
      publish();
    }),
  );
}
