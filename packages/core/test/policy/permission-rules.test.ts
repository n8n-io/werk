import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {PermissionRule} from '@n8n-loop/protocol';

import {suggestRules} from '../../src/control/policy/permission-rules.ts';
import {checkRules} from '../../src/index.ts';

const exec = (command: string) => ({kind: 'exec' as const, command});
const allowExec = (command: string): PermissionRule => ({
  decision: 'allow',
  match: {kind: 'exec', command},
});

test('an exec prefix rule matches the command with anything after, and nothing else', () => {
  const rules = [allowExec('pnpm test *')];
  assert.equal(checkRules(rules, exec('pnpm test')), 'allow');
  assert.equal(checkRules(rules, exec('pnpm test --watch')), 'allow');
  assert.equal(checkRules(rules, exec('pnpm testx')), null);
  assert.equal(checkRules(rules, exec('pnpm build')), null);
});

test('running outside the sandbox needs a rule saved for that, and offers one', () => {
  const outside = {...exec('hex query run'), outsideSandbox: true};
  const escalated: PermissionRule = {
    decision: 'allow',
    match: {kind: 'exec', command: 'hex query *', outsideSandbox: true},
  };

  assert.equal(checkRules([allowExec('hex query *')], outside), null);
  assert.equal(checkRules([escalated], outside), 'allow');
  assert.equal(checkRules([escalated], exec('hex query run')), 'allow');
  assert.deepEqual(suggestRules(outside), [escalated]);
  assert.equal(
    checkRules(
      [escalated, {decision: 'deny', match: {kind: 'exec', command: 'hex *'}}],
      outside,
    ),
    'deny',
  );
});

test('an allow rule only covers a chain when every part is allowed or safe', () => {
  const rules = [allowExec('pnpm test *')];
  assert.equal(checkRules(rules, exec('cd x && pnpm test')), 'allow');
  assert.equal(checkRules(rules, exec('pnpm test && rm -rf /')), null);
});

test('deny wins over allow, anywhere in a chain', () => {
  const rules: PermissionRule[] = [
    allowExec('git *'),
    {decision: 'deny', match: {kind: 'exec', command: 'git push *'}},
  ];

  assert.equal(checkRules(rules, exec('git commit -m x')), 'allow');
  assert.equal(checkRules(rules, exec('ls && git push origin')), 'deny');
});

test('write rules match paths by glob', () => {
  const rules: PermissionRule[] = [
    {decision: 'allow', match: {kind: 'write', path: 'docs/**'}},
  ];

  const write = (path: string) => ({kind: 'write' as const, path, preview: ''});
  assert.equal(checkRules(rules, write('docs/a/b.md')), 'allow');
  assert.equal(checkRules(rules, write('src/a.ts')), null);
});

test('suggestions: a prefix for ordinary commands, the exact text for dangerous ones', () => {
  assert.deepEqual(suggestRules(exec('pnpm test --watch')), [
    allowExec('pnpm test *'),
  ]);

  const [rule] = suggestRules(exec('git push origin main'));
  assert.equal(
    rule?.match.kind === 'exec' && rule.match.command,
    'git push origin main',
  );
});

test('memory rules are offered and matched per kind of memory', () => {
  const remember = (
    scope:
      | {kind: 'user'}
      | {kind: 'repo'; remote: string}
      | {kind: 'system'; name: string},
  ) => ({
    kind: 'app' as const,
    proposal: {
      domain: 'memory' as const,
      scope,
      change: {
        kind: 'add' as const,
        fields: {text: 'Prefers pnpm', confidence: 'observed' as const},
      },
      origin: 'agent' as const,
    },
  });

  const mine = remember({kind: 'user'});
  const repo = remember({kind: 'repo', remote: 'github.com/a/b'});

  const rules = suggestRules(mine);
  assert.deepEqual(rules[0]?.match, {
    kind: 'app',
    domain: 'memory',
    scope: 'user',
  });

  assert.equal(checkRules(rules, mine), 'allow');
  assert.equal(checkRules(rules, repo), null);

  const project: PermissionRule[] = [
    {
      decision: 'allow',
      match: {kind: 'app', domain: 'memory', scope: 'project'},
    },
  ];

  assert.equal(checkRules(project, repo), 'allow');
  const system = remember({kind: 'system', name: 'reports'});
  assert.equal(checkRules(project, system), null);
  assert.equal(
    checkRules(
      project.map(r => ({...r, decision: 'deny'})),
      system,
    ),
    'deny',
  );

  const any: PermissionRule[] = [
    {decision: 'allow', match: {kind: 'app', domain: 'memory'}},
  ];

  assert.equal(checkRules(any, repo), 'allow');
});
