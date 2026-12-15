import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-loop/protocol';
import type {SessionInfo} from '@n8n-loop/protocol/host-api/types';

import {SessionCache} from '../src/renderer/src/app/session-cache.ts';
import {shareStructure} from '../src/renderer/src/app/share-structure.ts';
import {endsInOpenFence} from '../src/renderer/src/components/markdown-blocks.ts';
import {groupBotItems} from '../src/renderer/src/features/transcript/bot-turns.ts';
import {
  type GroupCache,
  groupItems,
  groupItemsCached,
} from '../src/renderer/src/features/transcript/group-items.ts';
import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;
const usage = {inputTokens: 1, outputTokens: 1};

function turn(text: string, reply: string[]): CoreEvent[] {
  return [
    ev({type: 'turn.started', text, at: 1}),
    ev({
      type: 'tool.started',
      callId: `${text}-c`,
      tool: 'read_file',
      input: {path: 'a'},
    }),
    ev({type: 'tool.output', callId: `${text}-c`, chunk: 'ab'}),
    ev({type: 'tool.output', callId: `${text}-c`, chunk: 'cd'}),
    ev({type: 'tool.finished', callId: `${text}-c`, ok: true}),
    ...reply.map(t => ev({type: 'assistant.delta', text: t})),
    ev({type: 'turn.finished', status: 'completed', usage, steps: []}),
  ];
}

const strip = (x: unknown) =>
  JSON.parse(
    JSON.stringify(x, (k, v) =>
      k === 'id' && typeof v === 'string' && v.startsWith('local-') ? 'L' : v,
    ),
  );

test('batched events build the same transcript as one at a time', () => {
  const events = [
    ...turn('one', ['Hel', 'lo']),
    ...turn('two', ['a', 'b', 'c']),
  ];

  const oneByOne = events.reduce(
    (s, event) => reduce(s, {type: 'event', event}),
    emptyTranscript,
  );

  const batched = reduce(emptyTranscript, {type: 'events', events});
  assert.deepEqual(strip(batched.items), strip(oneByOne.items));
});

test('a batch changes its own item list in place, never the one it started from', () => {
  const before = reduce(emptyTranscript, {
    type: 'load',
    events: turn('one', ['Hel', 'lo']),
  });

  const items = before.items.slice();
  const last = items.at(-1);
  const after = reduce(before, {
    type: 'events',
    events: [
      ev({type: 'turn.started', text: 'two', at: 2}),
      ev({type: 'tool.started', callId: 'x', tool: 'read_file', input: {}}),
      ev({type: 'tool.finished', callId: 'x', ok: true}),
      ev({type: 'assistant.delta', text: 'a'}),
      ev({type: 'assistant.delta', text: 'b'}),
      ev({type: 'memory.updated', phase: 'observing'}),
    ],
  });

  assert.deepEqual(before.items, items);
  assert.equal(before.items.at(-1), last);
  assert.notEqual(after.items, before.items);
  // Unchanged items keep their identity.
  assert.equal(after.items[0], before.items[0]);
  assert.equal(emptyTranscript.items.length, 0);

  // A later batch copies again rather than changing the list the last one returned.
  const shown = after.items.slice();
  reduce(after, {
    type: 'events',
    events: [ev({type: 'tool.started', callId: 'y', tool: 'read_file'})],
  });

  assert.deepEqual(after.items, shown);
});

test('a call being written gets its input in place, and a call taken back with its turn can start again', () => {
  const write = ev({type: 'tool.started', callId: 'w', tool: 'edit'});
  const run = ev({
    type: 'tool.started',
    callId: 'w',
    tool: 'edit_file',
    input: {path: 'a'},
  });

  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [ev({type: 'turn.started', text: 'a', at: 1}), write, run],
  });

  const tools = t.items.filter(i => i.kind === 'tool');
  assert.equal(tools.length, 1);
  assert.deepEqual(tools[0], {
    kind: 'tool',
    id: 'w',
    tool: 'edit_file',
    input: {path: 'a'},
    output: '',
    status: 'running',
    writing: undefined,
  });

  // Withdrawn turns leave the transcript; the same call id starting again is a new row, one event at a time or batched.
  const withdrawn = ev({
    type: 'turn.finished',
    status: 'cancelled',
    withdrawn: true,
    usage,
  });

  const again = ev({type: 'turn.started', text: 'b', at: 2});
  for (const next of [
    [withdrawn, again, run].reduce(
      (s, event) => reduce(s, {type: 'event', event}),
      t,
    ),
    reduce(t, {type: 'events', events: [withdrawn, again, run]}),
  ])
    assert.equal(next.items.filter(i => i.kind === 'tool').length, 1);
});

test('cached grouping matches grouping the whole thread, and reuses earlier turns', () => {
  const cache: {current: GroupCache | null} = {current: null};
  let state = reduce(emptyTranscript, {
    type: 'load',
    events: [...turn('one', ['x']), ...turn('two', ['y'])],
  });

  const first = groupItemsCached(state.items, cache);
  assert.deepEqual(first, groupItems(state.items));
  assert.equal(groupItemsCached(state.items, {current: null}), first);
  assert.deepEqual(
    groupItemsCached(state.items, cache, groupBotItems),
    groupBotItems(state.items),
  );

  assert.deepEqual(groupItemsCached(state.items, cache), first);

  state = reduce(state, {
    type: 'events',
    events: [
      ev({type: 'turn.started', text: 'three', at: 1}),
      ev({type: 'assistant.delta', text: 'z'}),
    ],
  });

  // A new turn changes earlier turns' turnsAfter, so this regroups everything.
  assert.deepEqual(
    groupItemsCached(state.items, cache),
    groupItems(state.items),
  );

  const before = groupItemsCached(state.items, cache);

  state = reduce(state, {
    type: 'events',
    events: [ev({type: 'assistant.delta', text: 'zz'})],
  });

  const after = groupItemsCached(state.items, cache);
  assert.deepEqual(after, groupItems(state.items));
  assert.equal(after[0], before[0]);
});

