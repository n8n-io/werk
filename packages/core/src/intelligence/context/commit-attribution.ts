import type {NoteSource} from './notes.ts';

/** The address every attribution trailer is sent from: commits credited to a model, not a person. */
export const COMMIT_ATTRIBUTION_EMAIL = 'noreply@n8n-werk.local';

/**
 * A model's name as it appears in a commit trailer: without a trailing "(Bifrost)" gateway suffix, and with its
 * reasoning effort in brackets when it has one worth naming ("off" and absent say nothing).
 */
export function formatAttributionLabel(
  modelName: string,
  effort?: string | null,
): string {
  const cleaned = modelName.replace(/\s*\(Bifrost\)\s*$/i, '').trim();

  return effort && effort !== 'off' ? cleaned + ' (' + effort + ')' : cleaned;
}

/** The trailer crediting the model that wrote the commit itself. */
export function coAuthoredByTrailer(label: string): string {
  return 'Co-Authored-By: ' + label + ' <' + COMMIT_ATTRIBUTION_EMAIL + '>';
}

/** The trailer crediting a model whose subagent's work the commit includes. */
export function assistedByTrailer(label: string): string {
  return 'Assisted-By: ' + label + ' <' + COMMIT_ATTRIBUTION_EMAIL + '>';
}

/**
 * The message with the attribution trailers it hasn't got yet: the author's own Co-Authored-By first, then an
 * Assisted-By for each other model that assisted, each not already in the message. They join an existing trailer
 * block directly; after ordinary text they get a blank line before them, as trailers expect.
 */
export function appendCommitTrailers(
  message: string,
  selfLabel: string,
  assistedLabels: readonly string[],
): string {
  const trimmed = message.replace(/\s+$/, '');
  if (!trimmed) return '';

  const others = [...new Set(assistedLabels)].filter(l => l && l !== selfLabel);
  const present = new Set(trimmed.split('\n').map(l => l.trim().toLowerCase()));
  const fresh = [
    coAuthoredByTrailer(selfLabel),
    ...others.map(assistedByTrailer),
  ].filter(line => !present.has(line.trim().toLowerCase()));

  if (!fresh.length) return message;

  const lines = trimmed.split('\n');
  const lastBlank = lines.findLastIndex(l => l.trim() === '');
  const trailerBlock =
    lastBlank >= 0 &&
    lines
      .slice(lastBlank + 1)
      .every(l => /^[A-Za-z][A-Za-z0-9-]*:\s+\S/.test(l));

  const separator = trailerBlock ? '\n' : '\n\n';

  return trimmed + separator + fresh.join('\n');
}

const GIT_COMMIT =
  /\bgit\s+(?:(?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)|--(?:git-dir|work-tree|namespace|super-prefix|config-env|exec-path)(?:=\S+|\s+\S+)|-\S+)\s+)*commit\b/;

function inputString(input: unknown, key: string): string | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const value = (input as Record<string, unknown>)[key];

  return typeof value === 'string' ? value : undefined;
}

/**
 * Remembers which models' subagents assisted the work not yet committed, and tells the agent which trailers its
 * commits need. A commit spends the credit: the next commit is only credited with what assisted it since.
 */
export class CommitAttributionTracker {
  private readonly assisted = new Map<string, string>();

  private readonly opts: {
    enabled: () => boolean;
    selfLabel: () => string | null;
  };

  constructor(opts: {enabled: () => boolean; selfLabel: () => string | null}) {
    this.opts = opts;
  }

  /** Notes that a subagent on modelName (at effort, when it had one) assisted the uncommitted work. */
  recordSubagent(modelName: string, effort?: string | null): void {
    if (!this.opts.enabled()) return;
    const label = formatAttributionLabel(modelName, effort);
    if (label) this.assisted.set(label, label);
  }

  /** Forgets the assisting models, as after a commit that included their work. */
  clear(): void {
    this.assisted.clear();
  }

  /** The trailers the next commit needs, or null when attribution is off or the thread's own model is unknown. */
  trailers(): {selfLabel: string; assistedLabels: string[]} | null {
    if (!this.opts.enabled()) return null;
    const selfLabel = this.opts.selfLabel();
    if (!selfLabel) return null;

    return {
      selfLabel,
      assistedLabels: [...this.assisted.values()].filter(l => l !== selfLabel),
    };
  }

  /**
   * A note source telling the agent, at each turn, to end its commits with the trailers; between steps, reminding it
   * of the Assisted-By lines a subagent it just ran added, and forgetting them once a commit lands.
   */
  noteSource(): NoteSource {
    return {
      id: 'commit-attribution',
      at: ['turn', 'step'],
      withContext: true,
      check: ({moment, calls, last}) => {
        if (moment === 'step') {
          const committed = (calls ?? []).some(call => {
            if (call.tool === 'run_command') {
              if (call.ok === false) return false;
              if (call.meta?.job !== undefined) return false;

              if (
                call.meta?.exitCode !== undefined &&
                call.meta.exitCode !== 0
              ) {
                return false;
              }

              const command = inputString(call.input, 'command');

              return command !== undefined && GIT_COMMIT.test(command);
            }

            if (call.tool === 'run_script') {
              const steps = call.meta?.scriptSteps;
              const code = inputString(call.input, 'code');

              if (steps?.length) {
                const stepOk = (step: (typeof steps)[number]) =>
                  step.tool === 'run_command' &&
                  step.status === 'ok' &&
                  (call.ok === false
                    ? step.exitCode === 0
                    : step.exitCode === undefined || step.exitCode === 0);

                if (
                  steps.some(
                    step => stepOk(step) && GIT_COMMIT.test(step.subject),
                  )
                ) {
                  return true;
                }

                // If the trace recorded a commit step and none succeeded, don't fall back to code.
                if (
                  steps.some(
                    step =>
                      step.tool === 'run_command' &&
                      GIT_COMMIT.test(step.subject),
                  )
                ) {
                  return false;
                }

                // run_script caps traces at 64 steps and clips subjects at 256 chars with '…'.
                const hasUnrecordedSteps = steps.length >= 64;
                const hasClippedRun = steps.some(
                  step => stepOk(step) && step.subject.endsWith('…'),
                );

                if (!hasUnrecordedSteps && !hasClippedRun) return false;
              }

              if (call.ok === false) return false;

              return code !== undefined && GIT_COMMIT.test(code);
            }

            return false;
          });

          if (committed) this.clear();
        }

        if (!this.opts.enabled()) return undefined;
        const selfLabel = this.opts.selfLabel();
        if (!selfLabel) return undefined;

        const others = [...this.assisted.values()].filter(l => l !== selfLabel);

        if (moment === 'step') {
          const spawned = (calls ?? []).some(c => c.tool === 'spawn_agent');
          if (!spawned || !others.length) return undefined;

          return {
            key: 'assisted:' + others.join(','),
            text:
              'A subagent assisted the work above. If you commit work that used it, include these lines in the commit message, each on its own line:\n' +
              others.map(assistedByTrailer).join('\n'),
          };
        }

        const key = selfLabel + '|' + others.join(',');
        if (last === key) return undefined;

        return {
          key,
          text:
            'End every git commit message with this trailer, on its own line after a blank line:\n' +
            [
              coAuthoredByTrailer(selfLabel),
              ...others.map(assistedByTrailer),
            ].join('\n') +
            '\nKeep these lines when amending a commit.',
        };
      },
    };
  }
}
