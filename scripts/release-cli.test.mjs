import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'werk-release-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const log = join(dir, 'commands');

  for (const cmd of ['gh', 'docker', 'gcloud', 'xcrun']) {
    writeFileSync(
      join(dir, cmd),
      `#!/bin/sh
echo "${cmd} $*" >> "$LOG"
`,
      {mode: 0o755},
    );
  }

  return (script, args, env = {}) => {
    const path = fileURLToPath(new URL(`./${script}.mjs`, import.meta.url));
    const {status, stdout, stderr} = spawnSync(
      process.execPath,
      [path, ...args],
      {
        encoding: 'utf8',
        env: {
          PATH: dir,
          LOG: log,
          WERK_STAGE_DIR: dir,
          WERK_RELEASE_NOTES: '',
          LOOP_RELEASE_NOTES: '',
          ...env,
        },
      },
    );

    const commands = existsSync(log) ? readFileSync(log, 'utf8') : '';
    rmSync(log, {force: true});

    return {status, stdout, stderr, commands};
  };
}

test('invalid arguments never dispatch, check credentials or deploy', t => {
  const run = fixture(t);

  for (const [script, prefix] of [
    ['release', []],
    ['release', ['--cloud-only']],
    ['release-cloud', []],
    ['release-mac', []],
  ]) {
    for (const args of [
      ['--target'],
      ['--target='],
      ['--target', ''],
      ['--target', '--dry-run'],
      ['--target', '--cloud-only'],
      ['--target', 'bad'],
      ['--target=gke', '--target=cloud-run'],
      ['--unknown'],
      ['-x'],
      [''],
      ['patch', ''],
      ['patch', 'minor'],
      ['1.2.3; echo bad'],
      ['0.0.0'],
    ]) {
      const result = run(script, [...prefix, ...args]);
      const message = JSON.stringify({script, prefix, args, result});
      assert.equal(result.status, 1, message);
      assert.equal(result.commands, '', message);
    }
  }
});

test('forwards bumps and desktop aliases to main, without dispatching dry runs', t => {
  const run = fixture(t);

  for (const [args, expected] of [
    [[], 'target=all'],
    [['minor'], 'target=all -f version=minor'],
    [['--desktop-only', 'major'], 'target=desktop -f version=major'],
    [['--mac-only', '100.0.0'], 'target=desktop -f version=100.0.0'],
  ]) {
    const result = run('release', args);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      result.commands,
      `gh workflow run release.yml --ref main -f ${expected}\n`,
    );
  }

  const dry = run('release', ['minor', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /version=minor/);
  assert.equal(dry.commands, '');
});

test('local notes are not silently discarded by workflow dispatch', t => {
  const run = fixture(t);

  for (const key of ['WERK_RELEASE_NOTES', 'LOOP_RELEASE_NOTES']) {
    const result = run('release', ['--desktop-only'], {[key]: 'notes.md'});
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(key));
    assert.equal(result.commands, '');
  }
});

test('a valid cloud dry run only checks prerequisites', t => {
  const run = fixture(t);
  const result = run('release', [
    '--cloud-only',
    '--target',
    'cloud-run',
    '--dry-run',
  ]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.commands,
    'docker buildx version\ngcloud auth print-access-token\n',
  );
});
