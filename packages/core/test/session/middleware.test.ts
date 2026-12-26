import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {
  defineTool,
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import {
  type Middleware,
  Session,
  type Tool,
  tokenBudget,
  tools as builtinTools,
} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

const echo: Tool = toolFromDef(
  defineTool({
    description: 'echo',
    schema: z.object({}),
    run: async () => ok('echoed', 'echo'),
  }),
);

test('middleware wraps model calls and tool runs, first one outermost', async () => {
  const {sandbox} = tempSandbox();
  const log: string[] = [];
  const mw = (name: string): Middleware => ({
    model: async (c, next) => {
      log.push(`${name}:model:${c.step}`);
      await next();
    },
    tool: async (c, next) => {
      log.push(`${name}:tool:${c.toolName}>`);
      const r = await next();
      log.push(`${name}:tool:${c.toolName}<`);

      return {...r, output: `${r.output}+${name}`};
    },
  });

  const session = new Session({
    model: new MockLanguageModelV4({
      doStream: [callsStep(['echo', {}, 'c1']), textStep('ok')],
    }),
    sandbox,
    loadTools: async () => ({tools: {echo}}),
    middleware: [mw('a'), mw('b')],
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  assert.deepEqual(log, [
    'a:model:0',
    'b:model:0',
    'a:tool:echo>',
    'b:tool:echo>',
    'b:tool:echo<',
    'a:tool:echo<',
    'a:model:1',
    'b:model:1',
  ]);

  const results = session.history.at(-2);
  const part = results?.role === 'tool' ? results.content[0] : undefined;
  assert.equal(
    part?.type === 'tool-result' &&
      part.output.type === 'text' &&
      part.output.value,
    'echoed+b+a',
  );
});

test("a gate middleware can make a tool ask, but can't loosen a deny", async () => {
  const {sandbox} = tempSandbox();
  const events: CoreEvent[] = [];
  const session: Session = new Session({
    tools: builtinTools,
    model: new MockLanguageModelV4({
      doStream: [
        callsStep(
          ['echo', {}, 'c1'],
          ['write_file', {path: 'x.txt', content: 'x'}, 'c2'],
        ),
        textStep('ok'),
      ],
    }),
    sandbox,
    policy: 'read-only',
    loadTools: async () => ({tools: {echo}}),
    middleware: [
      {
        gate: (call, gate) =>
          call.toolName === 'echo'
            ? {
                decision: 'ask',
                action: {kind: 'exec', command: 'echo'} as never,
              }
            : {decision: 'allow', action: gate?.action ?? ({} as never)},
      },
    ],
    onEvent: e => {
      events.push(e);
      if (e.type === 'approval.request')
        void session.handle({
          type: 'approval.respond',
          requestId: e.requestId,
          decision: 'reject',
        });
    },
  });

  await session.handle({type: 'session.message', text: 'go'});
  const finished = events
    .filter(e => e.type === 'tool.finished')
    .map(e => e.type === 'tool.finished' && e.summary);

  assert.deepEqual(finished, [
    'Rejected by user',
    'Blocked by read-only policy',
  ]);
});

test('a token budget stops the turn before the next model call', async () => {
  const {sandbox} = tempSandbox();
  const events: CoreEvent[] = [];
  const session = new Session({
    model: new MockLanguageModelV4({
      doStream: [callsStep(['echo', {}, 'c1']), textStep('never')],
    }),
    sandbox,
    loadTools: async () => ({tools: {echo}}),
    middleware: [tokenBudget(10)],
    onEvent: e => events.push(e),
  });

  await session.handle({type: 'session.message', text: 'go'});
  const done = events.find(e => e.type === 'turn.finished');
  assert.equal(done?.type === 'turn.finished' && done.status, 'failed');
  assert.match(
    done?.type === 'turn.finished' ? (done.error ?? '') : '',
    /budget/,
  );
});
