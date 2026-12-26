import {PendingAction} from '../index.ts';
import type {LocalInvokeName} from './capabilities.ts';
import {HostError} from './errors.ts';
import type {InvokeName} from './ipc.ts';

/** The code of the error for what a phone may not do, so its app can say so wherever it was asked for. */
export const COMPUTER_ONLY = 'computer_only';

export const CHANGE_AT_COMPUTER = 'Change this in n8n Werk on your computer.';

/** The action an approval request waits on; undefined when none waits under that id. */
export type PendingApproval = (requestId: string) => PendingAction | undefined;

/** Throws when the call isn't for a phone with these arguments, which are as they arrived: not parsed yet. */
type Check = (args: readonly unknown[], pending: PendingApproval) => void;

const refuse = (message = CHANGE_AT_COMPUTER): never => {
  throw new HostError(message, {code: COMPUTER_ONLY});
};

const refuseUnless = (allowed: boolean): void => {
  if (!allowed) refuse();
};

/** Whether a value has no keys besides these. Listed keys, not refused ones, so a new setting starts out refused. */
const onlyHas = (value: unknown, keys: readonly string[]): boolean =>
  typeof value === 'object' &&
  value !== null &&
  Object.entries(value).every(
    ([key, v]) => v === undefined || keys.includes(key),
  );

/** A phone may pick any approval policy but the one that never asks and runs commands outside the sandbox. */
const fullAccess = (value: unknown): boolean =>
  (value as {policy?: unknown} | undefined)?.policy === 'yolo';

const SETTINGS_REQUESTS: Readonly<Record<string, readonly string[]>> = {
  'settings.setPolicy': ['type', 'policy'],
  'settings.selectModel': ['type', 'modelId', 'threadId', 'effort', 'fast'],
  'settings.setThreadContext': ['type', 'threadId', 'contextLimit'],
  'settings.setThreadSubagentModel': ['type', 'threadId', 'modelId'],
  'settings.setThreadSubagentEffort': ['type', 'threadId', 'effort'],
  // Also takes the network, which a phone can't change.
  'settings.setThreadAccess': ['type', 'threadId', 'policy', 'effort', 'fast'],
  'settings.setTheme': ['type', 'theme'],
  'settings.setIconTheme': ['type', 'iconTheme'],
};

function allowedSettings(request: unknown): boolean {
  const type = (request as {type?: unknown} | undefined)?.type;

  const keys =
    typeof type === 'string' && Object.hasOwn(SETTINGS_REQUESTS, type)
      ? SETTINGS_REQUESTS[type]
      : undefined;

  return keys !== undefined && onlyHas(request, keys) && !fullAccess(request);
}

/**
 * Whether approving this would change what only the computer may, so a phone can only decline it: an agent can propose
 * the same changes to settings, MCP servers, bots and workspaces that a phone can't make itself.
 */
export function changesSetup(action: PendingAction): boolean {
  if (action.kind !== 'app') return false;
  const {proposal} = action;

  switch (proposal.domain) {
    case 'settings':
      return !allowedSettings(proposal.request);
    case 'mcp':
      return !['mcp.list', 'mcp.follow', 'mcp.unfollow'].includes(
        proposal.request.type,
      );
    case 'project':
      return proposal.action !== 'move';
    case 'bot':
      return true;
    case 'memory':
    case 'worktree':
    case 'thread':
    case 'board':
      return false;
  }
}

/**
 * A phone answers one request at a time: `remember` would save rules that outlive it. `revised` is part of an answer
 * (to an agent's questions, or a card's edits), and is held to the same limits as what was asked.
 */
function checkMessage(msg: unknown, pending: PendingApproval): void {
  const {type, decision, remember, revised, requestId} = (msg ?? {}) as Record<
    string,
    unknown
  >;

  if (type !== 'approval.respond') return;
  if (remember !== undefined)
    refuse('What to always allow is chosen in n8n Werk on your computer.');
  if (decision !== 'approve') return;
  const action = pending(String(requestId));
  if (!action) throw new Error('This request is no longer waiting.');
  if (
    changesSetup(action) ||
    (revised !== undefined && changesSetup(PendingAction.parse(revised)))
  )
    refuse('Approve this in n8n Werk on your computer.');
}

