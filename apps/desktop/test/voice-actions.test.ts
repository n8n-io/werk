import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  executeVoiceTool,
  findBestByName,
  resolveSettingsTab,
} from '../src/renderer/src/features/voice/voice-actions.ts';
import {describeVoiceToolCall} from '../src/renderer/src/features/voice/voice-tools.ts';
import type {
  VoiceAppBridge,
  VoiceAppSnapshot,
} from '../src/renderer/src/features/voice/voice-types.ts';

function makeSnapshot(
  overrides: Partial<VoiceAppSnapshot> = {},
): VoiceAppSnapshot {
  return {
    activeProjectId: 'p1',
    activeProjectName: 'rokura',
    activeThreadId: 't1',
    activeThreadTitle: 'Voice memo',
    activeThreadRunning: false,
    activeView: 'conversation',
    sidebarOpen: true,
    panelOpen: false,
    panelTab: 'changes',
    panelDock: 'right',
    modelId: 'm1',
    modelName: 'Claude Opus 4.6',
    effort: 'medium',
    policy: 'ask',
    network: 'full',
    changesCount: 2,
    openTabs: [
      {id: 'tab-1', title: 'voice-hud.tsx', kind: 'file', active: false},
      {id: 'tab-2', title: 'Terminal', kind: 'terminal', active: true},
    ],
    capabilities: {
      canNewWorktree: true,
      canManageWorktrees: true,
      canOpenChanges: true,
      canOpenTodos: true,
      canOpenTerminal: true,
      canExport: true,
      canFork: true,
      hasActiveThread: true,
      isArchived: false,
    },
    pendingApproval: null,
    projects: [
      {id: 'p1', name: 'rokura'},
      {id: 'p2', name: 'n8n-cloud'},
    ],
    threads: [
      {
        id: 't1',
        title: 'Voice memo',
        projectId: 'p1',
        projectName: 'rokura',
        status: 'idle',
        unread: false,
        failed: false,
        updatedAt: 200,
      },
      {
        id: 't2',
        title: 'Fix auth middleware',
        projectId: 'p2',
        projectName: 'n8n-cloud',
        status: 'waiting',
        unread: true,
        failed: false,
        updatedAt: 100,
      },
      {
        id: 't3',
        title: 'Deploy staging pipeline',
        projectId: 'p2',
        projectName: 'n8n-cloud',
        status: 'idle',
        unread: false,
        failed: true,
        updatedAt: 50,
      },
    ],
    bots: [{id: 'b1', name: 'Research Bot', threadId: 'bt1', status: 'idle'}],
    models: [
      {id: 'm1', name: 'Claude Opus 4.6', efforts: ['low', 'medium', 'high']},
      {id: 'm2', name: 'GPT-5.2', efforts: ['low', 'medium', 'high']},
    ],
    ...overrides,
  };
}

function makeBridge(snapshot: VoiceAppSnapshot) {
  const calls: Array<{fn: string; args: unknown}> = [];
  const bridge: VoiceAppBridge = {
    getSnapshot: () => snapshot,
    openThread: id => {
      calls.push({fn: 'openThread', args: id});
    },
    searchThreads: async query => {
      calls.push({fn: 'searchThreads', args: query});

      return query.includes('billing')
        ? [
            {
              id: 't99',
              title: 'Billing webhooks cleanup',
              projectId: 'p2',
              projectName: 'n8n-cloud',
              status: 'idle',
              unread: false,
              failed: false,
              updatedAt: 10,
            },
          ]
        : [];
    },
    newThread: opts => {
      calls.push({fn: 'newThread', args: opts});
    },
    manageThread: opts => {
      calls.push({fn: 'manageThread', args: opts});
    },
    newWorktree: pid => {
      calls.push({fn: 'newWorktree', args: pid});
    },
    manageWorktrees: pid => {
      calls.push({fn: 'manageWorktrees', args: pid});
    },
    switchProject: pid => {
      calls.push({fn: 'switchProject', args: pid});
    },
    sendMessage: opts => {
      calls.push({fn: 'sendMessage', args: opts});
    },
    stopTurn: () => {
      calls.push({fn: 'stopTurn', args: null});
    },
    readThread: limit => {
      calls.push({fn: 'readThread', args: limit});

      return {
        title: snapshot.activeThreadTitle,
        running: snapshot.activeThreadRunning,
        status: 'idle',
        messages: [
          {role: 'user', text: 'Run tests'},
          {role: 'assistant', text: 'All 12 tests passed.'},
        ],
        pendingApproval: snapshot.pendingApproval,
        changesCount: snapshot.changesCount ?? 0,
      };
    },
    respondToApproval: opts => {
      calls.push({fn: 'respondToApproval', args: opts});
    },
    answerQuestion: opts => {
      calls.push({fn: 'answerQuestion', args: opts});
    },
    navigateView: opts => {
      calls.push({fn: 'navigateView', args: opts});
    },
    controlUi: opts => {
      calls.push({fn: 'controlUi', args: opts});
    },
    openBot: (botId, message) => {
      calls.push({fn: 'openBot', args: {botId, message}});
    },
    setModel: opts => {
      calls.push({fn: 'setModel', args: opts});
    },
    updateSettings: opts => {
      calls.push({fn: 'updateSettings', args: opts});
    },
    endVoiceSession: () => {
      calls.push({fn: 'endVoiceSession', args: null});
    },
  };

  return {bridge, calls};
}

