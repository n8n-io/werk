import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {test} from 'node:test';

import {
  MEMORY_EVENT,
  memoryTools,
  type MemoryEvent,
  ok,
  Session,
  toolFromDef,
} from '@n8n-loop/core';
import type {CoreEvent} from '@n8n-loop/protocol';
import {simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {
  callsStep,
  tempSandbox,
  textChunks,
  textStep,
} from '../../core/test/helpers.ts';
import {LOCAL_PG_URL_ENV} from '../src/data/pg/local-pg';
import {openStorage} from '../src/data/pg/open-storage';
import {isPgStorage} from '../src/data/pg/pg-storage';
import {passageTools} from '../src/memory/passage-search';

const quote = 'receipt=98f213-42';

// Force the real scheduler over its reflection threshold with scripted usage.
// Neither the observation nor its rewrite carries the receipt or its locator.
function summary(text: string, tokens: number) {
  return {
    stream: simulateReadableStream({
      chunks: textChunks(`<observations>\n* 🔴 ${text}\n</observations>`).map(
        c =>
          c.type === 'finish'
            ? {
                ...c,
                usage: {
                  ...c.usage,
                  outputTokens: {total: tokens, text: tokens, reasoning: 0},
                },
              }
            : c,
      ),
    }),
  };
}

for (const midTurn of [false, true]) {
  const scenario = midTurn ? 'two mid-turn compactions' : 'two reflected turns';
  test(`read_history reopens the original tool receipt after ${scenario}`, async t => {
    assert.ok(!process.env[LOCAL_PG_URL_ENV]?.trim());
    const {dir, sandbox} = tempSandbox();
    const {storage} = await openStorage(dir, true);
    t.after(async () => {
      try {
        await storage.close();
      } finally {
        rmSync(dir, {recursive: true, force: true});
      }
    });

    const memory = new MockLanguageModelV4({
      doStream: [1, 2, 3].flatMap(n => [
        summary(
          `Checked batch ${n}. ${'Details omitted. '.repeat(40)}`,
          10_000,
        ),
        summary(`Processed batch ${n}.`, 10),
      ]),
    });

    // Keep the original only as an assertion oracle. The script must fetch
    // the locator from a new search after both compactions.
    let token = '';
    let step = 0;
    const model = new MockLanguageModelV4({
      doStream: async ({prompt}) => {
        const current = step++;
        if (current === 0) return callsStep(['inspect', {}, 'original']);
        if (current === 1)
          return callsStep(['read_history', {turn: 1, quote}, 'issue']);

        if (current === 2) {
          const last = prompt.at(-1);
          const part = last?.role === 'tool' ? last.content[0] : undefined;
          assert.ok(
            part?.type === 'tool-result' && part.output.type === 'text',
          );

          assert.equal(part.toolCallId, 'issue');
          token = JSON.parse(part.output.value).token;
          assert.ok(token);
        }

        if (current === 2 || current === 3) {
          return midTurn
            ? callsStep(['dump', {}, `dump-${current}`])
            : textStep('Checked.');
        }

        if (current === 4)
          return callsStep([
            'memory',
            {
              action: 'search',
              passages: 'literal',
              query: 'Deployment succeeded',
            },
            'rediscover',
          ]);

        if (current === 5 || (midTurn && current === 6)) {
          const last = prompt.at(-1);
          const part = last?.role === 'tool' ? last.content[0] : undefined;
          assert.ok(
            part?.type === 'tool-result' && part.output.type === 'text',
          );

          const page = JSON.parse(part.output.value);

          if (midTurn && current === 5) {
            assert.equal(part.toolCallId, 'rediscover');
            assert.equal(page.passages.length, 8);
            assert.ok(page.next && !part.output.value.includes(quote));

            return callsStep([
              'memory',
              {
                action: 'search',
                passages: 'literal',
                query: 'Deployment succeeded',
                passage_cursor: page.next,
              },
              'continue',
            ]);
          }

          assert.equal(part.toolCallId, midTurn ? 'continue' : 'rediscover');
          const [hit] = page.passages;
          assert.equal(hit.role, 'tool');
          assert.equal(hit.turn, 1);
          assert.ok(hit.quote.includes(quote));

          return callsStep(['read_history', {evidence: hit.token}, 'reopen']);
        }

        return textStep('Done.');
      },
    });

    const events: CoreEvent[] = [];
    const observations: MemoryEvent[] = [];
    const forbidden = async () => assert.fail('No saved thread fallback');
    assert.ok(isPgStorage(storage));
    const pair = passageTools({
      caller: 'live',
      log: storage.threadLog,
      current: () => session.history,
      ordinary: id => id === 'live',
      store: {
        threads: [],
        thread: id => (id === 'live' ? {projectId: 'p'} : undefined),
        project: () => ({}),
      },
      bots: {ofProject: () => false, ofThread: () => false},
    });

    const provider = await memoryTools({
      threadId: 'live',
      store: storage.memories(() => []),
      project: {kind: 'repo', remote: 'local'},
      searchPassages: pair.searchPassages,
    });

    const session: Session = new Session({
      model,
      sandbox,
      tools: {
        ...provider.tools,
        inspect: toolFromDef({
          description: 'Check deployment',
          schema: z.object({}),
          run: async () =>
            ok(
              `${midTurn ? `Deployment succeeded: pending ${'x'.repeat(400)}`.repeat(8) : ''}Deployment succeeded: ${quote}.`,
              'Checked',
            ),
        }),
        dump: toolFromDef({
          description: 'Read a large log',
          schema: z.object({}),
          run: async () => ({
            ...ok('y'.repeat(192_000), 'Read log'),
            meta: {spill: {maxChars: 192_000}},
          }),
        }),
      },
      contextWindow: 50_000,
      memory: {
        model: {model: memory},
        cacheTtlMs: -1,
        observeAtShare: midTurn ? 1 : 0,
        observeNewShare: 0,
      },
      loadThreadHistory: {
        loadFull: forbidden,
        evidence: pair.evidence,
      },
      onEvent: e => events.push(e),
      onMemory: e => observations.push(e),
    });

    t.after(() => session.dispose());

    const turns = midTurn
      ? ['Check deployment and both logs']
      : ['Check deployment', 'Continue', 'Verify'];

    for (const turn of turns) {
      const result = await session.run(turn);
      await session.settled();
      assert.equal(result.status, 'completed');
    }

    // Save the real packed Session rather than reconstructing fixture events.
    // Generated leading context parts are not user evidence.
    await storage.threadLog.write('saved', {
      history: [...session.history],
      events,
    });

    const archive = passageTools({
      caller: 'fresh',
      log: storage.threadLog,
      current: () => [],
      ordinary: id => ['fresh', 'saved'].includes(id),
      store: {
        threads: [{id: 'saved'}],
        thread: () => ({projectId: 'p'}),
        project: () => ({}),
      },
      bots: {ofProject: () => false, ofThread: () => false},
    });

    const stored = await archive.searchPassages('Check deployment', 'user');
    assert.equal(stored.passages[0]?.quote, turns[0]);
    for (const callbacks of [pair, archive]) {
      const hits = (await callbacks.searchPassages(quote, 'literal')).passages;
      assert.deepEqual(
        hits.map(
          p =>
            JSON.parse(Buffer.from(p.token, 'base64url').toString()).toolCallId,
        ),
        ['original'],
      );
      assert.ok(hits[0]?.role === 'tool' && hits[0].quote.includes(quote));
    }

    const resumes = events.filter(
      e =>
        e.type === 'memory.updated' &&
        e.phase === 'resumed' &&
        Boolean(e.midTurn) === midTurn,
    );

    assert.equal(resumes.length, 2);
    const observed = observations.filter(e => e.type === MEMORY_EVENT.observed);
    assert.deepEqual(
      observed.slice(0, 2).map(e => e.reflected),
      [true, true],
    );

    assert.equal(
      JSON.parse(Buffer.from(token, 'base64url').toString()).toolCallId,
      'original',
    );

    for (const index of [3, 4]) {
      const visible = JSON.stringify(model.doStreamCalls[index]?.prompt);
      assert.ok(visible.includes(`Processed batch ${index - 2}.`));
      assert.ok(!visible.includes(quote) && !visible.includes(token));
    }

    const last = model.doStreamCalls[midTurn ? 7 : 6]?.prompt.at(-1);
    const part = last?.role === 'tool' ? last.content[0] : undefined;
    assert.ok(part?.type === 'tool-result' && part.output.type === 'text');
    assert.equal(part.toolCallId, 'reopen');
    const reopened = JSON.parse(part.output.value);
    assert.ok(reopened.quote.endsWith(`Deployment succeeded: ${quote}.`));
    assert.equal(reopened.turn, 1);
    assert.equal(
      JSON.parse(Buffer.from(reopened.token, 'base64url').toString())
        .toolCallId,
      'original',
    );
  });
}
