import {useCallback, useMemo, useState} from 'react';

import {
  searchSettings,
  type SettingsIndexEntry,
  type SettingsSearchResult,
  tabMatchCounts,
} from './settings-search-index';
import type {SettingsTabId} from './settings-tabs';

export interface SettingsHighlightTarget {
  title: string;
  section: string;
  nonce: number;
}

export interface SettingsSearchState {
  query: string;
  setQuery: (query: string) => void;
  clear: () => void;
  tabFilter: SettingsTabId | null;
  setTabFilter: (tab: SettingsTabId | null) => void;
  selectedIndex: number;
  setSelectedIndex: (index: number) => void;
  moveSelection: (delta: number) => void;
  /** All results across allowed tabs (before `tabFilter`). */
  allResults: readonly SettingsSearchResult[];
  /** Visible results (filtered by `tabFilter` when set). */
  results: readonly SettingsSearchResult[];
  /** Result count per tab for sidebar badges and filter chips. */
  tabCounts: ReadonlyMap<SettingsTabId, number>;
  /** Non-null after jumping from search to a tab, so the user can return to results. */
  browseQuery: string | null;
  returnToResults: () => void;
  dismissBrowseQuery: () => void;
  /** Target row/section to scroll to and briefly highlight after jumping from a result. */
  highlight: SettingsHighlightTarget | null;
  clearHighlight: () => void;
  /** Jump directly to a matched setting's tab, section, and row. */
  openResult: (entry: SettingsIndexEntry) => void;
  /** Sidebar tab click handler that cooperates with active search. */
  selectTab: (tab: SettingsTabId) => void;
}

export function useSettingsSearch({
  active,
  availableTabs,
  onSelectTab,
}: {
  /** Whether Settings is currently the active view. */
  active: boolean;
  availableTabs: readonly {id: SettingsTabId}[];
  onSelectTab: (tab: SettingsTabId) => void;
}): SettingsSearchState {
  const [prevActive, setPrevActive] = useState(active);
  const [query, setQueryRaw] = useState('');
  const [tabFilter, setTabFilterRaw] = useState<SettingsTabId | null>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [browseQuery, setBrowseQuery] = useState<string | null>(null);
  const [browseTabFilter, setBrowseTabFilter] = useState<SettingsTabId | null>(
    null,
  );

  const [highlight, setHighlight] = useState<SettingsHighlightTarget | null>(
    null,
  );

  // Reset search state when leaving Settings so reopening starts clean.
  if (prevActive !== active) {
    setPrevActive(active);

    if (!active) {
      setQueryRaw('');
      setTabFilterRaw(null);
      setSelectedIndex(0);
      setBrowseQuery(null);
      setBrowseTabFilter(null);
      setHighlight(null);
    }
  }

  const allowedTabs = useMemo(
    () => new Set<SettingsTabId>(availableTabs.map(t => t.id)),
    [availableTabs],
  );

  const allResults = useMemo(
    () => searchSettings(query, allowedTabs),
    [query, allowedTabs],
  );

  const tabCounts = useMemo(() => tabMatchCounts(allResults), [allResults]);

  const effectiveTabFilter =
    tabFilter && tabCounts.has(tabFilter) ? tabFilter : null;

  const results = useMemo(() => {
    if (!effectiveTabFilter) return allResults;

    return allResults.filter(r => r.entry.tab === effectiveTabFilter);
  }, [allResults, effectiveTabFilter]);

  const setQuery = useCallback((next: string) => {
    setQueryRaw(next);
    setSelectedIndex(0);
    setTabFilterRaw(null);

    if (next.trim()) {
      setBrowseQuery(null);
      setBrowseTabFilter(null);
    }
  }, []);

  const setTabFilter = useCallback((tab: SettingsTabId | null) => {
    setTabFilterRaw(tab);
    setSelectedIndex(0);
  }, []);

  const clear = useCallback(() => {
    setQueryRaw('');
    setTabFilterRaw(null);
    setSelectedIndex(0);
    setBrowseQuery(null);
    setBrowseTabFilter(null);
    setHighlight(null);
  }, []);

  const moveSelection = useCallback(
    (delta: number) => {
      if (results.length === 0) return;
      setSelectedIndex(i => {
        const next = i + delta;
        if (next < 0) return results.length - 1;
        if (next >= results.length) return 0;

        return next;
      });
    },
    [results.length],
  );

  const openResult = useCallback(
    (entry: SettingsIndexEntry) => {
      const trimmed = query.trim();

      if (trimmed) {
        setBrowseQuery(trimmed);
        setBrowseTabFilter(effectiveTabFilter);
      }

      setQueryRaw('');
      setTabFilterRaw(null);
      setSelectedIndex(0);
      onSelectTab(entry.tab);
      setHighlight({
        title: entry.title,
        section: entry.section,
        nonce: Date.now(),
      });
    },
    [query, effectiveTabFilter, onSelectTab],
  );

  const returnToResults = useCallback(() => {
    if (!browseQuery) return;
    setQueryRaw(browseQuery);
    setTabFilterRaw(browseTabFilter);
    setBrowseQuery(null);
    setBrowseTabFilter(null);
    setHighlight(null);
    setSelectedIndex(0);
  }, [browseQuery, browseTabFilter]);

  const dismissBrowseQuery = useCallback(() => {
    setBrowseQuery(null);
    setBrowseTabFilter(null);
  }, []);

  const clearHighlight = useCallback(() => {
    setHighlight(null);
  }, []);

  const selectTab = useCallback(
    (tab: SettingsTabId) => {
      const trimmed = query.trim();

      if (trimmed) {
        setBrowseQuery(trimmed);
        setBrowseTabFilter(effectiveTabFilter);
        setQueryRaw('');
        setTabFilterRaw(null);
      } else {
        setBrowseQuery(null);
        setBrowseTabFilter(null);
      }

      setHighlight(null);
      onSelectTab(tab);
    },
    [query, effectiveTabFilter, onSelectTab],
  );

  return {
    query,
    setQuery,
    clear,
    tabFilter: effectiveTabFilter,
    setTabFilter,
    selectedIndex,
    setSelectedIndex,
    moveSelection,
    allResults,
    results,
    tabCounts,
    browseQuery,
    returnToResults,
    dismissBrowseQuery,
    highlight,
    clearHighlight,
    openResult,
    selectTab,
  };
}
