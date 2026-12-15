import type {CoreEvent} from '@n8n-loop/protocol';
import type {ModelMessage} from 'ai';

import {startsTurn} from '../../src/data/pg/search-text';

/** Only for synthetic/public fixtures authored as ordinary user conversations. */
export function fixtureHistory(history: ModelMessage[]) {
  const events: CoreEvent[] = [];

  for (const entry of history) {
    if (entry.role !== 'user') continue;
    if (typeof entry.content !== 'string')
      throw new Error('Expected user text');
    const fields = {
      sessionId: 'fixture',
      seq: events.length,
      text: entry.content,
    };

    events.push(
      startsTurn(entry)
        ? {...fields, type: 'turn.started'}
        : {...fields, type: 'turn.steered', at: 1},
    );
  }

  return {history, events};
}
