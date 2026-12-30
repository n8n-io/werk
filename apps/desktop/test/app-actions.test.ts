import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  type AppActionFacts,
  type AppActionId,
  appActions,
  whyNot,
} from '../src/renderer/src/app/app-actions';

const THREAD = {
  startedBy: undefined,
  archivedAt: null,
  privateTo: undefined,
} as NonNullable<AppActionFacts['thread']>;

/** A thread of a git workspace, with a file open beside the chat, in front, and another thread waiting: every action can run. */
const IN_THREAD: AppActionFacts = {
  hasWorkspaces: true,
  hasProject: true,
  git: true,
  thread: THREAD,
  inBotChat: false,
  inBotWorkspace: false,
  covered: false,
  onOverview: false,
  hasNeedyThread: true,
  canNewWorktree: true,
  canManageWorktrees: true,
  hasTerminals: true,
  showsTabs: true,
  tabCount: 2,
  frontTab: 'other',
  hasThread: true,
  hasPanel: true,
  isDesktopApp: true,
  isMobile: false,
};

const IDS: Record<AppActionId, true> = {
  'new-thread': true,
  'new-sub-thread': true,
  'archive-thread': true,
  'next-needy': true,
  'new-worktree': true,
  'manage-worktrees': true,
  'workspace-settings': true,
  'new-tab': true,
  'new-browser': true,
  'close-tab': true,
  'next-tab': true,
  'prev-tab': true,
  'toggle-terminal': true,
  'split-right': true,
  'split-down': true,
  'toggle-panel': true,
};

const ids = Object.keys(IDS) as AppActionId[];

/** Settings in front of the thread: its tabs are off screen, and so is the sidebar the worktree dialogs belong to. */
const IN_SETTINGS: AppActionFacts = {
  ...IN_THREAD,
  covered: true,
  showsTabs: false,
  frontTab: 'chat',
  hasPanel: false,
  canNewWorktree: false,
  canManageWorktrees: false,
};

const ON_OVERVIEW: AppActionFacts = {
  ...IN_THREAD,
  thread: undefined,
  onOverview: true,
  showsTabs: false,
  tabCount: 0,
  frontTab: 'chat',
  hasThread: false,
  hasPanel: false,
};

/** A bot's conversation with nothing open beside it, which shows no tabs. */
const IN_BOT_CHAT: AppActionFacts = {
  ...IN_THREAD,
  inBotChat: true,
  inBotWorkspace: true,
  showsTabs: false,
  tabCount: 1,
  frontTab: 'chat',
};

const NO_WORKSPACE: AppActionFacts = {
  ...ON_OVERVIEW,
  onOverview: false,
  hasProject: false,
};

