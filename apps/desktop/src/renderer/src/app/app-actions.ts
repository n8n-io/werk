import {
  APP_ACTIONS_NOT_FOR_MODS,
  type AppActionId,
  type AppActionResult,
} from '@n8n-werk/protocol/host-api/app-actions';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

export type {AppActionId};

/**
 * What more than one part of the app can do: the command palette, shortcuts, Vim-style keys, voice and mods. Each says
 * in one place whether it can run now and, if not, why, so no part works that out for itself.
 *
 * To add one: name it in protocol's `app-actions.ts` (as its shortcut, if it has one), say why it can't run in
 * `whyNot`, and give it what it does in `app.tsx`. Mods can run it then, unless it's listed as not for them.
 */
/** What decides whether an action can run, as the app is right now. */
export interface AppActionFacts {
  /** Whether there's any workspace to start a thread in. */
  hasWorkspaces: boolean;
  /** Whether a workspace is open. */
  hasProject: boolean;
  /** Whether the open workspace is a git repository; undefined until that's known. */
  git: boolean | undefined;
  /** The open thread; undefined on a new thread's page, the Overview and the Board. */
  thread:
    | Pick<ThreadSummary, 'startedBy' | 'archivedAt' | 'privateTo'>
    | undefined;
  /** Whether the open thread is a bot's conversation. */
  inBotChat: boolean;
  /** Whether the open thread works in a bot's own folder, as its conversation does. */
  inBotWorkspace: boolean;
  /** Whether a page such as Settings is in front of the workspace. */
  covered: boolean;
  /** Whether the workspace shows its Overview or Board, which have no thread's tabs. */
  onOverview: boolean;
  /** Whether a thread other than the one in sight needs the user. */
  hasNeedyThread: boolean;
  canNewWorktree: boolean;
  canManageWorktrees: boolean;
  /** Whether terminals can open for this checkout, from here. */
  hasTerminals: boolean;
  /** Whether the thread's tabs are on screen. */
  showsTabs: boolean;
  tabCount: number;
  /** What's in front in the pane with the focus: the chat, a pinned tab, or any other tab or page. */
  frontTab: 'chat' | 'pinned' | 'other';
  /** Whether a thread is open, also one the thread list doesn't have yet. */
  hasThread: boolean;
  /** Whether a side panel can show here: a thread's, a bot chat's, or the page's own. */
  hasPanel: boolean;
  isDesktopApp: boolean;
  isMobile: boolean;
  /** Whether visit history has somewhere earlier, or later, to step to. */
  canGoBack: boolean;
  canGoForward: boolean;
}

/** Why the action can't run now, as a sentence for the user; null when it can. */
export function whyNot(id: AppActionId, f: AppActionFacts): string | null {
  switch (id) {
    case 'new-thread':
      return f.hasWorkspaces ? null : 'Add a workspace first.';

    case 'new-sub-thread':
      if (f.inBotChat) return "Not in a bot's conversation.";
      if (!f.thread) return 'Open a thread first.';
      if (f.thread.archivedAt) return 'This thread is archived.';
      if (f.thread.startedBy) return 'This is already a sub-thread.';

      return f.thread.privateTo ? "This is a bot's own thread." : null;

    case 'archive-thread':
      if (f.inBotChat || f.inBotWorkspace)
        return "A bot's threads can't be archived.";
      if (!f.thread) return 'Open a thread first.';

      return f.thread.archivedAt ? 'This thread is archived.' : null;

    case 'next-needy':
      return f.hasNeedyThread ? null : 'No other thread needs you.';

    case 'new-worktree':
      return f.canNewWorktree ? null : whyNoWorktrees(f);

    case 'manage-worktrees':
      return f.canManageWorktrees ? null : whyNoWorktrees(f);

    case 'workspace-settings':
      if (!f.hasProject) return 'Open a workspace first.';

      return f.inBotWorkspace ? "Not in a bot's workspace." : null;

    case 'new-tab':
      return whyNoTabs(f);

    case 'new-browser':
      if (!f.isDesktopApp) return 'Browser tabs need the desktop app.';

      return whyNoTabs(f) ?? (f.hasThread ? null : 'Open a thread first.');

    case 'close-tab': {
      const no = whyNoThreadPage(f);
      if (no) return no;
      if (f.frontTab === 'other') return null;
      if (f.frontTab === 'pinned') return 'This tab is pinned. Unpin it first.';

      return "The chat can't be closed.";
    }

    case 'next-tab':
    case 'prev-tab':
      return (
        whyNoThreadPage(f) ??
        (f.showsTabs && f.tabCount > 1 ? null : 'Only one tab is open.')
      );

    case 'toggle-terminal':
      if (!f.hasProject) return 'Open a workspace first.';
      if (!f.hasTerminals) return "Terminals can't open here.";

      return f.onOverview ? 'Open a thread first.' : null;

    case 'split-right':
    case 'split-down':
      return f.isMobile
        ? 'Open a thread on desktop to split panes.'
        : whyNoTabs(f);

    case 'toggle-panel':
      return f.hasPanel ? null : 'This page has no side panel.';

    case 'toggle-sidebar':
      return f.isMobile ? 'The sidebar needs a wider window.' : null;

    case 'nav-back':
      return f.canGoBack ? null : 'Nothing to go back to.';

    case 'nav-forward':
      return f.canGoForward ? null : 'Nothing to go forward to.';

    case 'settings':
      return null;
  }
}

