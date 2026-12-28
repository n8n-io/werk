import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEventInput} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {builtinTools} from '../../src/control/capabilities/tools/registry.ts';
import {forModel, Jobs} from '../../src/execution/jobs.ts';
import {
  buildContext,
  renderReminder,
  stateOf,
} from '../../src/intelligence/context/context-block.ts';
import {jobNotes} from '../../src/intelligence/context/job-notes.ts';

function setup() {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-jobs-'));
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const jobs = new Jobs();
  const events: CoreEventInput[] = [];
  jobs.onEvent = e => events.push(e);
  let n = 0;
  const ctx = (signal = AbortSignal.timeout(30_000)) => ({
    sandbox,
    signal,
    onOutput: () => {},
    callId: `call_${n++}`,
    jobs,
  });

  const startBg = (command: string) => {
    const job = jobs.start(sandbox, {
      callId: `call_${n++}`,
      command,
      background: true,
      onOutput: () => {},
    });

    job.detach();

    return job;
  };

  const stopAll = async () => {
    const all = jobs.running();
    jobs.stopAll();
    await Promise.all(all.map(j => j.done));
  };

  return {sandbox, jobs, events, ctx, startBg, stopAll};
}

const run = builtinTools.run_command!.run;

const jobId = (text: string) => /job (job_[0-9a-f]+)/.exec(text)![1]!;

test('a background job returns its job id at once, and job.wait waits for it to end', async () => {
  const {events, startBg} = setup();
  const job = startBg('echo first; sleep 1; echo second; exit 3');
  assert.ok(job.running);

  await new Promise(resolve => setTimeout(resolve, 500));
  const initial = job.read();
  assert.match(initial, /first/);

  await job.wait(10_000, AbortSignal.timeout(15_000));
  const chunk = job.read();
  assert.match(chunk, /second/);
  assert.doesNotMatch(chunk, /first/, 'only what is new since the last read');
  assert.equal(job.exitCode, 3);

  // Its output after the call returned went to the thread, and its states were reported.
  assert.ok(
    events.some(e => e.type === 'tool.output' && e.chunk.includes('second')),
  );

  const states = events.flatMap(e =>
    e.type === 'job.updated' ? [e.state] : [],
  );

  assert.equal(states[0], 'running');
  assert.equal(states.at(-1), 'exited');
});

test('a foreground command that outlasts its limit keeps running as a job instead of being killed', async () => {
  const {jobs, ctx} = setup();
  const r = await run({command: 'sleep 30', timeout_ms: 1000}, ctx());

  assert.ok(r.ok);
  assert.match(
    r.output,
    /Still running after 0:01, so it keeps running as job/,
  );

  const id = jobId(r.output);
  assert.ok(jobs.get(id)?.running);

  assert.ok(jobs.stop(id, 'agent'));
  await jobs.get(id)!.done;
  assert.equal(jobs.get(id)?.running, false);
});

test("a short foreground command doesn't become a job", async () => {
  const {jobs, ctx} = setup();
  const r = await run({command: 'echo hi'}, ctx());

  assert.match(r.output, /^hi\n+\[exit code 0\]$/);
  assert.equal(jobs.running().length, 0);
});

test('stopping the turn stops a foreground command but not a background one', async () => {
  const {jobs, ctx, startBg} = setup();
  const job = startBg('sleep 30');

  const abort = new AbortController();
  setTimeout(() => abort.abort(), 300);
  const fg = await run({command: 'sleep 30'}, ctx(abort.signal));

  assert.equal(fg.ok, false);
  assert.match(fg.output, /\[stopped\]$/);
  assert.ok(job.running);
  jobs.stopAll();
  await job.done;
});

test('a wait returns early when the user sends a message', async () => {
  const {jobs, startBg} = setup();
  const job = startBg('sleep 30');

  setTimeout(() => jobs.wake(), 200);
  const at = Date.now();
  const why = await job.wait(20_000, AbortSignal.timeout(25_000));

  assert.ok(Date.now() - at < 5000);
  assert.equal(why, 'woken');
  jobs.stopAll();
  await job.done;
});

test('a foreground command started with a message already waiting gets only a moment before moving to the background', async () => {
  const {ctx, stopAll} = setup();
  const steered = {...ctx(), steered: () => true};

  const quick = await run({command: 'echo hi'}, steered);
  assert.match(quick.output, /^hi\n+\[exit code 0\]$/);

  const at = Date.now();
  const slow = await run({command: 'sleep 30', timeout_ms: 60_000}, steered);
  assert.ok(Date.now() - at < 5000);
  assert.match(slow.output, /The user sent a message while it ran/);
  await stopAll();
});

