import assert from 'node:assert/strict';
import test from 'node:test';

import type {ModSourceView} from '@n8n-werk/protocol/host-api/mods';

import {sourceStatus} from '../src/renderer/src/features/mods/mod-source-status.ts';

const source = (more: Partial<ModSourceView> = {}): ModSourceView => ({
  name: 'a/b',
  at: 'v1.0.0',
  follows: 'releases',
  edited: false,
  ...more,
});

test('says how a mod stands to its repository, the most pressing first', () => {
  const now = new Date().toISOString();
  assert.equal(sourceStatus(source()), 'Not checked yet.');
  assert.equal(
    sourceStatus(source({checkedAt: now})),
    'Up to date, checked just now.',
  );

  assert.equal(
    sourceStatus(
      source({checkedAt: new Date(Date.now() - 3 * 3_600_000).toISOString()}),
    ),
    'Up to date, checked 3h ago.',
  );

  assert.equal(
    sourceStatus(source({checkedAt: now, update: 'v1.1.0'})),
    'v1.1.0 is available.',
  );

  assert.match(sourceStatus(source({follows: 'fixed'})), /^Stays at/);
  assert.equal(
    sourceStatus(source({update: 'v1.1.0', problem: 'Can’t reach a/b.'})),
    'Couldn’t check. Can’t reach a/b.',
  );
});
