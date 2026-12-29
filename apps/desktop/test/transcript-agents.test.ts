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

const worktreeProposal = (branch = 'feat/script-mode-improvements') => ({
  kind: 'app' as const,
  proposal: {
    domain: 'worktree' as const,
    action: 'create' as const,
    branch,
    base: 'origin/main',
    from: 'main',
    to: branch,
    changes: [],
    carry: false,
  },
});

const nestedWorktreeAttempt = (
  callId: string,
  requestId: string,
  ok: boolean,
  summary: string,
) => [
  ev({
    type: 'approval.granted',
    requestId,
    callId,
    nested: true,
    action: worktreeProposal(),
  }),
  ev({
    type: 'approval.finished',
    requestId,
    callId,
    ok,
    summary,
  }),
];

test('failed nested werk_worktree retries inside run_script consolidate during the turn and fold on turn finish', () => {
  const events = [
    ev({type: 'turn.started', text: 'move this thread to a worktree', at: 1}),
    ev({
      type: 'tool.started',
      callId: 'script-1',
      tool: 'run_script',
      input: {title: 'Move thread to worktree'},
    }),
    ...nestedWorktreeAttempt(
      'script-1',
      'req-1',
      false,
      'Another worktree operation on this project is still running.',
    ),
    ...nestedWorktreeAttempt(
      'script-1',
      'req-2',
      false,
      'Another worktree operation on this project is still running.',
    ),
    ...nestedWorktreeAttempt(
      'script-1',
      'req-3',
      false,
      'Another worktree operation on this project is still running.',
    ),
    ...nestedWorktreeAttempt(
      'script-1',
      'req-4',
      false,
      'Another worktree operation on this project is still running.',
    ),
    // Outer run_script caught the errors and returned normally.
    ev({type: 'tool.finished', callId: 'script-1', ok: true, summary: 'Done'}),
  ];

  // While the turn is still running: 4 failed retries collapse into one proposal row with attempts: 4,
  // and the outer run_script tool row is NOT hidden by the nested proposals.
  const live = reduce(emptyTranscript, {type: 'load', events});
  const approvalIds = live.items
    .filter(i => i.kind === 'approval')
    .map(i => i.id);

  assert.deepEqual(approvalIds, ['req-1', 'req-2', 'req-3', 'req-4']);

  const liveGrouped = groupItems(live.items);
  const proposals = liveGrouped.filter(g => g.kind === 'proposal');
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]?.attempts, 4);
  assert.equal(proposals[0]?.approval.outcome?.status, 'error');
  assert.equal(
    liveGrouped.some(g => g.kind === 'activity'),
    true,
  );

  // Once the turn finishes: all 4 failed attempts fold into "Worked for…", leaving zero proposal cards outside.
  const finished = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ...events,
      ev({type: 'assistant.delta', text: "Couldn't move the thread."}),
      ev({type: 'turn.finished', status: 'completed', usage: step}),
    ],
  });

  const finishedGrouped = groupItems(finished.items);
  assert.deepEqual(
    finishedGrouped.map(g => g.kind),
    ['user', 'worked', 'assistant', 'fork-point'],
  );

  const worked = finishedGrouped[1];
  assert.equal(worked?.kind, 'worked');

  if (worked?.kind === 'worked') {
    const foldedProposals = worked.items.filter(g => g.kind === 'proposal');
    assert.equal(foldedProposals.length, 1);
    assert.equal(foldedProposals[0]?.attempts, 4);
  }
});

