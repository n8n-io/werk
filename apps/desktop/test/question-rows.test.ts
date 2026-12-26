import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {Question} from '@n8n-werk/protocol';

import {rowsOf} from '../src/renderer/src/features/transcript/question-rows.ts';

const pickOne: Question = {
  type: 'choice',
  prompt: 'Where should a limited bot show in the sidebar?',
  options: [{label: 'Everywhere'}, {label: 'Only in its workspaces'}],
};

const pickAny: Question = {...pickOne, multiple: true};

const confirm: Question = {
  type: 'confirm',
  prompt: 'Should I cancel the 10 issues?',
  labels: ['Cancel them', 'Leave them'],
};

const blank = {choices: [], text: ''};

test('a yes/no question takes your own answer too', () => {
  assert.deepEqual(
    rowsOf(confirm, {...blank, yes: false}, '').map(r => [r.kind, r.selected]),
    [
      ['yes', false],
      ['no', true],
    ],
  );

  assert.deepEqual(
    rowsOf(confirm, blank, 'All but WERK-23').map(r => [r.kind, r.label]),
    [['own', 'Add “All but WERK-23”']],
  );

  assert.deepEqual(
    rowsOf(confirm, blank, 'leave them').map(r => r.kind),
    ['no'],
  );

  assert.deepEqual(
    rowsOf(confirm, {choices: [], text: 'All but WERK-23'}, '').map(r => [
      r.kind,
      r.selected,
    ]),
    [
      ['yes', false],
      ['no', false],
      ['added', true],
    ],
  );
});

test('your own answer to a pick-one question stays in view, picked, once the field clears', () => {
  // Picking "Add …" clears the filter and keeps the card up for a beat: the answer must not vanish meanwhile.
  const rows = rowsOf(pickOne, {choices: [], text: 'Pinned on top'}, '');

  assert.deepEqual(
    rows.map(r => [r.kind, r.label, r.selected]),
    [
      ['option', 'Everywhere', false],
      ['option', 'Only in its workspaces', false],
      ['added', 'Pinned on top', true],
    ],
  );
});

test('your own answer to a pick-any question is shown as before', () => {
  const rows = rowsOf(pickAny, {choices: ['Everywhere'], text: 'Mine'}, '');

  assert.deepEqual(
    rows.map(r => [r.kind, r.selected]),
    [
      ['option', true],
      ['option', false],
      ['added', true],
    ],
  );
});

test('typing a different answer when coming back puts "Add …" first, so Enter replaces the old one', () => {
  const back = {choices: [], text: 'Pinned on top'};

  assert.deepEqual(
    rowsOf(pickOne, back, 'Hidden').map(r => [r.kind, r.label]),
    [['own', 'Add “Hidden”']],
  );

  assert.deepEqual(
    rowsOf(pickOne, back, 'Pinned').map(r => [r.kind, r.label]),
    [
      ['own', 'Add “Pinned”'],
      ['added', 'Pinned on top'],
    ],
  );
});

test('typing offers to add your own answer, unless it is an option or already added', () => {
  assert.deepEqual(
    rowsOf(pickOne, blank, 'Pinned').map(r => [r.kind, r.label]),
    [['own', 'Add “Pinned”']],
  );

  assert.deepEqual(
    rowsOf(pickOne, blank, 'everywhere').map(r => r.kind),
    ['option'],
  );

  assert.deepEqual(
    rowsOf(pickOne, {choices: [], text: 'Pinned'}, 'pinned').map(r => r.kind),
    ['added'],
  );
});
