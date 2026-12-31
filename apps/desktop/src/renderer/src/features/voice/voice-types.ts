import type {VoiceWorkStep} from '@n8n-werk/protocol/host-api/ipc';

import type {VoiceAppTool} from './voice-app-tool';
import type {VoiceAsk, VoiceConsent} from './voice-consent';
import type {VoiceModPlace, VoiceMods} from './voice-mods';
import type {VoiceSettings} from './voice-settings';

export type VoicePanelTab =
  | 'pulls'
  | 'changes'
  | 'files'
  | 'agents'
  | 'ports'
  | 'scripts'
  | 'schedules'
  | 'issue'
  | 'requests'
  | 'folders';

export type VoiceSettingsTab =
  | 'editor'
  | 'accessibility'
  | 'terminal'
  | 'shortcuts'
  | 'models'
  | 'agent'
  | 'mcp'
  | 'skills'
  | 'mods'
  | 'cloud'
  | 'updates'
  | 'flags'
  | 'advanced';

export type VoiceView =
  | 'conversation'
  | 'changes'
  | 'conflicts'
  | 'context'
  | 'board'
  | 'overview'
  | 'bots'
  | 'todos'
  | 'memory'
  | 'scratchpad'
  | 'settings'
  | 'project'
  | 'usage'
  | 'new_artifact';

export type VoiceUiAction =
  | 'toggle_sidebar'
  | 'open_sidebar'
  | 'close_sidebar'
  | 'toggle_terminal'
  | 'open_terminal'
  | 'open_browser'
  | 'next_tab'
  | 'previous_tab'
  | 'switch_tab'
  | 'close_tab'
  | 'split_right'
  | 'split_down'
  | 'focus_other_pane'
  | 'go_back'
  | 'go_forward'
  | 'toggle_panel'
  | 'open_panel'
  | 'close_panel'
  | 'set_panel_tab'
  | 'dock_panel_right'
  | 'dock_panel_left'
  | 'dock_panel_bottom'
  | 'open_file'
  | 'create_file'
  | 'search_files'
  | 'open_command_palette'
  | 'close_overlay';

export type VoiceThreadAction =
  | 'rename'
  | 'archive'
  | 'unarchive'
  | 'delete'
  | 'fork'
  | 'export'
  | 'import'
  | 'pin'
  | 'unpin';

export type VoiceApprovalPolicy = 'read-only' | 'ask' | 'auto' | 'yolo';
export type VoiceNetworkAccess = 'off' | 'git' | 'full';
export type VoiceThemePreference = 'light' | 'dark' | 'system';
export type VoiceInputModePreference = 'live' | 'ptt';

export type VoiceStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error';

export type VoiceMode = 'vad' | 'ptt';

export interface VoiceActionLog {
  id: string;
  tool: string;
  summary: string;
  detail?: string;
  ok: boolean;
  at: number;
}

export interface VoiceThreadInfo {
  id: string;
  title: string;
  workspaceId: string;
  projectName: string;
  status: 'idle' | 'running' | 'waiting';
  unread: boolean;
  failed: boolean;
  updatedAt: number;
}

export interface VoiceProjectInfo {
  id: string;
  name: string;
}

export interface VoiceBotInfo {
  id: string;
  name: string;
  threadId: string;
  status: 'idle' | 'running' | 'waiting';
}

export interface VoiceModelInfo {
  id: string;
  name: string;
  efforts?: string[];
}

export interface VoiceTabInfo {
  id: string;
  title: string;
  kind: string;
  active: boolean;
  /** Extra context such as workspace file path, browser URL, or terminal cwd. */
  detail?: string;
  unsaved?: boolean;
}

interface VoiceThreadMessage {
  role: 'user' | 'assistant' | 'error' | 'tool';
  text: string;
}

interface VoiceThreadContext {
  lastUserMessage?: string;
  lastAssistantMessage?: string;
  runningTool?: string;
  lastError?: string;
  changesCount: number;
  messageCount: number;
}

