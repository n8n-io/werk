import {canonicalStringify} from '../../shared/canonical-stringify.ts';
import {
  EDIT_FILE,
  LIST_FILES,
  MULTI_EDIT,
  READ_FILE,
  READ_HISTORY,
  SEARCH,
} from '../../shared/tool-names.ts';
import type {ToolResultMeta} from '../../shared/tool-result.ts';

/** Built-in inspection tools that only read without changing workspace state. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  READ_FILE,
  SEARCH,
  LIST_FILES,
  READ_HISTORY,
]);

/** Fallback when `read_file` metadata isn't available; see `read-file.ts`. */
const DEFAULT_READ_LINES = 2000;

/** A single tool call from a step, as seen by the guard. */
export interface StepCall {
  tool: string;
  input: unknown;
  /** Optional structured result metadata (e.g. actual line range returned by `read_file`). */
  meta?: ToolResultMeta;
}

/** Tuning thresholds for the read-loop / no-progress circuit breaker. */
export interface ReadLoopOptions {
  /** Consecutive read-only steps before nudging the model to act. */
  warnAfterSteps?: number;
  /** Consecutive read-only steps before pausing the turn. */
  stopAfterSteps?: number;
  /** Re-reads of lines already read (or repeats of the same search) in the streak before nudging. */
  warnAfterRepeats?: number;
  /** Re-reads of lines already read (or repeats of the same search) in the streak before pausing. */
  stopAfterRepeats?: number;
  /** Consecutive steps repeating the same non-read tool call (or no-op edits) before nudging. */
  warnAfterCallRepeats?: number;
  /** Consecutive steps repeating the same non-read tool call (or no-op edits) before pausing. */
  stopAfterCallRepeats?: number;
}

/**
 * Steps are a loose backstop: reading 60 different things in a row is unusual but can be real work. Repeats are the
 * sign of a loop, as paging through a long file never reads the same lines twice.
 */
const READ_LOOP_DEFAULTS = {
  warnAfterSteps: 40,
  stopAfterSteps: 80,
  warnAfterRepeats: 4,
  stopAfterRepeats: 8,
  warnAfterCallRepeats: 3,
  stopAfterCallRepeats: 6,
} as const satisfies Required<ReadLoopOptions>;

export type ReadLoopAction =
  | {kind: 'ok'}
  | {kind: 'warn'; message: string}
  | {kind: 'stop'; reason: string};

type Range = readonly [number, number];
interface SeenRange {
  range: Range;
  /** Content hash when known (e.g. from `run_script` `scriptRead`); a changed hash means the file changed. */
  hash?: string;
}

function isReadOnlyCall(call: StepCall): boolean {
  return (
    READ_TOOLS.has(call.tool) ||
    (call.tool === 'run_script' && call.meta?.readOnly === true)
  );
}

/**
 * Tracks loop patterns within a single turn and trips when the agent is stuck without making progress:
 * - consecutive read-only steps or re-reading lines / repeating searches already done;
 * - repeating the exact same non-read tool call (or alternating between two calls), or consecutive no-op edits.
 */
export class ReadLoopGuard {
  private readonly opts: Required<ReadLoopOptions>;
  private readOnlySteps = 0;
  /** Line ranges read per file in this streak. */
  private ranges = new Map<string, SeenRange[]>();
  /** Re-reads per file path, or per search, in this streak. */
  private repeats = new Map<string, number>();
  private searches = new Set<string>();
  private warned = false;
  /** Recent serialized step signatures across all tool types (used to detect A-A-A and A-B-A-B loops). */
  private recentSteps: string[] = [];
  private repeatCallStreak = 0;
  private noopEditStreak = 0;
  private repeatWarned = false;

  constructor(opts: ReadLoopOptions = {}) {
    this.opts = {...READ_LOOP_DEFAULTS, ...opts};
  }

  /** Clears the current streak (e.g. when a user steers the turn). */
  reset(): void {
    this.resetReadStreak();
    this.resetRepeatStreak();
  }

  private resetReadStreak(): void {
    this.readOnlySteps = 0;
    this.ranges.clear();
    this.repeats.clear();
    this.searches.clear();
    this.warned = false;
  }

  private resetRepeatStreak(): void {
    this.recentSteps = [];
    this.repeatCallStreak = 0;
    this.noopEditStreak = 0;
    this.repeatWarned = false;
  }

  /**
   * Records one step's tool calls and returns whether the loop looks healthy, should inject a warning note, or should
   * pause the turn.
   */
  record(calls: readonly StepCall[]): ReadLoopAction {
    if (calls.length === 0) return {kind: 'ok'};

    // Unified step-signature streak across ALL tool types so alternating read/non-read loops cannot bypass either guard.
    const sig = stepSignature(calls);
    const len = this.recentSteps.length;
    const repeated =
      (len >= 1 && this.recentSteps[len - 1] === sig) ||
      (len >= 2 && this.recentSteps[len - 2] === sig);

