import {
  AGENT_SESSION_ID_PATTERN,
  type AgentSession,
} from '@n8n-werk/protocol/host-api/agent-sessions';

/**
 * The CLI command that resumes a session, as Claude Code's and Codex's own resume flags expect it. Null when the id
 * doesn't look safe to put into a shell command (it always does, from the host's own scan; this is a last check
 * before `onRun` types it into a real shell).
 */
export function resumeCommand(
  session: Pick<AgentSession, 'agent' | 'id'>,
): string | null {
  if (!AGENT_SESSION_ID_PATTERN.test(session.id)) return null;

  return session.agent === 'claude'
    ? `claude --resume ${session.id}`
    : `codex resume ${session.id}`;
}
