import type {
  ApprovalPolicy,
  CoreEvent,
  MessageIntent,
  TurnStatus,
  Usage,
} from '@n8n-werk/protocol';
import type {LanguageModel, ModelMessage, ToolResultPart} from 'ai';

import type {Jobs} from '../../execution/jobs.ts';
import type {Sandbox} from '../../execution/sandbox.ts';
import type {NoteSource} from '../../intelligence/context/notes.ts';
import type {AgentRole} from '../../intelligence/context/system-prompt.ts';
import type {ModelHarness} from '../../intelligence/models/harness/harness.ts';
import type {ProviderOptions} from '../../intelligence/models/model-config.ts';
import type {Tools} from '../capabilities/tools/registry.ts';
import type {ToolNamespace} from '../capabilities/tools/tool-catalog.ts';
import type {AskedQuestion} from '../policy/approval-flow.ts';

/**
 * The conversation as it changed since the last checkpoint: `messages` replace the history from index `at` on (see
 * `applyCheckpoint`). It almost always only grows, so `at` is usually where the last checkpoint ended. `pending` holds the
 * results already in for the calls of a model reply still being worked through; it replaces the previous checkpoint's, and
 * is empty once the step's results are in `messages`.
 */
export interface Checkpoint {
  at: number;
  messages: ModelMessage[];
  pending: ToolResultPart[];
  /** Actual model calls when pausing for approval, including retries. */
  modelCallCount?: number;
}

/** A turn that hasn't ended, as its saved steps tell it: enough to go on with it in another process. */
export interface OpenTurn {
  startedAt: number;
  intent?: MessageIntent;
  usage: Usage;
  /** Loop steps made so far. */
  steps: number;
  /** Actual model calls; older logs only recorded steps. */
  modelCallCount?: number;
  /** Results already in for the last reply's calls. */
  pending: ToolResultPart[];
  /** The calls of the last reply that the transcript shows as started. */
  started: string[];
  /** What the last reply's calls asked the user, with the answers so far. */
  asked: AskedQuestion[];
  /** Questions only the process that asked them could take an answer to, and it's gone. */
  lost?: string[];
}

/** How a turn ended, for hosts that run one and wait for it, such as a subagent's parent. */
export interface TurnResult {
  status: TurnStatus;
  /** The final reply's text. */
  text: string;
  usage: Usage;
  durationMs: number;
  error?: string;
}

/** A run started by a tool, such as a subagent: it runs turns and keeps its own conversation. */
export interface ChildRun {
  readonly history: readonly ModelMessage[];
  run(text: string, signal?: AbortSignal): Promise<TurnResult>;
}

/**
 * What a child run is made of. It shares the parent's ports (model, sandbox, middleware) unless told otherwise, and is
 * never allowed more than the parent: its policy is at most as permissive as the parent's.
 */
export interface ChildOptions {
  id: string;
  role: AgentRole;
  tools: Tools;
  /** Tools it looks up in a tool catalog of its own, beside `tools`; without them it has no catalog. */
  deferred?: readonly ToolNamespace[];
  maxSteps: number;
  policy?: ApprovalPolicy;
  model?: LanguageModel;
  providerOptions?: ProviderOptions;
  /** The harness for `model`; required in practice when `model` differs from the parent's. */
  modelHarness?: ModelHarness;
  /** Its context window in tokens, defaulting to the parent's effective window. */
  contextWindow?: number;
  sandbox?: Sandbox;
  /** Child-scoped background commands, owned by the caller and stopped when the child finishes. */
  jobs?: Jobs;
  cacheKey?: string;
  history?: ModelMessage[];
  firstSeq?: number;
  /** Notes it gets between steps beside its session's own, e.g. that its time is nearly up. */
  notes?: readonly NoteSource[];
  onEvent: (event: CoreEvent) => void;
  onCheckpoint?: (checkpoint: Checkpoint) => void;
}

/** Starts a child run on the engine that runs the calling tool. */
export type Spawn = (opts: ChildOptions) => ChildRun;