    this.recentSteps.push(sig);
    if (this.recentSteps.length > 4) this.recentSteps.shift();

    if (repeated) {
      this.repeatCallStreak++;
    } else {
      this.repeatCallStreak = 0;
    }

    let readAction: ReadLoopAction = {kind: 'ok'};

    if (calls.every(isReadOnlyCall)) {
      this.noopEditStreak = 0;
      readAction = this.recordReadStep(calls);
    } else if (calls.every(isNoopEdit)) {
      this.noopEditStreak++;
    } else {
      this.noopEditStreak = 0;
      this.resetReadStreak();
    }

    const repeatAction = this.evaluateRepeat(calls);

    if (readAction.kind === 'stop') return readAction;
    if (repeatAction.kind === 'stop') return repeatAction;
    if (readAction.kind === 'warn') return readAction;
    if (repeatAction.kind === 'warn') return repeatAction;

    return {kind: 'ok'};
  }

  private evaluateRepeat(calls: readonly StepCall[]): ReadLoopAction {
    const count = Math.max(this.noopEditStreak, this.repeatCallStreak);

    if (count === 0) {
      this.repeatWarned = false;

      return {kind: 'ok'};
    }

    const firstCall = calls[0];
    const toolLabel =
      calls.length === 1 && firstCall ? firstCall.tool : 'the same tool calls';

    const isNoop = this.noopEditStreak >= this.repeatCallStreak;

    if (count >= this.opts.stopAfterCallRepeats) {
      const reason = isNoop
        ? `Paused: the agent attempted ${this.noopEditStreak} no-op edits in a row without changing any file. Continue to let it keep going, or send a message to steer it.`
        : `Paused: the agent repeated ${toolLabel} ${this.repeatCallStreak + 1} times in a row without making progress. Continue to let it keep going, or send a message to steer it.`;

      return {kind: 'stop', reason};
    }

    if (!this.repeatWarned && count >= this.opts.warnAfterCallRepeats) {
      this.repeatWarned = true;

      if (calls.length === 1 && firstCall?.meta?.scriptRead) {
        return {
          kind: 'warn',
          message:
            'This script has read the same file content again. Stop repeating this read. Use the previous result, read a different part of the file, or reply to the user. The turn will pause if you continue.',
        };
      }

      const message = isNoop
        ? `You have made ${this.noopEditStreak} consecutive no-op edits where old_string and new_string were identical. Stop repeating edits that change nothing, inspect the current file state, and either make a real change or reply to the user. The turn will pause for the user if this continues.`
        : `You have repeated ${toolLabel} ${this.repeatCallStreak + 1} times in a row with the same inputs. Stop repeating the same call and either try a different approach or reply to the user. The turn will pause for the user if this continues.`;

      return {kind: 'warn', message};
    }

    return {kind: 'ok'};
  }

  private recordReadStep(calls: readonly StepCall[]): ReadLoopAction {
    this.readOnlySteps++;
    for (const call of calls) this.track(call);

    const top = this.mostRepeated();
    const repeats = top?.count ?? 0;

    if (
      this.readOnlySteps >= this.opts.stopAfterSteps ||
      repeats >= this.opts.stopAfterRepeats
    ) {
      return {kind: 'stop', reason: this.stopReason(top)};
    }

    if (
      !this.warned &&
      (this.readOnlySteps >= this.opts.warnAfterSteps ||
        repeats >= this.opts.warnAfterRepeats)
    ) {
      this.warned = true;

      return {kind: 'warn', message: this.warnMessage(top)};
    }

    return {kind: 'ok'};
  }

  private recordFileRead(path: string, range: Range, hash?: string): void {
    const seen = this.ranges.get(path) ?? [];
    const overlap = seen.find(r => mostlyRead(range, r.range));

    if (overlap) {
      // If both reads carry content hashes and they differ, the file changed externally (not a stale re-read).
      if (
        hash !== undefined &&
        overlap.hash !== undefined &&
        hash !== overlap.hash
      ) {
        overlap.hash = hash;

        return;
      }

      this.bump(path);
    }

    seen.push({range, ...(hash !== undefined ? {hash} : {})});
    this.ranges.set(path, seen);
  }

