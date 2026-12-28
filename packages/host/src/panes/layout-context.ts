import type {PromptSection, ToolProvider} from '@n8n-werk/core';

type NoteSource = NonNullable<ToolProvider['notes']>[number];
import type {ModArtifactContribution} from '@n8n-werk/protocol/host-api/mods';
import type {
  ThreadPaneInfo,
  ThreadUiLayout,
} from '@n8n-werk/protocol/host-api/panes';

export interface ActiveModArtifact {
  modId: string;
  modName: string;
  id: string;
  title: string;
}

const pct = (n: number): number => Math.round(n * 100);

function describePanePosition(
  pane: ThreadPaneInfo,
  chat: ThreadPaneInfo | undefined,
  total: number,
): string {
  if (total <= 1) return 'full';
  const size = `${pct(pane.rect.w)}%${pane.rect.h < 0.99 ? `x${pct(pane.rect.h)}%` : ''}`;

  if (!chat || pane.id === chat.id) {
    const horiz =
      pane.rect.x <= 0.01
        ? 'left'
        : pane.rect.x + pane.rect.w >= 0.99
          ? 'right'
          : 'middle';

    const vert =
      pane.rect.h >= 0.99
        ? ''
        : pane.rect.y <= 0.01
          ? ' top'
          : pane.rect.y + pane.rect.h >= 0.99
            ? ' bottom'
            : ' mid';

    return `${horiz}${vert} ${size}`;
  }

  const rel: string[] = [];
  if (pane.rect.x >= chat.rect.x + chat.rect.w - 0.02)
    rel.push('right of chat');
  else if (pane.rect.x + pane.rect.w <= chat.rect.x + 0.02)
    rel.push('left of chat');
  if (pane.rect.y >= chat.rect.y + chat.rect.h - 0.02) rel.push('below chat');
  else if (pane.rect.y + pane.rect.h <= chat.rect.y + 0.02)
    rel.push('above chat');

  return rel.length ? `${rel.join(', ')} ${size}` : size;
}

/** Concise, stable text representation of the thread's pane & sidebar layout for the model. */
export function formatWorkspaceLayout(
  layout: ThreadUiLayout | undefined,
  activeModArtifacts: readonly ActiveModArtifact[] = [],
): string {
  if (!layout) return '';

  const lines: string[] = [];
  lines.push(
    `- Thread area: ${layout.threadWidth}px (${layout.canSplit ? 'can split' : 'narrow/mobile, cannot split'})`,
  );

  const rightDesc = layout.rightPanelOpen
    ? `open${layout.rightPanelTab ? ` (${layout.rightPanelTab})` : ''}${layout.rightPanelDock ? `, docked ${layout.rightPanelDock}` : ''}`
    : 'collapsed';

  lines.push(
    `- Left sidebar: ${layout.leftSidebarOpen ? 'open' : 'collapsed'} | Right panel: ${rightDesc}`,
  );

  const chat = layout.panes.find(p => p.isChat);
  lines.push('- Panes (target any pane by its ID with werk_panes):');

  for (const pane of layout.panes) {
    const flags = [
      ...(pane.isChat ? ['chat'] : []),
      ...(pane.focused ? ['focused'] : []),
      describePanePosition(pane, chat, layout.panes.length),
    ].join(', ');

    const tabs = pane.tabs.map(t => {
      const front = t.id === pane.front ? '*' : '';
      const flags = [
        ...(t.pinned ? ['pinned'] : []),
        ...(t.temporary ? ['temporary'] : []),
      ];

      const tag = flags.length ? ` [${flags.join(', ')}]` : '';
      const label =
        t.kind === 'chat' ? 'chat' : `${t.id} (${t.kind}: "${t.title}"${tag})`;

      return `${label}${front}`;
    });

    lines.push(`  - ${pane.id} (${flags}): [${tabs.join(', ')}]`);
  }

  if (activeModArtifacts.length > 0) {
    lines.push('- Active mod artifacts available in this workspace:');

    for (const a of activeModArtifacts) {
      lines.push(`  - ${a.modId}/${a.id} ("${a.title}", from ${a.modName})`);
    }
  }

  return lines.join('\n');
}

