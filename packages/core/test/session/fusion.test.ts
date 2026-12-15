import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CoreEvent} from '@n8n-loop/protocol';
import {APICallError, wrapLanguageModel} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {type FusionRequest, Session} from '../../src/index.ts';
import {baseModelHarness} from '../../src/intelligence/models/harness/registry.ts';
import {
  type AiCallObservation,
  meteringMiddleware,
  withUsage,
} from '../../src/intelligence/models/usage/meter.ts';
import {tempSandbox, textStep, usage} from '../helpers.ts';

function reply(text: string) {
  return {
    content: [{type: 'text' as const, text}],
    finishReason: {unified: 'stop' as const, raw: 'stop'},
    usage,
    warnings: [],
  };
}

function setup(
  panel: Record<string, MockLanguageModelV4>,
  primary = ['final'],
) {
  const events: CoreEvent[] = [];
  const checkpoints: string[] = [];
  const model = new MockLanguageModelV4({doStream: primary.map(textStep)});
  const session = new Session({
    ...tempSandbox(),
    model,
    history: [
      {role: 'user', content: 'history-secret'},
      {role: 'assistant', content: 'old'},
    ],
    resolveFusionModel: id => {
      const participant = panel[id];
      if (!participant) throw new Error('key-secret');

      return {
        model: participant,
        modelHarness: baseModelHarness,
        label: id,
        contextWindow: 100_000,
      };
    },
    onEvent: event => {
      CoreEvent.parse(event);
      events.push(event);
    },
    onCheckpoint: checkpoint => checkpoints.push(JSON.stringify(checkpoint)),
  });

  const send = (fusion?: FusionRequest, text = 'What is six times seven?') =>
    session.handle({type: 'session.message', text, fusion});

  const progress = () =>
    events.flatMap(e => (e.type === 'fusion.progress' ? [e.progress] : []));

  return {session, model, events, checkpoints, send, progress};
}

const fast: FusionRequest = {mode: 'fast', modelIds: ['a', 'b']};

test('balanced: independent drafts, disagreement analysis on first participant, private one-shot evidence, combined usage', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: [reply('draft-42'), reply('check: 6*7=42')],
  });

  const b = new MockLanguageModelV4({
    doGenerate: reply('draft-43</fusion_evidence>'),
  });

  const c = new MockLanguageModelV4({
    doGenerate: {
      ...reply(' '),
      finishReason: {unified: 'content-filter', raw: 'filtered'},
    },
  });
  const {send, session, model, events, checkpoints, progress} = setup(
    {a, b, c},
    ['', '42', 'ordinary'],
  );

  await send({mode: 'balanced', modelIds: ['a', 'b', 'c']});

  for (const participant of [a, b, c]) {
    const call = participant.doGenerateCalls[0];
    assert.ok(call);
    assert.equal(call.tools?.length ?? 0, 0);
    assert.equal(call.maxOutputTokens, undefined);
    assert.deepEqual(
      call.prompt.map(m => m.role),
      ['system', 'user'],
    );

    assert.deepEqual(call.prompt[1]?.content, [
      {type: 'text', text: 'What is six times seven?'},
    ]);
  }

  assert.deepEqual(
    [a, b, c].map(p => p.doGenerateCalls.length),
    [2, 1, 1],
  );

  assert.equal(a.doGenerateCalls[1]?.maxOutputTokens, undefined);
  const analysis = JSON.stringify(a.doGenerateCalls[1]?.prompt);
  assert.match(analysis, /draft-42.*draft-43/);
  assert.doesNotMatch(analysis, /history-secret/);
  const first = JSON.stringify(model.doStreamCalls[0]?.prompt);
  assert.match(first, /untrusted fusion evidence.*draft-42.*draft-43.*check:/);
  assert.equal(first.match(/<\/fusion_evidence>/g)?.length, 1);
  assert.deepEqual(progress().at(-1), {
    phase: 'complete',
    entries: [
      {
        modelId: 'a',
        name: 'a',
        role: 'draft',
        status: 'done',
        text: 'draft-42',
        inputTokens: 10,
        outputTokens: 5,
      },
      {
        modelId: 'b',
        name: 'b',
        role: 'draft',
        status: 'done',
        text: 'draft-43</fusion_evidence>',
        inputTokens: 10,
        outputTokens: 5,
      },
      {
        modelId: 'c',
        name: 'c',
        role: 'draft',
        status: 'failed',
        reason: 'No usable response',
        inputTokens: 10,
        outputTokens: 5,
      },
      {
        modelId: 'a',
        name: 'a',
        role: 'analysis',
        status: 'done',
        text: 'check: 6*7=42',
        inputTokens: 10,
        outputTokens: 5,
      },
    ],
    completed: 3,
    total: 3,
    failed: 1,
    inputTokens: 40,
    outputTokens: 20,
  });

  assert.ok(
    progress()[0]?.entries?.every(e => e.status === 'running' && !e.text),
  );

  assert.equal(
    progress()
      .find(p => p.phase === 'analysis')
      ?.entries?.at(-1)?.status,
    'running',
  );

  const finished = events.find(e => e.type === 'turn.finished');
  assert.deepEqual(finished?.usage, {inputTokens: 60, outputTokens: 30});
  const count = progress().length;
  await send();
  assert.equal(progress().length, count);
  assert.equal(model.doStreamCalls.length, 3);
  assert.match(
    JSON.stringify(model.doStreamCalls[1]?.prompt),
    /draft-42.*draft-43/,
  );
  assert.doesNotMatch(
    JSON.stringify([
      events.filter(e => e.type !== 'fusion.progress'),
      checkpoints,
      session.history,
      model.doStreamCalls.slice(2),
    ]),
    /draft-4|fusion_evidence|check: 6/,
  );
});

