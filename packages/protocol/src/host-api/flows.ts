import {z} from 'zod';

import {Id} from './inputs.ts';

/**
 * A project's opt-in to flows, kept with its board. Cards sent to the board while it's on are tracked by a durable
 * work item; ones already on the board stay on the legacy path, and tracked ones stay tracked once it's off.
 */
export const WorkspaceFlowSettings = z.object({
  enabled: z.boolean(),
  /** Nothing new starts for the project's items while set; what already runs carries on. */
  paused: z.boolean().optional(),
  /** Goes up whenever the stages change. Items keep the version they started with. */
  version: z.number().int().min(1),
});
export type WorkspaceFlowSettings = z.infer<typeof WorkspaceFlowSettings>;

/** What an attempt at a stage can end in. */
export type FlowOutcome = 'continue' | 'send-back' | 'more-evidence';

export interface FlowTransition {
  outcome: FlowOutcome;
  /** The stage it leads to; null finishes the item. */
  to: string | null;
  /** `worker`: the agent's own report is enough. `person`: only a person can choose it. A person can choose either. */
  decidedBy: 'worker' | 'person';
}

export interface FlowStage {
  id: string;
  name: string;
  prompt: string;
  transitions: FlowTransition[];
  /** Attempts agents may start by themselves before a person has to say so. */
  maxAttempts: number;
}

/** One version of a project's flow. An item keeps a copy, so editing the board never changes work in progress. */
export interface FlowDefinition {
  version: number;
  stages: FlowStage[];
}

export interface FlowReviewer {
  botId: string;
  name: string;
  /** `removed`: it stopped reviewing this stage before it answered. Never the same as having checked the work. */
  status: 'pending' | 'checked' | 'failed' | 'removed';
  feedback?: string;
  at?: number;
}

export interface FlowReview {
  phase: 'waiting' | 'checked';
  reviewers: FlowReviewer[];
}

/** One go at a stage. Every retry is a new attempt, so a result always belongs to the work it was about. */
export interface FlowAttempt {
  id: string;
  stageId: string;
  /** Which attempt at this stage it is, from 1. */
  number: number;
  cause: 'created' | 'entered' | 'sent-back' | 'more-evidence' | 'moved';
  fromStageId?: string;
  /** Why it was sent back, or what evidence was missing. */
  reason?: string;
  startedAt: number;
  endedAt?: number;
  review?: FlowReview;
  /** Reviews of this attempt that arrived once it was over: kept, never acted on. */
  lateReviews?: {
    botId: string;
    name: string;
    at: number;
    feedback?: string;
  }[];
}

export interface FlowChoice {
  id: string;
  outcome: FlowOutcome;
  to: string | null;
}

/** A question only a person can answer, with the choices that are allowed. */
export interface FlowRequest {
  id: string;
  attemptId: string;
  stageId: string;
  /** `gate`: the stage needs a person's OK. `limit`: agents used up their attempts at the stage they want to go to. */
  kind: 'gate' | 'limit';
  choices: FlowChoice[];
  /** Why the agent wants to send the work back, for a `limit`. */
  reason?: string;
  openedAt: number;
}

export type FlowActor = {kind: 'person'} | {kind: 'worker'; threadId: string};

export interface FlowDecision {
  id: string;
  /** The client's id for the command, so a retry after a timeout gets the first answer. */
  commandId?: string;
  /** The item's revision the decision was made on. */
  revision: number;
  flowVersion: number;
  attemptId: string;
  requestId?: string;
  outcome: FlowOutcome;
  from: string;
  to: string | null;
  /** Where it left the item. */
  status: FlowItemStatus;
  actor: FlowActor;
  /** A person moved the card outside what the flow asked. */
  override?: true;
  reason?: string;
  at: number;
}

/**
 * Something the host still has to do for an item, saved with the decision that caused it. `sent` means it was handed
 * over; after a restart the thread's own history says whether it arrived.
 */
export interface FlowAction {
  id: string;
  kind: 'stage-prompt' | 'request-review' | 'check-in';
  attemptId: string;
  state: 'pending' | 'sent';
  tries: number;
  /** The bots to ask, for a `request-review`. */
  botIds?: string[];
}

export type FlowItemStatus = 'working' | 'waiting' | 'done' | 'cancelled';

/** A piece of work going through a flow. It's the record of where the work stands; the board card only shows it. */
export interface FlowItem {
  id: string;
  workspaceId: string;
  threadId: string;
  /** The host that runs it: another computer on the same account shows it but never acts on it. */
  hostId: string;
  title: string;
  /** What the user asked for, when the card was made on the board. */
  objective?: string;
  flow: FlowDefinition;
  stageId: string;
  status: FlowItemStatus;
  /** Goes up with every change; a decision names the one it was made on. */
  revision: number;
  attempt: FlowAttempt;
  request?: FlowRequest;
  actions: FlowAction[];
  paused?: boolean;
  /** Why nothing is happening although something should be. */
  problem?: string;
  createdAt: number;
  updatedAt: number;
}

/** What a board card shows of the item behind it. */
export interface FlowCardState {
  itemId: string;
  revision: number;
  attempt: number;
  request?: Pick<FlowRequest, 'id' | 'kind' | 'choices'>;
  paused?: boolean;
  problem?: string;
}

const CommandId = z.string().min(8).max(200);
const Reason = z.string().trim().max(2000).optional();
const Revision = z.number().int().min(1);

export const ConfigureFlowInput = z.object({
  workspaceId: Id,
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
});
export type ConfigureFlowInput = z.infer<typeof ConfigureFlowInput>;

/** Answers an item's open question. */
export const DecideFlowInput = z.object({
  itemId: Id,
  requestId: Id,
  expectedRevision: Revision,
  choiceId: z.string().min(1).max(100),
  reason: Reason,
  commandId: CommandId,
});
export type DecideFlowInput = z.infer<typeof DecideFlowInput>;

/** Moves an item by hand, whatever its flow says. Recorded as an override. */
export const MoveFlowItemInput = z.object({
  itemId: Id,
  expectedRevision: Revision,
  toStageId: z.string().trim().min(1).max(60),
  reason: Reason,
  commandId: CommandId,
});
export type MoveFlowItemInput = z.infer<typeof MoveFlowItemInput>;

export const PauseFlowItemInput = z.object({itemId: Id, paused: z.boolean()});
export type PauseFlowItemInput = z.infer<typeof PauseFlowItemInput>;

export const RetryFlowItemInput = z.object({itemId: Id});
export type RetryFlowItemInput = z.infer<typeof RetryFlowItemInput>;

export interface FlowDecisionResult {
  itemId: string;
  revision: number;
  stageId: string;
  status: FlowItemStatus;
}