export function layoutSignature(layout: ThreadUiLayout | undefined): string {
  if (!layout) return '';

  return JSON.stringify({
    l: layout.leftSidebarOpen,
    r: layout.rightPanelOpen,
    rt: layout.rightPanelTab ?? '',
    rd: layout.rightPanelDock ?? '',
    cs: layout.canSplit,
    p: layout.panes.map(p => ({
      id: p.id,
      c: p.isChat,
      f: p.focused,
      fr: p.front,
      x: pct(p.rect.x),
      y: pct(p.rect.y),
      w: pct(p.rect.w),
      h: pct(p.rect.h),
      t: p.tabs.map(t => `${t.id}:${t.pinned ? 1 : 0}:${t.temporary ? 1 : 0}`),
    })),
  });
}

function describeLayoutDiff(
  before: ThreadUiLayout,
  after: ThreadUiLayout,
  agentTriggered: boolean,
): string | undefined {
  const changes: string[] = [];

  if (before.leftSidebarOpen !== after.leftSidebarOpen) {
    changes.push(
      `Left sidebar ${after.leftSidebarOpen ? 'opened' : 'collapsed'}`,
    );
  }

  if (
    before.rightPanelOpen !== after.rightPanelOpen ||
    (after.rightPanelOpen &&
      (before.rightPanelTab !== after.rightPanelTab ||
        before.rightPanelDock !== after.rightPanelDock))
  ) {
    changes.push(
      after.rightPanelOpen
        ? `Right panel open${after.rightPanelTab ? ` (${after.rightPanelTab})` : ''}${after.rightPanelDock ? `, docked ${after.rightPanelDock}` : ''}`
        : 'Right panel collapsed',
    );
  }

  const prevIds = new Set(before.panes.map(p => p.id));
  const nextIds = new Set(after.panes.map(p => p.id));
  const addedPanes = after.panes.filter(p => !prevIds.has(p.id));
  const removedPanes = before.panes.filter(p => !nextIds.has(p.id));

  if (addedPanes.length > 0) {
    changes.push(`Opened pane(s): ${addedPanes.map(p => p.id).join(', ')}`);
  }

  if (removedPanes.length > 0) {
    changes.push(`Closed pane(s): ${removedPanes.map(p => p.id).join(', ')}`);
  }

  const prevTabs = new Set(before.panes.flatMap(p => p.tabs.map(t => t.id)));
  const nextTabs = new Set(after.panes.flatMap(p => p.tabs.map(t => t.id)));
  const openedTabs = [...nextTabs].filter(id => !prevTabs.has(id));
  const closedTabs = [...prevTabs].filter(id => !nextTabs.has(id));

  if (openedTabs.length > 0) {
    changes.push(`Opened tab(s): ${openedTabs.join(', ')}`);
  }

  if (closedTabs.length > 0) {
    changes.push(`Closed tab(s): ${closedTabs.join(', ')}`);
  }

  const prevFocus = before.panes.find(p => p.focused);
  const nextFocus = after.panes.find(p => p.focused);

  if (
    prevFocus?.id !== nextFocus?.id ||
    prevFocus?.front !== nextFocus?.front
  ) {
    if (nextFocus) {
      changes.push(
        `Focus moved to ${nextFocus.id} (front: ${nextFocus.front})`,
      );
    }
  }

  if (changes.length === 0) {
    // Geometry or tab order changed (e.g. divider resized or tab moved between panes).
    changes.push('Pane arrangement or sizes changed');
  }

  if (agentTriggered) {
    return `Workspace layout updated: ${changes.join('; ')}.`;
  }

  return [
    'While you were working, the user changed the workspace layout:',
    ...changes.map(c => `- ${c}`),
    'Current layout:',
    formatWorkspaceLayout(after),
  ].join('\n');
}