/** A phone sends the files it attaches; a path would have the computer read any file of its own. */
function checkAttachments(message: unknown): void {
  const attachments = (message as {attachments?: unknown} | undefined)
    ?.attachments;

  if (
    Array.isArray(attachments) &&
    attachments.some(a => typeof a === 'object' && a !== null && 'path' in a)
  )
    refuse("A phone can't attach the computer's files by their path.");
}

/** Git's own folder, also as Windows spells it. */
const GIT_FOLDER = /(^|[\\/])(\.git|git~\d)[ .]*([\\/:]|$)/i;

/** Git runs commands its config and hooks name, so a phone that edits files can't write there. */
function checkPaths(args: readonly unknown[]): void {
  if (args.some(arg => typeof arg === 'string' && GIT_FOLDER.test(arg)))
    refuse("A phone can't change git's own files.");
}

/** What a phone may choose for a thread it starts: not its policy, nor that nobody is there to answer. */
const START_THREAD = [
  'projectId',
  'id',
  'text',
  'attachments',
  'model',
  'effort',
  'contextLimit',
  'autoTitle',
];

/**
 * Who may make each call a host serves to other devices, when that host is the desktop app: a paired `phone`, only the
 * `computer` itself, or a phone with some arguments. A phone works with threads, files and git, and answers agents. What
 * stays at the computer is what would run something there unasked or outlast the phone's access: keys, MCP servers,
 * mods, skills, bots, folders, terminals and Full access.
 *
 * It isn't a wall around a stolen phone, which can still ask an agent for a command and approve it, in the thread for
 * all to see. A call added to the contract doesn't compile until it's decided here.
 */
const CALLS: Readonly<
  Record<Exclude<InvokeName, LocalInvokeName>, 'phone' | 'computer' | Check>