test('a job the user stopped is reported once, at the next turn', async () => {
  const {jobs, startBg} = setup();
  const job = startBg('echo out; sleep 30');

  assert.ok(jobs.stop(job.id, 'user'));
  await job.done;
  const notes = jobNotes(jobs);
  const note = await notes.check({moment: 'turn'});

  assert.match(note!.text, /was stopped by the user/);
  assert.match(note!.text, /Don't restart/);
  assert.equal(await notes.check({moment: 'step'}), undefined);
});

test('a thread runs at most four jobs at once', async () => {
  const {startBg, stopAll} = setup();
  for (let i = 0; i < 4; i++) startBg('sleep 30');

  assert.throws(() => startBg('sleep 30'), /already running in the background/);
  await stopAll();
});

test('summaries name the command, not the job id', async () => {
  const {ctx, stopAll} = setup();
  const started = await run(
    {command: 'sh -c "sleep 30" # ./scripts/serve.sh', timeout_ms: 1000},
    ctx(),
  );

  assert.match(started.summary!, /running in the background$/);
  assert.doesNotMatch(started.summary!, /job_/);
  await stopAll();
});

test('the context lists running jobs while there are any, and says when there are none left', async () => {
  const {sandbox, jobs, startBg} = setup();
  const context = () =>
    buildContext(
      {sandbox, policy: 'yolo', jobs: jobs.running()},
      {snapshots: false},
    );

  const none = await context();
  assert.ok(!none.some(s => s.title === 'Background commands'));

  const job = startBg('sleep 30');
  const one = await context();
  const reminder = renderReminder(stateOf(none), one);
  assert.match(
    reminder!,
    /# Background commands\n.*bg\.stop\(id\)\.\n- job_\w+: `sleep 30` \(since \d\d:\d\d\)/,
  );

  // Nothing about it changes while it runs, so it isn't told again.
  assert.equal(renderReminder(stateOf(one), await context()), undefined);

  jobs.stopAll();
  await job.done;
  assert.match(
    renderReminder(stateOf(one), await context())!,
    /Background commands/,
  );
});

test('the model reads output without colours, with progress lines at their last state', () => {
  assert.equal(
    forModel('\x1b[32mok\x1b[0m\n10%\r50%\r100%\ndone\r\n'),
    'ok\n100%\ndone\n',
  );
});

test('foreground commands still run when four background jobs are active, and timing out stops cleanly instead of exceeding the cap', async () => {
  const {jobs, ctx, startBg, stopAll} = setup();

  try {
    for (let i = 0; i < 4; i++) startBg('sleep 30');

    assert.equal(jobs.runningBackground().length, 4);

    // A short foreground command succeeds without being blocked by the 4 background jobs.
    const quick = await run({command: 'echo still-works'}, ctx());
    assert.equal(quick.ok, true, quick.output);
    assert.match(quick.output, /still-works/);

    // A foreground command that times out when the cap is full is stopped instead of leaking a 5th job.
    const slow = await run({command: 'sleep 30', timeout_ms: 1000}, ctx());
    assert.equal(slow.ok, false);
    assert.match(slow.output, /Timed out after/);
    assert.match(
      slow.output,
      /4 commands are already running in the background/,
    );

    assert.ok(slow.output.includes('bg.stop(id)'));
    assert.doesNotMatch(slow.output, /command_stop/);
    assert.equal(jobs.runningBackground().length, 4);
  } finally {
    await stopAll();
  }
});

test('jobNotes and buildContext use script-mode tool names (bg.* and fs.read)', async () => {
  const {sandbox, jobs, startBg} = setup();

  try {
    const job = startBg('echo hi; sleep 30');

    const sections = await buildContext(
      {sandbox, policy: 'auto', jobs: jobs.running()},
      {snapshots: false},
    );

    const jobsSection = sections.find(s => s.title === 'Background commands');
    assert.ok(jobsSection);
    assert.ok(jobsSection.body.includes('bg.wait(id)'));
    assert.ok(jobsSection.body.includes('bg.stop(id)'));
    assert.doesNotMatch(jobsSection.body, /command_output|command_stop/);

    assert.ok(jobs.stop(job.id, 'agent'));
    await job.done;

    const noteSource = jobNotes(jobs);
    const note = await noteSource.check({moment: 'step'});
    assert.ok(note);
    assert.ok(note.text.includes(`bg.status("${job.id}")`));
    assert.ok(note.text.includes('fs.read('));
    assert.doesNotMatch(note.text, /command_output/);
  } finally {
    jobs.stopAll();
  }
});

test('user steer does not kill a foreground command when the background job cap is already full', async () => {
  const {jobs, ctx, startBg, stopAll} = setup();

  try {
    for (let i = 0; i < 4; i++) startBg('sleep 30');

    assert.equal(jobs.runningBackground().length, 4);

    // A user message arrives while a foreground build is running at the cap: it should keep running and finish
    // instead of waking early and being killed at the background limit.
    setTimeout(() => jobs.wake(), 150);
    const fg = await run(
      {command: 'sleep 0.5 && echo finished-at-cap', timeout_ms: 5000},
      ctx(),
    );

    assert.equal(fg.ok, true, fg.output);
    assert.match(fg.output, /finished-at-cap/);
    assert.equal(jobs.runningBackground().length, 4);
  } finally {
    await stopAll();
  }
});
