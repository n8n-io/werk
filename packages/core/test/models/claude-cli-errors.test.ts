import assert from 'node:assert/strict';
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  ClaudeCliError,
  claudeSignIn,
  inspectClaudeCliSession,
} from '../../src/index.ts';

/** A fake `claude` whose answers are given per run. */
function fakeClaude(body: string): {path: string; done(): void} {
  const dir = mkdtempSync(join(tmpdir(), 'loop-claude-errors-'));
  const path = join(dir, 'claude.mjs');
  writeFileSync(
    path,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
const version = process.env.FAKE_VERSION ?? '9.9.9';
if (args.includes('--version')) { console.log(version + ' (Claude Code)'); process.exit(0); }
${body}
`,
    'utf8',
  );

  chmodSync(path, 0o755);

  return {path, done: () => rmSync(dir, {recursive: true, force: true})};
}

async function failure(body: string, env: Record<string, string> = {}) {
  const fake = fakeClaude(body);
  const saved = {...process.env};
  Object.assign(process.env, env);

  try {
    await claudeSignIn({
      signal: new AbortController().signal,
      command: fake.path,
    });

    assert.fail('expected sign-in to fail');
  } catch (err) {
    assert.ok(err instanceof ClaudeCliError, String(err));

    return err;
  } finally {
    process.env = saved;
    fake.done();
  }
}

test('a failed browser login says so plainly and keeps Claude Code output as detail', async () => {
  const err = await failure(`
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({loggedIn: false})); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') { console.log('Opening browser to sign in…'); console.error('OAuth error: access_denied'); process.exit(1); }
`);

  assert.equal(err.problem, 'login-failed');
  assert.equal(err.code, 'claude-cli.login-failed');
  assert.doesNotMatch(err.message, /OAuth error|Opening browser|exit 1/);
  assert.match(err.detail ?? '', /exited with code 1/);
  assert.match(err.detail ?? '', /access_denied/);
});

test('a login that exits cleanly without a readable status is "incomplete", not a contradiction', async () => {
  const err = await failure(`
if (args[0] === 'auth' && args[1] === 'status') { console.log('not json'); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') { console.log('Login successful.'); process.exit(0); }
`);

  assert.equal(err.problem, 'login-incomplete');
  assert.doesNotMatch(err.message, /Login successful/);
  assert.match(err.detail ?? '', /Login successful/);
});

test('an API-key sign-in and an old version get their own problem codes', async () => {
  const apiKey = await failure(`
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({loggedIn: true, authMethod: 'api_key'})); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') { process.exit(0); }
`);

  assert.equal(apiKey.problem, 'api-key');
  assert.match(apiKey.detail ?? '', /api_key/);

  const old = await failure('process.exit(0);', {FAKE_VERSION: '2.0.1'});
  assert.equal(old.problem, 'outdated');
  assert.match(old.message, /2\.0\.1 is too old/);
});

test('a login that closes without signing in is "signed-out"', async () => {
  const err = await failure(`
if (args[0] === 'auth' && args[1] === 'status') { console.log(JSON.stringify({loggedIn: false})); process.exit(0); }
if (args[0] === 'auth' && args[1] === 'login') { process.exit(0); }
`);

  assert.equal(err.problem, 'signed-out');
});

test('inspectClaudeCliSession reports a logged-in Claude plan and returns null for signed-out or API-key sessions', async () => {
  const planCli = fakeClaude(`
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({loggedIn: true, authMethod: 'claude.ai', email: 'dev@example.com', subscriptionType: 'max'}));
  process.exit(0);
}
process.exit(2);
`);

  const signedOutCli = fakeClaude(`
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({loggedIn: false}));
  process.exit(0);
}
process.exit(2);
`);

  const apiKeyCli = fakeClaude(`
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({loggedIn: true, authMethod: 'api_key', email: 'dev@example.com'}));
  process.exit(0);
}
process.exit(2);
`);

  try {
    assert.deepEqual(await inspectClaudeCliSession({command: planCli.path}), {
      email: 'dev@example.com',
      plan: 'max',
    });

    assert.equal(
      await inspectClaudeCliSession({command: signedOutCli.path}),
      null,
    );

    assert.equal(
      await inspectClaudeCliSession({command: apiKeyCli.path}),
      null,
    );
  } finally {
    planCli.done();
    signedOutCli.done();
    apiKeyCli.done();
  }
});
