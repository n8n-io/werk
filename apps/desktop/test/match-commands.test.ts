import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  type MatchableCommand,
  matchCommands,
  MAX_SHOWN,
} from '../src/renderer/src/features/command-palette/match-commands';

const row = (
  label: string,
  over: Partial<MatchableCommand> = {},
): MatchableCommand => ({id: label, label, ...over});

const off = (label: string, over: Partial<MatchableCommand> = {}) =>
  row(label, {unavailable: 'Open a thread first.', ...over});

const labels = (
  source: MatchableCommand[],
  term: string,
  found?: MatchableCommand[],
) => matchCommands(source, term, found).shown.map(c => c.label);

describe('matchCommands', () => {
  it("leaves out what can't run until its name is typed", () => {
    const source = [row('New thread'), off('Toggle terminal')];
    assert.deepEqual(labels(source, ''), ['New thread']);
    assert.deepEqual(labels(source, 'terminal'), ['Toggle terminal']);
    // Letters scattered through the label, or a keyword, find only what can run.
    assert.deepEqual(labels(source, 'tgltrm'), []);
    assert.deepEqual(
      labels([off('Archive thread', {keywords: 'hide done'})], 'hide'),
      [],
    );
  });

  it("never puts what can't run before what can, wherever it was found", () => {
    const source = [off('New worktree…'), row('Workflow news')];
    const found = [row('New workflow', {id: 'thread:1'})];

    assert.deepEqual(labels(source, 'new wor', found), [
      'New workflow',
      'New worktree…',
    ]);

    assert.deepEqual(labels(source, 'new'), ['Workflow news', 'New worktree…']);
  });

  it('ranks the best match first and lists a row found twice once', () => {
    const source = [row('Open settings'), row('Settings'), row('Set theme')];
    assert.deepEqual(labels(source, 'settings'), ['Settings', 'Open settings']);

    assert.deepEqual(labels(source, 'settings', [row('Settings')]), [
      'Settings',
      'Open settings',
    ]);
  });

  it('keeps rows only a search shows out of the list, and counts what it leaves out', () => {
    const many = Array.from({length: MAX_SHOWN + 5}, (_, i) => row(`Row ${i}`));
    const {shown, truncatedCount} = matchCommands(
      [...many, row('Hidden', {searchOnly: true})],
      '',
    );

    assert.equal(shown.length, MAX_SHOWN);
    assert.equal(truncatedCount, 5);
  });
});
