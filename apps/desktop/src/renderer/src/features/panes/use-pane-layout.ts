import {useCallback, useEffect, useMemo, useState} from 'react';

import {useLatest} from '@/lib/hooks';

import {
  besideChat,
  canSplit,
  CHAT,
  closeTab,
  type Edge,
  focusFront,
  isPaneLayout,
  kept,
  type Listed,
  moveTab,
  openInSplit as openInSplitLayout,
  type PaneLayout,
  paneOf,
  placeTab as placeTabLayout,
  type PaneResize,
  resizeSplit,
  resolve,
  type ShownPane,
  splitTab,
} from './layout';

const KEY = 'rokura.panes';
const CHAT_SHARE = 'rokura.browserSplit.chatShare';

/** How many threads' layouts are kept; the oldest kept drop out first. */
const MAX_KEYS = 100;

/** How long a tab being closed stays out of the panes before it's taken to be open after all. */
const CLOSING_MS = 5000;

type ByKey = ReadonlyMap<string, PaneLayout>;

const NONE: ReadonlySet<string> = new Set();

function read(): ByKey {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (typeof parsed !== 'object' || parsed === null) return new Map();

    return new Map(
      Object.entries(parsed).flatMap(([key, layout]) =>
        isPaneLayout(layout) ? [[key, layout] as const] : [],
      ),
    );
  } catch {
    return new Map();
  }
}

function write(map: ByKey) {
  const entries = [...map].slice(-MAX_KEYS);
  if (entries.length === 0) localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
}

/**
 * The tab a thread's kept panes were left on (null for the conversation), or undefined when none are kept: it has a
 * single pane. Read as its thread is shown for the first time since the app started, so it comes back as it was.
 */
export function keptFront(key: string): string | null | undefined {
  const layout = read().get(key);

  return layout && focusFront(layout);
}

interface Options {
  /** What the layout is kept by, like the tabs: the thread, or the project on a new thread's page. */
  key: string | null;
  /** The tabs that are open, in the order they opened. */
  ids: readonly string[];
  /** The tab the view has in front, or null for the conversation. */
  viewTab: string | null;
  /** Brings a tab to the front in the view, or the conversation with null. */
  select: (tab: string | null) => void;
  /** Off where there's no room to split (a phone): everything shows in one pane, and what's kept is left alone. */
  enabled: boolean;
  isBrowser: (id: string) => boolean;
  /** Tabs that take the place of one of their kind that's gone: files, which the file tree replaces. */
  swaps?: (id: string) => boolean;
  /**
   * Whether a tab that isn't open won't be again, rather than being on its way: it ended with the app, or the agent
   * closed it. Its place in the layout is dropped, where a tab still to arrive keeps its own.
   */
  gone?: (id: string) => boolean;
  /** A pane's tabs as its strip lists them (pinned ones first), for which tab is beside one that closes. */
  listed?: Listed;
}

/**
 * The thread area's panes, kept per thread across restarts: which tabs each has and which is in front, where the
 * panes sit, and which has the focus. The view still says which tab is in front (`viewTab`); that tab's pane is the
 * one with the focus, and the other panes keep showing what they were left on.
 */
