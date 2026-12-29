import type {ScriptRuntime, ScriptTelemetry} from '@n8n-werk/protocol';
import type {TelemetryEventMap} from '@n8n-werk/telemetry';

import type {Assignment, ScriptRuntimeTrial} from './script-runtime-trial';

/** Explicit allowlist: never forward catalog targets, script input or output. */
export function scriptProperties(
  metrics: ScriptTelemetry | undefined,
  selected?: ScriptRuntime,
): Partial<TelemetryEventMap['tool_called']> {
  if (!metrics?.runtime) return {};

  return {
    script_runtime_selected: selected,
    script_runtime: metrics.runtime,
    script_deadline_exceeded: metrics.deadlineExceeded,
    script_output_bytes: metrics.outputBytes,
    script_bytes: metrics.scriptBytes,
    script_read_count: metrics.readCount,
    script_list_count: metrics.listCount,
    script_search_count: metrics.searchCount,
    script_host_lookup_ms: metrics.hostLookupMs,
    script_init_ms: metrics.initMs,
    script_cold_start: metrics.coldStart,
    script_state_restored: metrics.stateRestored,
    script_state_bytes: metrics.stateBytes,
  };
}

/** Foreground only. The preference is frozen even for turns without scripts. */
export class TurnMetrics {
  private readonly calls = {javascript: 0, python: 0, luau: 0};
  private errors = 0;
  private failures = 0;
  private deadlines = 0;
  private lookups = 0;
  private bytes = 0;
  private firstToolAt?: number;
  private readonly waiting = new Set<string>();
  private waitingSince = 0;
  private waited = 0;

  constructor(
    readonly selected: ScriptRuntime,
    readonly effort?: string,
    readonly assignment?: Assignment,
    private readonly trial?: ScriptRuntimeTrial,
  ) {}

  toolStarted(now: number): void {
    this.firstToolAt ??= now;
  }

  script(metrics: ScriptTelemetry | undefined, failed: boolean): void {
    if (!metrics?.runtime) return;
    this.calls[metrics.runtime]++;
    const failure = failed || Boolean(metrics.deadlineExceeded);
    if (failure) this.failures++;
    if (this.assignment)
      this.trial?.record(this.assignment, metrics.runtime, failure);
    if (failed) this.errors++;
    if (metrics.deadlineExceeded) this.deadlines++;
    this.bytes += metrics.scriptBytes ?? 0;
    this.lookups +=
      (metrics.readCount ?? 0) +
      (metrics.listCount ?? 0) +
      (metrics.searchCount ?? 0);
  }

  finishTrial(
    offered: ScriptRuntime | undefined,
    activeDuration: number,
    outcome: TelemetryEventMap['turn_completed']['outcome'],
    costUsd?: number,
  ): void {
    if (!this.assignment || offered !== this.assignment.runtime) return;
    const {variant, fallback} = this.assignment;
    this.trial?.finish({
      variant,
      fallback,
      outcome,
      active_duration_ms: activeDuration,
      script_error_count: this.failures,
      script_call_count:
        this.calls.javascript + this.calls.python + this.calls.luau,
      ...(costUsd !== undefined && {cost_usd: Number(costUsd.toFixed(6))}),
    });
  }

  approvalRequested(id: string, now: number): void {
    if (!this.waiting.size) this.waitingSince = now;
    this.waiting.add(id);
  }

  approvalResolved(id: string, now: number): void {
    if (this.waiting.delete(id) && !this.waiting.size)
      this.waited += Math.max(0, now - this.waitingSince);
  }

  summary(
    start: number,
    duration: number,
  ): Partial<TelemetryEventMap['turn_completed']> & {
    active_duration_ms: number;
  } {
    const pending = this.waiting.size
      ? Math.max(0, start + duration - this.waitingSince)
      : 0;

    const wait = Math.min(duration, this.waited + pending);

    return {
      script_runtime_selected: this.selected,
      effort: this.effort,
      javascript_calls: this.calls.javascript,
      python_calls: this.calls.python,
      luau_calls: this.calls.luau,
      script_error_count: this.errors,
      script_deadline_count: this.deadlines,
      script_lookup_count: this.lookups,
      script_bytes: this.bytes,
      first_tool_ms:
        this.firstToolAt === undefined
          ? undefined
          : Math.max(0, this.firstToolAt - start),
      approval_wait_ms: wait,
      active_duration_ms: duration - wait,
    };
  }
}
