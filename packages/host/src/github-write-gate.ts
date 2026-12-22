import type {Middleware} from '@n8n-werk/core';

export interface GithubWriteGateDeps {
  /** Whether this thread belongs to a bot (botGate owns MCP permissions for bots). */
  isBot: () => boolean;
  /** Whether the MCP server with this name is GitHub's, whatever the user called it. */
  isGithub: (server: string) => boolean;
}

/**
 * Asks before every GitHub MCP call that isn't read-only, even under "auto" and "yolo": public issues and pull requests
 * are written by anyone, so text in them could steer the agent into pushing code or posting private code. The user's
 * own "always allow" rules still apply, since saved rules are checked after middleware.
 */
export function createGithubWriteGate(deps: GithubWriteGateDeps): Middleware {
  return {
    name: 'github-writes',
    gate(_call, gate) {
      if (
        gate?.decision !== 'allow' ||
        gate.readOnly ||
        gate.action.kind !== 'mcp' ||
        !deps.isGithub(gate.action.server) ||
        deps.isBot()
      )
        return gate;

      return {...gate, decision: 'ask'};
    },
  };
}
