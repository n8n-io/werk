import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {commitOutcomes} from '../src/renderer/src/features/transcript/commit-outcomes';
import {
  emptyTranscript,
  type Item,
  reduce,
  snapshotsOf,
} from '../src/renderer/src/features/transcript/transcript-reducer';

let seq = 0;
const ev = (e: object) => ({sessionId: 't1', seq: seq++, ...e}) as CoreEvent;

const userCommit = (id: string): Item => ({
  id,
  kind: 'user',
  threadId: 'thread-1',
  text: 'Commit changes',
  attachments: [],
  intent: {kind: 'commit', paths: ['src/a.ts']},
});

const cmd = (
  id: string,
  command: string,
  status: 'running' | 'ok' | 'error',
  output = '',
): Item => ({
  id,
  kind: 'tool',
  tool: 'run_command',
  input: {command},
  status,
  output,
});

const script = (
  id: string,
  code: string,
  status: 'running' | 'ok' | 'error',
  output = '',
  scriptSteps?: Extract<Item, {kind: 'tool'}>['scriptSteps'],
): Item => ({
  id,
  kind: 'tool',
  tool: 'run_script',
  input: {title: 'Commit and push', code},
  status,
  output,
  ...(scriptSteps ? {scriptSteps} : {}),
});

test('tracks committed and pushed outcomes for historical run_command calls', () => {
  const outcomes = commitOutcomes([
    userCommit('u1'),
    cmd('t1', 'git commit -m "Fix widget"', 'ok', '[main a3f9c1e] Fix widget'),
    cmd('t2', 'git push origin main', 'ok', 'Everything up-to-date'),
  ]);

  assert.deepEqual(outcomes.get('u1'), {
    status: 'committed',
    message: 'Fix widget',
    hash: 'a3f9c1e',
    pushed: true,
  });
});

test('tracks committed and pushed outcomes for executed run_script steps', () => {
  const outcomes = commitOutcomes([
    userCommit('u1'),
    script(
      't1',
      'await sh(\'git commit -m "Add feature"\'); await sh("git push"); return "done";',
      'ok',
      '"done"',
      [
        {
          tool: 'run_command',
          subject: 'git commit -m "Add feature"',
          status: 'ok',
          exitCode: 0,
          output: '[main 7b2d4e1] Add feature',
        },
        {
          tool: 'run_command',
          subject: 'git push',
          status: 'ok',
          exitCode: 0,
          output: 'Everything up-to-date',
        },
      ],
    ),
  ]);

  assert.deepEqual(outcomes.get('u1'), {
    status: 'committed',
    message: 'Add feature',
    hash: '7b2d4e1',
    pushed: true,
  });
});

test('keeps detached git push and unexecuted script text pending', () => {
  const detached = commitOutcomes([
    userCommit('u1'),
    script('t1', 'await sh("git push");', 'ok', '', [
      {
        tool: 'run_command',
        subject: 'git push',
        status: 'ok',
      },
    ]),
  ]);

  assert.deepEqual(detached.get('u1'), {status: 'pending'});

  const unexecuted = commitOutcomes([
    userCommit('u2'),
    script('t2', 'if (false) await sh(\'git commit -m "Nope"\');', 'ok', ''),
  ]);

  assert.deepEqual(unexecuted.get('u2'), {status: 'pending', message: 'Nope'});
});

test('marks commits snapshot dirty when run_script tool starts, finishes, or is interrupted by turn.finished', () => {
  let state = reduce(emptyTranscript, {
    type: 'event',
    event: ev({
      type: 'turn.started',
      text: 'Commit changes',
      intent: {kind: 'commit', paths: ['src/a.ts']},
    }),
  });

  const beforeStart = snapshotsOf(state.items)?.commits;

  state = reduce(state, {
    type: 'event',
    event: ev({
      type: 'tool.started',
      callId: 'c1',
      tool: 'run_script',
      input: {title: 'Commit', code: 'await sh(\'git commit -m "Init"\');'},
    }),
  });

  assert.notEqual(snapshotsOf(state.items)?.commits, beforeStart);

  const beforeFinish = snapshotsOf(state.items)?.commits;

  state = reduce(state, {
    type: 'event',
    event: ev({
      type: 'tool.finished',
      callId: 'c1',
      ok: true,
      output: '[main 1234567] Init',
    }),
  });

  assert.notEqual(snapshotsOf(state.items)?.commits, beforeFinish);

  state = reduce(state, {
    type: 'event',
    event: ev({
      type: 'tool.started',
      callId: 'c2',
      tool: 'run_script',
      input: {title: 'Push', code: 'await sh("git push");'},
    }),
  });

  const beforeTurnEnd = snapshotsOf(state.items)?.commits;

  state = reduce(state, {
    type: 'event',
    event: ev({
      type: 'turn.finished',
      status: 'cancelled',
      usage: {inputTokens: 0, outputTokens: 0},
    }),
  });

  assert.notEqual(snapshotsOf(state.items)?.commits, beforeTurnEnd);
});
