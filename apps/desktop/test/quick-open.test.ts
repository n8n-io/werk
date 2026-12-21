import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  filterQuickOpenPlaces,
  quickOpenPlaces,
  splitPath,
} from '../src/renderer/src/features/command-palette/quick-open-logic.ts';

test('splitPath gives name and parent dir', () => {
  assert.deepEqual(splitPath('a/b/c.ts'), {name: 'c.ts', dir: 'a/b'});
  assert.deepEqual(splitPath('c.ts'), {name: 'c.ts', dir: ''});
});

test('rows: recents newest first, search matches deduped', async () => {
  const {quickOpenRows} =
    await import('../src/renderer/src/features/command-palette/quick-open-logic.ts');

  assert.deepEqual(quickOpenRows('', ['a', 'b'], ['x']), [
    {path: 'b', recent: true},
    {path: 'a', recent: true},
  ]);

  assert.deepEqual(quickOpenRows('q', ['a'], ['x', 'x', 'y']), [
    {path: 'x', recent: false},
    {path: 'y', recent: false},
  ]);

  assert.deepEqual(quickOpenRows('', [], []), []);
});

test('quickOpenPlaces: empty without local worktrees, else main branch then worktrees in creation order', () => {
  assert.deepEqual(quickOpenPlaces([], 'main'), []);
  assert.deepEqual(
    quickOpenPlaces(
      [
        {
          id: 'c1',
          name: 'cloud-wt',
          createdAt: 1,
          placement: 'cloud',
          problem: null,
          repos: [{branch: 'feat/cloud'}],
        },
        {
          id: 'bad',
          name: 'broken',
          createdAt: 2,
          placement: 'local',
          problem: 'Missing folder',
          repos: [{branch: 'feat/broken'}],
        },
      ],
      'main',
    ),
    [],
  );

  const places = quickOpenPlaces(
    [
      {
        id: 'w2',
        name: 'Quick open',
        createdAt: 20,
        placement: 'local',
        problem: null,
        repos: [{branch: 'feat/quick-open'}],
      },
      {
        id: 'w1',
        name: 'feat/sidebar',
        createdAt: 10,
        placement: 'local',
        problem: null,
        repos: [{branch: 'feat/sidebar'}],
      },
    ],
    'main',
  );

  assert.deepEqual(places, [
    {worktreeId: null, name: 'main'},
    {worktreeId: 'w1', name: 'feat/sidebar'},
    {worktreeId: 'w2', name: 'Quick open', branch: 'feat/quick-open'},
  ]);

  assert.equal(
    quickOpenPlaces(
      [
        {
          id: 'w1',
          name: 'a',
          createdAt: 1,
          problem: null,
          repos: [{branch: 'a'}],
        },
      ],
      null,
    )[0]?.name,
    'Local',
  );
});

test('filterQuickOpenPlaces matches name or branch case-insensitively', () => {
  const places = [
    {worktreeId: null, name: 'main'},
    {worktreeId: 'w1', name: 'Sidebar work', branch: 'feat/sidebar'},
  ];

  assert.deepEqual(filterQuickOpenPlaces(places, ''), places);
  assert.deepEqual(filterQuickOpenPlaces(places, 'SIDEBAR'), [places[1]]);
  assert.deepEqual(filterQuickOpenPlaces(places, 'feat/'), [places[1]]);
  assert.deepEqual(filterQuickOpenPlaces(places, 'ma'), [places[0]]);
  assert.deepEqual(filterQuickOpenPlaces(places, 'nope'), []);
});
