import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {historyTool, modelView} from '@n8n-loop/core';

import {openStorage} from '../../src/data/pg/open-storage';
import {isPgStorage} from '../../src/data/pg/pg-storage';
import {evidenceReader} from '../../src/memory/evidence';
import type {History} from '../../src/stores/workspace/types';

// Deliberately omit the receipt and the call ID from every summary. These are
// synthetic scheduler marks, not a test of the quality of a particular LLM.
function observation(covers: number) {
  return {
    observations: `Checked release (${covers})`,
    at: 100,
    tokens: 8,
    files: {},
    covers,
    reflected: true,
  };
}

test('same quote after mid-turn resume, two reflections and a database restart', async () => {
  const quote = 'receipt=98f213-42';
  const call = {toolName: 'deploy', toolCallId: 'release-123'};
  const history: History = [
    {role: 'user', content: 'Check the release'},
    {
      role: 'user',
      content: 'Check staging too',
      providerOptions: {rokura: {steered: true}},
    },
    {role: 'assistant', content: [{...call, type: 'tool-call', input: {}}]},
    {
      role: 'tool',
      content: [
        {
          ...call,
          type: 'tool-result',
          output: {type: 'text', value: 'log '.repeat(3000) + quote},
        },
      ],
    },
  ];

  const allow = async (id: string) => id === 'original';
  const forbidden = async () => assert.fail('No full-history fallback');
  const live = historyTool(() => history, {
    loadFull: forbidden,
    evidence: evidenceReader('original', allow, forbidden),
  });

  const issued = await live.run({turn: 1, quote}, {} as never);
  assert.ok(issued.ok);
  const evidence = JSON.parse(issued.output).token;

  const check = async () => {
    assert.ok(!JSON.stringify(modelView(history)).includes(quote));
    const found = await live.run({evidence}, {} as never);
    assert.deepEqual(found, issued);
  };

  const tool = history[3];
  assert.ok(tool);
  tool.providerOptions = {
    rokura: {
      observation: observation(4),
      resume: {from: 4, observation: 3, changed: []},
    },
  };

  await check();

  for (let i = 0; i < 2; i++) {
    const from = history.length + 1;
    history.push(
      {
        role: 'assistant',
        content: 'Done',
        providerOptions: {rokura: {observation: observation(from)}},
      },
      {
        role: 'user',
        content: 'Continue',
        providerOptions: {
          rokura: {resume: {from, observation: from - 1, changed: []}},
        },
      },
    );

    await check();
  }

  const dir = mkdtempSync(join(tmpdir(), 'loop-resume-proof-'));

  try {
    const first = await openStorage(dir, true);

    try {
      assert.ok(isPgStorage(first.storage));
      const log = first.storage.threadLog;
      const data = {history, events: []};
      await log.write('original', data);
      await log.writeBatch([{id: 'bulk', data}]);
      assert.equal((await log.readTurnWindow('bulk', 1))?.totalTurns, 3);

      // Simulate an older index that counted the steering message as turn 2.
      await first.storage.sql.exec(
        "update thread_messages set turn_num = turn_num + 1 where thread_id = 'bulk' and idx >= 1",
      );

      await log.write('bulk', data);
      assert.equal((await log.readTurnWindow('bulk', 1))?.totalTurns, 3);
    } finally {
      await first.storage.close();
    }

    const {storage} = await openStorage(dir, true);

    try {
      const reader = historyTool(() => [], {
        loadFull: forbidden,
        evidence: evidenceReader(
          'new',
          allow,
          (id, turn) =>
            storage.threadLog.readTurnWindow?.(id, turn) ??
            Promise.resolve(null),
        ),
      });

      assert.deepEqual(await reader.run({evidence}, {} as never), issued);
    } finally {
      await storage.close();
    }
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
