import type {
  Attachment,
  ContextBreakdown,
  CoreEvent,
  McpUpdateCard,
  MessageIntent,
  PendingAction,
  PermissionRule,
  RecalledEntry,
  StepUsage,
  ScriptStep,
  ToolFileEdit,
  TurnRuntime,
  TurnStatus,
  Usage,
} from '@n8n-loop/protocol';

/** Cap tool output stored in renderer state so massive command/read dumps don't pin megabytes per turn. */
const MAX_TOOL_OUTPUT_CHARS = 128 * 1024;

/** A subagent's work as its parent's transcript shows it: on the `spawn_agent` call that runs it. */
export interface AgentInfo {
  /** The thread it works for, where its transcript is saved. */
  threadId: string;
  agentId: string;
  agent: string;
  description: string;
  task: string;
  resumed: boolean;
  status: 'running' | TurnStatus;
  /** Its tool calls, in the order they started. */
  tools: {
    id: string;
    tool: string;
    subject?: string;
    status: 'running' | 'ok' | 'error';
    summary?: string;
  }[];
  steps: StepUsage[];
  /** How long its run took, once it finished. */
  durationMs?: number;
  /** The model it ran on, by name; absent for subagents recorded before it was. */
  model?: string;
}

/** A command left running in the background, on the `run_command` call that started it. */
export interface JobInfo {
  id: string;
  state: 'running' | 'exited' | 'stopped' | 'ended';
  /** When it started, in ms since the epoch: the row's clock counts from it, so it's right after a reload. */
  startedAt: number;
  endedAt?: number;
  exitCode?: number | null;
  stoppedBy?: 'user' | 'agent';
  /** The agent is waiting for it. */
  waiting: boolean;
  /** What it printed: streamed while it runs; after a reload, the end of it that came with its ending. */
  output: string;
  /** How many characters of output streamed in all, counting what was cut from the start; absent when it didn't stream. */
  streamed?: number;
  logFile?: string;
}

export type Item =
  | {
      kind: 'user';
      id: string;
      text: string;
      threadId: string;
      attachments: Attachment[];
      /** Set when the app wrote the message for the user, e.g. asking the agent to commit. */
      intent?: MessageIntent;
      /** Sent to steer a running turn, so it's part of that turn rather than the start of one. */
      steered?: boolean;
      /** Set when the user edited a past message and rewound the thread from this turn. */
      edited?: true;
      /** The model and effort this turn switched to, when they differ from the thread's previous stamped turn. */
      switchedTo?: {model: string; effort: string | null};
    }
  | {
      kind: 'assistant';
      id: string;
      text: string;
      /** A quick reply to a message sent while the agent was busy (`turn.replied`); the agent's next words start anew. */
      quick?: true;
    }
  | {
      kind: 'tool';
      id: string;
      tool: string;
      input: unknown;
      output: string;
      /**
       * How many characters of output streamed in all, counting what was cut from the start, so a terminal showing it
       * can write only what's new even after the start was cut. Absent until it streams.
       */
      streamed?: number;
      status: 'running' | 'ok' | 'error';
      /** When the call started, in ms since the epoch. Absent in threads saved before it was recorded. */
      startedAt?: number;
      summary?: string;
      /** The model is still writing the call; it hasn't run yet. */
      writing?: boolean;
      /** The user stopped the turn while the call ran, so it never finished rather than failed. */
      stopped?: boolean;
      /** The subagent a `spawn_agent` call runs. */
      agent?: AgentInfo;
      /** The command a `run_command` call left running in the background. */
      job?: JobInfo;
      /** File edits made inside a compound tool such as `run_script`, in order. */
      fileEdits?: ToolFileEdit[];
      scriptSteps?: ScriptStep[];
    }
  | {
      kind: 'approval';
      id: string;
      /** The tool call waiting for it. */
      callId?: string;
      /** What was asked, or what was approved when the user changed it. */
      action: PendingAction;
      status: 'pending' | 'approved' | 'rejected';
      /** Nobody answered it in time in a run nobody watched (a bot's routine), so its call was skipped. */
      expired?: boolean;
      /** Rules the user can save with the approval so the agent doesn't ask again. */
      suggest?: PermissionRule[];
    }
  | {
      kind: 'notice';
      id: string;
      tone: 'info' | 'error';
      text: string;
      /** Offers to continue the interrupted turn; only on the latest turn, while nothing came after it. */
      resumable?: boolean;
      /** The turn paused at the step limit or in a read loop; offers Continue like a stopped turn. */
      paused?: boolean;
      /** The interrupted turn was picked up with Continue; derived from events, so it survives reloads. */
      resumed?: boolean;
      /**
       * The turn stopped because the conversation outgrew the context window. `offer` while it can still be continued
       * from observations: only on the latest turn, while nothing came after it.
       */
      contextFull?: {offer: boolean};
      /** The provider rejected the model's API key. `offer` while a new key can still retry it: only on the latest turn. */
      /** `resolved` once a later reply came through, so the key works now; it's derived from events, so it survives reloads. */
      authFailed?: {offer: boolean; resolved?: boolean};
      /** The turn failed in the place the thread runs (its cloud sandbox), not in the model. */
      sandboxFailed?: boolean;
      /** The provider applied a safety safeguard (blocked, rerouted, or the model reported a safety limit). */
      safety?: {kind: 'blocked' | 'rerouted' | 'held-back'; reason?: string};
      /**
       * The turn failed in the model call. `offer` while it can still be continued: only on the latest turn, while nothing
       * came after it; `resumed` once it was, derived from events, so it survives reloads.
       */
      turnFailed?: {offer: boolean; resumed?: boolean};
      /** Passive update delivered by an active MCP thread follow. */
      mcpUpdate?: true | McpUpdateCard;
    }
  /** Observational memory changed the agent's context: shown as a divider. */
  | {
      kind: 'memory';
      id: string;
      phase: 'observing' | 'observed' | 'resumed' | 'failed';
      /** Continued from observations to fit the context window, rather than because the cache expired. */
      limit?: boolean;
      reflected?: boolean;
      tokensBefore?: number;
      tokensAfter?: number;
      /** When `failed`, why. */
      error?: string;
      /** When `failed`, whether an automatic retry is scheduled before the next turn. */
      retrying?: boolean;
      /** When `observing`, a turn too full to go on is waiting for it. */
      forced?: boolean;
    }
  /** Marks the end of a turn; its items fold into a "Worked for…" block. */
  | {
      kind: 'turn-end';
      id: string;
      durationMs?: number;
      steps: StepUsage[];
      /** When the turn finished, in ms since the epoch. Absent in threads saved before turn start times were recorded. */
      at?: number;
      /** Long-term memory entries brought up for the agent during the turn, in the order they were. */
      recalled?: RecalledEntry[];
      /** The user stopped it: it has no closing reply, so its work stays in view rather than folding away. */
      stopped?: boolean;
    };