test('3 failed nested worktree retries then 1 success folds the failures and keeps only the succeeded card', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'move this thread', at: 1}),
      ev({
        type: 'tool.started',
        callId: 'script-2',
        tool: 'run_script',
        input: {title: 'Retry move'},
      }),
      ...nestedWorktreeAttempt('script-2', 'r1', false, 'Locked'),
      ...nestedWorktreeAttempt('script-2', 'r2', false, 'Locked'),
      ...nestedWorktreeAttempt('script-2', 'r3', false, 'Locked'),
      ...nestedWorktreeAttempt('script-2', 'r4', true, 'Moved'),
      ev({
        type: 'tool.finished',
        callId: 'script-2',
        ok: true,
        summary: 'Done',
      }),
      ev({type: 'assistant.delta', text: 'Moved!'}),
      ev({type: 'turn.finished', status: 'completed', usage: step}),
    ],
  });

  const grouped = groupItems(t.items);
  assert.deepEqual(
    grouped.map(g => g.kind),
    ['user', 'worked', 'proposal', 'assistant', 'fork-point'],
  );

  const keptProposal = grouped[2];
  assert.equal(keptProposal?.kind, 'proposal');

  if (keptProposal?.kind === 'proposal') {
    assert.equal(keptProposal.approval.id, 'r4');
    assert.equal(keptProposal.approval.outcome?.status, 'ok');
    assert.equal(keptProposal.attempts, undefined);
  }

  const worked = grouped[1];

  if (worked?.kind === 'worked') {
    const foldedProposals = worked.items.filter(g => g.kind === 'proposal');
    assert.equal(foldedProposals.length, 1);
    assert.equal(foldedProposals[0]?.attempts, 3);
  }
});

test('legacy approval.granted without requestId produces unique IDs on repeated callId', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'move'}),
      ev({type: 'tool.started', callId: 'c1', tool: 'run_script', input: {}}),
      ev({type: 'approval.granted', callId: 'c1', action: worktreeProposal()}),
      ev({type: 'approval.granted', callId: 'c1', action: worktreeProposal()}),
      ev({type: 'approval.granted', callId: 'c1', action: worktreeProposal()}),
    ],
  });

  const ids = t.items.filter(i => i.kind === 'approval').map(i => i.id);
  assert.deepEqual(ids, ['granted-c1', 'granted-c1-2', 'granted-c1-3']);
});

test('outer tool.finished finalizes any still-running nested approval as error', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'move'}),
      ev({
        type: 'tool.started',
        callId: 's-crash',
        tool: 'run_script',
        input: {},
      }),
      ev({
        type: 'approval.granted',
        requestId: 'req-hanging',
        callId: 's-crash',
        nested: true,
        action: worktreeProposal(),
      }),
      ev({
        type: 'tool.finished',
        callId: 's-crash',
        ok: false,
        summary: 'Timed out',
      }),
    ],
  });

  const approval = t.items.find(i => i.kind === 'approval');
  assert.equal(approval?.kind, 'approval');

  if (approval?.kind === 'approval') {
    assert.deepEqual(approval.outcome, {status: 'error', summary: 'Timed out'});
  }
});

test('failed nested thread start inside run_script does not join StartedThreadsCard', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'start threads', at: 1}),
      ev({type: 'tool.started', callId: 's-th', tool: 'run_script', input: {}}),
      ev({
        type: 'approval.granted',
        requestId: 'th-1',
        callId: 's-th',
        nested: true,
        action: {
          kind: 'app',
          proposal: {
            domain: 'thread',
            threadId: 't-1',
            title: 'Task A',
            prompt: 'go',
            workspaceId: 'p',
            worktreeId: null,
            placement: 'local',
            places: [],
          },
        },
      }),
      ev({
        type: 'approval.finished',
        requestId: 'th-1',
        callId: 's-th',
        ok: false,
        summary: 'Failed to create worktree',
      }),
      ev({type: 'tool.finished', callId: 's-th', ok: true, summary: 'Done'}),
      ev({type: 'assistant.delta', text: 'Could not start Task A.'}),
      ev({type: 'turn.finished', status: 'completed', usage: step}),
    ],
  });

  const grouped = groupItems(t.items);
  assert.deepEqual(
    grouped.map(g => g.kind),
    ['user', 'worked', 'assistant', 'fork-point'],
  );
});

