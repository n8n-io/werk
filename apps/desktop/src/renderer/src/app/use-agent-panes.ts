import type {ModUiSnapshot} from '@n8n-werk/protocol/host-api/mods';
import type {
  PaneCommand,
  PaneEdge,
  PaneTabKind,
  ThreadPaneTab,
  ThreadUiLayout,
} from '@n8n-werk/protocol/host-api/panes';
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef} from 'react';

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
  openBrowserUrl: (url: string) => Promise<string | null>;
  closeTabNow: (id: string) => void;
  leaveOverlay: () => void;
}

/**
 * Bridges renderer pane layout state and agent pane commands:
 * 1. Pushes live ThreadUiLayout snapshots to the host (for per-message context + mid-turn diffs).
 * 2. Executes `werk_panes` open/move/close commands using the unified `placeTab` engine.
 * 3. Places agent-opened browser tabs into the right split lane (replacing BrowserPeek).
 * 4. Tracks temporary (`keep_open: false`) tabs and closes untouched ones when the turn finishes.
 */
export function useAgentPanes(opts: AgentPanesOptions): {
  onAgentBrowserOpen: (tabId: string) => void;
} {
  const {
    threadId,
    running,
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
  }, []);

  const pushLayoutNow = useCallback(() => {
    const snap = buildSnapshot();
    if (!snap || snap.serialized === lastSentRef.current) return;
    lastSentRef.current = snap.serialized;

    void host.setThreadLayout(snap.tid, snap.layout).catch(() => {});
  }, [buildSnapshot]);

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

  // Execute agent pane commands pushed from the host (`werk_panes`).
  useEffect(() => {
    const ack = (
      requestId: string | undefined,
      ok: boolean,
      error?: string,
    ) => {
      if (!requestId) return;
      void host
        .ackPaneCommand({requestId, ok, ...(error ? {error} : {})})
        .catch(() => {});
    };

    const off = host.onPaneCommand((cmd: PaneCommand) => {
      const cur = optsRef.current;
      const startGen = turnGenRef.current;

      // Ignore commands for other threads so an inactive client does not reject a command another client is applying.
      if (!cur.threadId || cmd.threadId !== cur.threadId) return;

      if (cmd.action === 'close') {
        if (cmd.tabId === CHAT) {
          ack(cmd.requestId, false, 'Cannot close the chat tab.');

          return;
        }

        markTemporary(cur.threadId, cmd.tabId, false);
        cur.closeTabNow(cmd.tabId);
        ack(cmd.requestId, true);

        return;
      }

      if (cmd.action === 'move') {
        cur.placeTab(cmd.tabId, {
          ...(cmd.pane ? {pane: cmd.pane} : {}),
          ...(cmd.split ? {split: cmd.split} : {}),
          focus: false,
        });

        ack(cmd.requestId, true);

        return;
      }

      const placeOpened = (
        tabId: string,
        alreadyOpen: boolean,
        prefer?: (id: string) => boolean,
      ) => {
        const latest = optsRef.current;

        if (!latest.threadId || cmd.threadId !== latest.threadId) {
          ack(
            cmd.requestId,
            false,
            'User switched to another thread before the tab finished opening.',
          );

          return;
        }

        // If an async open for a newly created temporary tab finished after the turn ended, close it right away unless pinned.
        if (
          cmd.keepOpen === false &&
          !alreadyOpen &&
          !latest.running &&
          turnGenRef.current !== startGen
        ) {
          if (tabId !== CHAT && !latest.isPinned(tabId)) {
            latest.closeTabNow(tabId);
          }

          ack(cmd.requestId, true);

          return;
        }

        latest.leaveOverlay();

        if (cmd.focus && cmd.keepOpen === false && !alreadyOpen) {
          agentFocusedTabRef.current = tabId;
        }

        latest.placeTab(tabId, {
          ...(cmd.pane ? {pane: cmd.pane} : {}),
          ...(cmd.split ? {split: cmd.split} : {}),
          focus: cmd.focus ?? false,
          ...(prefer ? {prefer} : {}),
        });

        // Never mark a pre-existing user tab as temporary so turn-end cleanup only closes agent-created tabs.
        if (cmd.keepOpen === false && !alreadyOpen) {
          markTemporary(latest.threadId, tabId, true);
        } else if (cmd.keepOpen === true) {
          markTemporary(latest.threadId, tabId, false);
        }

        ack(cmd.requestId, true);
      };

      const {target} = cmd;

      if (target.kind === 'file') {
        const openAt = (id: string, alreadyOpen: boolean) => {
          if (target.line) optsRef.current.revealFileLine(id, target.line);
          placeOpened(id, alreadyOpen);
        };

        if (cur.cloudThread) {
          const existing = cur.fileTabs.find(t => t.path === target.path);
          openAt(cur.openFileTab(target.path), Boolean(existing));

          return;
        }

        void host.findFile(target.path).then(
          found => {
            if (optsRef.current.threadId !== cmd.threadId) {
              ack(
                cmd.requestId,
                false,
                'User switched to another thread before the file opened.',
              );

              return;
            }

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
            if (optsRef.current.threadId !== cmd.threadId) {
              ack(
                cmd.requestId,
                false,
                'User switched to another thread before the file opened.',
              );

              return;
            }

            const existing = optsRef.current.fileTabs.find(
              t => t.path === target.path,
            );

            openAt(optsRef.current.openFileTab(target.path), Boolean(existing));
          },
        );

        return;
      }

      if (target.kind === 'artifact') {
        const existing = cur.artifactTabs.find(t => t.group === target.group);
        const id = cur.openArtifactTab({
          group: target.group,
          n: target.version ?? null,
          page: target.page ?? 0,
        });

        placeOpened(id, Boolean(existing));

        return;
      }

      if (target.kind === 'mod') {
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
          ack(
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

        placeOpened(id, Boolean(existing));

        return;
      }

      if (target.kind === 'browser') {
        if (target.url) {
          const existing = cur.browserTabs.find(t => t.url === target.url);

          if (existing) {
            placeOpened(existing.id, true, isBrowserTabId);

            return;
          }

          void cur.openBrowserUrl(target.url).then(
            id => {
              if (!id) {
                ack(cmd.requestId, false, 'Could not open browser tab.');

                return;
              }

              placeOpened(id, false, isBrowserTabId);
            },
            () => ack(cmd.requestId, false, 'Could not open browser tab.'),
          );

          return;
        }

        const latestBrowser = cur.browserTabs.at(-1);

        if (latestBrowser) {
          placeOpened(latestBrowser.id, true, isBrowserTabId);
        } else {
          ack(cmd.requestId, false, 'No browser tab is currently open.');
        }
      }
    });

    return off;
  }, [markTemporary]);

  // Agent browser auto-placement: replaces BrowserPeek by placing agent browser tabs in the right split lane.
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
