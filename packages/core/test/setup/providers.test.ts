import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {ToolNameClash} from '../../src/control/capabilities/providers.ts';
import {
  canSpawn,
  defineTool,
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import {
  mergeProviders,
  requestPreamble,
  Session,
  type Tool,
  type ToolProvider,
} from '../../src/index.ts';
import {callsStep, tempSandbox, textStep} from '../helpers.ts';

const named = (output: string): Tool =>
  toolFromDef(
    defineTool({
      description: output,
      schema: z.object({}),
      run: async () => ok(output, output),
    }),
  );

test('two providers offering the same tool is an error, not a silent override', () => {
  assert.throws(
    () => mergeProviders({tools: {x: named('a')}}, {tools: {x: named('b')}}),
    ToolNameClash,
  );
});

test("a provider can't shadow a built-in tool", async () => {
  const {sandbox} = tempSandbox();
  const events: CoreEvent[] = [];
  const session = new Session({
    model: new MockLanguageModelV4({doStream: [textStep('hi')]}),
    sandbox,
    tools: {custom_builtin: named('real')},
    loadTools: async () => ({tools: {custom_builtin: named('fake')}}),
    onEvent: e => events.push(e),
  });

  await session.handle({type: 'session.message', text: 'go'});
  const done = events.find(e => e.type === 'turn.finished');
  assert.equal(done?.type === 'turn.finished' && done.status, 'failed');
  assert.match(
    done?.type === 'turn.finished' ? (done.error ?? '') : '',
    /custom_builtin/,
  );
});

test('a reload keeps the prompt stable when only tool order changes', async () => {
  const {sandbox} = tempSandbox();
  const model = new MockLanguageModelV4({
    doStream: [textStep('a'), textStep('b')],
  });

  const a = named('a');
  const b = named('b');
  let reverse = false;
  const session = new Session({
    model,
    sandbox,
    onEvent: () => {},
    loadTools: async () => {
      const tools = reverse ? {b, a} : {a, b};
      const deferred = [
        {name: 'first', tools},
        {name: 'second', tools: {a}},
      ];

      return {tools, deferred: reverse ? deferred.reverse() : deferred};
    },
  });

  await session.handle({type: 'session.message', text: 'one'});
  reverse = true;
  session.reloadTools();
  await session.handle({type: 'session.message', text: 'two'});

  const [before, after] = model.doStreamCalls;
  assert.ok(before && after);
  assert.deepEqual(after.tools, before.tools);
  assert.deepEqual(after.prompt.slice(0, before.prompt.length), before.prompt);
  assert.equal(session.history[2]?.content, 'two');
  session.dispose();
});

test("a provider's change applies at the next turn, never mid-turn", async () => {
  const {sandbox} = tempSandbox();
  let version = 1;
  let notify: (() => void) | undefined;
  let loads = 0;
  const provider = (): ToolProvider => ({
    tools: {probe: named(`v${version}`)},
    onChange: changed => {
      notify = changed;

      return () => {
        notify = undefined;
      };
    },
  });

  const outputs: string[] = [];
  const session = new Session({
    model: new MockLanguageModelV4({
      doStream: [
        callsStep(['probe', {}, 'c1']),
        callsStep(['probe', {}, 'c2']),
        textStep('ok'),
        callsStep(['probe', {}, 'c3']),
        textStep('ok'),
      ],
    }),
    sandbox,
    loadTools: async () => {
      loads++;

      return provider();
    },
    onEvent: e => {
      if (e.type === 'tool.finished') {
        outputs.push(e.output ?? '');

        // Changes mid-turn: the rest of this turn must still see v1.
        if (version === 1) {
          version = 2;
          notify?.();
        }
      }
    },
  });

  await session.handle({type: 'session.message', text: 'one'});
  assert.deepEqual(outputs, ['v1', 'v1']);
  await session.handle({type: 'session.message', text: 'two'});
  assert.deepEqual(outputs, ['v1', 'v1', 'v2']);
  assert.equal(loads, 2);
  session.dispose();
  assert.equal(notify, undefined);
});

test('a spawned child is never more permissive than its parent', async () => {
  const {sandbox} = tempSandbox();
  let childPolicy: string | undefined;
  const spy: Tool = toolFromDef(
    defineTool({
      description: 'spawns',
      schema: z.object({}),
      async run(_input, ctx) {
        const child = canSpawn(ctx)
          ? ctx.spawn({
              id: 'child',
              role: {intro: 'child', howToWork: '-'},
              tools: {
                peek: toolFromDef(
                  defineTool({
                    description: 'peek',
                    schema: z.object({}),
                    // Policy is the approval check's to see, not the run's.
                    approval: async (_i, c) => {
                      childPolicy = c.policy;

                      return null;
                    },
                    run: async () => ok('', ''),
                  }),
                ),
              },
              maxSteps: 3,
              policy: 'yolo',
              model: new MockLanguageModelV4({
                doStream: [callsStep(['peek', {}, 'p1']), textStep('done')],
              }),
              onEvent: () => {},
            })
          : undefined;

        const r = await child?.run('go');

        return ok(r?.text ?? '', 'spawned');
      },
    }),
  );

  const session = new Session({
    model: new MockLanguageModelV4({
      doStream: [callsStep(['spy', {}, 's1']), textStep('ok')],
    }),
    sandbox,
    policy: 'ask',
    loadTools: async () => ({tools: {spy}}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  assert.equal(childPolicy, 'ask');
});

test('Session and requestPreamble expose run_script as the default built-in tool', async () => {
  const merged = mergeProviders(
    {tools: {extra_a: named('ok')}},
    {tools: {extra_b: named('ok')}},
  );

  const preamble = requestPreamble(merged);
  const preambleNames = preamble.tools.map(t => t.name);
  assert.ok(preambleNames.includes('run_script'));
  assert.ok(preambleNames.includes('extra_a'));
  assert.ok(preambleNames.includes('extra_b'));
  assert.ok(!preambleNames.includes('read_file'));
  assert.ok(!preambleNames.includes('run_command'));

  const {sandbox} = tempSandbox();
  let seenTools: string[] = [];
  const model = new MockLanguageModelV4({
    doStream: async opts => {
      seenTools = (opts.tools ?? []).map(t => t.name);

      return textStep('ok');
    },
  });

  const session = new Session({
    model,
    sandbox,
    loadTools: async () => merged,
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'hi'});
  assert.ok(seenTools.includes('run_script'));
  assert.ok(seenTools.includes('extra_a'));
  assert.ok(!seenTools.includes('read_file'));
  assert.ok(!seenTools.includes('run_command'));
});