test('nested thread start tracks running -> ok outcome independently of outer run_script', () => {
  const whileRunning = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'start thread', at: 1}),
      ev({
        type: 'tool.started',
        callId: 's-th-2',
        tool: 'run_script',
        input: {},
      }),
      ev({
        type: 'approval.granted',
        requestId: 'th-live',
        callId: 's-th-2',
        nested: true,
        action: {
          kind: 'app',
          proposal: {
            domain: 'thread',
            threadId: 't-live',
            title: 'Task Live',
            prompt: 'go',
            workspaceId: 'p',
            worktreeId: null,
            placement: 'local',
            places: [],
          },
        },
      }),
    ],
  });

  const runningThreads = groupItems(whileRunning.items).find(
    g => g.kind === 'threads',
  );

  assert.equal(runningThreads?.kind, 'threads');

  if (runningThreads?.kind === 'threads') {
    assert.equal(runningThreads.items[0]?.call, undefined);
    assert.equal(runningThreads.items[0]?.approval.outcome?.status, 'running');
  }

  const afterDone = reduce(whileRunning, {
    type: 'event',
    event: ev({
      type: 'approval.finished',
      requestId: 'th-live',
      callId: 's-th-2',
      ok: true,
      summary: 'Started',
    }),
  });

  const doneThreads = groupItems(afterDone.items).find(
    g => g.kind === 'threads',
  );

  assert.equal(doneThreads?.kind, 'threads');

  if (doneThreads?.kind === 'threads') {
    assert.equal(doneThreads.items[0]?.approval.outcome?.status, 'ok');
  }
});

test('repeated failed direct call_tool worktree proposals also consolidate and fold', () => {
  const directFail = (id: string) => [
    ev({
      type: 'tool.started',
      callId: id,
      tool: 'werk_worktree',
      input: {action: 'create', branch: 'feat/direct'},
    }),
    ev({
      type: 'approval.granted',
      requestId: `req-${id}`,
      callId: id,
      action: worktreeProposal('feat/direct'),
    }),
    ev({
      type: 'tool.finished',
      callId: id,
      ok: false,
      summary: 'Branch already checked out',
    }),
  ];

  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'move', at: 1}),
      ...directFail('d1'),
      ...directFail('d2'),
      ...directFail('d3'),
      ev({type: 'assistant.delta', text: 'Could not move.'}),
      ev({type: 'turn.finished', status: 'completed', usage: step}),
    ],
  });

  const grouped = groupItems(t.items);
  assert.deepEqual(
    grouped.map(g => g.kind),
    ['user', 'worked', 'assistant', 'fork-point'],
  );

  const worked = grouped[1];

  if (worked?.kind === 'worked') {
    const proposals = worked.items.filter(g => g.kind === 'proposal');
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]?.attempts, 3);
  }
});

test('consecutive failed MCP proposals for different servers are NOT merged into one retry row', () => {
  const mcpFail = (callId: string, name: string, summary: string) => [
    ev({
      type: 'tool.started',
      callId,
      tool: 'werk_mcp',
      input: {action: 'remove', name},
    }),
    ev({
      type: 'approval.request',
      requestId: `req-${callId}`,
      callId,
      action: {
        kind: 'app',
        proposal: {
          domain: 'mcp',
          request: {type: 'mcp.remove', name},
        },
      },
    }),
    ev({
      type: 'approval.resolved',
      requestId: `req-${callId}`,
      approved: true,
    }),
    ev({type: 'tool.finished', callId, ok: false, summary}),
  ];

  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'remove servers'}),
      ...mcpFail('m1', 'slack', 'Slack removal failed'),
      ...mcpFail('m2', 'linear', 'Linear removal failed'),
      ...mcpFail('m3', 'linear', 'Linear removal failed again'),
    ],
  });

  const proposals = groupItems(t.items).filter(g => g.kind === 'proposal');
  assert.equal(proposals.length, 2);
  assert.equal(proposals[0]?.attempts, undefined);
  assert.equal(proposals[1]?.attempts, 2);
});

test('turn.finished marks still-running nested approval as interrupted error on recovery', () => {
  const t = reduce(emptyTranscript, {
    type: 'load',
    events: [
      ev({type: 'turn.started', text: 'move', at: 1}),
      ev({
        type: 'tool.started',
        callId: 's-recover',
        tool: 'run_script',
        input: {},
      }),
      ev({
        type: 'approval.granted',
        requestId: 'req-recover',
        callId: 's-recover',
        nested: true,
        action: worktreeProposal(),
      }),
      // Recovery appends only turn.finished without tool.finished or approval.finished.
      ev({
        type: 'turn.finished',
        status: 'interrupted',
        usage: step,
      }),
    ],
  });

  const approval = t.items.find(i => i.kind === 'approval');
  assert.equal(approval?.kind, 'approval');

  if (approval?.kind === 'approval') {
    assert.deepEqual(approval.outcome, {
      status: 'error',
      summary: 'Interrupted',
    });
  }
});
