import assert from 'node:assert/strict';
import {test} from 'node:test';

import {threadUsage} from '@n8n-werk/host';
import type {CoreEvent} from '@n8n-werk/protocol';

import {
  activityLabel,
  activitySummary,
  groupItems,
} from '../src/renderer/src/features/transcript/group-items.ts';
import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;
const step = {
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

const events: CoreEvent[] = [
  ev({type: 'turn.started', text: 'explore', at: 1}),
  ev({
    type: 'tool.started',
    callId: 'c1',
    tool: 'spawn_agent',
    input: {description: 'Find login'},
  }),
  ev({
    type: 'agent.started',
    callId: 'c1',
    agentId: 'c1',
    agent: 'explore',
    description: 'Find login',
    task: 'Where?',
    model: 'Claude Sonnet 4.5',
  }),
  ev({
    type: 'agent.tool',
    callId: 'c1',
    agentId: 'c1',
    toolCallId: 's1',
    tool: 'search',
    subject: 'login',
    status: 'running',
  }),
  ev({type: 'agent.step', callId: 'c1', agentId: 'c1', step}),
  ev({
    type: 'agent.tool',
    callId: 'c1',
    agentId: 'c1',
    toolCallId: 's1',
    tool: 'search',
    status: 'ok',
    summary: '3 matches',
  }),
];

test("a subagent's progress lands on its spawn_agent call, and its tokens count towards the turn", () => {
  const t = reduce(emptyTranscript, {type: 'load', events});
  const item = t.items.find(i => i.kind === 'tool');
  assert.equal(item?.kind === 'tool' && item.agent?.status, 'running');
  assert.equal(item?.kind === 'tool' && item.agent?.model, 'Claude Sonnet 4.5');
  assert.deepEqual(item?.kind === 'tool' && item.agent?.tools, [
    {
      id: 's1',
      tool: 'search',
      subject: 'login',
      status: 'ok',
      summary: '3 matches',
    },
  ]);

  assert.deepEqual(t.turnSteps, [step]);
  // It doesn't fill the parent's context: no context.updated came from it.
  assert.equal(t.contextTokens, 0);
});

test('an interrupted turn offers to continue until another turn starts', () => {
  const interrupted = [
    ...events,
    ev({
      type: 'turn.finished',
      status: 'interrupted',
      usage: {inputTokens: 100, outputTokens: 20},
    }),
  ];

  let t = reduce(emptyTranscript, {type: 'load', events: interrupted});
  const notice = t.items.find(i => i.kind === 'notice');
  assert.equal(notice?.kind === 'notice' && notice.resumable, true);
  const call = t.items.find(i => i.kind === 'tool');
  assert.equal(
    call?.kind === 'tool' && call.status,
    'error',
    'nothing still spins after the turn ended',
  );

  assert.equal(call?.kind === 'tool' && call.agent?.status, 'interrupted');

  t = reduce(t, {
    type: 'event',
    event: ev({
      type: 'turn.started',
      text: 'go on',
      intent: {kind: 'resume'},
    }),
  });

  const after = t.items.find(i => i.kind === 'notice');
  assert.equal(after?.kind === 'notice' && after.resumable, false);
});

test('a subagent the user stopped before it started reads as stopped, not failed', () => {
  const finished = (status: string) =>
    reduce(emptyTranscript, {
      type: 'load',
      events: [
        ev({type: 'turn.started', text: 'plan it'}),
        // Stopped while the model was still writing the call: no input, and no subagent ever reported in.
        ev({type: 'tool.started', callId: 'w1', tool: 'spawn_agent'}),
        ev({
          type: 'turn.finished',
          status,
          usage: {inputTokens: 1, outputTokens: 1},
        }),
      ],
    }).items.find(i => i.kind === 'tool');

  const stopped = finished('cancelled');
  assert.equal(stopped?.kind === 'tool' && stopped.status, 'error');
  assert.equal(stopped?.kind === 'tool' && stopped.stopped, true);

  const failed = finished('failed');
  assert.equal(failed?.kind === 'tool' && failed.stopped, undefined);
});

test('subagents started together share one card; one started later gets its own', () => {
  const spawn = (id: string) =>
    ev({type: 'tool.started', callId: id, tool: 'spawn_agent', input: {}});

  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'go'}),
      spawn('a1'),
      spawn('a2'),
      ev({
        type: 'tool.started',
        callId: 'r1',
        tool: 'read_file',
        input: {path: 'x'},
      }),
      spawn('a3'),
    ],
  });

  const groups = groupItems(t.items).filter(g => g.kind === 'agents');
  assert.deepEqual(
    groups.map(g => (g.kind === 'agents' ? g.calls.map(c => c.id) : [])),
    [['a1', 'a2'], ['a3']],
  );
});

const start = (id: string, ok = true) => [
  ev({
    type: 'tool.started',
    callId: id,
    tool: 'werk_threads',
    input: {title: id},
  }),
  ev({
    type: 'approval.granted',
    callId: id,
    action: {
      kind: 'app',
      proposal: {
        domain: 'thread',
        threadId: `t-${id}`,
        title: id,
        prompt: 'go',
        workspaceId: 'p',
        worktreeId: null,
        placement: 'local',
        places: [],
      },
    },
  }),
  ev({type: 'tool.finished', callId: id, ok, summary: ok ? 'Started' : 'No'}),
];

test('threads started one after another share one card; a failed start stays on its own', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'split it up'}),
      ...start('s1'),
      ...start('s2'),
      ...start('s3', false),
      ev({
        type: 'tool.started',
        callId: 'r1',
        tool: 'read_file',
        input: {path: 'x'},
      }),
      ...start('s4'),
    ],
  });

  assert.deepEqual(
    groupItems(t.items)
      .filter(g => g.kind === 'threads' || g.kind === 'proposal')
      .map(g =>
        g.kind === 'threads'
          ? g.items.map(i => i.call?.id)
          : g.kind === 'proposal'
            ? g.call?.id
            : null,
      ),
    [['s1', 's2'], 's3', ['s4']],
  );
});

