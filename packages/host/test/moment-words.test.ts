import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {MomentWordStats} from '../src/memory-watch/moment-words';

const message = (text: string) => ({type: 'turn.started', text}) as CoreEvent;
const command = (command: string) =>
  ({
    type: 'tool.started',
    tool: 'run_command',
    input: {command},
  }) as unknown as CoreEvent;

test('a word in most threads becomes everyday, one in a few does not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moment-words-'));
  const stats = await MomentWordStats.open(dir);

  for (let i = 0; i < 30; i++)
    stats.countThread(`t${i}`, [
      message(i < 3 ? 'release the desktop build' : 'look at the sidebar'),
      command(i < 3 ? 'pnpm release:desktop' : 'docker compose up'),
    ]);

  const {turn, step} = stats.everyday();
  assert.ok(turn.includes('sidebar'));
  assert.ok(!turn.includes('release'));
  assert.ok(step.includes('docker'));
  assert.ok(!step.includes('release'));
});

test('a thread counts once, and the counts survive a restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'moment-words-'));
  const stats = await MomentWordStats.open(dir);
  assert.equal(stats.filled, false);

  for (let i = 0; i < 25; i++)
    stats.countThread(`t${i}`, [message('check the sidebar')]);
  // Read in again: already counted, so nothing changes.
  for (let i = 0; i < 25; i++)
    stats.countThread(`t${i}`, [message('check the sidebar')]);
  stats.markFilled();
  await stats.flush();

  const again = await MomentWordStats.open(dir);
  assert.equal(again.filled, true);
  assert.ok(again.everyday().turn.includes('sidebar'));
});

test('too few threads counted: nothing is everyday yet', async () => {
  const stats = await MomentWordStats.open(
    mkdtempSync(join(tmpdir(), 'moment-words-')),
  );

  for (let i = 0; i < 5; i++)
    stats.countThread(`t${i}`, [message('check the sidebar')]);
  assert.deepEqual(stats.everyday(), {turn: [], step: []});
});