  private track(call: StepCall): void {
    if (call.tool === 'run_script') {
      const scriptRead = call.meta?.scriptRead;
      const scriptSearches = call.meta?.scriptSearches;

      if (scriptSearches?.length) {
        for (const searchKey of scriptSearches) {
          const key = `search ${searchKey}`;
          if (this.searches.has(key)) this.bump(key);
          this.searches.add(key);
        }
      }

      for (const step of call.meta?.scriptSteps ?? []) {
        if (!step.subject) continue;

        if (step.tool === READ_FILE) {
          if (scriptRead?.path !== step.subject) continue;
          const start = scriptRead.startLine;
          const count =
            step.count !== undefined && step.count > 0
              ? step.count
              : DEFAULT_READ_LINES;

          this.recordFileRead(
            step.subject,
            [start, start + count - 1],
            scriptRead.hash,
          );
        } else if (step.tool === SEARCH && !scriptSearches?.length) {
          const key = `search ${step.subject}`;
          if (this.searches.has(key)) this.bump(key);
          this.searches.add(key);
        }
      }

      return;
    }

    if (call.tool === READ_FILE) {
      const read = call.meta?.readRange
        ? {
            path: call.meta.readRange.path,
            range: [
              call.meta.readRange.startLine,
              call.meta.readRange.endLine,
            ] as Range,
          }
        : readFileRange(call.input);

      if (!read) return;
      this.recordFileRead(read.path, read.range);

      return;
    }

    if (call.tool === SEARCH) {
      const key = `search ${canonicalStringify(call.input ?? {})}`;
      if (this.searches.has(key)) this.bump(key);
      this.searches.add(key);
    }
  }

  private bump(key: string): void {
    this.repeats.set(key, (this.repeats.get(key) ?? 0) + 1);
  }

  private mostRepeated(): {key: string; count: number} | undefined {
    let best: {key: string; count: number} | undefined;

    for (const [key, count] of this.repeats) {
      if (!best || count > best.count) best = {key, count};
    }

    return best;
  }

  private repeated(top: {key: string; count: number} | undefined): string {
    if (!top || top.count < this.opts.warnAfterRepeats) return '';

    return top.key.startsWith('search ')
      ? ` You have run the same search ${top.count + 1} times.`
      : ` You have re-read lines of \`${top.key}\` you already read ${top.count} times.`;
  }

  private warnMessage(top: {key: string; count: number} | undefined): string {
    return (
      `You have spent ${this.readOnlySteps} consecutive steps only reading or searching without editing files, running commands, or answering the user.${this.repeated(top)} ` +
      'What you read earlier in this turn is still true: stop re-reading and either make your next edit or action now, or report your findings to the user. The turn will pause for the user if this continues.'
    );
  }

  private stopReason(top: {key: string; count: number} | undefined): string {
    const what =
      top && top.count >= this.opts.stopAfterRepeats
        ? top.key.startsWith('search ')
          ? `ran the same search ${top.count + 1} times`
          : `re-read parts of ${top.key} ${top.count} times`
        : `read for ${this.readOnlySteps} steps in a row`;

    return `Paused: the agent ${what} without editing, running anything or replying. Continue to let it keep going, or send a message to steer it.`;
  }
}

/** The file and 1-based line range a `read_file` call reads. */
function readFileRange(
  input: unknown,
): {path: string; range: Range} | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const {path, offset, limit} = input as {
    path?: unknown;
    offset?: unknown;
    limit?: unknown;
  };

  if (typeof path !== 'string' || path.length === 0) return undefined;
  const start = typeof offset === 'number' && offset > 0 ? offset : 1;
  const count =
    typeof limit === 'number' && limit > 0 ? limit : DEFAULT_READ_LINES;

  return {path, range: [start, start + count - 1]};
}

/** At least half of `next` was read before in `seen`; pages that share a few lines at their edges don't count. */
function mostlyRead(next: Range, seen: Range): boolean {
  const shared = Math.min(next[1], seen[1]) - Math.max(next[0], seen[0]) + 1;

  return shared > 0 && shared * 2 >= next[1] - next[0] + 1;
}

/** Whether a tool call is an edit whose replacement text is identical to the text it replaces. */
function isNoopEdit(call: StepCall): boolean {
  if (!call.input || typeof call.input !== 'object') return false;

  if (call.tool === EDIT_FILE) {
    const {old_string, new_string} = call.input as {
      old_string?: unknown;
      new_string?: unknown;
    };

    return typeof old_string === 'string' && old_string === new_string;
  }

  if (call.tool === MULTI_EDIT) {
    const {edits} = call.input as {edits?: unknown};

    return (
      Array.isArray(edits) &&
      edits.length > 0 &&
      edits.every(
        e =>
          e &&
          typeof e === 'object' &&
          typeof (e as {old_string?: unknown}).old_string === 'string' &&
          (e as {old_string?: unknown}).old_string ===
            (e as {new_string?: unknown}).new_string,
      )
    );
  }

  return false;
}

function stepSignature(calls: readonly StepCall[]): string {
  // A new title can repeat a read. The same script can use state to read the next page.
  return canonicalStringify(
    calls.map(({tool, input, meta}) => [tool, meta?.scriptRead ?? input]),
  );
}
