import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

import {harnessTools} from '@n8n-werk/core';
import type {ScriptRuntime} from '@n8n-werk/protocol';
import type {TelemetryClient, TelemetryEventMap} from '@n8n-werk/telemetry';

import {writeFileAtomicAsync, waitForPath} from '../stores/durable-file';
import type {SettingsStore} from '../stores/settings-store';

const flag = 'werk-script-runtime-v1';
const refreshMs = 5 * 60_000;
type TrialEvent = TelemetryEventMap['script_runtime_trial_turn'];
type Variant = TrialEvent['variant'];
export type Assignment = Pick<TrialEvent, 'variant' | 'fallback'> & {
  runtime: ScriptRuntime;
};

// Check the same schemas the harness would actually offer, without project or user skills.
async function supported() {
  for (const scriptRuntime of ['python', 'luau'] as const) {
    const provider = await harnessTools({
      scriptRuntime,
      skills: {projectDirs: [], home: null},
    });

    const schema = provider.tools.run_script?.spec.jsonSchema as {
      properties?: Record<string, unknown>;
    };

    if (!schema?.properties?.[scriptRuntime]) return false;
  }

  return true;
}

/** Only the safety window and exposure marker persist. Never reuse an assignment across restart or an expired lookup. */
export class ScriptRuntimeTrial {
  private readonly file: string;
  private calls?: boolean[];
  private variant?: Variant;
  private exposed?: Variant;
  private expires = 0;
  private pending?: Promise<void>;

  constructor(
    dataDir: string,
    private readonly settings: Pick<
      SettingsStore,
      'hostId' | 'scriptRuntime' | 'telemetryEnabled'
    >,
    private readonly telemetry: TelemetryClient,
    private readonly available = supported,
  ) {
    this.file = join(dataDir, flag + '.json');
  }

  private eligible() {
    return (
      this.settings.telemetryEnabled &&
      this.telemetry.isEnabled() &&
      !this.settings.scriptRuntime &&
      process.env.N8N_WERK_PYTHON_REPL === undefined
    );
  }

  reset(): void {
    this.pending = undefined;
    this.variant = undefined;
    this.expires = 0;
  }

  refresh(): Promise<void> | undefined {
    if (!this.eligible() || !this.telemetry.evaluateInstallFlag) {
      this.reset();

      return;
    }

    if (this.pending || Date.now() < this.expires) return this.pending;
    this.variant = undefined;
    const lookup = this.telemetry
      .evaluateInstallFlag(flag, this.settings.hostId)
      .then(async value => {
        if (value !== 'control' && value !== 'python' && value !== 'luau')
          return;
        if (!(await this.available())) return;
        const calls = this.calls ?? (await this.load());
        if (this.pending !== lookup || !this.eligible()) return;
        this.calls ??= calls;
        this.variant = value;
      })
      .catch(() => {})
      .finally(() => {
        if (this.pending !== lookup) return;
        this.expires = Date.now() + refreshMs;
        this.pending = undefined;
      });

    this.pending = lookup;

    return lookup;
  }

  private async load(): Promise<boolean[]> {
    await waitForPath(this.file);

    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (saved.installId !== this.settings.hostId) return [];
      if (
        saved.exposed === 'control' ||
        saved.exposed === 'python' ||
        saved.exposed === 'luau'
      )
        this.exposed = saved.exposed;
      if (
        Array.isArray(saved.calls) &&
        saved.calls.every((v: unknown) => typeof v === 'boolean')
      )
        return saved.calls.slice(-10);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    }

    // A damaged safety record must not silently re-enable a broken runtime.
    return [true, true, true];
  }

  assignment(): Assignment | undefined {
    void this.refresh();
    if (!this.variant || !this.calls) return;
    const fallback =
      this.variant !== 'control' && this.calls.filter(Boolean).length >= 3;

    return {
      variant: this.variant,
      fallback,
      runtime:
        this.variant === 'control' || fallback ? 'javascript' : this.variant,
    };
  }

  offer({variant, fallback}: Assignment): void {
    if (fallback || this.exposed === variant || !this.eligible()) return;
    this.exposed = variant;
    this.persist();
    this.telemetry.track(
      '$feature_flag_called',
      {
        $feature_flag: flag,
        $feature_flag_response: variant,
        '$feature/werk-script-runtime-v1': variant,
      },
      {distinctId: this.settings.hostId},
    );
  }

  record(
    assignment: Assignment,
    runtime: ScriptRuntime,
    failed: boolean,
  ): void {
    if (
      !this.calls ||
      !this.eligible() ||
      runtime === 'javascript' ||
      runtime !== assignment.runtime ||
      this.calls.filter(Boolean).length >= 3
    )
      return;
    this.calls = [...this.calls, failed].slice(-10);
    this.persist();
  }

  flush(): Promise<void> {
    return waitForPath(this.file);
  }

  private persist() {
    void writeFileAtomicAsync(
      this.file,
      JSON.stringify({
        installId: this.settings.hostId,
        calls: this.calls,
        exposed: this.exposed,
      }),
    ).catch(() => {
      this.calls = [true, true, true];
    });
  }

  finish(properties: TrialEvent): void {
    if (!this.telemetry.isEnabled() || !this.settings.telemetryEnabled) return;
    this.telemetry.track('script_runtime_trial_turn', properties, {
      distinctId: this.settings.hostId,
    });
  }
}
