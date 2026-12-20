import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  collectArtifacts,
  shapesArtifacts,
} from '../src/renderer/src/features/artifacts/model.ts';
import {
  fileChanges,
  touchesFiles,
} from '../src/renderer/src/features/changes/file-changes.ts';
import {
  continueLive,
  liveAfter,
  statusOf,
} from '../src/renderer/src/features/terminal/live-output.ts';
import {
  emptyTranscript,
  type Item,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;
const run = (events: CoreEvent[]) =>
  reduce(emptyTranscript, {type: 'events', events});

const tool = (items: Item[], id: string) =>
  items.find(i => i.kind === 'tool' && i.id === id) as Extract<
    Item,
    {kind: 'tool'}
  >;

const line = (i: number) => `line ${i} ${'x'.repeat(40)}\n`;

test('streamed counts every chunk, even once the start of the output is cut', () => {
  const chunks = Array.from({length: 5_000}, (_, i) => line(i));
  let t = run([
    ev({type: 'turn.started', text: 'go', at: 1}),
    ev({
      type: 'tool.started',
      callId: 'c',
      tool: 'run_command',
      input: {command: 'yes'},
    }),
  ]);

  for (const chunk of chunks)
    t = reduce(t, {
      type: 'event',
      event: ev({type: 'tool.output', callId: 'c', chunk}),
    });

  const item = tool(t.items, 'c');
  const total = chunks.join('');
  assert.equal(item.streamed, total.length);
  assert.ok(item.output.length < total.length, 'the output was cut');
  assert.ok(total.endsWith(item.output));
});

test("a job keeps its streamed count, and loses it when the ending's tail replaces its output", () => {
  const start = [
    ev({type: 'turn.started', text: 'go', at: 1}),
    ev({
      type: 'tool.started',
      callId: 'c',
      tool: 'run_command',
      input: {command: 'dev'},
    }),
    ev({type: 'tool.output', callId: 'c', chunk: 'ready\n'}),
    ev({
      type: 'job.updated',
      callId: 'c',
      jobId: 'j',
      state: 'running',
      startedAt: 1,
    }),
    ev({type: 'tool.output', callId: 'c', chunk: 'GET /\n'}),
  ];

  const kept = tool(run(start).items, 'c');
  assert.equal(kept.job?.streamed, 'ready\nGET /\n'.length);

  const replaced = tool(
    run([
      ...start,
      ev({
        type: 'job.updated',
        callId: 'c',
        jobId: 'j',
        state: 'exited',
        startedAt: 1,
        exitCode: 0,
        output: 'a much longer tail than what streamed\n',
      }),
    ]).items,
    'c',
  );

  assert.equal(replaced.job?.streamed, undefined);
});

test('the terminal writes only new output and ends up showing all of it, across cuts', () => {
  const head = '\0yes';
  const chunks = Array.from({length: 4_000}, (_, i) =>
    i % 7 === 0 ? `${line(i)}\n  ` : line(i),
  );

  let t = run([
    ev({type: 'turn.started', text: 'go', at: 1}),
    ev({
      type: 'tool.started',
      callId: 'c',
      tool: 'run_command',
      input: {command: 'yes'},
    }),
  ]);

  let screen = '';
  let live = null as ReturnType<typeof liveAfter>;
  let redraws = 0;

  // Several chunks a frame, as the batcher hands them over.
  for (let i = 0; i < chunks.length; i += 3) {
    t = reduce(t, {
      type: 'events',
      events: chunks
        .slice(i, i + 3)
        .map(chunk => ev({type: 'tool.output', callId: 'c', chunk})),
    });

    const {output, streamed} = tool(t.items, 'c');
    const next = continueLive(live, head, output, streamed, true);

    if (next) {
      screen += next.write;
      live = next.live;
    } else {
      redraws++;
      screen = output.replace(/\s+$/, '');
      live = liveAfter(head, output, streamed, true);
    }
  }

  assert.equal(screen, chunks.join('').replace(/\s+$/, ''));
  assert.equal(redraws, 1, 'only the first output starts the screen');
});

test('the terminal starts over when the command changes, it stops, or more arrived than the output holds', () => {
  const live = liveAfter('\0a', 'out\n', 4, true)!;
  assert.equal(live.held, '\n');
  assert.equal(continueLive(live, '\0b', 'out\nmore', 8, true), null);
  assert.equal(continueLive(live, '\0a', 'out\nmore', 8, false), null);
  assert.equal(continueLive(live, '\0a', 'more', 20, true), null);
  assert.equal(continueLive(live, '\0a', 'out\n', 4, true), null);
  assert.deepEqual(
    continueLive(live, '\0a', 'out\nmore', 8, true)?.write,
    '\nmore',
  );

  assert.equal(liveAfter('\0a', '  ', 2, true)?.body, false);
  assert.equal(liveAfter('\0a', 'x', 1, true)?.body, true);
});

test('the status is read from the end of the output, with its exit code', () => {
  assert.deepEqual(statusOf('ok\n\n[exit code 0]'), {
    index: 4,
    label: 'exit code 0',
    code: '0',
  });

  assert.equal(statusOf('x\n\n[exit code -1]\n')?.code, '-1');
  assert.equal(statusOf('x\n\n[exit code null]')?.code, 'null');
  assert.equal(statusOf('x\n\n[timed out]')?.code, undefined);
  assert.equal(statusOf('[stopped by you]')?.label, 'stopped by you');
  assert.equal(statusOf('[ended when the app closed]')?.index, 0);
  assert.equal(statusOf('[exit code 0] and then more'), null);
  assert.equal(statusOf(''), null);
});

test('long runs of blank lines and spaces take no time to trim or read a status from', () => {
  // On these, a regex ending in \s*$ took over a second each, every frame a command streamed.
  const outputs = [
    `${' '.repeat(100_000)}x`,
    `${'\n'.repeat(100_000)}x`,
    `x${' \n'.repeat(50_000)}`,
    `${'\n'.repeat(100_000)}[exit code 0]`,
  ];

  const start = performance.now();

  for (const output of outputs) {
    statusOf(output);
    const live = liveAfter('\0a', output, output.length, true);
    continueLive(live, '\0a', `${output}${output}`, output.length * 2, true);
  }

  assert.ok(performance.now() - start < 100, 'well under a frame or two');
  assert.equal(
    statusOf(`${'\n'.repeat(100_000)}[exit code 0]`)?.index,
    100_000,
  );

  const held = liveAfter('\0a', `x${' \n'.repeat(5)}`, 11, true)!;
  assert.equal(held.held, ' \n'.repeat(5));
});

test('edits and artifacts come out the same from only the items they read', () => {
  const events: CoreEvent[] = [];

  for (let n = 0; n < 30; n++) {
    events.push(ev({type: 'turn.started', text: `t${n}`, at: n}));
    events.push(
      ev({type: 'assistant.delta', text: 'working'}),
      ev({
        type: 'tool.started',
        callId: `e${n}`,
        tool: n % 3 === 0 ? 'write_file' : 'edit_file',
        input:
          n % 3 === 0
            ? {path: `f${n % 4}.ts`, content: 'a\nb\n'}
            : {path: `f${n % 4}.ts`, old_string: 'a', new_string: 'b\nc'},
      }),
      ev({type: 'tool.finished', callId: `e${n}`, ok: n % 5 !== 0}),
      ev({
        type: 'tool.started',
        callId: `p${n}`,
        tool: 'show_page',
        input: {title: `Page ${n % 3}`, html: '<p>x</p>'},
      }),
      ev({type: 'tool.finished', callId: `p${n}`, ok: true}),
      ev({
        type: 'tool.started',
        callId: `r${n}`,
        tool: 'read_file',
        input: {path: 'x'},
      }),
      ev({type: 'tool.finished', callId: `r${n}`, ok: true}),
      ev({
        type: 'turn.finished',
        status: 'completed',
        usage: {inputTokens: 1, outputTokens: 1},
        steps: [],
      }),
    );
  }

  const {items} = run(events);

  assert.deepEqual(fileChanges(items.filter(touchesFiles)), fileChanges(items));
  const all = collectArtifacts(items);
  assert.ok(all.byGroup.size > 0);
  assert.deepEqual(collectArtifacts(items.filter(shapesArtifacts)), all);
});

test('fileChanges and touchesFiles include fileEdits from run_script calls', () => {
  const events: CoreEvent[] = [
    ev({type: 'turn.started', text: 'script edits', at: 1}),
    ev({
      type: 'tool.started',
      callId: 's1',
      tool: 'run_script',
      input: {title: 'batch edit', code: '...'},
    }),
    ev({
      type: 'tool.finished',
      callId: 's1',
      ok: true,
      summary: 'batch edit (3 calls, 10ms)',
      fileEdits: [
        {kind: 'edit', path: 'src/a.ts', oldString: 'a', newString: 'b\nc'},
        {kind: 'write', path: 'src/new.ts', lines: 4},
      ],
    }),
    ev({
      type: 'tool.started',
      callId: 's2',
      tool: 'run_script',
      input: {title: 'edit then fail', code: '...'},
    }),
    ev({
      type: 'tool.finished',
      callId: 's2',
      ok: false,
      summary: 'run_script failed',
      fileEdits: [
        {kind: 'edit', path: 'src/a.ts', oldString: 'c', newString: 'd'},
      ],
    }),
  ];

  const {items} = run(events);
  const changes = fileChanges(items);
  assert.deepEqual(fileChanges(items.filter(touchesFiles)), changes);
  assert.equal(changes.length, 2);
  assert.equal(changes[0]!.path, 'src/a.ts');
  assert.equal(changes[0]!.written, false);
  assert.equal(changes[0]!.additions, 3);
  assert.equal(changes[0]!.deletions, 2);
  assert.equal(changes[0]!.hunks.length, 2);

  assert.equal(changes[1]!.path, 'src/new.ts');
  assert.equal(changes[1]!.written, true);
  assert.equal(changes[1]!.additions, 4);
  assert.equal(changes[1]!.deletions, 0);
  assert.equal(changes[1]!.hunks.length, 1);
});

test('fileChanges and touchesFiles include subagent fileEdits live and without duplication on finish', () => {
  const liveEvents: CoreEvent[] = [
    ev({type: 'turn.started', text: 'delegate', at: 1}),
    ev({
      type: 'tool.started',
      callId: 'a1',
      tool: 'spawn_agent',
      input: {description: 'Phase 1', task: 'Implement phase 1'},
    }),
    ev({
      type: 'agent.started',
      callId: 'a1',
      agentId: 'a1',
      agent: 'general',
      description: 'Phase 1',
      task: 'Implement phase 1',
    }),
    ev({
      type: 'agent.tool',
      callId: 'a1',
      agentId: 'a1',
      toolCallId: 'sub-1',
      tool: 'edit_file',
      subject: 'src/a.ts',
      status: 'ok',
      summary: 'edited src/a.ts',
      fileEdits: [
        {
          kind: 'edit',
          path: 'src/a.ts',
          oldString: 'old',
          newString: 'new\nline',
        },
      ],
    }),
  ];

  // Live while the subagent is still running
  const live = fileChanges(run(liveEvents).items);
  assert.equal(live.length, 1);
  assert.equal(live[0]!.path, 'src/a.ts');
  assert.equal(live[0]!.additions, 2);
  assert.equal(live[0]!.deletions, 1);

  // Finished: tool.finished replaces the live list rather than duplicating edits
  const doneEvents: CoreEvent[] = [
    ...liveEvents,
    ev({
      type: 'agent.finished',
      callId: 'a1',
      agentId: 'a1',
      status: 'completed',
      usage: {inputTokens: 10, outputTokens: 5},
      durationMs: 100,
    }),
    ev({
      type: 'tool.finished',
      callId: 'a1',
      ok: true,
      summary: 'Phase 1',
      fileEdits: [
        {
          kind: 'edit',
          path: 'src/a.ts',
          oldString: 'old',
          newString: 'new\nline',
        },
      ],
    }),
  ];

  const {items} = run(doneEvents);
  const done = fileChanges(items);
  assert.deepEqual(fileChanges(items.filter(touchesFiles)), done);
  assert.equal(done.length, 1);
  assert.equal(done[0]!.hunks.length, 1);
  assert.equal(done[0]!.additions, 2);
  assert.equal(done[0]!.deletions, 1);
});

test('ignores late tool.output after a non-job tool finishes, while still streaming detached jobs', () => {
  const events: CoreEvent[] = [
    ev({type: 'turn.started', text: 'go', at: 1}),
    ev({
      type: 'tool.started',
      callId: 's1',
      tool: 'run_script',
      input: {title: 'failing script', code: '...'},
    }),
    ev({type: 'tool.output', callId: 's1', chunk: 'running...\n'}),
    ev({
      type: 'tool.finished',
      callId: 's1',
      ok: false,
      summary: 'run_script failed',
      output: 'run_script failed (failing script): boom',
    }),
    ev({type: 'tool.output', callId: 's1', chunk: 'LATE_STRAY_OUTPUT\n'}),
    ev({
      type: 'tool.started',
      callId: 'j1',
      tool: 'run_command',
      input: {command: 'pnpm dev', background: true},
    }),
    ev({
      type: 'job.updated',
      callId: 'j1',
      jobId: 'job_1',
      state: 'running',
      startedAt: 2,
    }),
    ev({
      type: 'tool.finished',
      callId: 'j1',
      ok: true,
      summary: 'Started as job job_1',
      output: 'Started as job job_1.',
    }),
    ev({type: 'tool.output', callId: 'j1', chunk: 'server ready\n'}),
  ];

  const {items} = run(events);
  const scriptItem = tool(items, 's1');
  assert.equal(scriptItem.status, 'error');
  assert.equal(scriptItem.output, 'run_script failed (failing script): boom');

  const jobItem = tool(items, 'j1');
  assert.equal(jobItem.status, 'ok');
  assert.equal(jobItem.job?.output, 'server ready\n');
});
