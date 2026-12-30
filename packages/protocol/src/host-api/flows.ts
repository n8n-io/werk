import {z} from 'zod';

import type {TurnStatus} from '../index.ts';
import type {StageTools} from './board.ts';
import {Id} from './inputs.ts';

/** A model that answers a gate's question too, so its judgement can be compared with the person's. */
export const FlowEvaluatorSettings = z.object({
  enabled: z.boolean(),
  /** The model it runs on; the card's own when left out. */
  modelId: z.string().min(1).max(200).optional(),
  /** Evaluations it may make in a day. Past it, questions go without one. */
  dailyLimit: z.number().int().min(1).max(500),
});
export type FlowEvaluatorSettings = z.infer<typeof FlowEvaluatorSettings>;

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
  evaluator: FlowEvaluatorSettings.optional(),
});
export type WorkspaceFlowSettings = z.infer<typeof WorkspaceFlowSettings>;

/** What an attempt at a stage can end in. `go-on`: the user worked on it themselves, and the agent finishes the stage. */
export type FlowOutcome = 'continue' | 'send-back' | 'more-evidence' | 'go-on';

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
  /** What it could use when the work started; what the board says today goes first, while it still has the stage. */
  tools?: StageTools;
  /** The commands to run before moving on. As with `tools`, what the board says today goes first. */
  checks?: string[];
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
  /**
   * `checked` only when it said so: a turn that ended without an answer isn't one. `removed`: it stopped reviewing this
   * stage before it answered. `skipped`: a person went on without it. Neither is the same as having checked the work.
   */
  status: 'pending' | 'checked' | 'failed' | 'removed' | 'skipped';
  /** What it found, once it `checked` the work. */
  verdict?: 'pass' | 'changes';
  feedback?: string;
  /** Why it has no answer, for one that `failed`. */
  problem?: string;
  /** It ended a turn without an answer and was asked for one again. */
  reminded?: true;
  at?: number;
}

/** What a stage bot says about the work it was asked to look at. `unable`: it couldn't look at it properly. */
export const FlowVerdict = z.enum(['pass', 'changes', 'unable']);
export type FlowVerdict = z.infer<typeof FlowVerdict>;

export interface FlowReview {
  phase: 'waiting' | 'checked';
  reviewers: FlowReviewer[];
}

/** One of a stage's commands, as n8n Werk ran it. */
export interface FlowCheckResult {
  command: string;
  ok: boolean;
  /** Null when it was stopped, at its time limit say. */
  exitCode: number | null;
  ms: number;
  timedOut?: true;
  /** The end of what it printed, for one that failed. */
  output?: string;
}

/** How a stage's commands went on what an attempt left. n8n Werk ran them, so none of this is the agent's word. */
export interface FlowChecks {
  state: 'passed' | 'failed';
  /** How often they ran without passing, this time included: the agent gets a few goes at fixing them. */
  round: number;
  at: number;
  /** What the files were when they ran. A pass holds for these files only. */
  files: string;
  /** The turn whose work they ran on: the seq of its end. */
  turn: number;
  results: FlowCheckResult[];
}

