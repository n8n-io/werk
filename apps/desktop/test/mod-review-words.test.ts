import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ModView} from '@n8n-werk/protocol/host-api/mods';

import {
  newAskLines,
  notShownWords,
  reviewWords,
} from '../src/renderer/src/features/mods/mod-permissions.ts';

const mod = (extra: Partial<ModView>): ModView => ({
  id: 'notes',
  name: 'Notes',
  description: 'Notes.',
  scope: 'user',
  folderPath: '/mods/notes',
  groupId: 'general',
  enabled: false,
  approved: false,
  allowsChanges: false,
  status: 'needs-review',
  errorCount: 0,
  permissions: [],
  settings: [],
  secrets: [],
  hasHost: true,
  rpcMethods: [],
  tools: [],
  triggerEvents: [],
  files: [],
  ...extra,
});

test('says what a mod newly asks for as things it does', () => {
  assert.deepEqual(
    newAskLines({
      permissions: ['network'],
      apps: [
        {server: 'github', tools: ['get_file', 'list_issues']},
        {server: '*', tools: ['*']},
      ],
    }),
    [
      'Connect to the internet',
      'github: get_file, list_issues',
      'Any connected app: all tools',
    ],
  );
});

test("the user's own mod that asks for more isn't called a shared one", () => {
  const words = reviewWords(
    mod({newAsks: {permissions: ['network'], apps: []}}),
  );

  assert.match(words.row, /something new/);
  assert.match(words.detail, /changed, and stopped until you agree/);

  assert.match(
    reviewWords(mod({scope: 'workspace', workspaceName: 'Web'})).title,
    /Shared in Web/,
  );
});

test('names what is not shown', () => {
  assert.deepEqual(
    [
      {path: 'lib/a.mjs', files: 1},
      {path: 'node_modules/', files: 10_214},
      {path: 'x', files: 1, leadsTo: '../y'},
      {path: '', files: 1},
    ].map(notShownWords),
    [
      'lib/a.mjs',
      'node_modules/ (10,214 files)',
      'x → ../y (changes there aren’t noticed)',
      'and 1 file more',
    ],
  );
});

test('tells a new mod from one that changed', () => {
  const review = {hash: 'h', notShown: []};
  assert.match(
    reviewWords(mod({review: {...review, changed: false}})).row,
    /^New in your mods folder/,
  );

  assert.match(
    reviewWords(mod({review: {...review, changed: true}})).row,
    /^Changed since you approved it/,
  );
});