export function usePaneLayout({
  key,
  ids,
  viewTab,
  select,
  enabled,
  isBrowser,
  swaps,
  gone,
  listed,
}: Options) {
  const [byKey, setByKey] = useState(read);
  // Tabs on their way out: a terminal or a browser page closes a moment after it was asked to, and must not be
  // taken for one that just opened in the meantime.
  const [closing, setClosing] = useState(NONE);
  // The pane whose + was pressed (or a split pane created for New artefact), while the page is still open.
  const [asked, setAsked] = useState<{
    key: string;
    pane: string;
    split?: {beside: string; edge: Edge};
  } | null>(null);

  // A tab picked there that isn't open yet (a terminal or a browser page arrives a moment later): it goes to that
  // pane as it does, and whatever else opens meanwhile (the agent's page) goes where it would have. No other thread
  // has a tab of its id, so it's found in whichever is shown when it arrives: the one it was picked in, come back
  // to, or the one a new thread's page has become. `key` is where its pane was when it was picked.
  const [bound, setBound] = useState<{
    key: string;
    tab: string;
    pane: string;
  } | null>(null);

  // A tab opened asynchronously (terminal/browser) whose default placement is a split on a specific thread's layout.
  // If the user switched threads before it arrived, hold the split until that thread is active again.
  const [pendingSplit, setPendingSplit] = useState<{
    key: string;
    tab: string;
    beside: string;
    edge: Edge;
  } | null>(null);

  // A divider being dragged, with the thread it's in.
  const [dragged, setDragged] = useState<{
    key: string | null;
    at: PaneResize;
  } | null>(null);

  // The tab that just moved to another pane. The press that moved it left the keyboard on the strip it was in, so
  // for one render it counts as out of focus, and takes the keyboard as it comes back in.
  const [refocusing, setRefocusing] = useState<string | null>(null);

  useEffect(() => {
    if (refocusing === null) return undefined;
    const frame = requestAnimationFrame(() => setRefocusing(null));

    return () => cancelAnimationFrame(frame);
  }, [refocusing]);

  const save = useCallback(
    (key: string, layout: PaneLayout | undefined) =>
      setByKey(prev => {
        if (prev.get(key) === layout) return prev;
        const next = new Map(prev);
        // Set again rather than in place, so the layouts changed last are the ones kept.
        next.delete(key);
        if (layout) next.set(key, layout);
        write(next);

        return next;
      }),
    [],
  );

  const stored = key && enabled ? byKey.get(key) : undefined;

  // Not in another thread's layout, which may have a split of the same name.
  const resize = dragged && dragged.key === key ? dragged.at : null;

  const open = useMemo(
    () => (closing.size === 0 ? ids : ids.filter(id => !closing.has(id))),
    [ids, closing],
  );

  const resolved = useMemo(() => {
    const live = stored && resize ? resizeSplit(stored, resize) : stored;

    return resolve(live, open, viewTab, {openIn: bound, swaps, gone});
  }, [stored, resize, open, viewTab, bound, swaps, gone]);

  // A drag whose divider is no longer drawn (its pane's terminal ended, the thread changed) never hears the pointer
  // let go: it's over, and what's kept is no longer held back for it.
  const held =
    resize !== null &&
    resolved.dividers.some(
      d =>
        d.split === resize.split &&
        d.before === resize.before &&
        d.after === resize.after,
    );

  useEffect(() => {
    if (!dragged || held) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setDragged(null);
    });

    return () => {
      cancelled = true;
    };
  }, [dragged, held]);

  // What just opened has its pane now, and the pane with the focus shows the view's tab: kept, so the other panes
  // find it when the focus moves on. A drag keeps its own sizes until it ends.
  const pending = useMemo(() => {
    if (!enabled || !key || resize) return null;
    const next = kept(resolved.layout);

    return JSON.stringify(next ?? null) === JSON.stringify(stored ?? null)
      ? null
      : {key, next};
  }, [enabled, key, resize, resolved, stored]);

  useEffect(() => {
    if (!pending) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) save(pending.key, pending.next);
    });

    return () => {
      cancelled = true;
    };
  }, [pending, save]);

  // Open and kept in a pane (or with only one to be in), the tab needs nothing held for it. Nor once its pane has
  // gone: the next pane made may get the same name, and isn't the one that was asked for. A pane that isn't drawn
  // hasn't gone: on a thread just started from a new thread's page, its terminals arrive a moment after its layout.
  useEffect(() => {
    if (!bound) return;
    const drawn = resolved.panes;
    const saved =
      stored !== undefined && paneOf(stored, bound.tab) !== undefined;

    const settled = open.includes(bound.tab) && (saved || drawn.length < 2);
    const paneGone =
      bound.key === key && !(bound.pane in resolved.layout.panes);

    if (!settled && !paneGone) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setBound(null);
    });

    return () => {
      cancelled = true;
    };
  }, [bound, key, open, stored, resolved]);

  useEffect(() => {
    if (closing.size === 0) return undefined;
    const still = [...closing].filter(id => ids.includes(id));
    if (still.length === closing.size) return undefined;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setClosing(new Set(still));
    });

    return () => {
      cancelled = true;
    };
  }, [closing, ids]);

  const now = useLatest({
    resolved,
    key,
    enabled,
    open,
    viewTab,
    select,
    listed,
  });

  const isOpen = useCallback(
    (id: string) => id === CHAT || now.current.open.includes(id),
    [now],
  );

  const commit = useCallback(
    (layout: PaneLayout) => {
      const {key, enabled} = now.current;
      if (key && enabled) save(key, kept(layout));
    },
    [now, save],
  );

  /** Brings a tab (or the conversation, as `CHAT`) to the front of its pane, which takes the focus. */
  const focusOn = useCallback(
    (tab: string) => {
      const want = tab === CHAT ? null : tab;
      if (now.current.viewTab !== want) now.current.select(want);
    },
    [now],
  );

  /** Keeps the layout a tab changed pane in, with the tab in front and in focus there. */
  const place = useCallback(
    (tab: string, next: PaneLayout) => {
      if (next === now.current.resolved.layout) return;
      commit(next);
      focusOn(tab);
      setRefocusing(tab);
    },
    [now, commit, focusOn],
  );

  const openBesideChat = useCallback(
    (tab: string) => {
      if (now.current.key !== key || !enabled) return;
      const share = Number(localStorage.getItem(CHAT_SHARE));
      commit(besideChat(now.current.resolved, tab, isBrowser, share));
    },
    [now, key, enabled, commit, isBrowser],
  );

  const placeTab = useCallback(
    (
      tab: string,
      opts: {
        pane?: string;
        split?: Edge;
        focus?: boolean;
        prefer?: (id: string) => boolean;
      } = {},
    ) => {
      if (now.current.key !== key) return;

      if (!enabled) {
        if (opts.focus) focusOn(tab);

        return;
      }

      const share = Number(localStorage.getItem(CHAT_SHARE));
      const next = placeTabLayout(
        now.current.resolved,
        tab,
        {
          ...(opts.pane ? {pane: opts.pane} : {}),
          ...(opts.split ? {split: opts.split} : {}),
          prefer: opts.prefer ?? isBrowser,
        },
        share,
        now.current.listed,
      );

      commit(next);

      if (opts.focus) {
        focusOn(tab);
        setRefocusing(tab);
      }
    },
    [now, key, enabled, commit, isBrowser, focusOn],
  );

  /** Moves a tab to another pane. */
  const moveTo = useCallback(
    (tab: string, pane: string) =>
      place(
        tab,
        moveTab(
          now.current.resolved.layout,
          tab,
          pane,
          isOpen,
          now.current.listed,
        ),
      ),
    [now, isOpen, place],
  );

  /** Moves a tab into a new pane on one edge of another. */
  const splitOff = useCallback(
    (tab: string, beside: string, edge: Edge) =>
      place(
        tab,
        splitTab(
          now.current.resolved.layout,
          tab,
          beside,
          edge,
          isOpen,
          now.current.listed,
        ),
      ),
    [now, isOpen, place],
  );

  /**
   * Opens a tab in a new pane on one edge of `beside` (defaults to the focused pane). Returns the new pane's id, or
   * null when the layout didn't change (mobile, or `tab` is already the only tab in `beside`).
   */
  const openInSplit = useCallback(
    (
      tab: string,
      edge: Edge,
      beside?: string,
      options?: {focus?: boolean},
    ): string | null => {
      const {resolved, enabled, listed} = now.current;
      if (!enabled) return null;
      const target = beside ?? resolved.focus;
      const next = openInSplitLayout(
        resolved.layout,
        tab,
        target,
        edge,
        isOpen,
        listed,
      );

      if (next === resolved.layout) {
        if (options?.focus !== false) focusOn(tab);

        return null;
      }

      commit(next);

      if (options?.focus !== false) {
        focusOn(tab);
        setRefocusing(tab);
      }

      return paneOf(next, tab) ?? null;
    },
    [now, isOpen, commit, focusOn],
  );

  /**
   * Takes tabs that are closing out of their panes. When one of them had the focus, the tab beside it takes it, or
   * with its pane gone, the pane in focus before. `then` names a tab that stays to give the focus to instead.
   */
  const close = useCallback(
    (tabs: readonly string[], then?: string) => {
      const {resolved, listed} = now.current;
      // The one with the focus goes last, so what takes its place is still there once the rest have gone.
      const focused = tabs.find(tab => tab === resolved.focusTab);
      const gone = new Set<string>();
      let layout = resolved.layout;
      let focus = CHAT;

      for (const tab of [...tabs.filter(t => t !== focused), focused]) {
        if (tab === undefined) continue;
        ({layout, focus} = closeTab(
          layout,
          tab,
          id => !gone.has(id) && isOpen(id),
          listed,
        ));

        gone.add(tab);
      }

      setClosing(prev => new Set([...prev, ...tabs]));

      setTimeout(
        () =>
          setClosing(prev => {
            const next = new Set([...prev].filter(id => !tabs.includes(id)));

            return next.size === prev.size ? prev : next;
          }),
        CLOSING_MS,
      );

      commit(layout);
      if (then !== undefined) focusOn(then);
      else if (focused) focusOn(focus);
    },
    [now, isOpen, commit, focusOn],
  );

  /** Moves a divider with the pointer that holds it; kept once it's let go. */
  const resizeTo = useCallback(
    (at: PaneResize) => setDragged({key: now.current.key, at}),
    [now],
  );

  /** Ends a divider's drag, keeping where it was let go. */
  const endResize = useCallback(
    (at: PaneResize | null) => {
      const {layout, panes} = now.current.resolved;

      if (at) {
        if (
          panes.length === 2 &&
          panes[0]?.front === CHAT &&
          panes[1]?.rect.x &&
          isBrowser(panes[1].front)
        )
          localStorage.setItem(CHAT_SHARE, String(at.share));
        commit(resizeSplit(layout, at));
      }

      setDragged(null);
    },
    [now, commit, isBrowser],
  );

  /** Says whose + was pressed (or split pane opened): what's picked there goes to that pane, until left (null). */
  const openNextIn = useCallback(
    (pane: string | null, split?: {beside: string; edge: Edge}) => {
      const {key} = now.current;
      setAsked(pane && key ? {key, pane, split} : null);
    },
    [now],
  );

  /**
   * Puts a tab that was opened for a pane (as `openingIn` named it) in it: at once when it has a place in another of
   * the panes shown, or else as it arrives, which may be after the thread shown has changed. When a transient split
   * pane collapsed while an async tab (terminal/browser) was opening, re-creates the split on the same edge.
   */
  const putIn = useCallback(
    (
      tab: string,
      at: {key: string; pane: string; split?: {beside: string; edge: Edge}},
    ) => {
      const {layout} = now.current.resolved;

      if (!(at.pane in layout.panes)) {
        if (at.split) openInSplit(tab, at.split.edge, at.split.beside);

        return;
      }

      const from = paneOf(layout, tab);
      if (from === undefined) setBound({key: at.key, pane: at.pane, tab});
      else if (from !== at.pane) moveTo(tab, at.pane);
    },
    [now, moveTo, openInSplit],
  );

  /**
   * Opens `tab` in a split on `at.edge` of `at.beside` in the layout identified by `at.key`.
   * If that layout is active now, splits immediately; otherwise queues the split until that layout is active again
   * so a delayed terminal or browser launch never splits a different thread.
   */
  const splitIn = useCallback(
    (
      tab: string,
      at: {key: string; beside: string; edge: Edge},
    ): 'split' | 'queued' | 'skipped' => {
      if (now.current.key === at.key) {
        return openInSplit(tab, at.edge, at.beside) !== null
          ? 'split'
          : 'skipped';
      }

      setPendingSplit({
        key: at.key,
        tab,
        beside: at.beside,
        edge: at.edge,
      });

      return 'queued';
    },
    [now, openInSplit],
  );

  useEffect(() => {
    if (
      !pendingSplit ||
      !enabled ||
      pendingSplit.key !== key ||
      !open.includes(pendingSplit.tab)
    ) {
      return undefined;
    }

    const {tab, edge, beside} = pendingSplit;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setPendingSplit(null);
      openInSplit(tab, edge, beside);
    });

    return () => {
      cancelled = true;
    };
  }, [pendingSplit, enabled, key, open, openInSplit]);

  /**
   * Hands the layout kept under one key (a new thread's page) to another (the thread it started), with the pane
   * asked for there and the tab on its way to one.
   */
  const adopt = useCallback((from: string, to: string) => {
    setAsked(prev => (prev?.key === from ? {...prev, key: to} : prev));
    setBound(prev => (prev?.key === from ? {...prev, key: to} : prev));
    setPendingSplit(prev => (prev?.key === from ? {...prev, key: to} : prev));

    setByKey(prev => {
      const moving = prev.get(from);
      if (!moving) return prev;
      const next = new Map(prev);
      next.delete(from);
      if (!prev.has(to)) next.set(to, moving);
      write(next);

      return next;
    });
  }, []);

  const {panes} = resolved;

  return {
    /** What the layout is kept by: a divider's drag is only this one's while it stays the same. */
    key,
    panes,
    dividers: resolved.dividers,
    /** The pane with the focus. */
    focus: resolved.focus,
    /** The tab in front of it, or null for the conversation: the tab the rest of the app takes as the one in front. */
    focusTab: resolved.focusTab,
    /** Whether the view's tab hasn't arrived yet, and the focus is lent to another pane's until it does. */
    awaiting: resolved.awaiting,
    chatPane: resolved.chatPane,
    /** The tab that just changed pane, for the render before it takes the keyboard there. */
    refocusing,
    /** The pane a tab (or the conversation, as `CHAT`) is drawn in. */
    paneOf: (tab: string): ShownPane | undefined =>
      panes.find(p => p.tabs.includes(tab)),
    canSplit: (tab: string, beside: string) =>
      canSplit(resolved.layout, tab, beside, isOpen),
    focusOn,
    openBesideChat,
    placeTab,
    moveTo,
    splitOff,
    openInSplit,
    splitIn,
    close,
    resizeTo,
    endResize,
    openNextIn,
    /** The pane whose + opened the page now being picked from, if one did, with the thread it's in. */
    openingIn: asked && asked.key === key ? asked : null,
    putIn,
    adopt,
  };
}

export type PaneLayoutState = ReturnType<typeof usePaneLayout>;