> = {
  getSettings: 'phone',
  updateSettings: ([update]) =>
    refuseUnless(
      onlyHas(update, ['favoriteModels', 'autoPullDefaultBranch', 'policy']) &&
        !fullAccess(update),
    ),
  getCatalog: 'phone',
  refreshCatalog: 'phone',
  getProviders: 'phone',
  addCredential: 'computer',
  updateCredential: 'computer',
  removeCredential: 'computer',
  testCredential: 'computer',
  discoverCredentialModels: 'computer',
  testModelKey: 'computer',
  addModels: 'computer',
  // The picker's own controls; the rest says which key and endpoint a model connects with.
  updateModel: ([, update]) =>
    refuseUnless(onlyHas(update, ['effort', 'fast', 'contextLimit'])),
  removeModel: 'computer',
  selectModel: 'phone',
  settings: ([request]) => refuseUnless(allowedSettings(request)),
  getWorkspace: 'phone',
  getWorkspaceChanges: 'phone',
  createProject: 'computer',
  createPersonalProject: 'computer',
  updateProject: 'computer',
  deleteProject: 'computer',
  moveProject: 'phone',
  moveThreadToGroup: 'phone',
  moveWorktreesToGroup: 'phone',
  reorderWorkspaceGroups: 'phone',
  workspaceGroupImpact: 'phone',
  deleteWorkspaceGroup: 'phone',
  saveWorkspaceGroup: 'phone',
  newThread: 'phone',
  createReviewThread: 'phone',
  openThread: 'phone',
  openOverview: 'phone',
  openBoard: 'phone',
  prefetchThread: 'phone',
  coverThread: 'phone',
  renameThread: 'phone',
  pinThread: 'phone',
  deleteThread: 'phone',
  forkThread: 'phone',
  rewindThread: 'phone',
  prepareThreadExport: 'phone',
  readThreadExport: 'phone',
  discardThreadExport: 'phone',
  importThread: 'computer',
  discardThreadImport: 'computer',
  archiveThreads: 'phone',
  getSession: 'phone',
  threadEventsSince: 'phone',
  getEarlierThreadEvents: 'phone',
  searchThreads: 'phone',
  listProjectThreads: 'phone',
  send: ([msg], pending) => checkMessage(msg, pending),
  sendMessage: ([message]) => checkAttachments(message),
  queueMessage: ([message]) => checkAttachments(message),
  queuedMessage: 'phone',
  setBotQueuePaused: 'phone',
  setThreadActivity: 'phone',
  askBtw: 'phone',
  cancelBtw: 'phone',
  sendToThread: ([, msg], pending) => checkMessage(msg, pending),
  messageThread: ([, message]) => checkAttachments(message),
  startThread: ([input]) => {
    refuseUnless(onlyHas(input, START_THREAD));
    checkAttachments(input);
  },
  markThreadsRead: 'phone',
  listBots: 'phone',
  saveBot: 'computer',
  deleteBot: 'computer',
  moveBot: 'computer',
  muteBot: 'phone',
  runBotRoutine: 'phone',
  listThreadRoutines: 'phone',
  saveThreadRoutine: 'phone',
  removeThreadRoutine: 'phone',
  runThreadRoutine: 'phone',
  draftBot: 'computer',
  botActivity: 'phone',
  botPace: 'phone',
  sendToBoard: 'phone',
  moveBoardCard: 'phone',
  approveBoardCard: 'phone',
  removeFromBoard: 'phone',
  updateBoardConfig: 'computer',
  enableBoard: 'computer',
  deleteBoard: 'computer',
  listScratchpadPads: 'phone',
  getScratchpadPad: 'phone',
  upsertScratchpadPad: 'phone',
  deleteScratchpadPad: 'phone',
  readScratchpadEntries: 'phone',
  upsertScratchpadEntry: 'phone',
  appendScratchpadEntry: 'phone',
  deleteScratchpadEntry: 'phone',
  attachmentPreview: 'phone',
  attachmentImage: 'phone',
  stagePendingPage: 'phone',
  stagePendingFile: 'phone',
  attachmentText: 'phone',
  getThreadContext: 'phone',
  getAgentTranscript: 'phone',
  getCodeGuide: 'phone',
  getReview: 'phone',
  saveReview: 'phone',
  generateReviewGuide: 'phone',
  startAgentReview: 'phone',
  stopAgentReview: 'phone',
  askReview: 'phone',
  listProjectArtifacts: 'phone',
  getFileDiff: 'phone',
  getFileDiffs: 'phone',
  getGitState: 'phone',
  commitChanges: 'phone',
  getSharedChanges: 'phone',
  stageForAgent: 'phone',
  pushChanges: 'phone',
  pullChanges: 'phone',
  discardChanges: 'phone',
  getBranchLog: 'phone',
  getStagedChanges: 'phone',
  getUnstagedChanges: 'phone',
  stagePaths: 'phone',
  unstagePaths: 'phone',
  commitStaged: 'phone',
  suggestCommitMessage: 'phone',
  getBranchPr: 'phone',
  postPrReview: 'phone',
  getWorktreeStatus: 'phone',
  getWorktreePrs: 'phone',
  getProjectIssues: 'phone',
  setThreadIssue: 'phone',
  listRecentIssues: 'phone',
  projectTicketPlan: 'phone',
  validateProjectTicket: 'phone',
  projectCatchUp: 'phone',
  discoverProjectMemory: 'phone',
  cancelProjectDiscovery: 'phone',
  saveDiscoveredMemory: 'phone',
  dismissDiscoveredMemory: 'phone',
  replyProjectQuestions: 'phone',
  startProjectTask: 'phone',
  launchProjectTickets: 'phone',
  groupLinearIssues: 'phone',
  createWorktree: 'phone',
  listLocalBranches: 'phone',
  listBranches: 'phone',
  listPullRequests: 'phone',
  fetchBranches: 'phone',
  listOutsideWorktrees: 'phone',
  importWorktrees: 'computer',
  deleteOutsideWorktrees: 'computer',
  checkoutLocal: 'phone',
  renameWorktree: 'phone',
  reorderWorktrees: 'phone',
  swapWithLocal: 'phone',
  syncWorktree: 'phone',
  syncCurrent: 'phone',
  pullCurrent: 'phone',
  checkDefaultBranch: 'phone',
  gitJob: 'phone',
  mergeWorktree: 'phone',
  mergeCurrent: 'phone',
  cloudSecretCandidates: 'phone',
  setupCloud: 'computer',
  setCloudSecretFiles: 'computer',
  resetCloud: 'computer',
  sendWorktreeToCloud: 'phone',
  openCloudWorktreeLocally: 'phone',
  cloudPreviewUrl: 'phone',
  removeWorktree: 'phone',
  getConflicts: 'phone',
  resolveConflict: 'phone',
  finishConflicts: 'phone',
  abortConflicts: 'phone',
  mcp: ([request]) =>
    refuseUnless(
      (request as {type?: unknown} | undefined)?.type === 'mcp.list',
    ),
  mcpCatalog: 'phone',
  skills: 'phone',
  skillSources: 'phone',
  inspectSkillRepo: 'computer',
  addSkillSource: 'computer',
  updateSkillSource: 'computer',
  removeSkillSource: 'computer',
  syncSkillSource: 'computer',
  dismissDetectedSkillSource: 'computer',
  memoryFind: 'phone',
  memoryScopes: 'phone',
  memoryProposals: 'phone',
  memoryProposal: 'phone',
  memoryApprove: 'phone',
  memoryReject: 'phone',
  memoryApply: 'phone',
  memoryHistory: 'phone',
  memoryRevert: 'phone',
  memoryLearned: 'phone',
  memoryUndo: 'phone',
  memoryNotRelevant: 'phone',
  memoryThreadNotes: 'phone',
  memoryCleanup: 'phone',
  findFile: 'phone',
  listComments: 'phone',
  editComments: 'phone',
  readFile: 'phone',
  // A file's text may name the folder; only its path matters.
  saveFile: ([path]) => checkPaths([path]),
  saveFileAsset: ([path]) => checkPaths([path]),
  listDir: 'phone',
  searchCode: 'phone',
  searchFiles: 'phone',
  warmFileSearch: 'phone',
  createEntry: checkPaths,
  renamePath: checkPaths,
  duplicatePath: checkPaths,
  deletePath: checkPaths,
  getUsage: 'phone',
  getUsageHourly: 'phone',
  getViewState: 'phone',
  setViewState: 'phone',
  getTabs: 'computer',
  openTerminalTab: 'computer',
  restartTab: 'computer',
  renameTab: 'computer',
  closeTab: 'computer',
  adoptTabs: 'computer',
  terminalSnapshot: 'computer',
  terminalWrite: 'computer',
  terminalResize: 'computer',
  terminalClear: 'computer',
  getChecks: 'phone',
  getCheckLog: 'phone',
  createPullRequest: 'phone',
  suggestPullRequest: 'phone',
  replyToPrComment: 'phone',
  resolvePrThread: 'phone',
  postPrComment: 'phone',
  editPrComment: 'phone',
  deletePrComment: 'phone',
  todosSnapshot: 'phone',
  todosSync: 'phone',
  todosCreate: 'phone',
  todosUpdate: 'phone',
  todosDelete: 'phone',
  todosRunInLoop: 'phone',
  todosReply: 'phone',
  todosMoveThread: 'phone',
  todosUnlinkThread: 'phone',
  todosPostComment: 'phone',
  todosUpdateSource: 'computer',
  linkPreview: 'phone',
  voiceRealtimeConnect: 'phone',
  voiceRealtimeSession: 'phone',
  modsList: 'phone',
  modsRefresh: 'computer',
  modsRetry: 'computer',
  modsSetEnabled: 'computer',
  modsApprove: 'computer',
  modsSetGroup: 'computer',
  modsSetSecrets: 'computer',
  modsSetSettings: 'computer',
  modsPromptRespond: 'phone',
  modsRemove: 'computer',
  modsSetPaused: 'computer',
  modsCreateGroup: 'computer',
  modsRenameGroup: 'computer',
  modsDeleteGroup: 'computer',
  modsSetGroupEnabled: 'computer',
  modsOpenFolder: 'computer',
  modsExport: 'computer',
  modsOpenImport: 'computer',
  modsApplyImport: 'computer',
  modsDiscardImport: 'computer',
  modsRpc: 'phone',
  modsUiList: 'phone',
  modsUiRender: 'phone',
  modsUiAction: 'phone',
  modsReportUiError: 'phone',
  previewFeedbackReport: 'phone',
  submitFeedback: 'phone',
  requestInterview: 'phone',
};

/** Throws when a phone may not make this call, before anything on the host changes. */
export function checkPhoneCall(
  name: string,
  args: readonly unknown[],
  pending: PendingApproval,
): void {
  const who = Object.hasOwn(CALLS, name)
    ? CALLS[name as keyof typeof CALLS]
    : 'computer';

  if (who === 'computer') refuse();
  if (typeof who === 'function') who(args, pending);
}