interface VoiceCapabilities {
  canNewWorktree: boolean;
  canManageWorktrees: boolean;
  canOpenChanges: boolean;
  canOpenConflicts?: boolean;
  canOpenTodos: boolean;
  canOpenMods?: boolean;
  hasOverlay?: boolean;
  canOpenTerminal: boolean;
  canExport: boolean;
  canFork: boolean;
  hasActiveThread: boolean;
  isArchived: boolean;
  canGoBack?: boolean;
  canGoForward?: boolean;
}

export interface VoiceComposerState {
  hasDraft: boolean;
  draftPreview?: string;
  attachmentCount: number;
  pendingCommentsCount: number;
}

export interface VoiceSelectionInfo {
  path: string;
  startLine: number;
  endLine: number;
  preview: string;
  diff?: boolean;
}

export interface VoicePendingApproval {
  id: string;
  kind: 'tool' | 'app' | 'question';
  summary: string;
  questions?: Array<{
    prompt: string;
    type: 'choice' | 'confirm' | 'text';
    options?: string[];
    multiple?: boolean;
  }>;
}

export interface VoiceSessionTurn {
  /** What the user asked the voice controller in this turn. */
  userRequest: string;
  /** Tool calls the voice controller executed for that request, with actual outcomes. */
  actions: Array<{tool: string; summary: string; ok: boolean}>;
  /** What the voice assistant replied in this turn (clipped for prompt compactness). */
  assistantReply?: string;
}

export interface VoiceAppSnapshot {
  /** The settings voice can change directly, with what each takes. */
  settingsGuide?: string;
  /** The user's mods, with what each one shows and does. Absent while mods are switched off. */
  modsGuide?: string;
  /** What the mods and their pages are called, for speech recognition. */
  modNames?: string[];
  /** The mod panel at the side, when one is in front. */
  modPanel?: string | null;
  activeWorkspaceId: string | null;
  activeProjectName: string | null;
  /** Stable identifier for the active checkout/worktree folder when local. */
  activeCheckoutKey?: string | null;
  activeThreadId: string | null;
  activeThreadTitle: string | null;
  activeThreadRunning: boolean;
  activeView: string;
  activeViewDetail?: string | null;
  /** The task open on the Tasks page. Several can have its title. */
  openTaskId?: string | null;
  activeTab?: VoiceTabInfo | null;
  /** All front tabs currently visible across split panes (present when split view is active). */
  visibleTabs?: VoiceTabInfo[];
  /** Unsent composer draft, attachments, and pending quotes/diff comments for the active thread. */
  composerState?: VoiceComposerState | null;
  /** Active code/diff selection in the focused editor, when any lines are highlighted. */
  activeSelection?: VoiceSelectionInfo | null;
  activeBot?: {id: string; name: string} | null;
  sidebarOpen: boolean;
  panelOpen: boolean;
  panelTab: VoicePanelTab;
  panelDock?: 'right' | 'left' | 'bottom';
  modelId: string | null;
  modelName: string | null;
  effort: string | null;
  policy?: VoiceApprovalPolicy | null;
  network?: VoiceNetworkAccess | null;
  changesCount?: number;
  openTabs?: VoiceTabInfo[];
  activeThreadContext?: VoiceThreadContext | null;
  /** Recent user requests and executed actions from this voice session (separate from the Chat thread). */
  recentVoiceTurns?: VoiceSessionTurn[];
  availableSettingsTabs?: VoiceSettingsTab[];
  capabilities?: VoiceCapabilities;
  pendingApproval: VoicePendingApproval | null;
  projects: VoiceProjectInfo[];
  threads: VoiceThreadInfo[];
  bots: VoiceBotInfo[];
  models: VoiceModelInfo[];
}

export interface VoiceToolResult {
  ok: boolean;
  summary: string;
  detail?: string;
  data?: Record<string, unknown>;
}

export type ScreenStep = VoiceWorkStep;

export interface ScreenStepResult {
  ok: boolean;
  /** What happened, for the model that plans the next step. */
  note: string;
  /** The screen is no longer the one the steps were planned from. */
  changed: boolean;
  /** The control that needs the user's yes first. */
  needsYes?: string;
}

