import type {ModUiSnapshot} from '@n8n-werk/protocol/host-api/mods';
import type {
  PaneCommand,
  PaneEdge,
  PaneTabKind,
  ThreadPaneTab,
  ThreadUiLayout,
} from '@n8n-werk/protocol/host-api/panes';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import type {FileTab} from '@/features/artifacts/file-tabs';
import type {Artifacts, ArtifactTab} from '@/features/artifacts/model';
import type {CommandTab} from '@/features/artifacts/use-command-tabs';
import {browserTitle, isBrowserTabId} from '@/features/browser/browser-tabs';
import {isModEnabledForWorkspace} from '@/features/mods';
import type {ModArtifactTab} from '@/features/mods/use-mod-artifact-tabs';
import {CHAT, type ShownPane} from '@/features/panes/layout';
import {host} from '@/lib/host';

export interface AgentPanesOptions {
  threadId: string | null;
  running: boolean;
  /** IDs of threads currently running a turn, used to clean up temporary background browser tabs on turn end. */
  runningThreadIds?: ReadonlySet<string>;
  cloudThread: boolean;
  targetWorkspaceId: string | null;
  canSplit: boolean;
  leftSidebarOpen: boolean;
  rightSidebarOpen: boolean;
  threadWidth?: number;
  panes: readonly ShownPane[];
  chatPane: string;
  focusedPane: string;
  activeTabId: string | null;
  artifacts: Artifacts;
  artifactTabs: readonly ArtifactTab[];
  modArtifactTabs: readonly ModArtifactTab[];
  fileTabs: readonly FileTab[];
  commandTabs: readonly CommandTab[];
  browserTabs: readonly {
    id: string;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    threadId: string;
  }[];
  /** All open browser tabs across every thread, used to open/reuse tabs for inactive threads. */
  allBrowserTabs?: readonly {
    id: string;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    threadId: string;
  }[];
  toolTabs: readonly {id: string; name?: string}[];
  modSnapshot: ModUiSnapshot;
  isPinned: (id: string) => boolean;
  paneOf: (id: string) => ShownPane | undefined;
  placeTab: (
    tab: string,
    opts?: {
      pane?: string;
      split?: PaneEdge;
      focus?: boolean;
      prefer?: (id: string) => boolean;
    },
  ) => void;
  openArtifactTab: (at: {
    group: string;
    n: number | null;
    page: number;
  }) => string;
  openFileTab: (path: string) => string;
  openProjectFile: (path: string) => string;
  revealFileLine: (tabId: string, line: number) => void;
  openModArtifactTab: (input: {
    modId: string;
    artifactId: string;
    title?: string;
    instanceKey?: string;
    params?: Record<string, unknown>;
  }) => string;
  /** Whether this client can open built-in browser tabs (true on Electron desktop, false on web/remote). */
  canOpenBrowser?: boolean;
  openBrowserUrl: (url: string, threadId: string) => Promise<string | null>;
  /** Closes a browser tab directly across any thread (including background threads). */
  closeBrowserTab?: (id: string) => void;
  closeTabNow: (id: string) => void;
  leaveOverlay: () => void;
}

/**
 * Bridges renderer pane layout state and agent pane commands:
 * 1. Pushes live ThreadUiLayout snapshots to the host (for per-message context + mid-turn diffs).
 * 2. Executes `werk_panes` open/move/close commands using the unified `placeTab` engine.
 * 3. Places agent-opened browser tabs into the right split lane beside chat.
 * 4. Tracks temporary (`keep_open: false`) tabs and closes untouched ones when the turn finishes.
 */
