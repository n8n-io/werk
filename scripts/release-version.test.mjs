import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {resolveVersion} from './release-version.mjs';

test('resolves patch, minor, major and explicit versions numerically', () => {
  assert.equal(resolveVersion('0.1.82'), '0.1.83');
  assert.equal(resolveVersion('1.2.9', 'patch'), '1.2.10');
  assert.equal(resolveVersion('1.2.9', 'minor'), '1.3.0');
  assert.equal(resolveVersion('1.2.9', 'major'), '2.0.0');
  assert.equal(resolveVersion('1.2.9', '1.10.0'), '1.10.0');
  assert.equal(resolveVersion('1.2.9', '1.2.9'), '1.2.9');
});

test('rejects malformed inputs, unsafe increments and downgrades', () => {
  for (const value of [
    '',
    '1.2',
    '01.2.3',
    '1.2.3-beta',
    '1.2.3\n',
    'v1.2.3',
    'a.b.c',
  ]) {
    assert.throws(() => resolveVersion(value), /x\.y\.z/);
    assert.throws(() => resolveVersion('0.1.0', value), /x\.y\.z/);
  }

  assert.throws(() => resolveVersion(undefined), /x\.y\.z/);
  assert.throws(() => resolveVersion('1.0.9007199254740991'), /out of range/);
  assert.throws(() => resolveVersion('1.10.0', '1.9.99'), /older/);
});

// Exercise the same entry point and output file as Actions, without GitHub access.
function prepare(t, target, env = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'loop-release-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  mkdirSync(join(cwd, 'apps/desktop'), {recursive: true});
  writeFileSync(join(cwd, 'apps/desktop/package.json'), '{"version":"0.1.82"}');
  writeFileSync(
    join(cwd, 'gh'),
    `#!/bin/sh
case "$2" in
  repos/n8n-io/werk/releases?*) echo "$PRIMARY_RELEASES"; exit "$STATUS" ;;
  repos/n8n-io/werk/tags?*) echo "$PRIMARY_TAGS" ;;
  repos/n8n-io/werk-releases) echo "$PUSH" ;;
  repos/n8n-io/loop-releases) echo "$REDIRECT" ;;
  repos/n8n-io/werk-releases/releases?*) echo "$RELEASES"; exit "$STATUS" ;;
  repos/n8n-io/werk-releases/tags?*) echo "$TAGS" ;;
  *) exit 2 ;;
esac
`,
    {mode: 0o755},
  );

  const output = join(cwd, 'output');
  const path = fileURLToPath(new URL('./prepare-release.mjs', import.meta.url));
  const {status, stderr} = spawnSync(process.execPath, [path], {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: cwd,
      TARGET: target,
      GITHUB_OUTPUT: output,
      PUSH: 'true',
      REDIRECT: 'n8n-io/werk-releases',
      STATUS: '0',
      ...env,
    },
  });

  return {
    status,
    stderr,
    output: existsSync(output) ? readFileSync(output, 'utf8') : '',
  };
}

test('writes both Actions outputs and skips GitHub for cloud-only runs', t => {
  for (const target of ['cloud', 'mac', 'desktop', 'all']) {
    const result = prepare(t, target, {
      RELEASES: 'v0.1.82\nv0.1.9',
      STATUS: target === 'cloud' ? '1' : '0',
    });

    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.output, 'previous_version=0.1.82\nversion=0.1.83\n');
  }
});

test('resolves workflow bumps and rejects invalid or older versions before GitHub access', t => {
  for (const [input, expected] of [
    ['minor', '0.2.0'],
    ['major', '1.0.0'],
    ['0.1.100', '0.1.100'],
  ]) {
    const result = prepare(t, 'desktop', {RELEASE_VERSION: input});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.output,
      'previous_version=0.1.82\nversion=' + expected + '\n',
    );
  }

  for (const input of ['0.1.81', '1.0.0\nversion=0.0.1', '$(echo 1.0.0)']) {
    const result = prepare(t, 'all', {RELEASE_VERSION: input, PUSH: 'false'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /older|x\.y\.z/);
    assert.equal(result.output, '');
  }
});

test('drafts, existing tags and newer versions block the release before writing outputs', t => {
  for (const env of [
    {PRIMARY_RELEASES: 'v0.1.83'},
    {PRIMARY_TAGS: 'v0.1.82\nv0.1.83'},
    {RELEASES: 'v0.1.83'},
    {TAGS: 'v0.1.82\nv0.1.83'},
    {RELEASES: 'v0.1.84'},
  ]) {
    const result = prepare(t, 'all', env);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already exists/);
    assert.equal(result.output, '');
  }
});

test('access, redirect and API errors cannot be mistaken for an unused version', t => {
  for (const env of [
    {PUSH: 'false'},
    {REDIRECT: 'n8n-io/loop-releases'},
    {STATUS: '1'},
  ]) {
    const result = prepare(t, 'mac', env);
    assert.equal(result.status, 1);
    assert.match(
      result.stderr,
      /Write access|Expected n8n-io\/loop-releases to redirect|Command failed: gh api/,
    );

    assert.equal(result.output, '');
  }
});