/** Answers an approval; `revised` carries the action as the user changed it, for actions that allow it. */
export type Answer = (
  requestId: string,
  approved: boolean,
  note?: string,
  revised?: PendingAction,
  remember?: PermissionRule[],
) => Promise<void>;

/** What the agent is stopped on, waiting for the user: questions to answer, something to approve, or nothing. */
export function awaitingUser(
  items: readonly Item[],
): 'answers' | 'approval' | null {
  const pending = items.findLast(
    i => i.kind === 'approval' && i.status === 'pending',
  );

  if (pending?.kind !== 'approval') return null;

  return pending.action.kind === 'question' ? 'answers' : 'approval';
}

export interface ModelStatus {
  phase: 'waiting' | 'retrying';
  attempt: number;
  maxAttempts: number;
  reason?: string;
  delayMs?: number;
  at: number;
}

export interface Transcript {
  items: Item[];
  running: boolean;
  /** Transient model call status (e.g. retrying after a 503), shown beside the working label while active. */
  modelStatus?: ModelStatus;
  /** Token totals for the whole chat. */
  usage: Usage;
  /** Usage of the most recent finished turn. */
  lastTurn: Usage | null;
  /** Tokens the conversation currently occupies in the context window. */
  contextTokens: number;
  /** What fills that window. Null for threads saved before the breakdown existed. */
  contextBreakdown: ContextBreakdown | null;
  /** Every model call in the thread, for pricing it. Older threads lack these. */
  steps: StepUsage[];
  /** The model calls of the running turn. */
  turnSteps: StepUsage[];
  /** Long-term memory entries brought up for the agent in the running turn. */
  turnRecalled?: RecalledEntry[];
  /** When the running or latest turn started, in ms since the epoch, if known. */
  turnStartedAt?: number;
  /** How the latest stamped turn ran; later turns note where their model or effort changed from it. */
  runtime?: TurnRuntime;
}

export type Action =
  /** Replaces the transcript with one rebuilt from a thread's saved events. */
  | {type: 'load'; events: CoreEvent[]}
  | {type: 'restore'; transcript: Transcript}
  | {type: 'event'; event: CoreEvent}
  /** Events that arrived within one frame, applied together so a fast stream renders once per frame. */
  | {type: 'events'; events: CoreEvent[]}
  | {type: 'error'; text: string};

