import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {readConfig} from '../src/env.ts';

test('readConfig prefers N8N_WERK_* and falls back to legacy N8N_LOOP_* and ROKURA_*', () => {
  const fromWerk = readConfig({
    N8N_WERK_SECRET_KEY: 'werk-secret',
    N8N_LOOP_SECRET_KEY: 'loop-secret',
    N8N_WERK_PORT: '5001',
    N8N_LOOP_PORT: '5002',
  });

  assert.equal(fromWerk.secretKey, 'werk-secret');
  assert.equal(fromWerk.port, 5001);

  const fromLoop = readConfig({
    N8N_LOOP_SECRET_KEY: 'loop-secret',
    N8N_LOOP_PORT: '5002',
    N8N_LOOP_HOST: '0.0.0.0',
  });

  assert.equal(fromLoop.secretKey, 'loop-secret');
  assert.equal(fromLoop.port, 5002);
  assert.equal(fromLoop.host, '0.0.0.0');

  const fromRokura = readConfig({
    ROKURA_SECRET_KEY: 'rokura-secret',
  });

  assert.equal(fromRokura.secretKey, 'rokura-secret');
});

test('defaultDataDir falls back to legacy ~/.n8n-loop-server when ~/.n8n-werk-server does not exist', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'n8n-werk-env-test-'));
  const prevHome = process.env.HOME;

  try {
    process.env.HOME = fakeHome;

    // Fresh user -> ~/.n8n-werk-server
    assert.equal(
      readConfig({N8N_WERK_SECRET_KEY: 'k'}).dataDir,
      join(fakeHome, '.n8n-werk-server'),
    );

    // Existing n8n Loop server user -> keeps ~/.n8n-loop-server
    const legacyLoop = join(fakeHome, '.n8n-loop-server');
    mkdirSync(legacyLoop);
    assert.equal(readConfig({N8N_WERK_SECRET_KEY: 'k'}).dataDir, legacyLoop);

    // Once ~/.n8n-werk-server exists -> prefers it
    const werkDir = join(fakeHome, '.n8n-werk-server');
    mkdirSync(werkDir);
    assert.equal(readConfig({N8N_WERK_SECRET_KEY: 'k'}).dataDir, werkDir);
  } finally {
    process.env.HOME = prevHome;
    rmSync(fakeHome, {recursive: true, force: true});
  }
});