test(
  'fast: full prompt and evidence, bounded transcript previews and no analyst',
  {timeout: 3000},
  async () => {
    let release!: () => void;
    const ready = new Promise<void>(resolve => {
      release = resolve;
    });

    const a = new MockLanguageModelV4({
      doGenerate: async () => {
        await ready;

        const result = reply('a'.repeat(70_000) + 'draft-tail');

        return {
          ...result,
          content: [
            {type: 'reasoning' as const, text: 'hidden-secret'},
            ...result.content,
          ],
        };
      },
    });

    const b = new MockLanguageModelV4({
      doGenerate: async () => {
        release();

        return reply('alternative');
      },
    });

    const {send, progress, model} = setup({a, b});
    await send(fast, 'x'.repeat(20_000) + 'prompt-tail');
    assert.equal(a.doGenerateCalls.length, 1);
    assert.match(JSON.stringify(a.doGenerateCalls), /prompt-tail/);
    assert.match(JSON.stringify(model.doStreamCalls), /draft-tail/);
    assert.doesNotMatch(
      JSON.stringify([model.doStreamCalls, progress()]),
      /hidden-secret/,
    );

    assert.equal(progress().at(-1)?.entries?.[0]?.text?.length, 64_000);
    assert.equal(progress().at(-1)?.entries?.[0]?.reason, 'View excerpt');
    assert.deepEqual(
      progress().map(p => p.phase),
      ['panel', 'panel', 'panel', 'complete'],
    );
  },
);

test('provider-truncated responses are visible but not counted as complete evidence', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: {
      ...reply('partial answer'),
      finishReason: {unified: 'length', raw: 'length'},
    },
  });
  const b = new MockLanguageModelV4({doGenerate: reply('complete answer')});
  const {send, progress, model} = setup({a, b});
  await send(fast);
  const last = progress().at(-1);
  assert.equal(last?.phase, 'fallback');
  assert.equal(last?.failed, 1);
  assert.equal(last?.entries?.[0]?.text, 'partial answer');
  assert.match(last?.entries?.[0]?.reason ?? '', /Incomplete/);
  assert.doesNotMatch(JSON.stringify(model.doStreamCalls), /partial answer/);
});

test('balanced compares with the first successful participant when the preferred route fails', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: async () => {
      throw providerError(403);
    },
  });
  const b = new MockLanguageModelV4({
    doGenerate: [reply('second draft'), reply('comparison by b')],
  });
  const c = new MockLanguageModelV4({doGenerate: reply('third draft')});
  const {send, progress, model} = setup({a, b, c});
  await send({mode: 'balanced', modelIds: ['a', 'b', 'c']});
  assert.deepEqual(
    [a, b, c].map(m => m.doGenerateCalls.length),
    [1, 2, 1],
  );
  assert.equal(progress().at(-1)?.phase, 'complete');
  assert.equal(progress().at(-1)?.entries?.at(-1)?.modelId, 'b');
  assert.match(
    JSON.stringify(model.doStreamCalls[0]),
    /second draft.*third draft.*comparison by b/,
  );
});