test('started threads stay in view when the finished turn folds its work', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'split it up', at: 1}),
      ...start('f1'),
      ...start('f2'),
      ...start('f3', false),
      ev({type: 'assistant.delta', text: 'Done.'}),
      ev({type: 'turn.finished', status: 'completed', usage: step}),
    ],
  });

  const grouped = groupItems(t.items);
  assert.deepEqual(
    grouped.map(g => g.kind),
    ['user', 'worked', 'threads', 'assistant', 'fork-point'],
  );

  const threads = grouped[2];
  assert.deepEqual(
    threads?.kind === 'threads' && threads.items.map(i => i.call?.id),
    ['f1', 'f2'],
  );
});

test('a call shows while the model writes it, and the same row gets its input when it runs', () => {
  const writing = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'draw it'}),
      ev({type: 'tool.started', callId: 'v1', tool: 'show_canvas'}),
    ],
  });

  const row = writing.items.find(i => i.kind === 'tool');
  assert.equal(row?.kind === 'tool' && row.writing, true);
  const [group] = groupItems(writing.items).filter(g => g.kind === 'activity');

  assert.deepEqual(group?.kind === 'activity' && activityLabel(group.items), [
    {text: 'Drawing canvas…'},
  ]);

  const ran = reduce(writing, {
    type: 'event',
    event: ev({
      type: 'tool.started',
      callId: 'v1',
      tool: 'show_canvas',
      input: {title: 'Planes'},
    }),
  });

  const tools = ran.items.filter(i => i.kind === 'tool');
  assert.equal(tools.length, 1);
  assert.equal(tools[0]?.kind === 'tool' && tools[0].writing, undefined);
  assert.deepEqual(tools[0]?.kind === 'tool' && tools[0].input, {
    title: 'Planes',
  });
});

test('a finished subagent keeps how long it ran', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ...events,
      ev({
        type: 'agent.finished',
        callId: 'c1',
        agentId: 'c1',
        status: 'completed',
        usage: {inputTokens: 1, outputTokens: 1},
        durationMs: 42_000,
      }),
    ],
  });

  const item = t.items.find(i => i.kind === 'tool');
  assert.equal(item?.kind === 'tool' && item.agent?.durationMs, 42_000);
});

test("usage by day includes subagents' model calls", () => {
  const [entry] = threadUsage(
    {id: 't1', workspaceId: 'p', createdAt: 0, updatedAt: 0},
    events,
  );

  assert.equal(entry?.calls, 1);
  assert.equal(entry?.usage.inputTokens, 100);
});

test('activitySummary rolls up exploration, shortens skills, prioritizes edits, and separates live calls', () => {
  const summary = activitySummary([
    {
      kind: 'tool',
      id: '1',
      tool: 'search',
      input: {pattern: 'a'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '2',
      tool: 'search',
      input: {pattern: 'b'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '3',
      tool: 'read_file',
      input: {path: 'a.ts'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '4',
      tool: 'read_file',
      input: {path: 'b.ts'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '5',
      tool: 'list_files',
      input: {},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '6',
      tool: 'load_skill',
      input: {name: 'run-tests-and-typecheck'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '7',
      tool: 'edit_file',
      input: {path: 'a.ts'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '8',
      tool: 'run_command',
      input: {command: 'pnpm test'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '9',
      tool: 'run_command',
      input: {command: 'pnpm lint'},
      output: '',
      status: 'running',
    },
  ]);

  assert.deepEqual(
    summary.done.map(p => p.text),
    ['edited 1 file', 'ran 1 command', 'explored 2 files', 'loaded 1 skill'],
  );

  assert.equal(
    summary.done[2]?.title,
    'searched 2 times · read 2 files · listed 1 folder',
  );

  assert.equal(summary.done[3]?.title, 'run-tests-and-typecheck');
  assert.deepEqual(summary.live, ['running command…']);
});

test('activitySummary keeps a single exploration tool specific', () => {
  const summary = activitySummary([
    {
      kind: 'tool',
      id: '1',
      tool: 'read_file',
      input: {path: 'a.ts'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '2',
      tool: 'read_file',
      input: {path: 'b.ts'},
      output: '',
      status: 'ok',
    },
  ]);

  assert.deepEqual(summary.done, [{text: 'read 2 files'}]);
  assert.deepEqual(summary.live, []);
});

test('activitySummary labels run_script as steps and surfaces live step title', () => {
  const summary = activitySummary([
    {
      kind: 'tool',
      id: '1',
      tool: 'run_script',
      input: {title: 'Find transcript files'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '2',
      tool: 'run_script',
      input: {title: 'Inspect activitySummary'},
      output: '',
      status: 'ok',
    },
    {
      kind: 'tool',
      id: '3',
      tool: 'run_script',
      input: {title: 'Update step labels and run tests'},
      output: '',
      status: 'running',
    },
  ]);

  assert.deepEqual(summary.done, [{text: 'completed 2 steps'}]);
  assert.deepEqual(summary.live, ['Update step labels and run tests…']);
});

test('activitySummary falls back to working… when a running run_script has no title yet', () => {
  const summary = activitySummary([
    {
      kind: 'tool',
      id: '1',
      tool: 'run_script',
      input: {},
      output: '',
      status: 'running',
      writing: true,
    },
  ]);

  assert.deepEqual(summary.done, []);
  assert.deepEqual(summary.live, ['working…']);
});
