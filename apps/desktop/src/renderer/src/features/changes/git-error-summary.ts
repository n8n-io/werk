export type GitErrorAction =
  | 'commit'
  | 'push'
  | 'pull'
  | 'agent'
  | 'discard'
  | 'stage';

export interface GitError {
  action: GitErrorAction;
  message: string;
}

const ACTION_TITLE: Record<GitErrorAction, string> = {
  commit: 'Commit failed',
  push: 'Push failed',
  pull: 'Pull failed',
  agent: 'Commit staging failed',
  discard: 'Discard failed',
  stage: 'Staging failed',
};

export interface GitErrorSummary {
  title: string;
  summary: string;
  /** Whether there is more output worth expanding behind a toggle. */
  hasDetails: boolean;
}

/**
 * Turns raw git / hook stderr into a scannable title and 1-line summary,
 * while signaling when full output should be available behind a toggle.
 */
export function summarizeGitError(error: GitError): GitErrorSummary {
  const raw = error.message.trim();
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  const isLong = lines.length > 2 || raw.length > 140;

  // Pre-commit / lint-staged / husky hook failures
  const isHook =
    error.action === 'commit' &&
    (/Running tasks for staged files|pre-commit|husky|lint-staged/i.test(raw) ||
      lines.some(l => l.startsWith('✖ ') && l.endsWith(':')));

  if (isHook) {
    const failedCmd = lines.find(
      l =>
        l.startsWith('✖ ') &&
        !l.includes('Failed to run tasks') &&
        (l.endsWith(':') || l.length < 80),
    );

    const cmdName = failedCmd
      ? failedCmd.replace(/^✖\s+/, '').replace(/:$/, '').split(/\s+/)[0]
      : null;

    // Count diagnostic lines (oxlint / eslint / tsc style) and affected files when present
    const diagMatches = raw.match(/^\s*[!✖×]\s+[a-z0-9_-]+\([^)]+\):/gim);
    const fileMatches = new Set(
      Array.from(raw.matchAll(/\[([^\]]+?):\d+:\d+\]/g), m => m[1]),
    );

    const parts: string[] = [];
    if (cmdName) parts.push(`${cmdName} failed`);

    if (diagMatches && diagMatches.length > 0) {
      const count = `${diagMatches.length} ${diagMatches.length === 1 ? 'error' : 'errors'}`;
      parts.push(
        fileMatches.size > 0
          ? `${count} in ${fileMatches.size} ${fileMatches.size === 1 ? 'file' : 'files'}`
          : count,
      );
    }

    return {
      title: 'Pre-commit hook failed',
      summary:
        parts.length > 0
          ? parts.join(' · ')
          : 'A pre-commit check blocked this commit.',
      hasDetails: true,
    };
  }

  // Push rejected (non-fast-forward / fetch first)
  if (
    error.action === 'push' &&
    /\[rejected\]|fetch first|non-fast-forward/i.test(raw)
  ) {
    return {
      title: 'Push rejected',
      summary:
        'Remote has commits you do not have locally. Pull first, then push.',
      hasDetails: isLong,
    };
  }

  // Merge / rebase conflict during pull
  if (
    error.action === 'pull' &&
    /CONFLICT|Automatic merge failed|fix conflicts/i.test(raw)
  ) {
    return {
      title: 'Pull had conflicts',
      summary: 'Resolve the merge conflicts, then commit to finish pulling.',
      hasDetails: isLong,
    };
  }

  const firstError =
    lines
      .find(l => /^(error|fatal):/i.test(l))
      ?.replace(/^(error|fatal):\s*/i, '') ??
    lines[0] ??
    raw;

  return {
    title: ACTION_TITLE[error.action],
    summary: firstError,
    hasDetails: isLong,
  };
}

/** Formats a git failure into a concise prompt for the agent to fix. */
export function fixGitErrorPrompt(error: GitError): string {
  const {title} = summarizeGitError(error);

  return `${title}. Please fix the underlying issue so this git ${error.action} succeeds:\n\n\`\`\`\n${error.message.trim()}\n\`\`\``;
}

const FIX_PROMPT_RE =
  /^([^\n]+)\. Please fix the underlying issue so this git (commit|push|pull|agent|discard|stage) succeeds:\n\n```\n([\s\S]*)\n```$/;

/**
 * Parses a message produced by `fixGitErrorPrompt` back into its `GitError`
 * so the transcript can render it as a structured card instead of raw Markdown.
 */
export function parseGitErrorFixPrompt(text: string): GitError | null {
  const match = text.trim().match(FIX_PROMPT_RE);
  if (!match) return null;

  const action = match[2] as GitErrorAction;
  const message = (match[3] ?? '').trim();
  if (!message) return null;

  return {action, message};
}