test('findBestByName matches exact IDs, prefixes, substrings, and token overlap', () => {
  const items = [
    {id: 't1', label: 'Fix auth middleware'},
    {id: 't2', label: 'Billing webhooks refactor'},
  ];

  assert.equal(
    findBestByName(
      items,
      't2',
      i => i.id,
      i => i.label,
    )?.id,
    't2',
  );

  assert.equal(
    findBestByName(
      items,
      'auth',
      i => i.id,
      i => i.label,
    )?.id,
    't1',
  );

  assert.equal(
    findBestByName(
      items,
      'webhooks billing',
      i => i.id,
      i => i.label,
    )?.id,
    't2',
  );

  assert.equal(
    findBestByName(
      items,
      'nonexistent',
      i => i.id,
      i => i.label,
    ),
    undefined,
  );
});

test('resolveSettingsTab maps real tabs and conversational aliases', () => {
  assert.equal(resolveSettingsTab('editor'), 'editor');
  assert.equal(resolveSettingsTab('general'), 'editor');
  assert.equal(resolveSettingsTab('account'), 'cloud');
  assert.equal(resolveSettingsTab('integrations'), 'mcp');
  assert.equal(resolveSettingsTab('about'), 'updates');
  assert.equal(resolveSettingsTab('permissions'), 'agent');
  assert.equal(resolveSettingsTab('nonexistent'), undefined);
});

test('switch_thread supports waiting, failed, unread, direction, and host search fallback', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());

  const r1 = await executeVoiceTool('switch_thread', {waiting: true}, bridge);
  assert.equal(r1.ok, true);
  assert.deepEqual(calls[0], {fn: 'openThread', args: 't2'});

  const r2 = await executeVoiceTool('switch_thread', {failed: true}, bridge);
  assert.equal(r2.ok, true);
  assert.deepEqual(calls[1], {fn: 'openThread', args: 't3'});

  const r3 = await executeVoiceTool(
    'switch_thread',
    {direction: 'next'},
    bridge,
  );

  assert.equal(r3.ok, true);
  assert.deepEqual(calls[2], {fn: 'openThread', args: 't2'});

  const r4 = await executeVoiceTool(
    'switch_thread',
    {query: 'billing'},
    bridge,
  );

  assert.equal(r4.ok, true);
  assert.deepEqual(calls[3], {fn: 'searchThreads', args: 'billing'});
  assert.deepEqual(calls[4], {fn: 'openThread', args: 't99'});

  const r5 = await executeVoiceTool(
    'switch_thread',
    {query: 'completely missing'},
    bridge,
  );

  assert.equal(r5.ok, false);
  assert.ok(r5.detail && r5.detail.includes('Try one of:'));
  assert.ok(Array.isArray(r5.data?.suggestions));
});

