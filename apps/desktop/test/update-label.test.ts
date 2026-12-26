import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {UpdateState} from '@n8n-werk/protocol/host-api/ipc';

import {updateLabel} from '../src/renderer/src/app/update-label';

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
  assert.equal(updateLabel(ready), 'Update · 2 behind');
  assert.equal(updateLabel({...ready, version: '1.8.0'}), 'Update · 5+ behind');
});

test('does not guess a count from missing or stale notes', () => {
  assert.equal(updateLabel({...ready, releases: undefined}), 'Update');
  assert.equal(updateLabel({...ready, next: '2.0.1'}), 'Update');
});

test('only offers downloaded updates', () => {
  assert.equal(updateLabel({...ready, status: 'downloading'}), null);
  assert.equal(updateLabel({...ready, status: 'latest'}), null);
});