export const emptyTranscript: Transcript = {
  items: [],
  running: false,
  usage: {inputTokens: 0, outputTokens: 0},
  lastTurn: null,
  contextTokens: 0,
  contextBreakdown: null,
  steps: [],
  turnSteps: [],
};

let nextId = 0;
const localId = () => `local-${nextId++}`;

const MAX_TOOL_OUTPUT = 50_000;

/**
 * A streaming tool's output with `chunk` added, cut back to MAX_TOOL_OUTPUT only once it's twice that. Cutting on every
 * chunk would copy it whole each time and change its start, which makes the command's terminal redraw from scratch
 * every frame instead of writing only what's new.
 */
function appendOutput(output: string, chunk: string): string {
  const next = output + chunk;

  return next.length > 2 * MAX_TOOL_OUTPUT
    ? next.slice(-MAX_TOOL_OUTPUT)
    : next;
}

/**
 * Per-batch mutable arrays and indices kept while `applyBatch` runs, so loading a thread of thousands of events is
 * linear instead of quadratic. Only the batch's own in-between states hold these arrays, so later events in the batch
 * mutate them in place rather than copying or rescanning the whole transcript on every turn and tool call.
 */
interface BatchState {
  items: Item[] | null;
  steps: StepUsage[] | null;
  turnSteps: StepUsage[] | null;
  byId: Map<string, number>;
  openOffers: Set<number>;
  unresolvedAuth: Set<number>;
  openPending: Set<number>;
}

let batch: BatchState | null = null;

function isOpenOffer(item: Item): boolean {
  return (
    item.kind === 'notice' &&
    Boolean(
      item.resumable ||
      item.contextFull?.offer ||
      item.turnFailed?.offer ||
      item.authFailed?.offer,
    )
  );
}

function isUnresolvedAuth(item: Item): boolean {
  return (
    item.kind === 'notice' &&
    Boolean(item.authFailed && !item.authFailed.resolved)
  );
}

function isOpenPending(item: Item): boolean {
  return (
    (item.kind === 'approval' && item.status === 'pending') ||
    (item.kind === 'tool' &&
      (item.status === 'running' || item.agent?.status === 'running'))
  );
}

function trackBatchItem(b: BatchState, index: number, item: Item): void {
  if (item.kind === 'tool' || item.kind === 'approval')
    b.byId.set(item.id, index);

  if (isOpenOffer(item)) b.openOffers.add(index);
  else b.openOffers.delete(index);

  if (isUnresolvedAuth(item)) b.unresolvedAuth.add(index);
  else b.unresolvedAuth.delete(index);

  if (isOpenPending(item)) b.openPending.add(index);
  else b.openPending.delete(index);
}

function rebuildBatchIndex(b: BatchState, items: readonly Item[]): void {
  b.byId.clear();
  b.openOffers.clear();
  b.unresolvedAuth.clear();
  b.openPending.clear();
  for (let i = 0; i < items.length; i++) trackBatchItem(b, i, items[i]!);
}

/** Applies events in order; the item and step lists are copied at most once, however many events change them. */
function applyBatch(state: Transcript, events: CoreEvent[]): Transcript {
  const merged = coalesce(events);
  if (merged.length < 2) return merged.reduce(applyEvent, state);

  const b: BatchState = {
    items: null,
    steps: null,
    turnSteps: null,
    byId: new Map(),
    openOffers: new Set(),
    unresolvedAuth: new Set(),
    openPending: new Set(),
  };

  if (state.items.length > 0) rebuildBatchIndex(b, state.items);
  batch = b;

  try {
    return merged.reduce(applyEvent, state);
  } finally {
    batch = null;
  }
}

/**
 * The ids of one item list's tool calls, so checking whether a call is already shown doesn't scan the whole list: it
 * did for every call that started, which was most of the time spent loading a long thread. Kept for the last list
 * asked about, and carried over to copies of it and to calls added to it; any other list builds its own when asked.
 */
let toolIds: {items: Item[]; ids: Set<string>} | null = null;

/** Whether `items` has a tool call with this id. */
function hasTool(items: Item[], id: string): boolean {
  if (batch) {
    const idx = batch.byId.get(id);

    return idx !== undefined && items[idx]?.kind === 'tool';
  }

  if (toolIds?.items !== items) {
    const ids = new Set<string>();
    for (const item of items) if (item.kind === 'tool') ids.add(item.id);
    toolIds = {items, ids};
  }

  return toolIds.ids.has(id);
}

