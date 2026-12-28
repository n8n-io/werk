import {type Artifacts, versionAt} from '@/features/artifacts';
import {browserTitle, hostOf} from '@/features/browser/browser-tabs';
import type {StripItem} from '@/features/tabs';
import {formatCwdHint} from '@/features/terminal/terminal-osc';

import type {useThreadTabs} from './use-thread-tabs';

type ThreadTabsState = ReturnType<typeof useThreadTabs>;

export interface BuildStripItemsOptions {
  tabs: ThreadTabsState;
  artifacts: Artifacts;
  threadId: string | null;
  cloudThread: boolean;
  localFiles: boolean;
  unsavedPaths: ReadonlySet<string>;
  createdPaths: ReadonlySet<string>;
  /** Live OSC 7 working directories reported by mounted terminals, keyed by terminalId. */
  terminalCwds?: ReadonlyMap<string, string>;
}

function fileTabHint(
  t: ThreadTabsState['fileTabs']['tabs'][number],
): string | undefined {
  if (t.diff === 'staged') return 'staged';
  if (t.diff === 'branch') return t.base ? `vs ${t.base}` : 'branch';
  const slash = t.path.lastIndexOf('/');

  return slash > 0 ? t.path.slice(0, slash) : undefined;
}

function fileTabTitle(t: ThreadTabsState['fileTabs']['tabs'][number]): string {
  if (t.pick) return t.title;

  return t.path.split('/').filter(Boolean).at(-1) ?? t.title;
}

/**
 * Builds the ordered list of tab-strip items open alongside a thread's conversation: artifacts, project files,
 * commands, browser tabs, and terminals, in the order they were opened.
 */
export function buildStripItems({
  tabs,
  artifacts,
  threadId,
  cloudThread,
  localFiles,
  unsavedPaths,
  createdPaths,
  terminalCwds,
}: BuildStripItemsOptions): StripItem[] {
  const stripItems = new Map<string, StripItem>();

  for (const t of tabs.artifactTabs.tabs) {
    const a = artifacts.byGroup.get(t.group);
    if (!a) continue;
    const v = versionAt(a, t.n);
    const page =
      v.kind === 'page' && threadId && !cloudThread
        ? v.pages[Math.min(t.page, v.pages.length - 1)]
        : undefined;

    stripItems.set(t.id, {
      id: t.id,
      title: v.title,
      kind: v.kind,
      ...(page &&
        threadId && {
          menu: {
            kind: 'page',
            threadId,
            callId: v.callId,
            file: page.file,
          },
        }),
    });
  }

  for (const t of tabs.modArtifactTabs.tabs) {
    stripItems.set(t.id, {
      id: t.id,
      title: t.title,
      kind: 'page',
      hint: 'mod',
    });
  }

  for (const t of tabs.fileTabs.tabs) {
    const hint = fileTabHint(t);

    stripItems.set(t.id, {
      id: t.id,
      title: fileTabTitle(t),
      kind: t.pick ? 'explorer' : 'file',
      ...(hint && {hint}),
      ...(!t.pick && unsavedPaths.has(t.path) && {unsaved: true}),
      ...(!t.pick &&
        localFiles && {
          menu: {
            kind: 'file',
            path: t.path,
            ...(createdPaths.has(t.path) && {unsavedNew: true}),
          },
        }),
    });
  }

  for (const t of tabs.commandTabs.tabs)
    stripItems.set(t.id, {id: t.id, title: t.title, kind: 'command'});

  for (const t of tabs.browserTabs.tabs)
    stripItems.set(t.id, {
      id: t.id,
      title: browserTitle(t),
      kind: 'browser',
      hint: hostOf(t.url) || undefined,
    });

  for (const t of tabs.toolTabs) {
    const cwd = terminalCwds?.get(t.terminalId);
    stripItems.set(t.id, {
      id: t.id,
      title: t.title,
      kind: 'terminal',
      ...(cwd && {hint: formatCwdHint(cwd)}),
    });
  }

  return tabs.order.flatMap(id => {
    const item = stripItems.get(id);

    return item ? [item] : [];
  });
}
