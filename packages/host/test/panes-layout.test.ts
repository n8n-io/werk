import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {
  PaneCommand,
  ThreadUiLayout,
} from '@n8n-werk/protocol/host-api/panes';

import {
  formatWorkspaceLayout,
  layoutSignature,
  workspaceLayoutProvider,
} from '../src/panes/layout-context.ts';
import {paneAppTool} from '../src/panes/pane-tool.ts';

const baseLayout: ThreadUiLayout = {
  threadWidth: 1440,
  canSplit: true,
  leftSidebarOpen: true,
  rightPanelOpen: false,
  panes: [
    {
      id: 'p1',
      isChat: true,
      focused: true,
      front: 'chat',
      rect: {x: 0, y: 0, w: 0.55, h: 1},
      tabs: [{id: 'chat', kind: 'chat', title: 'Chat'}],
    },
    {
      id: 'p2',
      isChat: false,
      focused: false,
      front: 'browser:1',
      rect: {x: 0.55, y: 0, w: 0.45, h: 1},
      tabs: [{id: 'browser:1', kind: 'browser', title: 'Example'}],
    },
  ],
};

const demoModArtifact = {
  modId: 'demo',
  modName: 'Demo',
  id: 'board',
  title: 'Board',
};

describe('workspace layout context & notes', () => {
  it('formats panes, sidebars, and active mod artifacts clearly', () => {
    const text = formatWorkspaceLayout(baseLayout, [demoModArtifact]);
    assert.match(text, /Thread area: 1440px \(can split\)/);
    assert.match(text, /Left sidebar: open \| Right panel: collapsed/);
    assert.match(text, /p1 \(chat, focused/);
    assert.match(text, /p2.*browser:1/);
    assert.match(text, /demo\/board/);
  });

  it('emits mid-turn layout diff notes only on user-driven changes and suppresses agent own actions', async () => {
    let layout: ThreadUiLayout | undefined = baseLayout;
    let lastAgentAt = 0;

    const provider = workspaceLayoutProvider({
      getLayout: () => layout,
      getActiveModArtifacts: () => [],
      getAgentActionTime: () => lastAgentAt,
    });

    const note = provider.notes![0]!;
    // First check seeds signature without firing a spurious diff.
    const seed = await note.check({moment: 'turn', calls: [], last: undefined});
    assert.equal(seed, undefined);

    // User collapses left sidebar mid-turn -> fires note!
    layout = {...baseLayout, leftSidebarOpen: false};
    const userChange = await note.check({
      moment: 'step',
      calls: [],
      last: layoutSignature(baseLayout),
    });

    assert.ok(userChange);
    assert.match(userChange.text, /Left sidebar: collapsed/);

    // Agent calls werk_panes with no tab/pane change (e.g. sidebar noise) -> suppressed.
    lastAgentAt = Date.now();
    layout = {...layout, rightPanelOpen: true};
    const agentNoise = await note.check({
      moment: 'step',
      calls: [{tool: 'werk_panes', input: {}, ok: true}],
      last: userChange.key,
    });

    assert.equal(agentNoise, undefined);

    // Agent opens a new browser tab -> surfaces new tab ID so agent can close/move it mid-turn!
    layout = {
      ...layout,
      panes: [
        layout.panes[0]!,
        {
          ...layout.panes[1]!,
          tabs: [
            ...layout.panes[1]!.tabs,
            {id: 'browser:new-uuid', kind: 'browser', title: 'New Page'},
          ],
        },
      ],
    };

    const agentNewTab = await note.check({
      moment: 'step',
      calls: [{tool: 'browser_open', input: {}, ok: true}],
      last: userChange.key,
    });

    assert.ok(agentNewTab);
    assert.match(agentNewTab.text, /Workspace layout updated:/);
    assert.match(agentNewTab.text, /browser:new-uuid/);
  });
});

describe('paneAppTool (werk_panes)', () => {
  it('emits open, move, and close commands and validates required fields', async () => {
    const emitted: PaneCommand[] = [];
    let marked = 0;
    const tool = paneAppTool({
      threadId: 't1',
      emitCommand: cmd => emitted.push(cmd),
      getLayout: () => baseLayout,
      modsEnabled: true,
      getActiveModArtifacts: () => [demoModArtifact],
      markAgentAction: () => {
        marked += 1;
      },
    });

    const r1 = await tool.run(
      {
        action: 'open',
        target: {kind: 'file', path: 'src/index.ts', line: 10},
        pane: 'p2',
        keep_open: false,
      },
      {} as never,
    );

    assert.equal(r1.ok, true);
    assert.equal(marked, 1);
    assert.deepEqual(emitted[0], {
      action: 'open',
      threadId: 't1',
      target: {kind: 'file', path: 'src/index.ts', line: 10},
      pane: 'p2',
      keepOpen: false,
    });

    const rBadMod = await tool.run(
      {
        action: 'open',
        target: {kind: 'mod', mod_id: 'missing', artifact_id: 'x'},
      },
      {} as never,
    );

    assert.equal(rBadMod.ok, false);

    const rCloseChat = await tool.run(
      {action: 'close', tab_id: 'chat'},
      {} as never,
    );

    assert.equal(rCloseChat.ok, false);

    const rCloseUnknown = await tool.run(
      {action: 'close', tab_id: 'nonexistent-tab-999'},
      {} as never,
    );

    assert.equal(rCloseUnknown.ok, false);
    assert.match(rCloseUnknown.output, /browser:1/);

    const rMoveUnknown = await tool.run(
      {action: 'move', tab_id: 'nonexistent-tab-999', pane: 'p1'},
      {} as never,
    );

    assert.equal(rMoveUnknown.ok, false);

    const rMove = await tool.run(
      {action: 'move', tab_id: 'browser:1', pane: 'p1', split: 'bottom'},
      {} as never,
    );

    assert.equal(rMove.ok, true);
    assert.deepEqual(emitted[1], {
      action: 'move',
      threadId: 't1',
      tabId: 'browser:1',
      pane: 'p1',
      split: 'bottom',
    });
  });
});