/** `items` to change: itself when the running batch made it and no one else has seen it, otherwise a copy. */
function own(items: Item[]): Item[] {
  if (batch && items === batch.items) return items;
  const copy = items.slice();
  if (batch) batch.items = copy;
  // The copy has the same calls; changes made to it in place never add or remove one except through `append`.
  if (toolIds?.items === items) toolIds.items = copy;

  return copy;
}

/** `items` with `item` added at the end, copied or not as `own` decides. */
function append(items: Item[], item: Item): Item[] {
  const next = own(items);
  const idx = next.length;
  next.push(item);
  if (batch) trackBatchItem(batch, idx, item);
  if (item.kind === 'tool' && toolIds?.items === next) toolIds.ids.add(item.id);

  return next;
}

function appendStep(
  steps: StepUsage[],
  step: StepUsage,
  kind: 'steps' | 'turnSteps',
): StepUsage[] {
  if (!batch) return [...steps, step];
  const owned = batch[kind];

  if (steps === owned) {
    steps.push(step);

    return steps;
  }

  const copy = steps.slice();
  copy.push(step);
  batch[kind] = copy;

  return copy;
}

export function reduce(state: Transcript, action: Action): Transcript {
  switch (action.type) {
    case 'restore':
      return action.transcript;
    case 'load':
      return applyBatch(emptyTranscript, action.events);
    case 'error':
      return {
        ...state,
        running: false,
        items: [
          ...state.items,
          {
            kind: 'notice',
            id: localId(),
            tone: 'error',
            text: action.text,
            // A missing or rejected key gets the same fixable card as a failed turn.
            ...(isAuthError(action.text) && {authFailed: {offer: true}}),
          },
        ],
      };
    case 'event':
      return applyEvent(state, action.event);
    case 'events':
      return applyBatch(state, action.events);
  }
}

/**
 * Joins runs of streamed text into one event: back-to-back reply deltas, and back-to-back output chunks of the same
 * call. Each applied event copies the item list, so a frame of 40 tokens (or a saved thread of thousands) would copy it
 * 40 times; joined, it's once per run.
 */
function coalesce(events: CoreEvent[]): CoreEvent[] {
  if (events.length < 2) return events;
  const out: CoreEvent[] = [];

  for (const e of events) {
    const prev = out.at(-1);

    if (
      prev?.type === 'assistant.delta' &&
      e.type === 'assistant.delta' &&
      prev.sessionId === e.sessionId
    ) {
      out[out.length - 1] = {...e, text: prev.text + e.text};
    } else if (
      prev?.type === 'tool.output' &&
      e.type === 'tool.output' &&
      prev.callId === e.callId
    ) {
      out[out.length - 1] = {...e, chunk: prev.chunk + e.chunk};
    } else out.push(e);
  }

  return out;
}