describe('whyNot', () => {
  it('lets every action run in an ordinary thread', () => {
    for (const id of ids) assert.equal(whyNot(id, IN_THREAD), null, id);
  });

  it('opens a terminal from Settings, but not where no thread is open', () => {
    assert.equal(whyNot('toggle-terminal', IN_SETTINGS), null);
    assert.equal(
      whyNot('toggle-terminal', ON_OVERVIEW),
      'Open a thread first.',
    );

    // Settings over the Overview: leaving Settings wouldn't show a terminal either.
    assert.equal(
      whyNot('toggle-terminal', {...ON_OVERVIEW, covered: true}),
      'Open a thread first.',
    );
  });

  it("doesn't call a git repository none because its sidebar is off screen", () => {
    assert.equal(
      whyNot('new-worktree', IN_SETTINGS),
      'Go back to the workspace first.',
    );

    assert.equal(
      whyNot('new-worktree', {
        ...IN_THREAD,
        git: false,
        canNewWorktree: false,
      }),
      "This workspace isn't a git repository.",
    );
  });

  it("doesn't promise worktrees where the sidebar shows something else, as beside Context", () => {
    const beside = {...IN_THREAD, canNewWorktree: false};
    assert.equal(
      whyNot('new-worktree', beside),
      'Not available from this page.',
    );

    assert.equal(
      whyNot('new-worktree', {...beside, isMobile: true}),
      'Worktrees need a wider window.',
    );
  });

  it('says what stops a thread from taking a sub-thread', () => {
    const why = (over: Partial<AppActionFacts>) =>
      whyNot('new-sub-thread', {...IN_THREAD, ...over});

    assert.equal(why({thread: undefined}), 'Open a thread first.');
    assert.equal(
      why({thread: {...THREAD, archivedAt: 1}}),
      'This thread is archived.',
    );

    assert.equal(why({inBotChat: true}), "Not in a bot's conversation.");
  });

  it("tells a bot's conversation from another thread in the bot's folder", () => {
    const other = {...IN_THREAD, inBotWorkspace: true};
    assert.equal(whyNot('new-sub-thread', other), null);
    assert.equal(
      whyNot('archive-thread', other),
      "A bot's threads can't be archived.",
    );
  });

  it('needs a second tab to step to, and a desktop to split on', () => {
    assert.equal(
      whyNot('next-tab', {...IN_THREAD, tabCount: 1}),
      'Only one tab is open.',
    );

    // A thread is open behind Settings, so it isn't a thread that's missing.
    assert.equal(
      whyNot('next-tab', IN_SETTINGS),
      'Go back to the workspace first.',
    );

    // A bot's conversation shows no tabs until something opens beside it.
    assert.equal(
      whyNot('next-tab', {
        ...IN_THREAD,
        inBotChat: true,
        inBotWorkspace: true,
        showsTabs: false,
      }),
      'Only one tab is open.',
    );

    assert.equal(
      whyNot('split-right', {...IN_THREAD, isMobile: true}),
      'Open a thread on desktop to split panes.',
    );
  });

  it('opens tabs and splits only where a tab strip shows', () => {
    for (const id of [
      'new-tab',
      'new-browser',
      'split-right',
      'split-down',
    ] as const) {
      assert.equal(whyNot(id, NO_WORKSPACE), 'Open a workspace first.', id);
      assert.equal(
        whyNot(id, IN_SETTINGS),
        'Go back to the workspace first.',
        id,
      );

      assert.equal(whyNot(id, ON_OVERVIEW), 'Open a thread first.', id);
      assert.equal(
        whyNot(id, IN_BOT_CHAT),
        'Open something beside this conversation first.',
        id,
      );

      assert.equal(whyNot(id, {...IN_BOT_CHAT, showsTabs: true}), null, id);
      assert.equal(
        whyNot(id, {...IN_THREAD, showsTabs: false}),
        'Not available from this page.',
        id,
      );
    }
  });

  it('needs a thread and the desktop app for a browser tab', () => {
    // A new thread's page has a strip, but no thread to hold the page yet.
    const fresh = {...IN_THREAD, thread: undefined, hasThread: false};
    assert.equal(whyNot('new-browser', fresh), 'Open a thread first.');
    assert.equal(whyNot('new-tab', fresh), null);
    assert.equal(
      whyNot('new-browser', {...IN_THREAD, isDesktopApp: false}),
      'Browser tabs need the desktop app.',
    );
  });

  it('closes any tab but the chat and a pinned one', () => {
    const why = (facts: AppActionFacts) => whyNot('close-tab', facts);
    assert.equal(
      why({...IN_THREAD, frontTab: 'chat'}),
      "The chat can't be closed.",
    );

    assert.equal(why(IN_BOT_CHAT), "The chat can't be closed.");
    assert.equal(
      why({...IN_THREAD, frontTab: 'pinned'}),
      'This tab is pinned. Unpin it first.',
    );

    assert.equal(why(IN_SETTINGS), 'Go back to the workspace first.');
    assert.equal(
      why({...IN_SETTINGS, frontTab: 'other'}),
      'Go back to the workspace first.',
    );

    assert.equal(why(ON_OVERVIEW), 'Open a thread first.');
    assert.equal(why(NO_WORKSPACE), 'Open a workspace first.');
  });

  it("opens a workspace's settings from any page, but not a bot's", () => {
    assert.equal(whyNot('workspace-settings', IN_SETTINGS), null);
    assert.equal(whyNot('workspace-settings', ON_OVERVIEW), null);
    assert.equal(
      whyNot('workspace-settings', IN_BOT_CHAT),
      "Not in a bot's workspace.",
    );

    assert.equal(
      whyNot('workspace-settings', NO_WORKSPACE),
      'Open a workspace first.',
    );
  });

  it('shows or hides a side panel only where the page has one', () => {
    assert.equal(whyNot('toggle-panel', IN_BOT_CHAT), null);
    assert.equal(
      whyNot('toggle-panel', IN_SETTINGS),
      'This page has no side panel.',
    );
  });
});

describe('appActions', () => {
  const recorder = (facts: () => AppActionFacts) => {
    const ran: AppActionId[] = [];

    const runs = Object.fromEntries(
      ids.map(id => [id, () => ran.push(id)]),
    ) as unknown as Record<AppActionId, () => void>;

    return {ran, actions: appActions(facts, runs)};
  };

  it('runs an action only when it says it can', () => {
    for (const facts of [
      IN_THREAD,
      IN_SETTINGS,
      ON_OVERVIEW,
      IN_BOT_CHAT,
      NO_WORKSPACE,
    ]) {
      const {ran, actions} = recorder(() => facts);
      for (const id of ids) actions[id].run();

      assert.deepEqual(
        ran,
        ids.filter(id => actions[id].unavailable() === null),
      );
    }
  });

  it("says when an action it let run didn't go ahead", () => {
    const actions = appActions(() => IN_THREAD, {
      ...(Object.fromEntries(ids.map(id => [id, () => {}])) as Record<
        AppActionId,
        () => void
      >),
      // As when Settings has unsaved changes and asks first.
      'toggle-terminal': () => false,
    });

    assert.equal(actions['toggle-terminal'].run(), false);
    assert.equal(actions['new-thread'].run(), true);
  });

  it('answers for now, not for when it was made', () => {
    let facts = IN_SETTINGS;
    const {ran, actions} = recorder(() => facts);
    actions['new-worktree'].run();
    assert.deepEqual(ran, []);
    facts = IN_THREAD;
    actions['new-worktree'].run();
    assert.deepEqual(ran, ['new-worktree']);
  });
});
