import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {fixtureHistory} from '../../evals/memory/fixture-history';
import {openStorage} from '../../src/data/pg/open-storage';
import {isPgStorage, PgThreadLog} from '../../src/data/pg/pg-storage';
import {searchThreads} from '../../src/memory/thread-search';
import type {WorkspaceStore} from '../../src/stores/workspace-store';
import type {History} from '../../src/stores/workspace/types';

function receipt(value: string, toolName = 'read_file'): History {
  return [
    {role: 'user', content: 'unrelated metadata'},
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolName,
          toolCallId: 'metadata-only-id',
          output: {type: 'text', value: 'x'.repeat(12000) + '🚀 ' + value},
        },
      ],
    },
  ];
}

test('literal tool search respects source, account, filters and revocation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-tool-search-'));
  const {storage} = await openStorage(dir, true);

  try {
    assert.ok(isPgStorage(storage));
    const query = 'INV_42%X';
    const history = [...receipt(query), ...receipt(query)];
    const ids = [
      'source',
      'denied',
      'current',
      'decoy',
      'delegated',
      'unknown',
      'memory',
      'read_history',
      'query_memory',
    ];

    for (const id of ids) {
      const data = fixtureHistory(
        id === 'decoy' ? receipt('INVx42YYYX') : history,
      );

      if (['memory', 'read_history', 'query_memory'].includes(id))
        data.history = [...receipt(query, id), ...receipt(query, id)];
      if (id === 'unknown') data.events = [];
      if (id === 'delegated')
        data.events[0] = {
          type: 'turn.started',
          text: 'unrelated metadata',
          sessionId: 's',
          seq: 0,
          intent: {kind: 'task', fromId: 'a', fromName: 'a'},
        };
      await storage.threadLog.write(id, data);
    }

    const store = {
      projects: [],
      threads: ids.map(id => ({
        id,
        projectId: 'p',
        title: query,
        updatedAt: Date.UTC(2026, 10, 1),
      })),
    } as unknown as WorkspaceStore;

    const access = (id: string) => id !== 'denied';
    const find = (text: string, since?: string) =>
      searchThreads(storage, store, 'current', {
        query: text,
        since,
        toolOutputAccess: access,
      });

    const matches = await find(query);
    assert.deepEqual(
      matches.map(m => [m.threadId, m.turn, m.snippet]),
      [
        ['source', 2, ''],
        ['source', 1, ''],
      ],
    );

    assert.deepEqual(await find(query.toLowerCase()), []);
    assert.deepEqual(await find(query, '2026-12-01'), []);
    assert.deepEqual(await find('metadata-only-id'), []);
    assert.deepEqual(await find('unrelated metadata'), []);
    assert.deepEqual(
      await storage.threadLog.searchToolOutputs(query, [], 5),
      [],
    );

    const other = new PgThreadLog(storage.sql, undefined, 'other');
    assert.deepEqual(await other.searchToolOutputs(query, ids, 5), []);
    let permitted = true;
    const revoked = await searchThreads(storage, store, 'current', {
      query,
      toolOutputAccess: id => {
        if (id !== 'source' || !permitted) return false;
        permitted = false;

        return true;
      },
    });

    assert.deepEqual(revoked, []);
    await storage.threadLog.appendJournal('source', {events: []});
    assert.deepEqual(await find(query), []);
  } finally {
    await storage.close();
    rmSync(dir, {recursive: true, force: true});
  }
});
