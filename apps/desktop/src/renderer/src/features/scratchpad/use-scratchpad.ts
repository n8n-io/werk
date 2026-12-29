import {
  MAX_SCRATCHPAD_READ_LIMIT,
  MAX_SCRATCHPAD_TTL_MS,
  WELL_KNOWN_PADS,
  type ScratchpadEntry,
  type ScratchpadLinkTarget,
  type ScratchpadPad,
  type ScratchpadUpsertPadInput,
} from '@n8n-werk/protocol';
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';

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
  const [highlight, setHighlight] = useState<{
    padId: string;
    key: string;
    nonce: number;
  } | null>(null);

  const [missingNotice, setMissingNotice] = useState<{
    kind: 'entry' | 'pad';
    label: string;
  } | null>(null);

  const highlightRef = useRef(highlight);
  useEffect(() => {
    highlightRef.current = highlight;
  }, [highlight]);

  const requestedPadIdRef = useRef<string | null>(null);
  const editingRef = useRef(false);
  const deferredTargetRef = useRef<ScratchpadLinkTarget | null>(null);
  const nonceRef = useRef(0);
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
          const currentHighlight = highlightRef.current;

          if (currentHighlight?.padId === query.padId) {
            setMissingNotice({
              kind: 'entry',
              label: `${query.padId}/${currentHighlight.key}`,
            });

            setHighlight(null);
          } else if (requestedPadIdRef.current === query.padId) {
            setMissingNotice({kind: 'pad', label: query.padId});
          }

          requestedPadIdRef.current = null;
          setQuery(prev => (prev === query ? initial : prev));

          return;
        }

        if (requestedPadIdRef.current === query.padId) {
          requestedPadIdRef.current = null;
        }

        let resolvedEntries = entries;
        const currentHighlight = highlightRef.current;

        if (
          currentHighlight?.padId === query.padId &&
          !query.search &&
          !query.prefix &&
          !entries.some(e => e.key === currentHighlight.key)
        ) {
          // Entry may be older than the newest page; check by exact key before reporting it missing.
          const exact = await host.readScratchpadEntries({
            padId: query.padId,
            key: currentHighlight.key,
            limit: 1,
          });

          if (cancelled) return;

          if (exact.length > 0) {
            const seen = new Set(entries.map(e => e.id));
            resolvedEntries = [
              ...exact.filter(e => !seen.has(e.id)),
              ...entries,
            ];
          } else {
            setMissingNotice({kind: 'entry', label: currentHighlight.key});
            setHighlight(null);
          }
        }

        setResult({query, revision, entries: resolvedEntries});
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

  const applyTarget = useCallback((target: ScratchpadLinkTarget) => {
    requestedPadIdRef.current = target.padId;
    setMissingNotice(null);
    setQuery({...initial, padId: target.padId});

    if (target.key) {
      nonceRef.current += 1;
      setHighlight({
        padId: target.padId,
        key: target.key,
        nonce: nonceRef.current,
      });
    } else {
      setHighlight(null);
    }
  }, []);

  const selectPad = useCallback((padId: string) => {
    requestedPadIdRef.current = null;
    deferredTargetRef.current = null;
    setHighlight(null);
    setMissingNotice(null);
    setQuery({...initial, padId});
  }, []);

  const openTarget = useCallback(
    (target: ScratchpadLinkTarget) => {
      if (editingRef.current) {
        deferredTargetRef.current = target;

        return;
      }

      applyTarget(target);
    },
    [applyTarget],
  );

  const setEditing = useCallback(
    (editing: boolean) => {
      editingRef.current = editing;

      if (!editing && deferredTargetRef.current) {
        const pending = deferredTargetRef.current;
        deferredTargetRef.current = null;
        applyTarget(pending);
      }
    },
    [applyTarget],
  );

  const clearHighlight = useCallback(() => {
    setHighlight(null);
    setMissingNotice(null);
  }, []);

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
    highlightedKey: highlight?.padId === query.padId ? highlight.key : null,
    highlightNonce: highlight?.padId === query.padId ? highlight.nonce : 0,
    missingNotice,
    clearHighlight,
    openTarget,
    setEditing,
    setSearch: (search: string) => {
      setHighlight(null);
      setMissingNotice(null);
      setQuery(q => ({...q, search}));
    },
    setPrefix: (prefix: string) => {
      setHighlight(null);
      setMissingNotice(null);
      setQuery(q => ({...q, prefix}));
    },
    selectPad,
    newPadOpen,
    setNewPadOpen,
    refresh,
    upsertPad,
  };
}