/** Reads and uses whatever n8n Werk shows, so voice reaches features nobody wired up for it. */
export interface VoiceScreen {
  /** The screen as text. Its ids work in `act` until the next look. */
  look: () => string | Promise<string>;
  act: (
    step: ScreenStep,
    opts: {
      /** Counts the user's spoken turns: a risky step runs only after they spoke again. */
      turn: number;
      confirmed: boolean;
    },
  ) => Promise<ScreenStepResult>;
}

export interface VoiceWorkRequest {
  /** What the user wants to be true. */
  outcome: string;
  /** They said yes to the risky step it stopped at. */
  confirmed: boolean;
  /** Counts the user's spoken turns. */
  turn: number;
  threadId: string | null;
  places: string[];
  /** Opens one of `places`, or says why it can't. */
  go: (place: string) => Promise<VoiceToolResult>;
  /** False once the voice session ended, which stops the work. */
  active: () => boolean;
  onStep: (text: string) => void;
}

/** Things people keep in n8n Werk that voice adds directly, without going through their forms. */
export interface VoiceRecords {
  addTask: (input: {
    title: string;
    day?: string;
    notes?: string;
  }) => Promise<VoiceToolResult>;
  /** For these, `openId` is the task they are looking at: a title it shares with others means that one. */
  completeTask: (
    title: string,
    done?: boolean,
    openId?: string | null,
  ) => Promise<VoiceToolResult>;
  listTasks: () => Promise<VoiceToolResult>;
  remember: (text: string) => Promise<VoiceToolResult>;
  listMemories: () => Promise<VoiceToolResult>;
  updateTask: (
    title: string,
    changes: {title?: string; day?: string; notes?: string},
    openId?: string | null,
  ) => Promise<VoiceToolResult>;
  /** Takes it out of every list. It stays the same task, so it can come back whole. */
  deleteTask: (
    title: string,
    ask: VoiceAsk,
    openId?: string | null,
  ) => Promise<VoiceToolResult>;
  restoreTask: (
    title: string,
    openId?: string | null,
  ) => Promise<VoiceToolResult>;
  forget: (about: string, ask: VoiceAsk) => Promise<VoiceToolResult>;
  listBots: () => Promise<VoiceToolResult>;
  getBot: (name: string) => Promise<VoiceToolResult>;
  createBot: (
    bot: VoiceBotChanges & {name: string; job: string},
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
  updateBot: (
    name: string,
    changes: VoiceBotChanges,
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
  /** Never deletes it: that can't be taken back. */
  deleteBot: (name: string) => Promise<VoiceToolResult>;
  /** Brings back the last task or memory that was removed. */
  undo: () => Promise<VoiceToolResult>;
  /** One of the tools agents change n8n Werk with. */
  appTool: VoiceAppTool;
}

export interface VoiceBotTrigger {
  id?: string;
  /** An event of n8n Werk, such as thread.finished. */
  event?: string;
  match?: Record<string, string[]>;
  /** A trigger of a connected app or a mod, as the bot has it. */
  when?: unknown;
  prompt: string;
  enabled?: boolean;
}

export interface VoiceBotChanges {
  name?: string;
  job?: string;
  /** Every app the job needs, connected or not. Empty when it needs none. */
  apps?: string[];
  /** The full lists; what is left out goes. */
  routines?: {
    id?: string;
    prompt: string;
    schedule: unknown;
    enabled?: boolean;
  }[];
  triggers?: VoiceBotTrigger[];
  model?: string;
  muted?: boolean;
}

export interface VoiceAppBridge {
  records?: VoiceRecords;
  settings?: VoiceSettings;
  /** Absent while mods are switched off. */
  mods?: VoiceMods;
  modPlace?: () => VoiceModPlace;
  /** Without it, what needs a yes is never done. */
  consent?: VoiceConsent;
  getSnapshot: () => VoiceAppSnapshot;
  /** Snapshot captured when the user started speaking for the current voice turn, if active. */
  getTurnSnapshot?: () => VoiceAppSnapshot | null;
  openThread: (threadId: string) => Promise<void> | void;
  searchThreads?: (query: string) => Promise<VoiceThreadInfo[]>;
  newThread: (opts: {
    workspaceId?: string;
    freshWorktree?: boolean;
    prompt?: string;
  }) => Promise<void> | void;
  manageThread?: (opts: {
    action: VoiceThreadAction;
    threadId?: string;
    title?: string;
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  /** Opens the workspace's new worktree dialog, or says why it can't. */
  newWorktree: (
    workspaceId?: string,
  ) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  /** Opens the workspace's worktree manager, or says why it can't. */
  manageWorktrees?: (
    workspaceId?: string,
  ) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  switchProject: (workspaceId: string) => Promise<void> | void;
  sendMessage: (opts: {
    text: string;
    threadId?: string;
    mode?: 'steer' | 'queue';
    includePendingComments?: boolean;
    includeDraft?: boolean;
  }) => Promise<void> | void;
  runTerminalCommand?: (opts: {
    command: string;
    submit: boolean;
    tab?: string;
    newTab?: boolean;
    workspaceId?: string;
    threadId?: string;
    checkoutKey?: string;
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  stopTurn: (threadId?: string) => void;
  readThread?: (opts?: number | {limit?: number; threadId?: string}) =>
    | Promise<{
        threadId?: string | null;
        title: string | null;
        running: boolean;
        status: string;
        messages: VoiceThreadMessage[];
        pendingApproval: VoicePendingApproval | null;
        changesCount: number;
      }>
    | {
        threadId?: string | null;
        title: string | null;
        running: boolean;
        status: string;
        messages: VoiceThreadMessage[];
        pendingApproval: VoicePendingApproval | null;
        changesCount: number;
      };
  readActiveTab?: (opts?: {
    tab?: string;
  }) => Promise<VoiceToolResult> | VoiceToolResult;
  readCurrentView?: () => Promise<VoiceToolResult> | VoiceToolResult;
  setComposerDraft?: (opts: {
    text: string;
    mode?: 'replace' | 'append' | 'clear';
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  gitAction?: (opts: {
    action: 'status' | 'stage_all' | 'commit' | 'push' | 'pull';
    message?: string;
  }) => Promise<VoiceToolResult> | VoiceToolResult;
  respondToApproval: (opts: {
    requestId: string;
    approved: boolean;
    note?: string;
    remember?: boolean;
    threadId?: string;
  }) => void;
  answerQuestion: (opts: {
    requestId: string;
    answers?: unknown[];
    skipped?: boolean;
    threadId?: string;
  }) => void;
  navigateView: (opts: {
    view: VoiceView;
    settingsTab?: VoiceSettingsTab;
    provider?: string;
    section?: string;
    workspaceId?: string;
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  controlUi: (opts: {
    action: VoiceUiAction;
    url?: string;
    path?: string;
    tab?: string;
    panelTab?: VoicePanelTab;
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  openBot: (botId: string, message?: string) => Promise<void> | void;
  setModel: (opts: {
    modelId?: string;
    effort?: string;
    subagentModelId?: string | null;
    subagentEffort?: string | null;
  }) => Promise<void> | void;
  updateSettings?: (opts: {
    policy?: VoiceApprovalPolicy;
    network?: VoiceNetworkAccess;
    theme?: VoiceThemePreference;
    voiceInputMode?: VoiceInputModePreference;
    voiceSpokenReplies?: boolean;
    featureFlag?: {id: string; enabled: boolean};
  }) => Promise<VoiceToolResult | void> | VoiceToolResult | void;
  /** Works on n8n Werk's own window until the outcome is there and checked. */
  workOnScreen?: (request: VoiceWorkRequest) => Promise<VoiceToolResult>;
  /** How many times the user has started speaking in this session. */
  spokenTurn?: () => number;
  sessionActive?: () => boolean;
  showStep?: (text: string) => void;
  endVoiceSession: () => void;
  /** Wait for React to commit and sync the updated bridge after a navigation action. */
  waitForSync?: () => Promise<void>;
}
