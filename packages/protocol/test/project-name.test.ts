import assert from 'node:assert/strict';
import {test} from 'node:test';

import {workspaceName} from '../src/host-api/project-name.ts';

test('workspace names start with a capital and keep the rest as typed', () => {
  assert.equal(workspaceName('demo'), 'Demo');
  assert.equal(workspaceName('  notes '), 'Notes');
  assert.equal(workspaceName('Data Exploration'), 'Data Exploration');
  assert.equal(workspaceName('my-repo_v2'), 'My-repo_v2');
  assert.equal(workspaceName('éclair'), 'Éclair');
  assert.equal(workspaceName('2024 plans'), '2024 plans');
  assert.equal(workspaceName(''), '');
});