/**
 * Whether a shortcut or Vim key that can't do this now keeps quiet, where it would otherwise say `whyNot`: keys pressed
 * out of habit, with plainly nothing for them to do. The palette and voice, which are asked by name, always say why.
 */
export function quietForKeys(id: AppActionId, f: AppActionFacts): boolean {
  switch (id) {
    // As in a browser, a step past either end of history says nothing. A narrow window has no sidebar to speak of.
    case 'nav-back':
    case 'nav-forward':
    case 'toggle-sidebar':
      return true;

    // On a thread's page with only one tab. From a page such as Settings, which hides the tabs, it's worth saying.
    case 'next-tab':
    case 'prev-tab':
      return whyNoThreadPage(f) === null;

    // Nothing but the chat, or no tabs at all. With others open beside the chat, or on a pinned tab, it's worth saying.
    case 'close-tab':
      return f.frontTab === 'chat' && !(f.showsTabs && f.tabCount > 1);

    default:
      return false;
  }
}

/** Why no thread's page (or a new thread's) is in front; null when one is. */
function whyNoThreadPage(f: AppActionFacts): string | null {
  if (!f.hasProject) return 'Open a workspace first.';
  if (f.covered) return 'Go back to the workspace first.';

  return f.onOverview ? 'Open a thread first.' : null;
}

/** Why no tab strip is on screen to open something in. A bot's conversation has none until something opens beside it. */
function whyNoTabs(f: AppActionFacts): string | null {
  if (f.showsTabs) return null;

  return (
    whyNoThreadPage(f) ??
    (f.inBotChat
      ? 'Open something beside this conversation first.'
      : 'Not available from this page.')
  );
}

/**
 * Both worktree dialogs belong to the workspace's threads in the sidebar. Settings and other pages show something else
 * there, as do a conversation's own pages, such as Context, and the narrow layout has no such sidebar.
 */
function whyNoWorktrees(f: AppActionFacts): string {
  if (f.inBotWorkspace) return "Not in a bot's workspace.";
  if (!f.hasProject) return 'Open a workspace first.';
  if (f.git === false) return "This workspace isn't a git repository.";

  if (f.isMobile) return 'Worktrees need a wider window.';

  return f.covered
    ? 'Go back to the workspace first.'
    : 'Not available from this page.';
}

interface AppAction {
  /** Why it can't run now, for the user; null when it can. Worked out when asked, as what it depends on moves on. */
  unavailable(): string | null;
  /** What a key that can't run it says; null when it can, or when the key keeps quiet (`quietForKeys`). */
  whyForKey(): string | null;
  /** Does it, or nothing while it's unavailable. False when it didn't go ahead. */
  run(): boolean;
}

export type AppActions = Readonly<Record<AppActionId, AppAction>>;

/** The actions, from what they depend on and what each one does; one that returns false didn't go ahead after all. */
export function appActions(
  facts: () => AppActionFacts,
  runs: Readonly<Record<AppActionId, () => unknown>>,
): AppActions {
  const entries = (Object.keys(runs) as AppActionId[]).map(id => {
    const unavailable = () => whyNot(id, facts());

    const whyForKey = () => {
      const f = facts();

      return quietForKeys(id, f) ? null : whyNot(id, f);
    };

    const run = () => unavailable() === null && runs[id]() !== false;

    return [id, {unavailable, whyForKey, run}] as const;
  });

  return Object.fromEntries(entries) as Record<AppActionId, AppAction>;
}

/**
 * Runs an action for a shortcut or a Vim key, or shows why it can't. `held` is a repeat of a key held down, which shows
 * nothing: the first press already did, or it ran and what it left behind can't run it again (an archived thread).
 * False when it didn't go ahead.
 */
export function runByKey(
  action: AppAction,
  reason: {show(why: string): void; clear(): void},
  held = false,
): boolean {
  const why = action.whyForKey();
  if (why !== null && !held) reason.show(why);
  if (!action.run()) return false;
  // What an earlier press couldn't do no longer holds.
  reason.clear();

  return true;
}

/** Runs an action a mod asked for, as the palette would, and says why when it didn't. */
export function runForMod(
  id: AppActionId,
  actions: AppActions,
): AppActionResult {
  // The host refuses these by name; this is for one that doesn't.
  if ((APP_ACTIONS_NOT_FOR_MODS as readonly string[]).includes(id))
    return {ok: false, reason: `Mods can't run "${id}".`};

  // A window on an older version may not know an action the host does.
  if (!Object.hasOwn(actions, id))
    return {ok: false, reason: 'This version of the app has no such action.'};

  const why = actions[id].unavailable();
  if (why !== null) return {ok: false, reason: why};

  // As where the palette's row does nothing, such as a split while a New artefact pane is already open.
  return actions[id].run()
    ? {ok: true}
    : {ok: false, reason: "That didn't do anything here."};
}
