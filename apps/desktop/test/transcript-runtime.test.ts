import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent, TurnRuntime} from '@n8n-loop/protocol';

import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;
const done = () =>
  ev({
    type: 'turn.finished',
    status: 'completed',
    usage: {inputTokens: 0, outputTokens: 0},
  });

const runtime = (name: string, effort: string | null): TurnRuntime => ({
  model: {id: name, name, providerName: 'P'},
  effort,
  policy: 'auto',
  network: 'full',
  placement: 'local',
  subagentModel: null,
  observerModel: null,
  smallModel: null,
  memoryWatch: 'on',
  messageWhileRunning: 'steer',
});

test("a turn notes the model and effort it switched to, not the thread's first", () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'a', runtime: runtime('Opus', 'high')}),
      done(),
      ev({type: 'turn.started', text: 'b'}),
      done(),
      // Only the policy changed: no note.
      ev({
        type: 'turn.started',
        text: 'c',
        runtime: {...runtime('Opus', 'high'), policy: 'yolo'},
      }),
      done(),
      ev({type: 'turn.started', text: 'd', runtime: runtime('Opus', 'low')}),
      done(),
    ],
  });

  const users = t.items.flatMap(i => (i.kind === 'user' ? [i] : []));
  assert.deepEqual(
    users.map(u => u.switchedTo),
    [undefined, undefined, undefined, {model: 'Opus', effort: 'low'}],
  );
});

test('replaying Fusion restores drafts, comparison and the inherited primary name', () => {
  const draft = {
    modelId: 'one',
    name: 'One',
    role: 'draft',
    status: 'done',
    text: 'First answer',
    inputTokens: 10,
    outputTokens: 5,
  };
  const entries = [
    draft,
    {...draft, modelId: 'two', name: 'Two', text: 'Second answer'},
    {...draft, role: 'analysis', text: 'Both answers agree'},
  ];
  const events = [
    ev({type: 'turn.started', text: 'first', runtime: runtime('Opus', null)}),
    done(),
    ev({
      type: 'turn.started',
      text: 'compare',
      fusion: {mode: 'custom', modelIds: ['one', 'two']},
    }),
    ev({
      type: 'fusion.progress',
      progress: {
        phase: 'complete',
        completed: 2,
        total: 2,
        failed: 0,
        inputTokens: 30,
        outputTokens: 15,
        entries,
      },
    }),
    done(),
    ev({type: 'turn.started', text: 'next', runtime: runtime('New', null)}),
  ];
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: JSON.parse(JSON.stringify(events)),
  });
  const user = t.items.filter(i => i.kind === 'user')[1];
  assert.equal(user?.fusionPrimary, 'Opus');
  assert.deepEqual(user?.fusionProgress?.entries, entries);
});

test('loading a batch of events matches applying them one by one', () => {
  const step = {
    model: 'Opus',
    inputTokens: 10,
    outputTokens: 5,
    cachedTokens: 0,
  };

  const events: CoreEvent[] = [
    ev({type: 'turn.started', text: 'first'}),
    ev({
      type: 'tool.started',
      callId: 'c1',
      tool: 'read_file',
      input: {path: 'a'},
    }),
    ev({type: 'tool.output', callId: 'c1', chunk: 'ok'}),
    ev({
      type: 'approval.request',
      requestId: 'r1',
      callId: 'c1',
      action: {kind: 'tool', tool: 'read_file', input: {}},
    }),
    ev({type: 'context.updated', contextTokens: 100, step}),
    // Turn fails with an auth error while c1 and r1 are still open.
    ev({
      type: 'turn.finished',
      status: 'failed',
      error: '401 Unauthorized API key',
      usage: {inputTokens: 10, outputTokens: 5},
    }),
    // Next turn closes the auth offer; assistant reply resolves it.
    ev({type: 'turn.started', text: 'second'}),
    ev({type: 'assistant.delta', text: 'hello'}),
    ev({
      type: 'tool.started',
      callId: 'c2',
      tool: 'read_file',
      input: {path: 'b'},
    }),
    ev({type: 'tool.finished', callId: 'c2', ok: true, output: 'done'}),
    done(),
    // Withdrawn turn rolls back items.
    ev({type: 'turn.started', text: 'withdrawn'}),
    ev({
      type: 'turn.finished',
      status: 'cancelled',
      withdrawn: true,
      usage: {inputTokens: 0, outputTokens: 0},
    }),
  ];

  const batch = reduce(emptyTranscript, {type: 'load', events});
  const single = events.reduce(
    (s, event) => reduce(s, {type: 'event', event}),
    emptyTranscript,
  );

  const stripIds = (t: typeof batch) => ({
    ...t,
    items: t.items.map(i => ({
      ...i,
      id: i.id.startsWith('local-') ? 'local' : i.id,
    })),
  });

  assert.deepEqual(stripIds(batch), stripIds(single));
});