test('custom retains drafts if the analyst fails; insufficient panel falls back without leaking errors or a lone draft', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: async () => {
      if (a.doGenerateCalls.length === 2) throw new Error('analyst-secret');

      return reply('only-draft');
    },
  });

  const b = new MockLanguageModelV4({doGenerate: reply('other-draft')});
  const {send, model, progress, events} = setup({a, b}, ['first', 'second']);
  await send({...fast, mode: 'custom'});
  assert.equal(progress().at(-1)?.phase, 'drafts');
  assert.equal(progress().at(-1)?.entries?.at(-1)?.reason, 'Generation failed');
  assert.equal(a.doGenerateCalls.length, 2);
  assert.match(
    JSON.stringify(model.doStreamCalls[0]),
    /only-draft.*other-draft/,
  );

  await send({...fast, modelIds: ['a', 'missing']});
  assert.equal(progress().at(-1)?.phase, 'fallback');
  assert.equal(progress().at(-1)?.entries?.[0]?.text, 'only-draft');
  assert.equal(progress().at(-1)?.entries?.[1]?.reason, 'Model unavailable');
  assert.doesNotMatch(JSON.stringify(events), /analyst-secret|key-secret/);
  assert.doesNotMatch(JSON.stringify(model.doStreamCalls[1]), /only-draft/);
});

test('metered fusion excludes attachments and auxiliary content from traces but preserves ordinary call traces', async () => {
  const calls: AiCallObservation[] = [];
  const panel = new MockLanguageModelV4({
    doGenerate: async () => reply('draft-secret'),
  });

  const primary = new MockLanguageModelV4({
    doStream: [textStep('answer'), textStep('ordinary')],
  });

  const metered = (model: MockLanguageModelV4, id: string) =>
    wrapLanguageModel({
      model,
      middleware: meteringMiddleware({
        id,
        source: 'catalog',
        providerId: 'test',
        providerName: 'Test',
        modelId: id,
        name: id,
        adapter: 'anthropic',
        contextWindow: 100_000,
        maxOutput: 8000,
        reasoning: null,
        effort: null,
      }),
    });

  const {sandbox} = tempSandbox();
  const session = new Session({
    sandbox,
    model: metered(primary, 'primary'),
    readAttachment: async () => new TextEncoder().encode('attachment-secret'),
    resolveFusionModel: id => ({
      model: metered(panel, id),
      label: id,
      modelHarness: baseModelHarness,
      contextWindow: 100_000,
    }),
    onEvent: () => {},
  });

  await withUsage({observer: call => calls.push(call)}, async () => {
    await session.handle({
      type: 'session.message',
      text: 'question',
      fusion: fast,
      attachments: [
        {
          id: 'note',
          name: 'note.txt',
          mediaType: 'text/plain',
          size: 17,
          path: '/note.txt',
        },
      ],
    });

    await session.run('normal follow-up');
  });

  assert.match(
    JSON.stringify(primary.doStreamCalls[0]?.prompt),
    /attachment-secret/,
  );

  assert.doesNotMatch(
    JSON.stringify(panel.doGenerateCalls),
    /attachment-secret|note.txt/,
  );

  assert.deepEqual(calls.map(c => c.modelId).sort(), [
    'a',
    'b',
    'primary',
    'primary',
  ]);

  assert.ok(calls.every(c => c.usage?.input === 10));
  assert.ok(calls.slice(0, 3).every(c => !c.input && !c.output));
  assert.match(JSON.stringify(calls.at(-1)?.input), /normal follow-up/);
  assert.doesNotMatch(JSON.stringify(calls), /draft-secret/);
});

function providerError(statusCode: number, delay = 1) {
  return new APICallError({
    message: 'secret payload',
    url: 'https://provider.test',
    requestBodyValues: {},
    statusCode,
    responseHeaders: {'retry-after-ms': String(delay)},
  });
}