test('search_threads and read_thread return structured conversational context', async () => {
  const {bridge} = makeBridge(makeSnapshot());

  const searchRes = await executeVoiceTool(
    'search_threads',
    {status: 'failed'},
    bridge,
  );

  assert.equal(searchRes.ok, true);
  assert.equal(
    ((searchRes.data?.matches as unknown[] | undefined) ?? []).length,
    1,
  );

  const readRes = await executeVoiceTool('read_thread', {limit: 4}, bridge);
  assert.equal(readRes.ok, true);
  assert.equal(readRes.summary, 'Read "Voice memo"');
});

test('manage_thread validates inputs and invokes bridge', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());

  const missingTitle = await executeVoiceTool(
    'manage_thread',
    {action: 'rename'},
    bridge,
  );

  assert.equal(missingTitle.ok, false);
  assert.ok(missingTitle.detail);

  const renamed = await executeVoiceTool(
    'manage_thread',
    {action: 'rename', title: 'Voice polish'},
    bridge,
  );

  assert.equal(renamed.ok, true);
  assert.deepEqual(calls[0], {
    fn: 'manageThread',
    args: {action: 'rename', threadId: 't1', title: 'Voice polish'},
  });
});

test('new_thread creates worktree thread with prompt in named project', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());
  const res = await executeVoiceTool(
    'new_thread',
    {project: 'n8n-cloud', fresh_worktree: true, prompt: 'Run the test suite'},
    bridge,
  );

  assert.equal(res.ok, true);
  assert.deepEqual(calls[0], {
    fn: 'newThread',
    args: {
      projectId: 'p2',
      freshWorktree: true,
      prompt: 'Run the test suite',
    },
  });
});

test('respond_to_approval approves pending tool approval and suggests waiting thread when none pending', async () => {
  const empty = makeBridge(makeSnapshot());
  const noneRes = await executeVoiceTool(
    'respond_to_approval',
    {approved: true},
    empty.bridge,
  );

  assert.equal(noneRes.ok, false);
  assert.ok(noneRes.detail?.includes('Fix auth middleware'));

  const withApproval = makeBridge(
    makeSnapshot({
      pendingApproval: {
        id: 'req-1',
        kind: 'tool',
        summary: 'Run command: pnpm test',
      },
    }),
  );

  const okRes = await executeVoiceTool(
    'respond_to_approval',
    {approved: true, remember: true},
    withApproval.bridge,
  );

  assert.equal(okRes.ok, true);
  assert.deepEqual(withApproval.calls[0], {
    fn: 'respondToApproval',
    args: {requestId: 'req-1', approved: true, note: undefined, remember: true},
  });

  // String "false" from model tool calls must be parsed as false, not Boolean("false") === true.
  const rejectRes = await executeVoiceTool(
    'respond_to_approval',
    {approved: 'false', remember: 'false'},
    withApproval.bridge,
  );

  assert.equal(rejectRes.ok, true);
  assert.equal(rejectRes.summary, 'Rejected');
  assert.deepEqual(withApproval.calls[1], {
    fn: 'respondToApproval',
    args: {
      requestId: 'req-1',
      approved: false,
      note: undefined,
      remember: false,
    },
  });
});

test('get_app_state returns capabilities and manage_thread unarchive forwards archived thread ref', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());
  const stateRes = await executeVoiceTool('get_app_state', {}, bridge);
  assert.equal(stateRes.ok, true);
  assert.ok(stateRes.data?.capabilities);

  const unarchiveRes = await executeVoiceTool(
    'manage_thread',
    {action: 'unarchive', thread: 'Billing'},
    bridge,
  );

  assert.equal(unarchiveRes.ok, true);
  assert.deepEqual(calls[0], {
    fn: 'manageThread',
    args: {
      action: 'unarchive',
      threadId: 'Billing',
      title: undefined,
    },
  });
});

test('manage_thread delete requires exact match and explicit confirmation', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());

  const fuzzyRes = await executeVoiceTool(
    'manage_thread',
    {action: 'delete', thread: 'Fix auth', confirmed: true},
    bridge,
  );

  assert.equal(fuzzyRes.ok, false);
  assert.equal(calls.length, 0);

  const unconfirmedRes = await executeVoiceTool(
    'manage_thread',
    {action: 'delete', thread: 'Fix auth middleware'},
    bridge,
  );

  assert.equal(unconfirmedRes.ok, false);
  assert.equal(calls.length, 0);

  const confirmedRes = await executeVoiceTool(
    'manage_thread',
    {action: 'delete', thread: 'Fix auth middleware', confirmed: true},
    bridge,
  );

  assert.equal(confirmedRes.ok, true);
  assert.deepEqual(calls[0], {
    fn: 'manageThread',
    args: {action: 'delete', threadId: 't2', title: undefined},
  });
});

