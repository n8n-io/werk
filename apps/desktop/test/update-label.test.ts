import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {UpdateState} from '@n8n-werk/protocol/host-api/ipc';

import {updateBadge} from '../src/renderer/src/app/update-label';

const ready: UpdateState = {
  status: 'ready',
  version: '1.9.0',
  next: '2.0.0',
  releases: ['2.0.0', '1.9.5', '1.9.0', '1.8.2', '1.8.1'].map(version => ({
    version,
    notes: '',
  })),
};

test('counts releases across skipped patches and major versions', () => {
  assert.deepEqual(updateBadge(ready), {
    label: 'Update · 2 behind',
    version: '2.0.0',
    releasesBehind: 2,
    releasesBehindCapped: false,
  });

  assert.deepEqual(updateBadge({...ready, version: '1.8.0'}), {
    label: 'Update · 5+ behind',
    version: '2.0.0',
    releasesBehind: 5,
    releasesBehindCapped: true,
  });
});

test('does not guess a count from missing or stale notes', () => {
  assert.deepEqual(updateBadge({...ready, releases: undefined}), {
    label: 'Update',
    version: '2.0.0',
  });

  assert.deepEqual(updateBadge({...ready, next: '2.0.1'}), {
    label: 'Update',
    version: '2.0.1',
  });
});

test('only offers downloaded updates', () => {
  assert.equal(updateBadge({...ready, status: 'downloading'}), null);
  assert.equal(updateBadge({...ready, status: 'latest'}), null);
});