function applyEvent(state: Transcript, e: CoreEvent): Transcript {
  switch (e.type) {
    case 'turn.started': {
      const prev = state.runtime;
      const next = e.runtime;
      const switched =
        prev &&
        next &&
        (prev.model.id !== next.model.id || prev.effort !== next.effort);

      const closeOffer = (item: Item): Item =>
        item.kind === 'notice' &&
        (item.resumable ||
          item.contextFull?.offer ||
          item.turnFailed?.offer ||
          item.authFailed?.offer)
          ? {
              ...item,
              resumable: false,
              ...(item.resumable &&
                e.intent?.kind === 'resume' &&
                e.intent.after !== 'context-full' && {resumed: true}),
              ...(item.contextFull && {contextFull: {offer: false}}),
              ...(item.turnFailed && {
                turnFailed: {
                  offer: false,
                  resumed:
                    item.turnFailed.offer &&
                    e.intent?.kind === 'resume' &&
                    e.intent.after === 'failed',
                },
              }),
              ...(item.authFailed && {
                authFailed: {...item.authFailed, offer: false},
              }),
            }
          : item;

      const userItem: Item = {
        kind: 'user',
        id: localId(),
        text: e.text,
        threadId: e.sessionId,
        attachments: e.attachments ?? [],
        intent: e.intent,
        ...(e.edited && {edited: true}),
        ...(switched && {
          switchedTo: {model: next.model.name, effort: next.effort},
        }),
      };

      const items = own(state.items);

      // A new turn takes over from an interrupted or full one, so it can't be continued any more.
      if (batch) {
        for (const i of batch.openOffers) {
          const item = items[i];
          if (!item) continue;
          const updated = closeOffer(item);
          items[i] = updated;
          trackBatchItem(batch, i, updated);
        }
      } else {
        for (let i = 0; i < items.length; i++) items[i] = closeOffer(items[i]!);
      }

      const idx = items.length;
      items.push(userItem);
      if (batch) trackBatchItem(batch, idx, userItem);

      return {
        ...state,
        running: true,
        modelStatus: undefined,
        turnSteps: [],
        turnRecalled: undefined,
        turnStartedAt: e.at,
        runtime: next ?? prev,
        items,
      };
    }

    case 'turn.steered':
      return {
        ...state,
        items: append(state.items, {
          kind: 'user',
          id: localId(),
          text: e.text,
          threadId: e.sessionId,
          attachments: e.attachments ?? [],
          ...(e.intent && {intent: e.intent}),
          steered: true,
        }),
      };

    // A chat's quick answer to that message, written while the agent was busy: the agent's own words.
    case 'turn.replied':
      return {
        ...state,
        items: append(state.items, {
          kind: 'assistant',
          id: localId(),
          text: e.text,
          quick: true,
        }),
      };

    case 'mcp.update': {
      const id = `mcp-update:${e.key}`;
      if (state.items.some(item => item.id === id)) return state;

      return {
        ...state,
        items: append(state.items, {
          kind: 'notice',
          id,
          tone: 'info',
          text: e.message,
          mcpUpdate: e.card ?? true,
        }),
      };
    }

    // Shown with the turn once it ends (see `turn-end`), not as a row: it says what the agent was given, not what
    // it did.
    case 'memory.recalled':
      return {
        ...state,
        turnRecalled: [
          ...(state.turnRecalled ?? []),
          ...e.entries.filter(
            x => !state.turnRecalled?.some(have => have.id === x.id),
          ),
        ],
      };

    case 'memory.updated': {
      const item: Item = {
        kind: 'memory',
        id: localId(),
        phase: e.phase,
        ...(e.reason === 'limit' && {limit: true}),
        ...(e.reflected !== undefined && {reflected: e.reflected}),
        ...(e.tokensBefore !== undefined && {tokensBefore: e.tokensBefore}),
        ...(e.tokensAfter !== undefined && {tokensAfter: e.tokensAfter}),
        ...(e.error && {error: e.error}),
        ...(e.retrying && {retrying: true}),
        ...(e.forced && {forced: true}),
      };

      const items = own(state.items);
      // Writing finished (or failed): the "writing" divider becomes the result, a failure included, so it shows.
      const writing = items.findLastIndex(
        i => i.kind === 'memory' && i.phase === 'observing',
      );

      if (e.phase !== 'observing' && e.phase !== 'resumed' && writing !== -1) {
        items[writing] = {...item, id: items[writing]!.id};

        return {...state, items};
      }

      // Retrying a failed save right after it failed: replace the failure in place so the chip flips back to "Saving memory…".
      const failedAt = items.findLastIndex(
        i => i.kind === 'memory' && i.phase === 'failed',
      );

      if (
        e.phase === 'observing' &&
        failedAt !== -1 &&
        failedAt === items.length - 1
      ) {
        items[failedAt] = {...item, id: items[failedAt]!.id};

        return {...state, items};
      }

      if (e.phase === 'failed') return state;
      // The context changed before the user's message was sent, so the divider goes above it; mid-turn, it goes where
      // the turn is now.
      const user = items.findLastIndex(i => i.kind === 'user' && !i.steered);
      const at =
        e.phase === 'resumed' && !e.midTurn && user !== -1
          ? user
          : items.length;

      // Continuing right after the observations were updated: the update's divider becomes this one, in place, so the
      // two read as one line and nothing below shifts.
      const before = items[at - 1];

      if (
        e.phase === 'resumed' &&
        before?.kind === 'memory' &&
        before.phase === 'observed'
      ) {
        items[at - 1] = {...item, id: before.id};
      } else {
        items.splice(at, 0, item);
        if (batch && at < items.length - 1) rebuildBatchIndex(batch, items);
      }

      return {...state, items};
    }

    case 'model.status':
      return {
        ...state,
        modelStatus: {
          phase: e.phase,
          attempt: e.attempt,
          maxAttempts: e.maxAttempts,
          ...(e.reason && {reason: e.reason}),
          ...(e.delayMs !== undefined && {delayMs: e.delayMs}),
          at: e.at,
        },
      };

    case 'safety.notice': {
      const items = own(state.items);
      const item: Item = {
        kind: 'notice',
        id: localId(),
        tone: e.kind === 'blocked' ? 'error' : 'info',
        text: e.message,
        safety: {kind: e.kind, ...(e.reason ? {reason: e.reason} : {})},
      };

      const idx = items.length;
      items.push(item);
      if (batch) trackBatchItem(batch, idx, item);

      return {...state, modelStatus: undefined, items};
    }

    case 'assistant.delta': {
      const last = state.items.at(-1);

      if (last?.kind === 'assistant' && !last.quick) {
        const items = own(state.items);
        items[items.length - 1] = {...last, text: last.text + e.text};

        return {...state, modelStatus: undefined, items};
      }

      const items = own(state.items);

      // A reply means the provider accepted the key, so earlier key errors show as fixed.
      if (batch) {
        for (const i of batch.unresolvedAuth) {
          const item = items[i];

          if (
            item?.kind === 'notice' &&
            item.authFailed &&
            !item.authFailed.resolved
          ) {
            const updated: Item = {
              ...item,
              authFailed: {...item.authFailed, resolved: true},
            };

            items[i] = updated;
            trackBatchItem(batch, i, updated);
          }
        }
      } else {
        items.forEach((item, i) => {
          if (
            item.kind === 'notice' &&
            item.authFailed &&
            !item.authFailed.resolved
          )
            items[i] = {
              ...item,
              authFailed: {...item.authFailed, resolved: true},
            };
        });
      }

      items.push({kind: 'assistant', id: localId(), text: e.text});

      return {...state, modelStatus: undefined, items};
    }

    case 'tool.started': {
      const writing = !('input' in e);
      // A call shown while it was being written gets its input, and its final name, when it runs.
      if (hasTool(state.items, e.callId))
        return {
          ...update(state, e.callId, item =>
            item.kind === 'tool' && !writing
              ? {
                  ...item,
                  tool: e.tool,
                  input: e.input,
                  writing: undefined,
                  ...(item.startedAt === undefined &&
                    e.at !== undefined && {startedAt: e.at}),
                }
              : item,
          ),
          modelStatus: undefined,
        };

      return {
        ...state,
        modelStatus: undefined,
        items: append(state.items, {
          kind: 'tool',
          id: e.callId,
          tool: e.tool,
          input: e.input,
          output: '',
          status: 'running',
          ...(e.at !== undefined && {startedAt: e.at}),
          ...(writing && {writing: true}),
        }),
      };
    }

    case 'tool.output':
      return update(state, e.callId, item =>
        item.kind !== 'tool'
          ? item
          : item.job
            ? {
                ...item,
                job: {
                  ...item.job,
                  output: appendOutput(item.job.output, e.chunk),
                  streamed:
                    (item.job.streamed ?? item.job.output.length) +
                    e.chunk.length,
                },
              }
            : item.status !== 'running'
              ? item
              : {
                  ...item,
                  output: appendOutput(item.output, e.chunk),
                  streamed:
                    (item.streamed ?? item.output.length) + e.chunk.length,
                },
      );

    case 'job.updated':
      return update(state, e.callId, item => {
        if (item.kind !== 'tool') return item;
        // It starts with what its call streamed before returning; the call's result replaces that output.
        const output = item.job?.output ?? item.output;
        const streamed = item.job ? item.job.streamed : item.streamed;
        const tail = e.output ?? '';
        const kept = tail.length <= output.length;

        return {
          ...item,
          job: {
            id: e.jobId,
            state: e.state,
            startedAt: e.startedAt,
            waiting:
              e.state === 'running' &&
              (e.waiting ?? item.job?.waiting ?? false),
            // Streamed output is lost from saved threads; the ending's tail stands in for it then.
            output: kept ? output : tail,
            ...(kept && streamed !== undefined && {streamed}),
            ...(e.endedAt !== undefined && {endedAt: e.endedAt}),
            ...(e.exitCode !== undefined && {exitCode: e.exitCode}),
            ...(e.stoppedBy && {stoppedBy: e.stoppedBy}),
            ...((e.logFile ?? item.job?.logFile) && {
              logFile: e.logFile ?? item.job?.logFile,
            }),
          },
        };
      });

    case 'tool.finished':
      return update(state, e.callId, item => {
        if (item.kind !== 'tool') return item;
        const raw = e.output ?? item.output;
        const output =
          raw && raw.length > MAX_TOOL_OUTPUT_CHARS
            ? `${raw.slice(0, MAX_TOOL_OUTPUT_CHARS)}\n… [output truncated for display]`
            : raw;

        return {
          ...item,
          status: e.ok ? 'ok' : 'error',
          summary: e.summary,
          output,
          // A call stopped or rejected while still being written never gets a tool.started with input, so it
          // stops reading as "Writing…" once it's finished.
          writing: undefined,
          ...(e.fileEdits?.length ? {fileEdits: e.fileEdits} : {}),
          ...(e.scriptSteps?.length ? {scriptSteps: e.scriptSteps} : {}),
        };
      });

    case 'context.updated':
      return {
        ...state,
        contextTokens: e.contextTokens,
        contextBreakdown: e.breakdown ?? null,
        ...(e.step
          ? {
              steps: appendStep(state.steps, e.step, 'steps'),
              turnSteps: appendStep(state.turnSteps, e.step, 'turnSteps'),
            }
          : {}),
      };

    case 'approval.request':
      return {
        ...state,
        items: append(state.items, {
          kind: 'approval',
          id: e.requestId,
          callId: e.callId,
          action: e.action,
          status: 'pending',
          ...(e.suggest?.length ? {suggest: e.suggest} : {}),
        }),
      };

    // Only threads, worktrees and bots it made or changed get their card; other changes that ran without asking stay
    // tool calls.
    case 'approval.granted':
      return e.action.kind === 'app' &&
        (e.action.proposal.domain === 'thread' ||
          e.action.proposal.domain === 'worktree' ||
          e.action.proposal.domain === 'bot')
        ? {
            ...state,
            items: append(state.items, {
              kind: 'approval',
              id: `granted-${e.callId}`,
              callId: e.callId,
              action: e.action,
              status: 'approved',
            }),
          }
        : state;

    case 'approval.resolved':
      return update(state, e.requestId, item =>
        item.kind === 'approval'
          ? {
              ...item,
              status: e.approved ? 'approved' : 'rejected',
              action: e.action ?? item.action,
              ...(e.expired && {expired: true}),
            }
          : item,
      );

    case 'agent.started':
      return update(state, e.callId, item =>
        item.kind === 'tool'
          ? {
              ...item,
              agent: {
                threadId: e.sessionId,
                agentId: e.agentId,
                agent: e.agent,
                description: e.description,
                task: e.task,
                resumed: e.resumed ?? false,
                ...(e.model ? {model: e.model} : {}),
                status: 'running',
                tools: [],
                steps: [],
              },
            }
          : item,
      );

    case 'agent.tool':
      return update(state, e.callId, item => {
        if (item.kind !== 'tool' || !item.agent) return item;
        const {agent} = item;
        const at = agent.tools.findIndex(t => t.id === e.toolCallId);
        const call = {
          id: e.toolCallId,
          tool: e.tool || agent.tools[at]?.tool || '',
          subject: e.subject ?? agent.tools[at]?.subject,
          status: e.status,
          summary: e.summary,
        };

        const tools =
          at === -1
            ? [...agent.tools, call]
            : agent.tools.map((t, i) => (i === at ? call : t));

        return {
          ...item,
          agent: {...agent, tools},
          ...(e.fileEdits?.length
            ? {fileEdits: [...(item.fileEdits ?? []), ...e.fileEdits]}
            : {}),
        };
      });

    case 'agent.step':
      // A subagent's calls cost money like the thread's own, but don't fill this thread's context.
      return {
        ...updateAgent(state, e.callId, agent => ({
          ...agent,
          steps: [...agent.steps, e.step],
        })),
        steps: appendStep(state.steps, e.step, 'steps'),
        turnSteps: appendStep(state.turnSteps, e.step, 'turnSteps'),
      };

    case 'agent.finished':
      return updateAgent(state, e.callId, agent => ({
        ...agent,
        status: e.status,
        durationMs: e.durationMs,
      }));

    case 'turn.finished': {
      if (e.withdrawn) {
        // Stopped before the agent did anything: the turn is taken back, so its message leaves the transcript.
        const start = state.items.findLastIndex(
          item => item.kind === 'user' && !item.steered,
        );

        let items = start === -1 ? state.items : state.items.slice(0, start);

        // A withdrawn resume that still hit context-full re-opens the banner's offer that turn.started closed.
        if (e.status === 'context-full') {
          const noticeAt = items.findLastIndex(
            item => item.kind === 'notice' && item.contextFull,
          );

          if (noticeAt !== -1) {
            const notice = items[noticeAt];

            if (notice?.kind === 'notice') {
              items = items.slice();
              items[noticeAt] = {
                ...notice,
                ...(e.error ? {text: e.error} : {}),
                contextFull: {offer: true},
              };
            }
          } else {
            items = [
              ...items,
              {
                kind: 'notice',
                id: localId(),
                tone: 'info',
                text:
                  e.error ??
                  "The conversation no longer fits this thread's context window.",
                contextFull: {offer: true},
              },
            ];
          }
        }

        if (batch && items !== state.items) {
          batch.items = items;
          rebuildBatchIndex(batch, items);
        }

        return {
          ...state,
          running: false,
          modelStatus: undefined,
          turnSteps: [],
          turnRecalled: undefined,
          items,
        };
      }

      const usage = {
        inputTokens: state.usage.inputTokens + e.usage.inputTokens,
        outputTokens: state.usage.outputTokens + e.usage.outputTokens,
      };

      const finishPending = (item: Item): Item => {
        if (item.kind === 'approval' && item.status === 'pending')
          return {...item, status: 'rejected'};
        if (item.kind !== 'tool') return item;
        const agent =
          item.agent?.status === 'running'
            ? {
                ...item.agent,
                status:
                  e.status === 'completed'
                    ? ('interrupted' as const)
                    : e.status,
              }
            : item.agent;

        if (item.status === 'running')
          return {
            ...item,
            status: 'error',
            agent,
            ...(e.status === 'cancelled' && {stopped: true}),
          };

        // Unchanged items keep their identity, so earlier turns' groups and rows are reused.
        return agent === item.agent ? item : {...item, agent};
      };

      // Anything still pending can no longer be answered, and nothing still running will report back.
      const items = own(state.items);

      if (batch) {
        for (const i of batch.openPending) {
          const item = items[i];
          if (!item) continue;
          const updated = finishPending(item);
          items[i] = updated;
          trackBatchItem(batch, i, updated);
        }
      } else {
        for (let i = 0; i < items.length; i++)
          items[i] = finishPending(items[i]!);
      }

      const pushItem = (item: Item) => {
        const idx = items.length;
        items.push(item);
        if (batch) trackBatchItem(batch, idx, item);
      };

      if (e.status === 'failed' && e.errorSource !== 'safety') {
        const text = e.error ?? 'The turn failed.';
        pushItem({
          kind: 'notice',
          id: localId(),
          tone: 'error',
          text,
          // A sandbox's provider refusing its key is no reason to ask for a new model key.
          ...(e.errorSource === 'sandbox'
            ? {sandboxFailed: true}
            : isAuthError(text)
              ? {authFailed: {offer: true}}
              : {turnFailed: {offer: true}}),
        });
      }

      if (e.status === 'cancelled')
        pushItem({
          kind: 'notice',
          id: localId(),
          tone: 'info',
          text: 'Stopped.',
        });

      if (e.status === 'interrupted') {
        pushItem({
          kind: 'notice',
          id: localId(),
          tone: 'info',
          text: 'Interrupted: n8n Loop closed while the agent was working. Its work up to the last finished step was saved.',
          resumable: true,
        });
      }

      if (e.status === 'step-limit') {
        pushItem({
          kind: 'notice',
          id: localId(),
          tone: 'info',
          text: e.error ?? 'Paused after reaching the step limit.',
          paused: true,
        });
      }

      if (e.status === 'context-full') {
        pushItem({
          kind: 'notice',
          id: localId(),
          tone: 'info',
          text:
            e.error ??
            "The conversation no longer fits this thread's context window.",
          contextFull: {offer: true},
        });
      }

      const at =
        state.turnStartedAt !== undefined && e.durationMs !== undefined
          ? state.turnStartedAt + e.durationMs
          : undefined;

      pushItem({
        kind: 'turn-end',
        id: localId(),
        durationMs: e.durationMs,
        steps: state.turnSteps,
        at,
        ...(state.turnRecalled?.length && {recalled: state.turnRecalled}),
        ...(e.status === 'cancelled' && {stopped: true}),
      });

      return {
        ...state,
        items,
        running: false,
        modelStatus: undefined,
        usage,
        lastTurn: e.usage,
        turnSteps: [],
        turnRecalled: undefined,
      };
    }

    // Saved threads can hold event types that have since been retired, e.g. `tools.finished`.
    default:
      return state;
  }
}

/** Whether a provider error means the API key was missing, wrong or revoked. */
export function isAuthError(text: string): boolean {
  return /api[-_ ]?key|\b401\b|unauthori[sz]ed|authentication|invalid.*(token|credential)/i.test(
    text,
  );
}

function update(
  state: Transcript,
  id: string,
  fn: (item: Item) => Item,
): Transcript {
  const i = batch
    ? (batch.byId.get(id) ?? -1)
    : state.items.findLastIndex(item => item.id === id);

  if (i === -1) return state;
  const items = own(state.items);
  const next = fn(items[i]!);
  items[i] = next;
  if (batch) trackBatchItem(batch, i, next);

  return {...state, items};
}

function updateAgent(
  state: Transcript,
  callId: string,
  fn: (agent: AgentInfo) => AgentInfo,
): Transcript {
  return update(state, callId, item =>
    item.kind === 'tool' && item.agent
      ? {...item, agent: fn(item.agent)}
      : item,
  );
}
