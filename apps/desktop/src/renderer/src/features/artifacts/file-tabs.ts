import type {ChangeStage} from '@n8n-werk/protocol/host-api/types';

/**
 * A project file the user opened from the transcript or right panel as an artifact, in its own tab. Unlike the agent's
 * artifacts it isn't part of the transcript: the tab just names the file, which is read again each time the tab opens.
 */
export interface FileTab {
  kind: 'file';
  id: string;
  /** The file's path in the project, as findFile gave it. */
  path: string;
  title: string;
  /** Shows the checkout's staged or unstaged change to the file, or what the branch committed to it, instead of the file. */
  diff?: ChangeStage;
  /** What a branch diff compares with. */
  base?: string;
  /** Opened by a click in the right panel (Files or Changes): the next file picked there replaces it unless dirty. */
  fromTree?: boolean;
  /** No file yet: it says to pick one in the file tree, and the first one picked takes its place. */
  pick?: boolean;
  /** Incremented each time the user asks to open in source/text mode (e.g. "Open as Text"). */
  source?: number;
}

export interface OpenFileTabOptions {
  from?: 'tree';
  diff?: ChangeStage;
  base?: string;
  /** Tabs that must not be replaced when reusing a sidebar-opened tab (e.g. unsaved edits or comments). */
  keep?: (tab: FileTab) => boolean;
  /** Only reuse previews and waiting tabs in the pane being opened into. */
  inPane?: (tab: FileTab) => boolean;
  /** Prefer source/text mode over rendered preview (e.g. "Open as Text"). */
  source?: boolean;
}

const PREFIX = 'file:';

export const fileTabId = (
  path: string,
  diff?: ChangeStage,
  base?: string,
): string =>
  PREFIX + (diff ? `${diff}:` : '') + (base ? `${base}:` : '') + path;

export const isFileTabId = (id: string): boolean => id.startsWith(PREFIX);

/** The tab waiting for a file to be picked in the file tree; no file's path is empty, so it can't clash. */
export const PICK_ID = fileTabId('');

/**
 * Pure transition for opening a file or diff tab in `list`. A file picked in the right panel (`from: 'tree'`) replaces
 * the clean tab the panel opened last, in its place, so browsing doesn't pile up tabs; a dirty tab (`keep`) is kept
 * and a new tab opens instead. Opening without `from: 'tree'` (e.g. Cmd/Ctrl+click or from chat) always keeps other
 * tabs and promotes an existing sidebar tab so it won't be replaced later.
 */
export function openFileTabInList(
  list: readonly FileTab[],
  path: string,
  {
    from,
    diff,
    base,
    keep,
    inPane = () => true,
    source,
  }: OpenFileTabOptions = {},
): {id: string; tabs: FileTab[]} {
  const id = fileTabId(path, diff, base);
  const name = path.split('/').filter(Boolean).at(-1) ?? path;
  const fromTree = from === 'tree';

  const existing = list.find(t => t.id === id);

  let nextSource: number | undefined;

  if (source) {
    const prev = typeof existing?.source === 'number' ? existing.source : 0;
    nextSource = prev + 1;
  }

  if (existing && fromTree) {
    const filtered = list.filter(t => !t.pick || !inPane(t));

    return {
      id,
      tabs: nextSource
        ? filtered.map(t => (t.id === id ? {...t, source: nextSource} : t))
        : filtered,
    };
  }

  if (existing) {
    const needsUpdate = existing.fromTree || Boolean(nextSource);

    return {
      id,
      tabs: needsUpdate
        ? list.map(t =>
            t.id === id
              ? {
                  ...t,
                  fromTree: false,
                  ...(nextSource ? {source: nextSource} : {}),
                }
              : t,
          )
        : [...list],
    };
  }

  const tab: FileTab = {
    kind: 'file',
    id,
    path,
    title: name,
    diff,
    base,
    fromTree,
    ...(nextSource ? {source: nextSource} : {}),
  };

  // The waiting tab is taken first; then the clean tab the right panel opened last.
  const waiting = list.findIndex(t => t.pick && inPane(t));
  const previous = !fromTree
    ? -1
    : waiting !== -1
      ? waiting
      : list.findIndex(t => t.fromTree && inPane(t) && !keep?.(t));

  // Any sidebar-opened tab skipped because it is dirty becomes a kept tab so it won't be replaced later.
  const kept =
    fromTree && keep
      ? list.map(t =>
          t.fromTree && !t.pick && inPane(t) && keep(t)
            ? {...t, fromTree: false}
            : t,
        )
      : [...list];

  return {
    id,
    tabs:
      previous === -1
        ? [...kept, tab]
        : kept.map((t, i) => (i === previous ? tab : t)),
  };
}
