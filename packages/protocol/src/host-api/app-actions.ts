/**
 * What the command palette, shortcuts, Vim-style keys, voice and mods can all do, by name. The window says whether one
 * can run now and what it does (`app/app-actions.ts`); the host and mods only name them.
 */
export const APP_ACTIONS = [
  'new-thread',
  'new-sub-thread',
  'archive-thread',
  'next-needy',
  'new-worktree',
  'manage-worktrees',
  'workspace-settings',
  'new-tab',
  'new-browser',
  'close-tab',
  'next-tab',
  'prev-tab',
  'toggle-terminal',
  'split-right',
  'split-down',
  'toggle-panel',
  'toggle-sidebar',
  'nav-back',
  'nav-forward',
  'settings',
] as const;

export type AppActionId = (typeof APP_ACTIONS)[number];

/** What the command palette calls each. */
export const APP_ACTION_TITLES: Record<AppActionId, string> = {
  'new-thread': 'New thread',
  'new-sub-thread': 'New sub-thread',
  'archive-thread': 'Archive thread',
  'next-needy': 'Next unread thread',
  'new-worktree': 'New worktree…',
  'manage-worktrees': 'Manage worktrees…',
  'workspace-settings': 'Workspace settings',
  'new-tab': 'New artefact tab',
  'new-browser': 'New browser tab',
  'close-tab': 'Close tab',
  'next-tab': 'Next tab',
  'prev-tab': 'Previous tab',
  'toggle-terminal': 'Toggle terminal',
  'split-right': 'Split right',
  'split-down': 'Split down',
  'toggle-panel': 'Toggle side panel',
  'toggle-sidebar': 'Toggle sidebar',
  'nav-back': 'Back',
  'nav-forward': 'Forward',
  settings: 'Settings',
};

/** Actions that can end running work, which only the user starts: mods can't run them. */
export const APP_ACTIONS_NOT_FOR_MODS = [
  'archive-thread',
  'close-tab',
] as const satisfies readonly AppActionId[];

/** The actions a mod's host can run with `ctx.app.run`. */
export type ModAppActionId = Exclude<
  AppActionId,
  (typeof APP_ACTIONS_NOT_FOR_MODS)[number]
>;

/** Whether an action ran in the window; if not, why, in the sentence the command palette shows. */
export type AppActionResult = {ok: true} | {ok: false; reason: string};
