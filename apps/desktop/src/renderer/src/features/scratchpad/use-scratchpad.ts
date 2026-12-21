import {
  MAX_SCRATCHPAD_READ_LIMIT,
  MAX_SCRATCHPAD_TTL_MS,
  WELL_KNOWN_PADS,
  type ScratchpadEntry,
  type ScratchpadPad,
  type ScratchpadUpsertPadInput,
} from '@n8n-werk/protocol';
import {useEffect, useMemo, useReducer, useState} from 'react';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

const ledgers: ScratchpadPad[] = Object.entries(WELL_KNOWN_PADS).map(
  ([id, metadata]) => ({
    id,
    ...metadata,
    ttlMs: MAX_SCRATCHPAD_TTL_MS,
    createdAt: 0,
    updatedAt: 0,
    entryCount: 0,
  }),
);

const initial = {padId: 'status-ledger', search: '', prefix: ''};

export type ScratchpadState = ReturnType<typeof useScratchpad>;

/** Shared by the page and both shells. Host pushes include our own mutations and reconnects. */
export function useScratchpad(active: boolean) {
  const [query, setQuery] = useState(initial);
  const [newPadOpen, setNewPadOpen] = useState(false);
  const [pads, setPads] = useState<ScratchpadPad[]>([]);
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  const [result, setResult] = useState<{
    query: typeof initial;
    revision: number;
    entries: ScratchpadEntry[];
    error?: string;
  }>();

  useEffect(() => {
    if (!active) return;

    return host.onScratchpadChanged(() => refresh());
  }, [active]);

  // Publish a whole snapshot only while its request is current. In particular a slow
  // search must never replace a newer result, even for the same pad.
  useEffect(() => {
    if (!active) return;
    let cancelled = false;

    async function load() {
      try {
        const [list, entries] = await Promise.all([
          host.listScratchpadPads(),
          host.readScratchpadEntries({
            padId: query.padId,
            search: query.search.trim() || undefined,
            prefix: query.prefix.trim() || undefined,
            limit: MAX_SCRATCHPAD_READ_LIMIT,
          }),
        ]);

        if (cancelled) return;
        setPads(list);

        if (
          !Object.hasOwn(WELL_KNOWN_PADS, query.padId) &&
          !list.some(p => p.id === query.padId)
        ) {
          // A custom pad was deleted, possibly in another window.
          setQuery(prev => (prev === query ? initial : prev));

          return;
        }

        setResult({query, revision, entries});
      } catch (err) {
        if (!cancelled)
          setResult({
            query,
            revision,
            entries: [],
            error: ipcErrorMessage(err),
          });
      }
    }

    const timer =
      query.search || query.prefix ? setTimeout(load, 200) : undefined;

    if (!timer) void load();

    return () => {
      clearTimeout(timer);
      cancelled = true;
    };
  }, [active, query, revision]);

  const byId = useMemo(() => new Map(pads.map(p => [p.id, p])), [pads]);
  const wellKnownPads = ledgers.map(p => byId.get(p.id) ?? p);
  const selectedPad =
    byId.get(query.padId) ??
    wellKnownPads.find(p => p.id === query.padId) ??
    ledgers[0]!;

  const current = result?.query.padId === query.padId ? result : undefined;

  // Requery at the first visible expiry rather than waiting for the host's periodic prune.
  useEffect(() => {
    if (!active || !current?.entries.length) return;
    const next = Math.min(...current.entries.map(entry => entry.expiresAt));
    const delay = next - Date.now();
    if (delay <= 0) return;
    const timer = setTimeout(refresh, delay);

    return () => clearTimeout(timer);
  }, [active, current]);

  function selectPad(padId: string) {
    setQuery({...initial, padId});
  }

  async function upsertPad(input: ScratchpadUpsertPadInput) {
    // The host only offers upsert. Check persisted state even while the initial list is loading.
    if (
      Object.hasOwn(WELL_KNOWN_PADS, input.id) ||
      (await host.getScratchpadPad(input.id))
    ) {
      throw new Error('That pad already exists. Choose another id.');
    }

    const pad = await host.upsertScratchpadPad(input);
    setPads(prev => [...prev.filter(p => p.id !== pad.id), pad]);
    setQuery(prev => (prev === query ? {...initial, padId: pad.id} : prev));
  }

  return {
    wellKnownPads,
    customPads: pads.filter(p => !Object.hasOwn(WELL_KNOWN_PADS, p.id)),
    selectedPad,
    selectedPadExists: byId.has(query.padId),
    entries: current?.entries ?? [],
    loading: current?.query !== query || current.revision !== revision,
    error: current?.error,
    search: query.search,
    prefix: query.prefix,
    setSearch: (search: string) => setQuery(q => ({...q, search})),
    setPrefix: (prefix: string) => setQuery(q => ({...q, prefix})),
    selectPad,
    newPadOpen,
    setNewPadOpen,
    refresh,
    upsertPad,
  };
}