/** One go at a stage. Every retry is a new attempt, so a result always belongs to the work it was about. */
export interface FlowAttempt {
  id: string;
  stageId: string;
  /** Which attempt at this stage it is, from 1. */
  number: number;
  cause:
    | 'created'
    | 'entered'
    | 'sent-back'
    | 'more-evidence'
    | 'moved'
    | 'handed-back';
  fromStageId?: string;
  /** Why it was sent back, or what evidence was missing. */
  reason?: string;
  startedAt: number;
  endedAt?: number;
  /** The user worked on this one themselves. */
  yours?: true;
  /** What the agent asks approval for, in full, as the person gets to read it: the email, the post, or what changed. */
  handIn?: string;
  /** What a person approved for this attempt to act on: the `handIn` of the one before, word for word. */
  approved?: string;
  /** What a person said when they let the work go on to this one. It counts over what they approved. */
  note?: string;
  /** The agent is done and wants to move on; it does once the stage's checks pass. */
  moving?: {to: string | null; reason?: string};
  checks?: FlowChecks;
  /** The agent stopped without moving the card, and was told once that it has to. */
  reminded?: true;
  review?: FlowReview;
  /** How the agent's last turn on it ended. Missing while the first one hasn't. */
  lastTurn?: {status: TurnStatus; at: number; error?: string};
  /** Reviews of this attempt that arrived once it was over: kept, never acted on. */
  lateReviews?: {
    botId: string;
    name: string;
    at: number;
    verdict?: FlowVerdict;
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
  /** What there is to decide a `gate` on; missing until the agent's turn is over. */
  evidenceId?: string;
}

/**
 * What a gate's question was about, frozen when the agent's turn ended. It says where everything is and what it was
 * (git trees, hashes, a turn's number), and keeps no copy of the code, the files or the conversation.
 */
export interface FlowEvidence {
  id: string;
  attemptId: string;
  at: number;
  /** Changes when anything it stands for does, committed or not. */
  fingerprint: string;
  /** The turn that ended with it: the seq of its last event. */
  turn: number;
  repos: {key: string; head: string; base: string; tree: string}[];
  /** Changed files, with their lines; null for a binary one. */
  files: {path: string; added: number | null; removed: number | null}[];
  /** How many files changed, when `files` leaves some out. */
  fileCount: number;
  /** What the agent saved as proof in the thread's pages folder. */
  proof: {path: string; size: number; hash: string}[];
  /** Files that differ from what the person last looked at; missing when there's nothing to compare with. */
  changed?: string[];
  /** The commands n8n Werk ran on the work, all of which passed. Missing when the stage has none. */
  checks?: string[];
  /** What isn't there or couldn't be read, in plain words. */
  missing: string[];
}

/** The evaluator's answer to a question. It never changes the item, and nobody sees it before the person decides. */
export interface FlowEvaluation {
  id: string;
  evidenceId: string;
  flowVersion: number;
  modelId: string;
  modelName: string;
  /** Goes up when the evaluator's instructions change: answers under different ones aren't counted together. */
  promptVersion: number;
  /** `skipped`: over the day's limit. `stopped`: turned off, or the work changed under it. */
  status: 'running' | 'done' | 'failed' | 'stopped' | 'skipped';
  startedAt: number;
  finishedAt?: number;
  choiceId?: string;
  rationale?: string;
  /** What it says is missing. */
  gaps?: string[];
  /** The files and proof it says it relied on, each one that's really in the evidence. */
  reliedOn?: string[];
  error?: string;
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
  /** What the person had in front of them. */
  evidenceId?: string;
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
  /**
   * `nudge`: the agent stopped without finishing the stage, and the user wants it to go on. `remind`: it stopped
   * without moving the card, and nobody else would. `run-checks`: stays until they have an outcome.
   */
  kind:
    | 'stage-prompt'
    | 'request-review'
    | 'check-in'
    | 'nudge'
    | 'remind'
    | 'run-checks'
    | 'checks-failed';
  attemptId: string;
  state: 'pending' | 'sent';
  tries: number;
  /** The bots to ask, for a `request-review`. */
  botIds?: string[];
  /** They were asked before and never answered. */
  again?: true;
}

export type FlowItemStatus = 'working' | 'waiting' | 'done' | 'cancelled';

/** The mod that sent a piece of work, for work the user didn't put on the board themselves. */
export interface FlowOrigin {
  modId: string;
  /** The mod's name at the time. */
  name: string;
  /** What the mod knows the work by, an issue's number say. It can send each one once. */
  key?: string;
}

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
  origin?: FlowOrigin;
  flow: FlowDefinition;
  stageId: string;
  status: FlowItemStatus;
  /** Goes up with every change; a decision names the one it was made on. */
  revision: number;
  attempt: FlowAttempt;
  request?: FlowRequest;
  actions: FlowAction[];
  paused?: boolean;
  /** The user is working on it themselves: nothing is sent to its thread, and its agent can't move it. */
  yours?: boolean;
  /** Why nothing is happening although something should be. */
  problem?: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * What a tracked card is doing right now. Worked out from the threads, bots and queues each time it's shown, never
 * saved, so it can't say that something is going on when nothing is.
 */
export interface FlowStanding {
  /**
   * `checking`: the stage's own commands are running. `reviewing`: a stage bot is looking at it. `waiting`: something else goes first, and it goes on by itself.
   * `needs-you`: a question is open. `yours`: the user took it over. `stopped`: nothing happens until someone does
   * something.
   */
  state:
    | 'working'
    | 'checking'
    | 'reviewing'
    | 'waiting'
    | 'needs-you'
    | 'yours'
    | 'paused'
    | 'stopped';
  /** What's going on, in a sentence. Left out when the state says it all. */
  text?: string;
  /** The conversation it's about, when that isn't the card's own. */
  threadId?: string;
  /** When it goes on by itself, if it's waiting for a time. */
  at?: number;
  /** Its reviewers can be left out: they're why it stopped. */
  canSkipReview?: true;
}

/** What a board card shows of the item behind it. */
export interface FlowCardState {
  itemId: string;
  revision: number;
  attempt: number;
  request?: Pick<FlowRequest, 'id' | 'kind' | 'choices' | 'evidenceId'>;
  paused?: boolean;
  yours?: boolean;
  problem?: string;
  /** Missing on cards last saved by an older version. */
  route?: FlowRoute;
  /** Added when the card is shown. */
  now?: FlowStanding;
}

/** The stages around the one a card is in, on the route it started with rather than on today's board. */
export interface FlowRoute {
  next?: {id: string; name: string};
  back?: {id: string; name: string};
  /** Going on needs the user's OK. */
  gated: boolean;
}

const CommandId = z.string().min(8).max(200);
const Reason = z.string().trim().max(2000).optional();
const Revision = z.number().int().min(1);

export const ConfigureFlowInput = z.object({
  workspaceId: Id,
  enabled: z.boolean().optional(),
  paused: z.boolean().optional(),
  evaluator: FlowEvaluatorSettings.optional(),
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

/** The user works on an item themselves, in its thread. */
export const TakeOverFlowItemInput = z.object({itemId: Id});
export type TakeOverFlowItemInput = z.infer<typeof TakeOverFlowItemInput>;

/** The user is done with an item they took over. */
export const HandBackFlowItemInput = z.object({
  itemId: Id,
  expectedRevision: Revision,
  /** Where it goes on: the stage it's in lets the agent finish that one, and null means all of it is done. */
  toStageId: z.string().trim().min(1).max(60).nullable(),
  /** What the agent should know. */
  reason: Reason,
  commandId: CommandId,
});
export type HandBackFlowItemInput = z.infer<typeof HandBackFlowItemInput>;

export const RetryFlowItemInput = z.object({itemId: Id});
export type RetryFlowItemInput = z.infer<typeof RetryFlowItemInput>;

/** Goes on without the reviewers that have no answer. */
export const SkipFlowReviewInput = z.object({
  itemId: Id,
  expectedRevision: Revision,
});
export type SkipFlowReviewInput = z.infer<typeof SkipFlowReviewInput>;

export interface FlowDecisionResult {
  itemId: string;
  revision: number;
  stageId: string;
  status: FlowItemStatus;
}

/** A decision a person made at a gate, next to what the evaluator said on the same evidence. */
export interface FlowComparison {
  itemId: string;
  threadId: string;
  title: string;
  decision: FlowDecision;
  /** The stages as the item knows them, for naming where each answer led. */
  stages: {id: string; name: string}[];
  /** `none`: there's no answer to compare with; `evaluation` says why when one was asked for. */
  result: 'agreed' | 'differed' | 'pending' | 'none';
  evaluation?: FlowEvaluation;
}

/** Comparisons that can be counted together: the same flow, model and instructions. */
export interface FlowCohort {
  modelName: string;
  promptVersion: number;
  flowVersion: number;
  compared: number;
  agreed: number;
  /** The person held the work back and the evaluator would have moved it on: the ones to look at. */
  wouldHaveMovedOn: number;
  /** The other way round. */
  wouldHaveHeld: number;
}

export interface FlowComparisons {
  /** Decisions people made at gates, with evidence. */
  decided: number;
  /** Those with no answer to compare: the evaluator was off, failed, was stopped, or over its limit. */
  without: number;
  cohorts: FlowCohort[];
  /** Newest first. */
  rows: FlowComparison[];
}

/** Everything a person needs to decide on a card, and what happened to it so far. */
export interface FlowItemView {
  item: Pick<
    FlowItem,
    | 'id'
    | 'threadId'
    | 'title'
    | 'objective'
    | 'origin'
    | 'stageId'
    | 'status'
    | 'revision'
    | 'attempt'
    | 'request'
  >;
  stages: {id: string; name: string}[];
  /** What the open question is about. `said` is the agent's last message, read from the thread. */
  evidence?: FlowEvidence & {said: string};
  /** An evaluator answers this question too. Whether it's done, or what it said, isn't told until it's decided. */
  evaluated: boolean;
  /** Attempts that are over, oldest first. */
  attempts: FlowAttempt[];
  decisions: FlowDecision[];
  comparisons: FlowComparison[];
}
