/** Why Claude Code couldn't be used, carried as a host error's `code` (`claude-cli.<problem>`) so the UI shows the fix. */
export const CLAUDE_CLI_PROBLEMS = [
  'missing',
  'outdated',
  'signed-out',
  'api-key',
  'wrong-account',
  'no-status',
  'login-failed',
  'login-incomplete',
  'login-timed-out',
  'start-failed',
  'unsupported-backend',
  'oauth-token-blocked',
] as const;

export type ClaudeCliProblem = (typeof CLAUDE_CLI_PROBLEMS)[number];

const PREFIX = 'claude-cli.';

export const claudeCliCode = (problem: ClaudeCliProblem): string =>
  PREFIX + problem;

/** The problem a host error's `code` names, when it's one of Claude Code's. */
export function claudeCliProblemOf(
  code: string | undefined,
): ClaudeCliProblem | undefined {
  if (!code?.startsWith(PREFIX)) return undefined;
  const problem = code.slice(PREFIX.length);

  return (CLAUDE_CLI_PROBLEMS as readonly string[]).includes(problem)
    ? (problem as ClaudeCliProblem)
    : undefined;
}