test('navigate_view validates capabilities and resolves settings aliases', async () => {
  const noChanges = makeBridge(
    makeSnapshot({
      capabilities: {
        canNewWorktree: false,
        canManageWorktrees: false,
        canOpenChanges: false,
        canOpenTodos: false,
        canOpenTerminal: true,
        canExport: true,
        canFork: false,
        hasActiveThread: true,
        isArchived: false,
      },
    }),
  );

  const changesRes = await executeVoiceTool(
    'navigate_view',
    {view: 'changes'},
    noChanges.bridge,
  );

  assert.equal(changesRes.ok, false);
  assert.ok(changesRes.detail?.includes('no uncommitted'));

  const todosRes = await executeVoiceTool(
    'navigate_view',
    {view: 'todos'},
    noChanges.bridge,
  );

  assert.equal(todosRes.ok, false);
  assert.ok(todosRes.detail?.includes('Feature flags'));

  const aliasRes = await executeVoiceTool(
    'navigate_view',
    {view: 'settings', settings_tab: 'general'},
    noChanges.bridge,
  );

  assert.equal(aliasRes.ok, true);
  assert.deepEqual(noChanges.calls[0], {
    fn: 'navigateView',
    args: {view: 'settings', settingsTab: 'editor', projectId: undefined},
  });
});

test('navigate_view, control_ui, open_bot, set_model, and update_settings invoke bridge cleanly', async () => {
  const {bridge, calls} = makeBridge(makeSnapshot());

  await executeVoiceTool(
    'navigate_view',
    {view: 'settings', settings_tab: 'models'},
    bridge,
  );

  await executeVoiceTool(
    'control_ui',
    {action: 'open_browser', url: 'https://example.com'},
    bridge,
  );

  await executeVoiceTool(
    'control_ui',
    {action: 'switch_tab', tab: 'voice-hud'},
    bridge,
  );

  await executeVoiceTool(
    'open_bot',
    {bot: 'research', message: 'Check Linear'},
    bridge,
  );

  await executeVoiceTool(
    'set_model',
    {model: 'gpt-5', effort: 'high', subagent_model: 'default'},
    bridge,
  );

  await executeVoiceTool(
    'update_settings',
    {policy: 'auto', theme: 'dark'},
    bridge,
  );

  assert.deepEqual(calls, [
    {
      fn: 'navigateView',
      args: {view: 'settings', settingsTab: 'models', projectId: undefined},
    },
    {
      fn: 'controlUi',
      args: {
        action: 'open_browser',
        url: 'https://example.com',
        path: undefined,
        tab: undefined,
        panelTab: undefined,
      },
    },
    {
      fn: 'controlUi',
      args: {
        action: 'switch_tab',
        url: undefined,
        path: undefined,
        tab: 'voice-hud',
        panelTab: undefined,
      },
    },
    {
      fn: 'openBot',
      args: {botId: 'b1', message: 'Check Linear'},
    },
    {
      fn: 'setModel',
      args: {
        modelId: 'm2',
        effort: 'high',
        subagentModelId: null,
        subagentEffort: undefined,
      },
    },
    {
      fn: 'updateSettings',
      args: {policy: 'auto', network: undefined, theme: 'dark'},
    },
  ]);
});

test('describeVoiceToolCall returns friendly in-flight status messages', () => {
  assert.equal(
    describeVoiceToolCall('navigate_view', {
      view: 'settings',
      settings_tab: 'models',
    }),
    'Opening settings (models)...',
  );

  assert.equal(
    describeVoiceToolCall('switch_thread', {waiting: true}),
    'Finding a waiting thread...',
  );

  assert.equal(
    describeVoiceToolCall('read_thread', {}),
    'Reading this thread...',
  );
});