const AGENT_LAYOUT_TOOLS = new Set([
  'werk_panes',
  'werk_mods',
  'browser_open',
  'browser_run',
]);

/** Suppresses mid-turn user-change notices briefly after an agent layout action settles in the renderer. */
const AGENT_ACTION_GRACE_MS = 1_500;

export function filterActiveModArtifacts(
  artifacts: readonly ModArtifactContribution[] | undefined,
  enabledWorkspaces: Readonly<Record<string, string[]>> | undefined,
  workspaceId: string,
): ActiveModArtifact[] {
  if (!artifacts?.length) return [];

  return artifacts
    .filter(a => {
      const allowed = enabledWorkspaces?.[a.modId];

      return !allowed || allowed.includes(workspaceId);
    })
    .map(a => ({
      modId: a.modId,
      modName: a.modName,
      id: a.id,
      title: a.title,
    }));
}

export interface WorkspaceLayoutProviderOptions {
  getLayout: () => ThreadUiLayout | undefined;
  getActiveModArtifacts: () => ActiveModArtifact[];
  getAgentActionTime: () => number;
}

/**
 * Provides the per-message `# Workspace layout` context section AND mid-turn change notifications
 * (matching `workspaceWatch` for changed files) when the user rearranges panes or sidebars while
 * the agent is running.
 */
export function workspaceLayoutProvider(
  opts: WorkspaceLayoutProviderOptions,
): ToolProvider {
  let lastSeen: ThreadUiLayout | undefined;
  let lastSig = '';
  let stepCounter = 0;

  const section: PromptSection = {
    slot: 'app',
    own: true,
    title: 'Workspace layout',
    context: formatWorkspaceLayout(
      opts.getLayout(),
      opts.getActiveModArtifacts(),
    ),
    refreshContext: async () => {
      const current = opts.getLayout();
      lastSeen = current;
      lastSig = layoutSignature(current);

      return formatWorkspaceLayout(current, opts.getActiveModArtifacts());
    },
  };

  const noteSource: NoteSource = {
    id: 'workspace-layout',
    at: ['turn', 'step'],
    check({moment, calls}) {
      const current = opts.getLayout();
      const sig = layoutSignature(current);

      if (moment === 'turn') {
        lastSeen = current;
        lastSig = sig;

        return undefined;
      }

      if (moment !== 'step' || !current) return undefined;

      if (!lastSeen) {
        lastSeen = current;
        lastSig = sig;

        return undefined;
      }

      if (sig === lastSig) return undefined;

      const prev = lastSeen;
      lastSeen = current;
      lastSig = sig;

      const agentTriggered =
        Boolean(calls?.some(c => AGENT_LAYOUT_TOOLS.has(c.tool))) ||
        Date.now() - opts.getAgentActionTime() < AGENT_ACTION_GRACE_MS;

      if (agentTriggered) {
        // Only surface agent-triggered layout updates when panes or tabs were actually added/removed
        // so the model sees newly assigned tab IDs (e.g. browser:<uuid>) and pane IDs (e.g. p2).
        const prevPanes = prev.panes.map(p => p.id).join(',');
        const nextPanes = current.panes.map(p => p.id).join(',');
        const prevTabs = prev.panes
          .flatMap(p => p.tabs.map(t => t.id))
          .sort()
          .join(',');

        const nextTabs = current.panes
          .flatMap(p => p.tabs.map(t => t.id))
          .sort()
          .join(',');

        if (prevPanes === nextPanes && prevTabs === nextTabs) return undefined;
      }

      const text = describeLayoutDiff(prev, current, agentTriggered);
      if (!text) return undefined;

      stepCounter += 1;

      return {key: `layout-${stepCounter}`, text};
    },
  };

  return {
    tools: {},
    sections: [section],
    notes: [noteSource],
  };
}