test('shareStructure keeps unchanged parts and returns prev when equal', () => {
  const prev = {
    threads: [
      {id: 'a', status: 'idle'},
      {id: 'b', status: 'idle'},
    ],
    n: 1,
  };

  const same = shareStructure(prev, structuredClone(prev));
  assert.equal(same, prev);
  const next = shareStructure(prev, {
    threads: [
      {id: 'b', status: 'running'},
      {id: 'a', status: 'idle'},
    ],
    n: 1,
  });

  assert.notEqual(next, prev);
  assert.equal(next.threads[1], prev.threads[0]);
  assert.equal(next.threads[0]!.status, 'running');
});

test('endsInOpenFence', () => {
  assert.equal(endsInOpenFence('text\n```js\nconst a'), true);
  assert.equal(endsInOpenFence('```js\nconst a\n```'), false);
  assert.equal(endsInOpenFence('plain'), false);
});

test('a cached thread keeps its transcript until new events arrive or the host replaces it', () => {
  const cache = new SessionCache();
  const events = turn('first', ['one']);
  const info = {threadId: 't1', events} as SessionInfo;
  const initial = reduce(emptyTranscript, {type: 'load', events});
  cache.save(info, initial);
  assert.equal(cache.get('t1')?.transcript, initial);

  // Switch away before the last frame is drawn.
  const streamed = turn('follow-up', ['A', 'B']);
  const drawn = streamed.slice(0, -2);
  const next = reduce(initial, {type: 'events', events: drawn});
  cache.apply(drawn, initial, next);
  assert.equal(cache.get('t1')?.transcript, next);
  cache.apply(streamed.slice(-2));
  assert.equal(cache.get('t1')?.turns, 2);
  assert.equal(cache.get('t1')?.lastSeq, streamed.at(-1)?.seq);
  assert.equal(cache.get('t1')?.eventCount, events.length + streamed.length);
  assert.deepEqual(
    strip(cache.get('t1')?.transcript),
    strip(
      reduce(emptyTranscript, {
        type: 'load',
        events: [...events, ...streamed],
      }),
    ),
  );

  assert.deepEqual(
    strip(initial),
    strip(reduce(emptyTranscript, {type: 'load', events})),
  );

  const replacement = turn('recovered', ['done']);
  const recovered = reduce(emptyTranscript, {
    type: 'load',
    events: replacement,
  });

  cache.save({...info, events: replacement}, recovered);
  assert.equal(cache.get('t1')?.transcript, recovered);
  assert.equal(cache.get('t1')?.turns, 1);
});

test('one frame of reply text preserves prior items and matches a replay', () => {
  const events = turn('first', ['one']).slice(0, -1);
  const start = reduce(emptyTranscript, {type: 'load', events});
  const batch = ['two', 'three'].map(text =>
    ev({type: 'assistant.delta', text}),
  );

  const next = reduce(start, {type: 'events', events: batch});
  assert.deepEqual(
    strip(next),
    strip(
      reduce(emptyTranscript, {type: 'load', events: [...events, ...batch]}),
    ),
  );

  assert.deepEqual(
    strip(start),
    strip(reduce(emptyTranscript, {type: 'load', events})),
  );
});

test('switching between a long streamed reply and a short thread keeps both transcripts ready', () => {
  const cache = new SessionCache();
  const events = turn('short', ['done']);
  const short = reduce(emptyTranscript, {type: 'load', events});
  cache.save({threadId: 'short', events} as SessionInfo, short);

  const reply = turn('long', Array(13_000).fill('x'));
  const long = reduce(emptyTranscript, {type: 'load', events: reply});
  cache.save({threadId: 't1', events: reply} as SessionInfo, long);
  assert.equal(cache.get('short')?.transcript, short);
  cache.save({threadId: 'short', events} as SessionInfo, short);
  assert.equal(cache.get('t1')?.transcript, long);
  assert.equal(cache.get('t1')?.info.events.length, 0);
});

test('streaming evicts older transcripts while keeping the current thread available', () => {
  const events = turn('first', ['one']);
  const snapshot = reduce(emptyTranscript, {type: 'load', events});
  const tools = Array.from({length: 12_000}, (_, i) =>
    ev({type: 'tool.started', callId: `call-${i}`, tool: 'read_file'}),
  );

  for (const ids of [
    ['other', 't1'],
    ['t1', 'other'],
  ]) {
    const cache = new SessionCache();
    for (const threadId of ids)
      cache.save({threadId, events} as SessionInfo, snapshot);
    cache.apply(tools);
    assert.equal(cache.get('other'), undefined);
    assert.equal(
      cache.get('t1')?.transcript.items.length,
      snapshot.items.length + tools.length,
    );
  }
});
