import {
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

/** `waiting` is for other attempts' installs, which run one at a time. */
export type Phase =
  | 'queued'
  | 'waiting'
  | 'setup'
  | 'agent'
  | 'grading'
  | 'done';

export interface AttemptProgress {
  name: string;
  caseId: string;
  model: string;
  attempt: number;
  phase: Phase;
  /** When the current phase began, ms since the epoch. */
  phaseAt: number | null;
  startedAt: number | null;
  /** Time spent behind other attempts' installs. Missing from older runs, whose setupMs includes it. */
  waitMs?: number;
  setupMs?: number;
  /** While the agent runs: tool calls so far and the latest one. */
  toolCalls?: number;
  lastTool?: string;
  verdict?: 'pass' | 'fail' | 'error' | 'skipped';
  detail?: string;
  costUsd?: number | null;
  /** How long the agent ran; 0 for oracle and nop, which run none. */
  durationMs?: number;
}

export interface RunProgress {
  label: string;
  /** What the run's containers and volumes are named after. Missing from older runs. */
  runId?: string;
  agent: string;
  startedAt: number;
  finishedAt: number | null;
  /** When the run was stopped before it finished. Missing if it was killed too hard to say so. */
  stoppedAt?: number | null;
  updatedAt: number;
  /** The process doing the run. Missing from runs written before it was recorded. */
  pid?: number;
  attempts: AttemptProgress[];
}

/** A run killed outright (SIGKILL, power loss) never writes that it ended, so ask whether its process is still there. */
export function runState(r: RunProgress): 'finished' | 'running' | 'stopped' {
  if (r.finishedAt) return 'finished';
  if (r.stoppedAt) return 'stopped';
  if (r.pid === undefined)
    return Date.now() - r.updatedAt < 10 * 60_000 ? 'running' : 'stopped';

  try {
    process.kill(r.pid, 0);

    return 'running';
  } catch {
    return 'stopped';
  }
}

/** The ids of runs under `root` that are no longer going, whose containers and volumes are safe to remove. */
export function endedRunIds(root: string): string[] {
  if (!existsSync(root)) return [];

  return readdirSync(root).flatMap(label => {
    try {
      const r = JSON.parse(
        readFileSync(join(root, label, 'progress.json'), 'utf8'),
      ) as RunProgress;

      return r.runId && runState(r) !== 'running' ? [r.runId] : [];
    } catch {
      return [];
    }
  });
}

/**
 * The run's state as it goes, in progress.json next to its results, for `pnpm evals watch`. Written at most every
 * half second, and replaced in one step so a reader never sees half a file.
 */
export class Progress {
  private readonly file: string;
  private readonly attempts = new Map<string, AttemptProgress>();
  private timer: NodeJS.Timeout | undefined;
  private finishedAt: number | null = null;
  private stoppedAt: number | null = null;

  constructor(
    private readonly dir: string,
    private readonly meta: {
      label: string;
      runId: string;
      agent: string;
      startedAt: number;
    },
    jobs: {name: string; caseId: string; model: string; attempt: number}[],
  ) {
    this.file = join(dir, 'progress.json');
    for (const j of jobs)
      this.attempts.set(j.name, {
        ...j,
        phase: 'queued',
        phaseAt: null,
        startedAt: null,
      });
    this.write();
  }

  phase(name: string, phase: Phase): void {
    const a = this.attempts.get(name);
    if (!a) return;
    const now = Date.now();
    a.phase = phase;
    a.phaseAt = now;
    a.startedAt ??= now;
    this.schedule();
  }

  update(name: string, patch: Partial<AttemptProgress>): void {
    const a = this.attempts.get(name);
    if (!a) return;
    Object.assign(a, patch);
    this.schedule();
  }

  finish(): void {
    this.finishedAt = Date.now();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.write();
  }

  /** Records, before returning, that the run ended early. Attempts still unwinding change nothing after this. */
  stop(): void {
    if (this.finishedAt || this.stoppedAt) return;
    this.stoppedAt = Date.now();
    clearTimeout(this.timer);
    this.timer = undefined;
    this.write();
  }

  private schedule(): void {
    if (this.stoppedAt) return;
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.write();
    }, 500);
  }

  private write(): void {
    const tmp = this.file + '.tmp';
    writeFileSync(
      tmp,
      JSON.stringify({
        ...this.meta,
        finishedAt: this.finishedAt,
        stoppedAt: this.stoppedAt,
        updatedAt: Date.now(),
        pid: process.pid,
        attempts: [...this.attempts.values()],
      } satisfies RunProgress),
    );

    renameSync(tmp, this.file);
  }
}
