import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ModView} from '@n8n-werk/protocol/host-api/mods';

import {modNotice} from '../src/renderer/src/features/mods/mod-notice.ts';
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
        {server: 'linear', tools: ['save_issue'], write: true},
        {server: 'mail', tools: ['*'], matches: 'one'},
        {server: 'mail', tools: ['*'], matches: 'all', write: true},
      ],
    }),
    [
      'Connect to the internet',
      'github: get_file, list_issues',
      'Any connected app: all tools',
      'linear: save_issue, also to change things',
      'An app with “mail” in its name: all tools',
      'Every app with “mail” in its name: all tools, also to change things',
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
  const review = {hash: 'h', on: true, notShown: []};
  assert.match(
    reviewWords(mod({review: {...review, changed: false}})).row,
    /^New in your mods folder/,
  );

  assert.match(
    reviewWords(mod({review: {...review, changed: true}})).row,
    /^Changed since you approved it/,
  );
});

test('tells the user about a mod that stopped or waits, once', () => {
  const waiting = (changed: boolean, on = true) =>
    mod({review: {hash: 'h', changed, on, notShown: []}});

  assert.match(
    modNotice(waiting(true), 'active', false)?.title ?? '',
    /changed/,
  );

  assert.match(modNotice(waiting(true), undefined, true)?.title ?? '', /chang/);
  assert.match(modNotice(waiting(false), undefined, false)?.title ?? '', /new/);
  assert.equal(modNotice(waiting(false), undefined, true), null);
  assert.equal(modNotice(waiting(true), 'needs-review', false), null);
  // One the user turned off, or shared in a workspace and never turned on.
  assert.equal(modNotice(waiting(true, false), 'disabled', false), null);
  assert.match(
    modNotice(mod({status: 'error'}), 'active', false)?.title ?? '',
    /turned off/,
  );

  assert.equal(modNotice(mod({status: 'active'}), 'active', false), null);
});
