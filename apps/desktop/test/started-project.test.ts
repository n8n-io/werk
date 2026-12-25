import assert from 'node:assert/strict';
import test from 'node:test';

import type {AppProposal} from '@n8n-werk/protocol';

import {projectNameOf} from '../src/renderer/src/features/threads/started-project';

type ThreadProposal = Extract<AppProposal, {domain: 'thread'}>;

// A message sent to another thread, saved when the project was still called "Old name".
const queued: ThreadProposal = {
  domain: 'thread',
  action: 'message',
  threadId: 'thread-1',
  title: 'Sub thread',
  prompt: 'Next, add the tests',
  projectId: 'proj-1',
  worktreeId: null,
  placement: 'local',
  places: [
    {
      projectId: 'proj-1',
      projectName: 'Old name',
      worktreeId: null,
      placement: 'local',
      name: 'main',
    },
  ],
};

test('projectNameOf names the project as it is called now, not as the proposal saved it', () => {
  assert.equal(
    projectNameOf(queued, [
      {id: 'proj-0', name: 'Other'},
      {id: 'proj-1', name: 'New name'},
    ]),
    'New name',
  );
});

test('projectNameOf follows a rename for started threads too', () => {
  const started: ThreadProposal = {...queued, action: 'start'};

  assert.equal(
    projectNameOf(started, [{id: 'proj-1', name: 'New name'}]),
    'New name',
  );
});

test('projectNameOf falls back to the saved name without the workspace projects', () => {
  assert.equal(projectNameOf(queued, null), 'Old name');
});

test('projectNameOf falls back to the saved name once the project is gone', () => {
  assert.equal(
    projectNameOf(queued, [{id: 'proj-2', name: 'Else'}]),
    'Old name',
  );
});

test('projectNameOf prefers the chosen place, then any place in the project, for the saved name', () => {
  const p: ThreadProposal = {
    ...queued,
    worktreeId: 'wt-1',
    places: [
      {...queued.places[0]!, projectName: 'Any place'},
      {
        projectId: 'proj-1',
        projectName: 'Chosen place',
        worktreeId: 'wt-1',
        placement: 'local',
        name: 'feature',
      },
    ],
  };

  assert.equal(projectNameOf(p, null), 'Chosen place');
  assert.equal(projectNameOf({...p, worktreeId: 'wt-gone'}, null), 'Any place');
});