export function useAgentPanes(opts: AgentPanesOptions): {
  onAgentBrowserOpen: (tabId: string) => void;
} {
  const {
    threadId,
    running,
    runningThreadIds,
    canSplit,
    leftSidebarOpen,
    rightSidebarOpen,
    threadWidth,
    panes,
    chatPane,
    focusedPane,
    activeTabId,
    artifacts,
    artifactTabs,
    modArtifactTabs,
    fileTabs,
    commandTabs,
    browserTabs,
    toolTabs,
    isPinned,
  } = opts;

  const optsRef = useRef(opts);
  useLayoutEffect(() => {
    optsRef.current = opts;
  });

  // Per-thread set of temporary tab IDs (opened with keep_open: false).
  const tempByThread = useRef<Map<string, Set<string>>>(new Map());
  const lastSentRef = useRef<string>('');
  const pushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastThreadRef = useRef<string | null>(threadId);
  // Tracks a tab focused by an agent command so agent focus doesn't clear temporary status.
  const agentFocusedTabRef = useRef<string | null>(null);
  // Incremented when a turn ends or thread changes so slow async opens don't leak temporary tabs.
  const turnGenRef = useRef(0);

  // Queued pane actions for inactive threads, replayed one per render when the user switches back.
  type PendingPaneAction =
    | {
        kind: 'place';
        tabId: string;
        alreadyOpen: boolean;
        cmd: Extract<PaneCommand, {action: 'open'}>;
        prefer?: (id: string) => boolean;
      }
    | {
        kind: 'command';
        cmd: PaneCommand;
      };

  const pendingByThread = useRef<Map<string, PendingPaneAction[]>>(new Map());
  const [flushTick, setFlushTick] = useState(0);

  const enqueuePending = useCallback(
    (tid: string, action: PendingPaneAction) => {
      let queue = pendingByThread.current.get(tid);

      if (!queue) {
        queue = [];
        pendingByThread.current.set(tid, queue);
      }

      if (queue.length >= 50) queue.shift();
      queue.push(action);

      if (pendingByThread.current.size > 100) {
        const oldest = pendingByThread.current.keys().next().value;
        if (oldest && oldest !== tid) pendingByThread.current.delete(oldest);
      }
    },
    [],
  );

  const getTempSet = useCallback((tid: string): Set<string> => {
    let set = tempByThread.current.get(tid);

    if (!set) {
      set = new Set();
      tempByThread.current.set(tid, set);
    }

    return set;
  }, []);

  // Resolve a tab ID to its ThreadPaneTab metadata for the host layout snapshot.
  const tabMeta = useMemo(() => {
    const map = new Map<string, {kind: PaneTabKind; title: string}>();
    map.set(CHAT, {kind: 'chat', title: 'Chat'});

    for (const t of artifactTabs) {
      const art = artifacts.byGroup.get(t.group);
      const ver = art?.versions.at(-1);
      map.set(t.id, {kind: 'artifact', title: ver?.title ?? t.group});
    }

    for (const t of modArtifactTabs) {
      map.set(t.id, {
        kind: 'mod-artifact',
        title: t.title ?? `${t.modId}:${t.artifactId}`,
      });
    }

    for (const t of fileTabs) {
      map.set(t.id, {
        kind: 'file',
        title: t.path || 'File',
      });
    }

    for (const t of commandTabs) {
      map.set(t.id, {
        kind: 'command',
        title: t.title || 'Command',
      });
    }

    for (const t of browserTabs) {
      map.set(t.id, {
        kind: 'browser',
        title: browserTitle(t),
      });
    }

    for (const t of toolTabs) {
      map.set(t.id, {
        kind: 'terminal',
        title: t.name ?? 'Terminal',
      });
    }

    return map;
  }, [
    artifacts,
    artifactTabs,
    modArtifactTabs,
    fileTabs,
    commandTabs,
    browserTabs,
    toolTabs,
  ]);

  const tabMetaRef = useRef(tabMeta);
  useLayoutEffect(() => {
    tabMetaRef.current = tabMeta;
  });

  const clientIdRef = useRef<string | null>(null);

  const getClientId = useCallback((): string => {
    clientIdRef.current ??=
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `client-${Math.random().toString(36).slice(2)}`;

    return clientIdRef.current;
  }, []);

  const buildSnapshot = useCallback((): {
    tid: string;
    layout: ThreadUiLayout;
    serialized: string;
  } | null => {
    const cur = optsRef.current;
    const tid = cur.threadId;
    if (!tid) return null;

    const clipTitle = (s: string): string =>
      s.length > 200 ? `${s.slice(0, 199)}…` : s;

    const metaMap = tabMetaRef.current;
    const tempSet = tempByThread.current.get(tid);
    const width =
      cur.threadWidth ??
      (typeof window === 'undefined' ? 1280 : window.innerWidth);

    const layout: ThreadUiLayout = {
      threadWidth: Math.round(width),
      canSplit: cur.canSplit,
      clientId: getClientId(),
      ...(cur.canOpenBrowser !== undefined
        ? {canOpenBrowser: cur.canOpenBrowser}
        : {}),
      leftSidebarOpen: cur.leftSidebarOpen,
      rightPanelOpen: cur.rightSidebarOpen,
      panes: cur.panes.map(p => ({
        id: p.id,
        isChat: p.id === cur.chatPane,
        focused: p.id === cur.focusedPane,
        rect: {
          x: Math.round(p.rect.x * 1000) / 1000,
          y: Math.round(p.rect.y * 1000) / 1000,
          w: Math.round(p.rect.w * 1000) / 1000,
          h: Math.round(p.rect.h * 1000) / 1000,
        },
        front: p.front,
        tabs: p.tabs.map((id): ThreadPaneTab => {
          const meta = metaMap.get(id);
          const pinned = cur.isPinned(id);
          const temporary = Boolean(tempSet?.has(id));

          return {
            id,
            kind: meta?.kind ?? 'other',
            title: clipTitle(meta?.title ?? id),
            ...(pinned ? {pinned: true} : {}),
            ...(temporary ? {temporary: true} : {}),
          };
        }),
      })),
    };

    return {tid, layout, serialized: JSON.stringify({tid, layout})};
  }, [getClientId]);

  const pushLayoutNow = useCallback(
    (force = false) => {
      const snap = buildSnapshot();

      if (!snap) {
        const cur = optsRef.current;

        const presence: ThreadUiLayout = {
          threadWidth: Math.max(0, Math.round(cur.threadWidth ?? 0)),
          canSplit: cur.canSplit,
          clientId: getClientId(),
          ...(cur.canOpenBrowser !== undefined
            ? {canOpenBrowser: cur.canOpenBrowser}
            : {}),
          leftSidebarOpen: cur.leftSidebarOpen,
          rightPanelOpen: cur.rightSidebarOpen,
          panes: [],
        };

        const serialized = JSON.stringify({tid: null, layout: presence});
        if (!force && serialized === lastSentRef.current) return;
        lastSentRef.current = serialized;
        void host.setThreadLayout(null, presence).catch(() => {});

        return;
      }

      if (!force && snap.serialized === lastSentRef.current) return;
      lastSentRef.current = snap.serialized;

      void host.setThreadLayout(snap.tid, snap.layout).catch(() => {});
    },
    [buildSnapshot, getClientId],
  );

  const scheduleLayoutPush = useCallback(
    (immediate = false) => {
      if (immediate) {
        if (pushTimerRef.current) {
          clearTimeout(pushTimerRef.current);
          pushTimerRef.current = null;
        }

        pushLayoutNow();

        return;
      }

      // Avoid restarting the debounce timer on unrelated streaming renders when layout is unchanged.
      const snap = buildSnapshot();
      if (!snap || snap.serialized === lastSentRef.current) return;

      if (pushTimerRef.current) {
        clearTimeout(pushTimerRef.current);
      }

      pushTimerRef.current = setTimeout(() => {
        pushTimerRef.current = null;
        pushLayoutNow();
      }, 100);
    },
    [buildSnapshot, pushLayoutNow],
  );

  useEffect(() => {
    const onResize = () => scheduleLayoutPush(false);
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);

      if (pushTimerRef.current) {
        clearTimeout(pushTimerRef.current);
        pushTimerRef.current = null;
      }
    };
  }, [scheduleLayoutPush]);

  const markTemporary = useCallback(
    (tid: string, tabId: string, temporary: boolean) => {
      const set = getTempSet(tid);
      const changed = temporary ? !set.has(tabId) : set.has(tabId);
      if (!changed) return;
      if (temporary) set.add(tabId);
      else set.delete(tabId);
      pushLayoutNow();
    },
    [getTempSet, pushLayoutNow],
  );

  // User-ownership guard: if the user focuses/clicks or pins a temporary tab, promote it to permanent.
  useEffect(() => {
    if (!threadId) return;
    const set = tempByThread.current.get(threadId);
    if (!set || set.size === 0) return;

    let changed = false;

    if (activeTabId && set.has(activeTabId)) {
      if (agentFocusedTabRef.current === activeTabId) {
        agentFocusedTabRef.current = null;
      } else {
        set.delete(activeTabId);
        changed = true;
      }
    }

    for (const id of set) {
      if (isPinned(id)) {
        set.delete(id);
        changed = true;
      }
    }

    if (changed) pushLayoutNow();
  }, [threadId, activeTabId, isPinned, pushLayoutNow]);

  // Auto-close remaining untouched temporary tabs when the turn ends (running: true -> false).
  const prevRunning = useRef<{threadId: string | null; running: boolean}>({
    threadId,
    running,
  });

  useEffect(() => {
    const prev = prevRunning.current;
    prevRunning.current = {threadId, running};

    // Close untouched temporary tabs when the turn ends, OR when returning to a thread whose turn ended while away.
    const endedNow =
      prev.running && !running && prev.threadId && prev.threadId === threadId;

    const returnedIdle = !running && threadId && prev.threadId !== threadId;

    if (endedNow || prev.threadId !== threadId) {
      turnGenRef.current += 1;
    }

    if (threadId && (endedNow || returnedIdle)) {
      const set = tempByThread.current.get(threadId);
      if (!set || set.size === 0) return;
      const toClose = [...set];
      set.clear();
      tempByThread.current.delete(threadId);

      for (const id of toClose) {
        if (id !== CHAT && !optsRef.current.isPinned(id)) {
          optsRef.current.closeTabNow(id);
        }
      }

      scheduleLayoutPush(true);
    }
  }, [threadId, running, scheduleLayoutPush]);

  // Register immediately on mount (even when no thread is selected), keep registration fresh, and unregister on unload or unmount.
  useEffect(() => {
    pushLayoutNow(true);
    const heartbeat = setInterval(() => pushLayoutNow(true), 20_000);

    const unregister = () => {
      const cur = optsRef.current;

      void host
        .setThreadLayout(null, {
          threadWidth: 0,
          canSplit: cur.canSplit,
          clientId: getClientId(),
          disconnected: true,
          leftSidebarOpen: cur.leftSidebarOpen,
          rightPanelOpen: cur.rightSidebarOpen,
          panes: [],
        })
        .catch(() => {});
    };

    window.addEventListener('beforeunload', unregister);
    window.addEventListener('pagehide', unregister);

    return () => {
      clearInterval(heartbeat);
      window.removeEventListener('beforeunload', unregister);
      window.removeEventListener('pagehide', unregister);
      unregister();
    };
  }, [getClientId, pushLayoutNow]);

  // Push ThreadUiLayout snapshots to the host whenever layout or sidebars change (debounced for divider drags).
  useEffect(() => {
    const switchedThread = lastThreadRef.current !== threadId;
    lastThreadRef.current = threadId;
    scheduleLayoutPush(switchedThread);
  }, [
    threadId,
    threadWidth,
    canSplit,
    leftSidebarOpen,
    rightSidebarOpen,
    chatPane,
    focusedPane,
    panes,
    isPinned,
    tabMeta,
    scheduleLayoutPush,
  ]);

  const removePendingPlacements = useCallback(
    (targetThreadId: string, tabId: string) => {
      const queue = pendingByThread.current.get(targetThreadId);
      if (!queue) return;

      const next = queue.filter(
        item => !(item.kind === 'place' && item.tabId === tabId),
      );

      if (next.length === 0) {
        pendingByThread.current.delete(targetThreadId);
      } else {
        pendingByThread.current.set(targetThreadId, next);
      }
    },
    [],
  );

  // Close temporary background browser tabs as soon as their thread's turn ends, even if the user never switches back.
  const prevRunningIdsRef = useRef<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const prev = prevRunningIdsRef.current;
    const current = runningThreadIds ?? new Set<string>();
    prevRunningIdsRef.current = new Set(current);

    for (const tid of prev) {
      if (current.has(tid) || tid === threadId) continue;

      const set = tempByThread.current.get(tid);
      if (!set || set.size === 0) continue;

      for (const id of set) {
        if (!isBrowserTabId(id) || optsRef.current.isPinned(id)) continue;
        optsRef.current.closeBrowserTab?.(id);
        set.delete(id);
        removePendingPlacements(tid, id);
      }

      if (set.size === 0) tempByThread.current.delete(tid);
    }
  }, [runningThreadIds, threadId, removePendingPlacements]);

  const ackPaneCommand = useCallback(
    (requestId: string | undefined, ok: boolean, error?: string) => {
      if (!requestId) return;
      void host
        .ackPaneCommand({requestId, ok, ...(error ? {error} : {})})
        .catch(() => {});
    },
    [],
  );

  // Deduplicate requestIds so a repeated delivery never executes the same command twice.
  const handledRequestIdsRef = useRef<Set<string>>(new Set());

  const claimRequestId = useCallback((requestId: string | undefined) => {
    if (!requestId) return true;
    const seen = handledRequestIdsRef.current;
    if (seen.has(requestId)) return false;
    seen.add(requestId);

    if (seen.size > 200) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }

    return true;
  }, []);

  const deferPlacement = useCallback(
    (
      cmd: Extract<PaneCommand, {action: 'open'}>,
      tabId: string,
      alreadyOpen: boolean,
      prefer?: (id: string) => boolean,
    ) => {
      const latest = optsRef.current;
      const shouldBeTemp = cmd.keepOpen === false && !alreadyOpen;

      // If the turn already ended while a temporary background browser was navigating, close it right away instead of leaving it open.
      if (
        shouldBeTemp &&
        isBrowserTabId(tabId) &&
        latest.runningThreadIds &&
        !latest.runningThreadIds.has(cmd.threadId)
      ) {
        if (!latest.isPinned(tabId)) {
          latest.closeBrowserTab?.(tabId);
        }

        ackPaneCommand(cmd.requestId, true);

        return;
      }

      if (shouldBeTemp || cmd.keepOpen === true) {
        markTemporary(cmd.threadId, tabId, shouldBeTemp);
      }

      enqueuePending(cmd.threadId, {
        kind: 'place',
        tabId,
        alreadyOpen,
        cmd: {...cmd, requestId: undefined},
        ...(prefer ? {prefer} : {}),
      });

      ackPaneCommand(cmd.requestId, true);
    },
    [ackPaneCommand, enqueuePending, markTemporary],
  );

  const placeOpened = useCallback(
    (
      cmd: Extract<PaneCommand, {action: 'open'}>,
      tabId: string,
      alreadyOpen: boolean,
      startGen: number | null,
      prefer?: (id: string) => boolean,
      fromQueue = false,
    ) => {
      const latest = optsRef.current;

      if (!latest.threadId || cmd.threadId !== latest.threadId) {
        deferPlacement(cmd, tabId, alreadyOpen, prefer);

        return;
      }

      // Skip placing a browser tab that was already closed while queued.
      if (
        isBrowserTabId(tabId) &&
        !latest.browserTabs.some(t => t.id === tabId)
      ) {
        ackPaneCommand(cmd.requestId, true);

        return;
      }

      // For replayed placements, check tempByThread so a later keepOpen:true command is respected.
      const isTemporary = fromQueue
        ? Boolean(tempByThread.current.get(cmd.threadId)?.has(tabId))
        : cmd.keepOpen === false && !alreadyOpen;

      // If an async or queued open for a newly created temporary tab finished after the turn ended, close it right away unless pinned.
      const turnEnded =
        !latest.running &&
        (startGen === null || turnGenRef.current !== startGen);

      if (isTemporary && turnEnded) {
        markTemporary(latest.threadId, tabId, false);

        if (tabId !== CHAT && !latest.isPinned(tabId)) {
          latest.closeTabNow(tabId);
        }

        ackPaneCommand(cmd.requestId, true);

        return;
      }

      latest.leaveOverlay();

      if (cmd.focus && isTemporary) {
        agentFocusedTabRef.current = tabId;
      }

      latest.placeTab(tabId, {
        ...(cmd.pane ? {pane: cmd.pane} : {}),
        ...(cmd.split ? {split: cmd.split} : {}),
        focus: cmd.focus ?? false,
        ...(prefer ? {prefer} : {}),
      });

      // Never mark a pre-existing user tab as temporary so turn-end cleanup only closes agent-created tabs.
      if (isTemporary || cmd.keepOpen === true) {
        markTemporary(latest.threadId, tabId, isTemporary);
      }

      ackPaneCommand(cmd.requestId, true);
    },
    [ackPaneCommand, deferPlacement, markTemporary],
  );

  const openBrowserCommand = useCallback(
    (
      cmd: Extract<PaneCommand, {action: 'open'}>,
      url: string | undefined,
      active: boolean,
      startGen: number | null,
    ): Promise<void> => {
      const cur = optsRef.current;

      // On a web/remote client that cannot open browser tabs, fail fast when the host assigned this client (no desktop client connected).
      if (!active && cur.canOpenBrowser === false) {
        ackPaneCommand(
          cmd.requestId,
          false,
          'Built-in browser tabs require the desktop app.',
        );

        return Promise.resolve();
      }

      const threadBrowsers = active
        ? cur.browserTabs
        : (cur.allBrowserTabs ?? cur.browserTabs).filter(
            t => t.threadId === cmd.threadId,
          );

      if (url) {
        const existing = threadBrowsers.find(t => t.url === url);

        if (existing) {
          placeOpened(cmd, existing.id, true, startGen, isBrowserTabId);

          return Promise.resolve();
        }

        return cur.openBrowserUrl(url, cmd.threadId).then(
          id => {
            if (!id) {
              ackPaneCommand(
                cmd.requestId,
                false,
                'Could not open browser tab.',
              );

              return;
            }

            placeOpened(cmd, id, false, startGen, isBrowserTabId);
          },
          () =>
            ackPaneCommand(cmd.requestId, false, 'Could not open browser tab.'),
        );
      }

      const latestBrowser = threadBrowsers.at(-1);

      if (latestBrowser) {
        placeOpened(cmd, latestBrowser.id, true, startGen, isBrowserTabId);
      } else {
        ackPaneCommand(
          cmd.requestId,
          false,
          'No browser tab is currently open.',
        );
      }

      return Promise.resolve();
    },
    [ackPaneCommand, placeOpened],
  );

  const openFileCommand = useCallback(
    (
      cmd: Extract<PaneCommand, {action: 'open'}>,
      target: Extract<
        Extract<PaneCommand, {action: 'open'}>['target'],
        {kind: 'file'}
      >,
      startGen: number | null,
    ): Promise<void> => {
      const cur = optsRef.current;

      const openAt = (id: string, alreadyOpen: boolean) => {
        if (target.line) optsRef.current.revealFileLine(id, target.line);
        placeOpened(cmd, id, alreadyOpen, startGen);
      };

      if (cur.cloudThread) {
        const existing = cur.fileTabs.find(t => t.path === target.path);
        openAt(cur.openFileTab(target.path), Boolean(existing));

        return Promise.resolve();
      }

      const deferIfSwitched = (): boolean => {
        if (optsRef.current.threadId === cmd.threadId) return false;

        const existing = pendingByThread.current.get(cmd.threadId);
        const item: PendingPaneAction = {
          kind: 'command',
          cmd: {...cmd, requestId: undefined},
        };

        if (existing) {
          existing.unshift(item);
        } else {
          enqueuePending(cmd.threadId, item);
        }

        ackPaneCommand(cmd.requestId, true);

        return true;
      };

      return host.findFile(target.path).then(
        found => {
          if (deferIfSwitched()) return;

          const resolvedPath = found
            ? `${found.folder}/${found.relative}`
            : target.path;

          const existing = optsRef.current.fileTabs.find(
            t => t.path === resolvedPath || t.path === target.path,
          );

          openAt(
            found
              ? optsRef.current.openProjectFile(resolvedPath)
              : optsRef.current.openFileTab(target.path),
            Boolean(existing),
          );
        },
        () => {
          if (deferIfSwitched()) return;

          const existing = optsRef.current.fileTabs.find(
            t => t.path === target.path,
          );

          openAt(optsRef.current.openFileTab(target.path), Boolean(existing));
        },
      );
    },
    [ackPaneCommand, enqueuePending, placeOpened],
  );

  const openModCommand = useCallback(
    (
      cmd: Extract<PaneCommand, {action: 'open'}>,
      target: Extract<
        Extract<PaneCommand, {action: 'open'}>['target'],
        {kind: 'mod'}
      >,
      startGen: number | null,
    ) => {
      const cur = optsRef.current;
      const enabled = (cur.modSnapshot.artifacts ?? []).some(
        a =>
          a.modId === target.modId &&
          a.id === target.artifactId &&
          isModEnabledForWorkspace(
            cur.modSnapshot,
            a.modId,
            cur.targetWorkspaceId,
          ),
      );

      if (!enabled) {
        ackPaneCommand(
          cmd.requestId,
          false,
          `Mod artifact "${target.modId}/${target.artifactId}" is not enabled in this workspace.`,
        );

        return;
      }

      const existing = cur.modArtifactTabs.find(
        t =>
          t.modId === target.modId &&
          t.artifactId === target.artifactId &&
          (t.instanceKey ?? undefined) === (target.instanceKey ?? undefined),
      );

      const id = cur.openModArtifactTab({
        modId: target.modId,
        artifactId: target.artifactId,
        ...(target.instanceKey ? {instanceKey: target.instanceKey} : {}),
        ...(target.params ? {params: target.params} : {}),
        ...(target.title ? {title: target.title} : {}),
      });

      placeOpened(cmd, id, Boolean(existing), startGen);
    },
    [ackPaneCommand, placeOpened],
  );

  const handleInactiveCommand = useCallback(
    (cmd: PaneCommand): Promise<void> => {
      const cur = optsRef.current;

      if (!cmd.background) return Promise.resolve();
      if (!claimRequestId(cmd.requestId)) return Promise.resolve();

      if (cmd.action === 'close' && cmd.tabId === CHAT) {
        ackPaneCommand(cmd.requestId, false, 'Cannot close the chat tab.');

        return Promise.resolve();
      }

      if (cmd.action === 'open' && cmd.target.kind === 'browser') {
        return openBrowserCommand(cmd, cmd.target.url, false, null);
      }

      if (cmd.action === 'close' && isBrowserTabId(cmd.tabId)) {
        if (cur.canOpenBrowser === false) {
          ackPaneCommand(
            cmd.requestId,
            false,
            'Built-in browser tabs require the desktop app.',
          );

          return Promise.resolve();
        }

        const owned = (cur.allBrowserTabs ?? cur.browserTabs).some(
          t => t.id === cmd.tabId && t.threadId === cmd.threadId,
        );

        if (owned) {
          markTemporary(cmd.threadId, cmd.tabId, false);
          removePendingPlacements(cmd.threadId, cmd.tabId);
          cur.closeBrowserTab?.(cmd.tabId);
        }
      }

      enqueuePending(cmd.threadId, {
        kind: 'command',
        cmd: {...cmd, requestId: undefined},
      });

      ackPaneCommand(cmd.requestId, true);

      return Promise.resolve();
    },
    [
      ackPaneCommand,
      claimRequestId,
      enqueuePending,
      markTemporary,
      openBrowserCommand,
      removePendingPlacements,
    ],
  );

  const runCommand = useCallback(
    (cmd: PaneCommand, fromQueue = false): Promise<void> => {
      if (cmd.targetClientId && cmd.targetClientId !== getClientId()) {
        return Promise.resolve();
      }

      const cur = optsRef.current;
      const active = Boolean(cur.threadId && cmd.threadId === cur.threadId);
      const startGen = active ? turnGenRef.current : null;

      if (!active) {
        return handleInactiveCommand(cmd);
      }

      if (!claimRequestId(cmd.requestId)) return Promise.resolve();

      if (cmd.action === 'close') {
        if (cmd.tabId === CHAT) {
          ackPaneCommand(cmd.requestId, false, 'Cannot close the chat tab.');
        } else {
          markTemporary(cmd.threadId, cmd.tabId, false);
          cur.closeTabNow(cmd.tabId);
          ackPaneCommand(cmd.requestId, true);
        }

        return Promise.resolve();
      }

      if (
        fromQueue &&
        cmd.action === 'open' &&
        cmd.keepOpen === false &&
        !cur.running
      ) {
        return Promise.resolve();
      }

      if (cmd.action === 'move') {
        if (!fromQueue || cur.panes.some(p => p.tabs.includes(cmd.tabId))) {
          cur.placeTab(cmd.tabId, {
            ...(cmd.pane ? {pane: cmd.pane} : {}),
            ...(cmd.split ? {split: cmd.split} : {}),
            focus: false,
          });
        }

        ackPaneCommand(cmd.requestId, true);

        return Promise.resolve();
      }

      const {target} = cmd;

      if (target.kind === 'browser') {
        return openBrowserCommand(cmd, target.url, true, startGen);
      }

      if (target.kind === 'file') {
        return openFileCommand(cmd, target, startGen);
      }

      if (target.kind === 'artifact') {
        const existing = cur.artifactTabs.find(t => t.group === target.group);

        const id = cur.openArtifactTab({
          group: target.group,
          n: target.version ?? null,
          page: target.page ?? 0,
        });

        placeOpened(cmd, id, Boolean(existing), startGen);
      } else if (target.kind === 'mod') {
        openModCommand(cmd, target, startGen);
      }

      return Promise.resolve();
    },
    [
      ackPaneCommand,
      claimRequestId,
      getClientId,
      handleInactiveCommand,
      markTemporary,
      openBrowserCommand,
      openFileCommand,
      openModCommand,
      placeOpened,
    ],
  );

  // Execute agent pane commands pushed from the host (`werk_panes`).
  useEffect(
    () =>
      host.onPaneCommand(cmd => {
        void runCommand(cmd);
      }),
    [runCommand],
  );

  // Replay pane actions queued while this thread was inactive, one at a time so async opens and placeTab see the updated layout.
  const flushingRef = useRef(false);

  useEffect(() => {
    if (!threadId || flushingRef.current) return;
    const queue = pendingByThread.current.get(threadId);
    const next = queue?.shift();
    if (!queue || !next) return;

    if (queue.length === 0) {
      pendingByThread.current.delete(threadId);
    }

    const advance = () => {
      const currentTid = optsRef.current.threadId;

      if (
        currentTid &&
        (pendingByThread.current.get(currentTid)?.length ?? 0) > 0
      ) {
        setFlushTick(t => t + 1);
      }
    };

    if (next.kind === 'place') {
      placeOpened(
        next.cmd,
        next.tabId,
        next.alreadyOpen,
        null,
        next.prefer,
        true,
      );

      advance();

      return;
    }

    flushingRef.current = true;

    void runCommand(next.cmd, true).finally(() => {
      flushingRef.current = false;
      advance();
    });
  }, [threadId, flushTick, placeOpened, runCommand]);

  // Agent browser auto-placement: places agent browser tabs in the right split lane beside chat.
  const onAgentBrowserOpen = useCallback((tabId: string) => {
    const cur = optsRef.current;
    const existingPane = cur.paneOf(tabId);

    if (existingPane && existingPane.id !== cur.chatPane) {
      cur.placeTab(tabId, {pane: existingPane.id, focus: false});

      return;
    }

    cur.placeTab(tabId, {prefer: isBrowserTabId, focus: false});
  }, []);

  return {onAgentBrowserOpen};
}
