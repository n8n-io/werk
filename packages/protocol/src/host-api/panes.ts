import {z} from 'zod';

/** Edge of a pane on which a new split pane can be created. */
export const PaneEdge = z.enum(['left', 'right', 'top', 'bottom']);
export type PaneEdge = z.infer<typeof PaneEdge>;

/** Kind of tab open inside a thread pane. */
export const PaneTabKind = z.enum([
  'chat',
  'artifact',
  'file',
  'browser',
  'command',
  'terminal',
  'mod-artifact',
  'other',
]);
export type PaneTabKind = z.infer<typeof PaneTabKind>;

/** Summary of one open tab inside a thread pane, shared with the agent for layout awareness. */
export const ThreadPaneTab = z.object({
  id: z.string().min(1).max(300),
  kind: PaneTabKind,
  title: z.string().max(200),
  pinned: z.boolean().optional(),
  temporary: z.boolean().optional(),
});
export type ThreadPaneTab = z.infer<typeof ThreadPaneTab>;

/** Fractional bounding box of a pane in the thread area (0..1). */
export const ThreadPaneRect = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});
export type ThreadPaneRect = z.infer<typeof ThreadPaneRect>;

/** One visible pane in the thread area, with its stable pane ID, geometry, and tabs. */
export const ThreadPaneInfo = z.object({
  id: z.string().min(1).max(40),
  isChat: z.boolean(),
  focused: z.boolean(),
  front: z.string().min(1).max(300),
  rect: ThreadPaneRect,
  tabs: z.array(ThreadPaneTab).max(100),
});
export type ThreadPaneInfo = z.infer<typeof ThreadPaneInfo>;

/** Live UI layout snapshot of a thread: panes, sidebars, and thread-area width. */
export const ThreadUiLayout = z.object({
  panes: z.array(ThreadPaneInfo).max(20),
  leftSidebarOpen: z.boolean(),
  rightPanelOpen: z.boolean(),
  rightPanelTab: z.string().max(120).optional(),
  rightPanelDock: z.enum(['right', 'bottom']).optional(),
  threadWidth: z.number().int().min(0).max(20_000),
  canSplit: z.boolean(),
});
export type ThreadUiLayout = z.infer<typeof ThreadUiLayout>;

/** What the agent asks the renderer to open inside a thread pane. */
export const PaneOpenTarget = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: z.string().min(1).max(2000),
    line: z.number().int().min(1).max(1_000_000).optional(),
  }),
  z.object({
    kind: z.literal('artifact'),
    group: z.string().min(1).max(200),
    version: z.number().int().min(1).max(10_000).nullable().optional(),
    page: z.number().int().min(0).max(50).optional(),
  }),
  z.object({
    kind: z.literal('browser'),
    url: z.string().min(1).max(4000).optional(),
  }),
  z.object({
    kind: z.literal('mod'),
    modId: z.string().min(1).max(80),
    artifactId: z.string().min(1).max(80),
    title: z.string().max(200).optional(),
    instanceKey: z.string().max(120).optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
]);
export type PaneOpenTarget = z.infer<typeof PaneOpenTarget>;

/** Host -> renderer command from the agent to open, move, or close a tab in a thread's panes. */
export const PaneCommand = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('open'),
    requestId: z.string().min(1).max(100).optional(),
    /** When true, no client has this thread active and the assigned inactive client handles or queues it. */
    background: z.boolean().optional(),
    /** When set on a background command, only the client with this ID should handle it. */
    targetClientId: z.string().min(1).max(100).optional(),
    threadId: z.string().min(1).max(200),
    target: PaneOpenTarget,
    pane: z.string().min(1).max(40).optional(),
    split: PaneEdge.optional(),
    keepOpen: z.boolean().optional(),
    focus: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('move'),
    requestId: z.string().min(1).max(100).optional(),
    /** When true, no client has this thread active and the assigned inactive client handles or queues it. */
    background: z.boolean().optional(),
    /** When set on a background command, only the client with this ID should handle it. */
    targetClientId: z.string().min(1).max(100).optional(),
    threadId: z.string().min(1).max(200),
    tabId: z.string().min(1).max(300),
    pane: z.string().min(1).max(40).optional(),
    split: PaneEdge.optional(),
  }),
  z.object({
    action: z.literal('close'),
    requestId: z.string().min(1).max(100).optional(),
    /** When true, no client has this thread active and the assigned inactive client handles or queues it. */
    background: z.boolean().optional(),
    /** When set on a background command, only the client with this ID should handle it. */
    targetClientId: z.string().min(1).max(100).optional(),
    threadId: z.string().min(1).max(200),
    tabId: z.string().min(1).max(300),
  }),
]);
export type PaneCommand = z.infer<typeof PaneCommand>;

/** Renderer -> host acknowledgment of a PaneCommand. */
export const PaneCommandAck = z.object({
  requestId: z.string().min(1).max(100),
  ok: z.boolean(),
  /** Sent immediately by an active client before awaiting an async open so the host does not fall back to inactive clients. */
  accepted: z.boolean().optional(),
  /** Sent by an inactive client on phase 1 so the host can assign one background client once no active client owns the thread. */
  inactive: z.boolean().optional(),
  /** Stable per-renderer identifier used when the host assigns a background command to one client. */
  clientId: z.string().min(1).max(100).optional(),
  /** Whether the reporting client can open built-in desktop browser tabs. */
  canOpenBrowser: z.boolean().optional(),
  error: z.string().max(500).optional(),
});
export type PaneCommandAck = z.infer<typeof PaneCommandAck>;
