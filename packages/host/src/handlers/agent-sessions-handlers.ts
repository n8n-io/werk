import {isAbsolute, join, relative} from 'node:path';

import type {Place} from '@n8n-werk/protocol/host-api/inputs';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {requireDesktop} from '../env';
import {importAgentSession} from './agent-sessions-import';
import {
  readSessionTranscript,
  scanAgentSessions,
  searchAgentSessions,
} from './agent-sessions-scan';

type AgentSessionsHandlers = Pick<
  Handlers,
  | 'listAgentSessions'
  | 'searchAgentSessions'
  | 'revealAgentSessionFile'
  | 'readAgentSessionTranscript'
  | 'importAgentSession'
>;

/** Whether `filePath` sits inside one of the agent session folders this scan reads, so reveal can't open anything else. */
function isSessionFile(filePath: string, homeDir: string): boolean {
  return ['.claude/projects', '.codex/sessions'].some(sub => {
    const rel = relative(join(homeDir, ...sub.split('/')), filePath);

    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  });
}

export function agentSessionsHandlers(ctx: AppContext): AgentSessionsHandlers {
  const {store} = ctx;

  const checkoutDirs = (place: Place) =>
    store.checkoutMounts(place).map(m => m.path);

  return {
    async listAgentSessions(place, scope) {
      return scanAgentSessions(ctx.env.homeDir, {
        scope,
        checkoutDirs: checkoutDirs(place),
      });
    },

    async searchAgentSessions(place, scope, query) {
      return searchAgentSessions(
        ctx.env.homeDir,
        {scope, checkoutDirs: checkoutDirs(place)},
        query,
      );
    },

    revealAgentSessionFile(filePath) {
      if (!isSessionFile(filePath, ctx.env.homeDir))
        throw new Error('Not a session file.');
      requireDesktop(ctx.env).showItemInFolder(filePath);
    },

    async readAgentSessionTranscript(filePath, agent) {
      if (!isSessionFile(filePath, ctx.env.homeDir))
        throw new Error('Not a session file.');

      return readSessionTranscript(filePath, agent);
    },

    async importAgentSession(filePath, agent, workspaceId) {
      if (!isSessionFile(filePath, ctx.env.homeDir))
        throw new Error('Not a session file.');

      const meta = await importAgentSession(
        {store: ctx.store, settings: ctx.settings},
        filePath,
        agent,
        workspaceId,
      );

      ctx.telemetry?.track('agent_session_imported', {agent});
      ctx.activate(meta.workspaceId, meta.id);

      return {threadId: meta.id};
    },
  };
}
