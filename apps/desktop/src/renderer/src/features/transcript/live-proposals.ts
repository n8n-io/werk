import {isMcpServerRequest} from '@n8n-werk/protocol';
import {createContext} from 'react';

import type {Item} from './transcript-reducer';

/**
 * The ids of approved proposals that show their target live: only the newest one per server, so a thread that
 * turned slack off and on again shows slack once, not once per card.
 */
export const LiveProposals = createContext<ReadonlySet<string> | null>(null);

/** The newest approved proposal for each MCP server in `items`. */
export function liveProposalIds(items: Item[]): Set<string> {
  const newest = new Map<string, string>();

  for (const item of items) {
    if (item.kind !== 'approval' || item.status !== 'approved') continue;
    if (item.action.kind !== 'app') continue;
    const {proposal} = item.action;

    if (proposal.domain !== 'mcp' || !isMcpServerRequest(proposal.request))
      continue;
    newest.set(proposal.request.name, item.id);
  }

  return new Set(newest.values());
}