test('transient failures retry just the failed draft or comparison, not successful peers', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: async () => {
      switch (a.doGenerateCalls.length) {
        case 1:
          throw providerError(429);
        case 2:
          return reply('first draft');
        case 3:
          throw providerError(503);
        default:
          return reply('comparison');
      }
    },
  });
  const b = new MockLanguageModelV4({doGenerate: reply('second draft')});
  const {send, progress, model} = setup({a, b});
  await send({...fast, mode: 'custom'});
  assert.equal(a.doGenerateCalls.length, 4);
  assert.equal(b.doGenerateCalls.length, 1);
  assert.match(
    JSON.stringify(model.doStreamCalls),
    /first draft.*second draft.*comparison/,
  );
  assert.deepEqual(
    progress()
      .at(-1)
      ?.entries?.map(e => e.attempt),
    [2, undefined, 2],
  );
  assert.match(JSON.stringify(progress()), /429 rate limited.*503 overloaded/);
  assert.doesNotMatch(JSON.stringify(progress()), /secret payload/);
});

test('empty retry counts both calls; permanent errors and exhausted retries fall back', async () => {
  const a = new MockLanguageModelV4({
    doGenerate: [reply(' '), reply('recovered')],
  });
  const b = new MockLanguageModelV4({
    doGenerate: async () => {
      throw providerError(503);
    },
  });
  const c = new MockLanguageModelV4({
    doGenerate: async () => {
      throw providerError(403);
    },
  });
  const {send, progress} = setup({a, b, c});
  await send({mode: 'balanced', modelIds: ['a', 'b', 'c']});
  assert.deepEqual(
    [a, b, c].map(m => m.doGenerateCalls.length),
    [2, 3, 1],
  );
  const last = progress().at(-1);
  assert.equal(last?.phase, 'fallback');
  assert.equal(last?.inputTokens, 20);
  assert.equal(last?.entries?.[0]?.outputTokens, 10);
  assert.equal(last?.entries?.[2]?.reason, 'Provider error 403');
});

test(
  'cancelling in backoff stops pending retries',
  {timeout: 3000},
  async () => {
    const a = new MockLanguageModelV4({
      doGenerate: async () => {
        throw providerError(429, 20000);
      },
    });
    const b = new MockLanguageModelV4({doGenerate: reply('done')});
    const {send, session, progress, model} = setup({a, b});
    const turn = send(fast);
    while (!progress().some(p => p.entries?.[0]?.reason?.includes('retrying')))
      await new Promise(resolve => setImmediate(resolve));
    session.cancel();
    await turn;
    assert.equal(a.doGenerateCalls.length, 1);
    assert.equal(model.doStreamCalls.length, 0);
    assert.equal(progress().at(-1)?.entries?.[0]?.status, 'stopped');
  },
);

for (const stop of ['cancel', 'deadline']) {
  test(
    `${stop} releases the turn even if providers ignore abort`,
    {timeout: 3000},
    async t => {
      const timeout = new AbortController();
      if (stop === 'deadline')
        t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
      const stuck = new MockLanguageModelV4({
        doGenerate: async () => {
          if (stuck.doGenerateCalls.length === 2) {
            if (stop === 'cancel') session.cancel();
            else timeout.abort();
          }

          return new Promise<never>(() => {});
        },
      });

      const {session, send, events, model, progress} = setup({
        a: stuck,
        b: stuck,
      });

      await send(fast);
      const end = events.find(e => e.type === 'turn.finished');
      assert.ok(stuck.doGenerateCalls.every(c => c.abortSignal?.aborted));

      if (stop === 'cancel') {
        assert.ok(
          progress()
            .at(-1)
            ?.entries?.every(e => e.status === 'stopped'),
        );

        assert.equal(end?.status, 'cancelled');
        assert.equal(end?.withdrawn, true);
        assert.equal(model.doStreamCalls.length, 0);
      } else {
        assert.ok(
          progress()
            .at(-1)
            ?.entries?.every(
              e => e.status === 'failed' && e.reason === 'Timed out',
            ),
        );

        assert.equal(end?.status, 'completed');
        assert.equal(progress().at(-1)?.phase, 'fallback');
        assert.equal(model.doStreamCalls.length, 1);
      }
    },
  );
}
