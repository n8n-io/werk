import assert from 'node:assert/strict';
import {test} from 'node:test';

import {hostErrorInfo} from '../src/host-api/errors.ts';
import {
  changesSetup,
  checkPhoneCall,
  COMPUTER_ONLY,
} from '../src/host-api/phone-calls.ts';
import type {PendingAction} from '../src/index.ts';

const pending = new Map<string, PendingAction>();
const check = (name: string, args: unknown[] = []) =>
  checkPhoneCall(name, args, id => pending.get(id));

const refused = (name: string, args: unknown[] = []) =>
  assert.throws(
    () => check(name, args),
    (err: unknown) => hostErrorInfo(err)?.code === COMPUTER_ONLY,
    `${name} ${JSON.stringify(args)}`,
  );

test('a phone works with threads, files and git, and picks how they run', () => {
  const message = {text: 'Hi', attachments: [{name: 'a.png', data: ''}]};

  check('openThread', ['a']);
  check('pinThread', ['a', true]);
  check('sendMessage', [message]);
  check('messageThread', ['a', message]);
  check('startThread', [{projectId: 'p', ...message}]);
  check('commitChanges', ['a']);
  check('mcp', [{type: 'mcp.list'}]);
  check('updateSettings', [{favoriteModels: [], policy: 'auto'}]);
  check('settings', [{type: 'settings.selectModel', modelId: 'm'}]);
  check('settings', [
    {type: 'settings.setThreadAccess', threadId: 'a', policy: 'read-only'},
  ]);

  // Only the path matters, not what the file says.
  check('saveFile', ['.gitignore', '.git/', null]);
});

test("a phone can't turn on Full access, or change what runs on the computer", () => {
  refused('updateSettings', [{policy: 'yolo'}]);
  refused('updateSettings', [{sandbox: false}]);
  refused('updateSettings', [{network: 'full'}]);
  refused('updateSettings', [{policy: 'ask', gitToken: 'x'}]);
  refused('settings', [{type: 'settings.setPolicy', policy: 'yolo'}]);
  refused('settings', [
    {type: 'settings.setThreadAccess', threadId: 'a', policy: 'yolo'},
  ]);

  refused('settings', [
    {type: 'settings.setThreadAccess', threadId: 'a', network: 'full'},
  ]);

  refused('settings', [{type: 'settings.addRule', rule: {}}]);
  refused('settings', [{type: 'toString'}]);
  refused('startThread', [{projectId: 'p', text: 'Hi', policy: 'yolo'}]);
  refused('startThread', [{projectId: 'p', text: 'Hi', unattended: true}]);
  refused('mcp', [{type: 'mcp.save', name: 'x', config: {command: 'sh'}}]);
  refused('updateModel', ['m', {credentialId: 'c'}]);
  refused('addCredential', [{}]);
  refused('createProject', [{name: 'x', sources: []}]);
  refused('saveBot', [null, {}]);
  refused('modsApprove', ['m', true]);
  refused('openTerminalTab', [{}]);
  // Served by the desktop app only, or by a newer host.
  refused('setMobileAccess', [{enabled: true}]);
  refused('someNewCall');
  refused('constructor');
});

test("a phone can't reach the computer's files by path, or git's own", () => {
  const attachments = [{path: '/etc/passwd'}];

  refused('sendMessage', [{text: 'Hi', attachments}]);
  refused('queueMessage', [{text: 'Hi', attachments}]);
  refused('messageThread', ['a', {text: 'Hi', attachments}]);
  refused('startThread', [{projectId: 'p', text: 'Hi', attachments}]);
  refused('saveFile', ['.git/config', '', null]);
  refused('saveFile', ['app/.GIT/hooks/pre-commit', '', null]);
  refused('renamePath', ['hook', '.git\\hooks\\pre-commit']);
});

test('a phone answers one request at a time, and none that change the setup', t => {
  t.after(() => pending.clear());
  const setPolicy = (policy: 'ask' | 'yolo'): PendingAction => ({
    kind: 'app',
    proposal: {
      domain: 'settings',
      request: {type: 'settings.setPolicy', policy},
    },
  });

  pending.set('run', {kind: 'exec', command: 'pnpm test'});
  pending.set('full', setPolicy('yolo'));
  pending.set('ask', setPolicy('ask'));

  const answer = (requestId: string, rest: object = {}) => [
    {type: 'approval.respond', requestId, decision: 'approve', ...rest},
  ];

  check('send', answer('run'));
  check('sendToThread', ['a', ...answer('run')]);
  check('send', answer('ask'));
  check('send', answer('full', {decision: 'reject'}));

  const remember = [
    {decision: 'allow', match: {kind: 'exec', command: 'pnpm *'}},
  ];

  refused('send', answer('run', {remember}));
  refused('sendToThread', ['a', ...answer('run', {remember})]);
  refused('send', answer('full'));
  // An edit can't turn a harmless request into another.
  refused('send', answer('ask', {revised: setPolicy('yolo')}));
  assert.throws(() => check('send', answer('gone')), /no longer waiting/);

  assert.equal(changesSetup(setPolicy('yolo')), true);
  assert.equal(changesSetup({kind: 'exec', command: 'ls'}), false);
});
