import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  WerkQuestion,
  WerkQuestionItem,
} from '../../../../packages/host/skills/mod-author/werk';
import {
  actionFor,
  answersOf,
  draftFor,
  MAX_DRAFTS,
  optionsOf,
  pick,
  prune,
  writeOwn,
} from '../src/flow';

const item = (over: Partial<WerkQuestionItem>): WerkQuestionItem => ({
  id: '0',
  type: 'choice',
  prompt: 'Which?',
  options: [{label: 'Postgres'}, {label: 'SQLite', recommended: true}],
  multiple: false,
  allowsText: true,
  ...over,
});

const card: WerkQuestion = {
  id: 'r1',
  thread: 't1',
  title: 'Which?',
  questions: [
    item({id: '0'}),
    item({
      id: '1',
      multiple: true,
      options: [{label: 'Lint'}, {label: 'Types'}],
    }),
    item({id: '2', type: 'text', options: [], default: 'users'}),
  ],
};

const press = (key: string, over = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  repeat: false,
  isComposing: false,
  ...over,
});

test('the recommended option comes first', () => {
  assert.deepEqual(
    optionsOf(card.questions[0]!).map(o => o.label),
    ['SQLite', 'Postgres'],
  );
});

test('nothing is picked for the user', () => {
  const draft = draftFor(card, undefined, 1);
  // A text question's own default is all there is, and the user sees it before sending.
  assert.deepEqual(answersOf(card, draft), {'2': 'users'});
});

test('answers: one, several in the options order, own words, and left out', () => {
  const [one, many] = card.questions as [WerkQuestionItem, WerkQuestionItem];
  const draft = draftFor(card, undefined, 1);
  draft.given['0'] = pick(one, draft.given['0']!, 'Postgres');
  draft.given['1'] = pick(many, draft.given['1']!, 'Types');
  draft.given['1'] = pick(many, draft.given['1'], 'Lint');
  draft.given['1'] = writeOwn(many, draft.given['1']);
  draft.given['1'].own = ' Docs ';
  draft.given['2'] = {picked: [], skipped: true};

  assert.deepEqual(answersOf(card, draft), {
    '0': 'Postgres',
    '1': ['Lint', 'Types', 'Docs'],
  });

  // Own words take the place of the one pick, and a pick takes theirs.
  const own = writeOwn(one, draft.given['0']);
  assert.deepEqual(own, {picked: [], own: ''});
  assert.deepEqual(pick(one, own, 'SQLite'), {picked: ['SQLite']});
});

test('a kept draft comes back, without labels that are gone', () => {
  const draft = draftFor(
    card,
    {
      thread: 't1',
      step: 9,
      given: {'0': {picked: ['MySQL', 'SQLite']}},
      away: true,
      at: 5,
    },
    10,
  );

  assert.deepEqual(draft.given['0'], {picked: ['SQLite']});
  assert.equal(draft.step, 3);
  assert.equal(draft.away, true);
});

test('keys: digits, arrows and Enter; none with a modifier, none held down', () => {
  assert.deepEqual(actionFor(press('2'), 'panel'), {do: 'option', index: 1});
  assert.deepEqual(actionFor(press('ArrowDown'), 'row'), {do: 'move', by: 1});
  assert.deepEqual(actionFor(press('Enter'), 'row'), {do: 'choose'});
  assert.equal(actionFor(press('Enter'), 'panel'), undefined);
  assert.deepEqual(actionFor(press('Enter', {repeat: true}), 'button'), {
    do: 'swallow',
  });

  assert.equal(actionFor(press('1', {metaKey: true}), 'row'), undefined);
  assert.equal(actionFor(press('1'), 'field'), undefined);
  assert.equal(actionFor(press('Enter'), 'area'), undefined);
  assert.deepEqual(actionFor(press('Enter', {metaKey: true}), 'area'), {
    do: 'next',
  });

  assert.deepEqual(actionFor(press('Escape'), 'field'), {do: 'leave-field'});
  assert.deepEqual(actionFor(press('Escape'), 'row'), {do: 'away'});
});

test('old and too many drafts are dropped, the newest kept', () => {
  const at = (n: number) => ({thread: 't', step: 0, given: {}, at: n});
  const many = Object.fromEntries(
    Array.from({length: MAX_DRAFTS + 5}, (_, i) => [`r${i}`, at(i)]),
  );

  const kept = prune(many, 100);
  assert.equal(Object.keys(kept).length, MAX_DRAFTS);
  assert.ok(kept[`r${MAX_DRAFTS + 4}`]);
  assert.deepEqual(prune({old: at(0)}, 40 * 24 * 60 * 60 * 1000), {});
});
