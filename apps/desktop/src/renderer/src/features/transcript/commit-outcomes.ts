import type {Item} from './transcript-reducer';

/** What became of a commit request, read from the agent's `git commit` and `git push` calls after it. */
export interface CommitOutcome {
  status: 'pending' | 'committed' | 'failed';
  message?: string;
  /** The short hash git printed, e.g. "a3f9c1e". */
  hash?: string;
  pushed?: boolean;
}

/** For each commit request in `items`, by its id, what the agent's calls up to the next user message did with it. */
export function commitOutcomes(items: Item[]): Map<string, CommitOutcome> {
  const outcomes = new Map<string, CommitOutcome>();
  let current: CommitOutcome | null = null;

  for (const item of items) {
    if (item.kind === 'user') {
      // A message steered into the turn doesn't end the request it's working on.
      if (item.steered) continue;
      current = item.intent?.kind === 'commit' ? {status: 'pending'} : null;
      if (current) outcomes.set(item.id, current);
      continue;
    }

    if (!current || item.kind !== 'tool') continue;

    const runs = gitCommandsOf(item);
    if (runs.length === 0) continue;

    for (const run of runs) {
      if (isGitCommit(run.command)) {
        const message = commitMessage(run.command);
        if (message) current.message = message;

        if (run.status === 'ok') {
          current.status = 'committed';
          current.hash =
            extractCommitHash(run.output ?? '') ??
            extractCommitHash(item.output) ??
            current.hash;
        } else if (run.status === 'error' && current.status !== 'committed') {
          current.status = 'failed';
        }
      }

      if (isGitPush(run.command) && run.status === 'ok') current.pushed = true;
    }
  }

  return outcomes;
}

interface GitRun {
  command: string;
  status: 'running' | 'ok' | 'error';
  output?: string;
}

function gitCommandsOf(item: Extract<Item, {kind: 'tool'}>): GitRun[] {
  if (item.tool === 'run_command') {
    const c =
      item.input && typeof item.input === 'object'
        ? (item.input as {command?: unknown}).command
        : undefined;

    return typeof c === 'string' && c
      ? [{command: c, status: item.status, output: item.output}]
      : [];
  }

  if (item.tool === 'run_script') {
    if (item.scriptSteps?.length) {
      return item.scriptSteps
        .filter(s => s.tool === 'run_command' && s.subject)
        .map(s => ({
          command: s.subject,
          output: s.output,
          // A detached command has status 'ok' without an exitCode; keep it pending until exitCode === 0.
          status:
            s.status === 'ok'
              ? s.exitCode === 0
                ? 'ok'
                : 'running'
              : s.status === 'running'
                ? 'running'
                : 'error',
        }));
    }

    // Without executed scriptSteps, source text is provisional only: never claim a commit or push succeeded.
    const code =
      item.input && typeof item.input === 'object'
        ? (item.input as {code?: unknown}).code
        : undefined;

    return typeof code === 'string' && code
      ? [{command: code, status: item.status === 'error' ? 'error' : 'running'}]
      : [];
  }

  return [];
}

function isGitCommit(command: string): boolean {
  return (
    /\bgit\s+commit\b/.test(command) ||
    /['"]git['"]\s*,\s*['"]commit['"]/.test(command)
  );
}

function isGitPush(command: string): boolean {
  return (
    /\bgit\s+push\b/.test(command) ||
    /['"]git['"]\s*,\s*['"]push['"]/.test(command)
  );
}

function extractCommitHash(output: string): string | undefined {
  return output.match(/\[[^\]\s]+(?: \([^)]*\))? ([0-9a-f]{7,})\]/)?.[1];
}

/** The message a `git commit` command sets: its `-m` parts joined as git joins them, or a heredoc's text. */
function commitMessage(command: string): string | undefined {
  const heredoc = command.match(/<<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\s*\1\b/);
  if (heredoc) return heredoc[2]!.trim();
  const parts: string[] = [];
  const re =
    /(?:^|\s)(?:-m|--message)(?:\s+|=)("((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+))/g;

  for (const m of command.matchAll(re)) {
    const text =
      m[2] !== undefined
        ? m[2].replace(/\\(["\\$`])/g, '$1')
        : (m[3] ?? m[4] ?? '');

    parts.push(text.trim());
  }

  return parts.length ? parts.join('\n\n') : undefined;
}
