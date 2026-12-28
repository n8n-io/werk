import type {MemoryLabel, MemoryModel} from '@n8n-werk/core';
import type {
  CoreEvent,
  MemoryArtifact,
  MemoryDetail,
  MemoryEntry,
  MemoryProposal,
  MemoryScope,
  MemoryStore,
  PermissionRule,
} from '@n8n-werk/protocol';

import type {DocumentStorage} from '../data/storage';
import type {ProjectMemoryScopes} from '../memory/long-term-memory';

export type WatchMode = 'on' | 'shadow' | 'off';

/** Where a candidate came from: the agent's memory tool, the Observer, or one of the watch's detectors. */
export type WatchSource =
  | 'agent'
  | 'observer'
  | 'idle-review'
  | 'redirection'
  | 'fail-pass';

export interface WatchCandidate {
  source: WatchSource;
  workspaceId: string;
  threadId: string;
  /** `system` with `system` naming it: an outside system's shared memory. */
  scope: 'user' | 'workspace' | 'system';
  system?: string;
  /** Where it was read: `file:<path>`, `command:<cmd>`, `mcp:<server>[/<tool>]`, `web:<url>`, `user`. */
  from?: string;
  /** The turn it came from, 1-based. */
  turn?: number;
  text: string;
  /** `inferred` when concluded rather than seen or stated. */
  confidence: 'observed' | 'inferred';
  /** Why the source suggested it, shown on the user's card. */
  reason: string;
  /** Exact ids, versions and dates behind the summary; checked like the text. */
  details?: readonly MemoryDetail[];
  /** A saved file it comes with, e.g. a query; scanned like the text. */
  artifact?: MemoryArtifact;
  topic?: string;
  /** The entry the source means to change, when it named one (the agent's `update`). */
  entryId?: string;
}

type GuardStage = 'admission' | 'safety' | 'quality' | 'dedup' | 'policy';
/**
 * `noted`: not saved, but kept as evidence (see ./evidence): counted for the entry it restates, or held as a signal
 * until more conversations show it or the budget allows it.
 */
type WatchAction = 'saved' | 'inbox' | 'dropped' | 'noted';

export interface WatchDecision {
  at: number;
  source: WatchSource;
  threadId: string;
  text: string;
  action: WatchAction;
  stage: GuardStage;
  /** The guard that decided. */
  guard: string;
  why: string;
  /** The classifier's label, when it ran. */
  label?: MemoryLabel;
  shadow?: boolean;
  proposalId?: string;
}

/** What one guard concluded: let it through, or drop it and why. */
export type Verdict = {pass: true} | {pass: false; why: string};

export const PASS: Verdict = {pass: true};
export const drop = (why: string): Verdict => ({pass: false, why});

/** Everything a guard may look at for one candidate; built once per candidate by the watch. */
export interface GuardContext {
  candidate: WatchCandidate;
  /** The candidate's text, whitespace collapsed. */
  text: string;
  mode: WatchMode;
  memoryOn: boolean;
  /** Entries in every scope the candidate could land in, active or not. */
  entries: readonly MemoryEntry[];
  pending: readonly MemoryProposal[];
  ledger: LedgerView;
  secrets: Iterable<string>;
  /** Absent before classification, and when no model could label it. */
  label?: MemoryLabel;
  /** In how many conversations it has been seen, this one included; absent for the agent's own writes. */
  threads?: number;
}

/**
 * One check. `pre` guards are deterministic and run before the classifier, so nothing it would drop costs a model
 * call; `post` guards act on the classifier's label.
 */
export interface Guard {
  name: string;
  stage: Exclude<GuardStage, 'policy'>;
  phase: 'pre' | 'post';
  check(ctx: GuardContext): Verdict;
}

/** What the ledger tells guards; they read it but never write it. */
export interface LedgerView {
  threadCount(threadId: string): number;
  dayCount(): number;
  agentDayCount(): number;
  feedback(source: WatchSource): {approved: number; rejected: number};
  rejected(text: string): boolean;
}

/** A reason a detector wants the thread reviewed, and how soon. */
export interface ReviewRequest {
  source: Extract<WatchSource, 'idle-review' | 'redirection'>;
  delayMs: number;
  /** What happened, for the review prompt. */
  note?: string;
}

/** What a detector can do with an event: suggest facts directly, ask for a review, or nothing. */
type DetectorOutput =
  | {
      kind: 'candidates';
      candidates: Omit<WatchCandidate, 'workspaceId' | 'threadId'>[];
    }
  | {kind: 'review'; request: ReviewRequest};

/** Per-thread state a detector keeps, created by `init` and owned by the watch. */
export interface Detector<S = unknown> {
  name: string;
  init(): S;
  onEvent(event: CoreEvent, state: S): DetectorOutput | undefined;
  /** The thread was just reviewed; reset whatever led up to it. */
  reviewed?(state: S): void;
}

export type ReviewFn = typeof import('@n8n-werk/core').reviewThread;
export type ClassifyFn = typeof import('@n8n-werk/core').classifyCandidates;

export interface MemoryWatchDeps {
  dataDir: string;
  /** Where the watch keeps its state; files in the data folder when absent. */
  storage?: DocumentStorage;
  memory: MemoryStore;
  mode(): WatchMode;
  memoryOn(workspaceId: string): boolean;
  scopes(workspaceId: string): ProjectMemoryScopes;
  rules(): readonly PermissionRule[];
  /** Values the host keeps secret, so they're never remembered. */
  secrets(): Iterable<string>;
  /** The memory model for reviews and labels, or undefined when none can be called. */
  model(workspaceId: string, threadId: string | null): MemoryModel | undefined;
  projectOf(threadId: string): string | undefined;
  /** The user lets the agent's memory writes save without asking (the memory tool's setting). */
  agentSavesFreely?(): boolean;
  /** Called after a non-shadow proposal is written (auto-saved or queued in inbox). */
  onAdmitted?(event: {
    source: WatchSource;
    action: 'remember' | 'update' | 'forget';
    scopeKind: MemoryScope['kind'];
    autoSaved: boolean;
  }): void;
  /** Replace the model calls in tests. */
  review?: ReviewFn;
  classify?: ClassifyFn;
  now?: () => number;
}
