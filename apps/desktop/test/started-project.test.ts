import assert from 'node:assert/strict';
import test from 'node:test';

import type {AppProposal} from '@n8n-werk/protocol';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {type ComponentType, createElement, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

import {
  type NamedProject,
  workspaceNameOf,
} from '../src/renderer/src/features/threads/started-project';

type ThreadProposal = Extract<AppProposal, {domain: 'thread'}>;

// A message sent to another thread, saved when the project was still called "Old name".
const queued: ThreadProposal = {
  domain: 'thread',
  action: 'message',
  threadId: 'thread-1',
  title: 'Sub thread',
  prompt: 'Next, add the tests',
  workspaceId: 'proj-1',
  worktreeId: null,
  placement: 'local',
  places: [
    {
      workspaceId: 'proj-1',
      workspaceName: 'Old name',
      worktreeId: null,
      placement: 'local',
      name: 'main',
    },
  ],
};

test('workspaceNameOf names the project as it is called now, not as the proposal saved it', () => {
  assert.equal(
    workspaceNameOf(queued, [
      {id: 'proj-0', name: 'Other'},
      {id: 'proj-1', name: 'New name'},
    ]),
    'New name',
  );
});

test('workspaceNameOf follows a rename for started threads too', () => {
  const started: ThreadProposal = {...queued, action: 'start'};

  assert.equal(
    workspaceNameOf(started, [{id: 'proj-1', name: 'New name'}]),
    'New name',
  );
});

test('workspaceNameOf falls back to the saved name without the workspace projects', () => {
  assert.equal(workspaceNameOf(queued, null), 'Old name');
});

test('workspaceNameOf falls back to the saved name once the project is gone', () => {
  assert.equal(
    workspaceNameOf(queued, [{id: 'proj-2', name: 'Else'}]),
    'Old name',
  );
});

test('workspaceNameOf prefers the chosen place, then any place in the project, for the saved name', () => {
  const first = queued.places[0];
  assert.ok(first);
  const p: ThreadProposal = {
    ...queued,
    worktreeId: 'wt-1',
    places: [
      {...first, workspaceName: 'Any place'},
      {
        workspaceId: 'proj-1',
        workspaceName: 'Chosen place',
        worktreeId: 'wt-1',
        placement: 'local',
        name: 'feature',
      },
    ],
  };

  assert.equal(workspaceNameOf(p, null), 'Chosen place');
  assert.equal(
    workspaceNameOf({...p, worktreeId: 'wt-gone'}, null),
    'Any place',
  );
});

test('workspaceNameOf prefers the thread current project when the thread moved', () => {
  assert.equal(
    workspaceNameOf(
      queued,
      [
        {id: 'proj-1', name: 'Original renamed'},
        {id: 'proj-2', name: 'Moved here'},
      ],
      'proj-2',
    ),
    'Moved here',
  );
});

test('StartedThreadsCard renders the live project name from ThreadsProvider', async () => {
  // Loaded dynamically so tsconfig.node.json does not need JSX/DOM settings for renderer .tsx modules.
  const cardModule = '../src/renderer/src/features/threads/started-card.tsx';
  const providerModule =
    '../src/renderer/src/features/threads/threads-provider.tsx';

  const [{StartedThreadsCard}, {ThreadsProvider}] = (await Promise.all([
    import(cardModule),
    import(providerModule),
  ])) as [
    {
      StartedThreadsCard: ComponentType<{
        started: readonly {proposal: ThreadProposal; starting?: boolean}[];
      }>;
    },
    {
      ThreadsProvider: ComponentType<{
        threads: readonly ThreadSummary[];
        projects: readonly NamedProject[];
        shown: string | null;
        children?: ReactNode;
      }>;
    },
  ];

  const thread: ThreadSummary = {
    id: 'thread-1',
    workspaceId: 'proj-1',
    worktreeId: null,
    placement: 'local',
    title: 'Sub thread',
    createdAt: 1,
    updatedAt: 2,
    status: 'running',
    archivedAt: null,
    unread: false,
    interrupted: false,
    failed: false,
    waitingFrom: ['parent-1'],
  };

  const html = renderToStaticMarkup(
    createElement(
      ThreadsProvider,
      {
        threads: [thread],
        projects: [{id: 'proj-1', name: 'Renamed project'}],
        shown: 'parent-1',
      },
      createElement(StartedThreadsCard, {started: [{proposal: queued}]}),
    ),
  );

  assert.match(html, /Renamed project/);
  assert.doesNotMatch(html, /Old name/);

  const movedHtml = renderToStaticMarkup(
    createElement(
      ThreadsProvider,
      {
        threads: [{...thread, workspaceId: 'proj-2'}],
        projects: [
          {id: 'proj-1', name: 'Renamed project'},
          {id: 'proj-2', name: 'Destination project'},
        ],
        shown: 'parent-1',
      },
      createElement(StartedThreadsCard, {started: [{proposal: queued}]}),
    ),
  );

  assert.match(movedHtml, /Destination project/);
  assert.doesNotMatch(movedHtml, /Renamed project/);
  assert.match(movedHtml, /\bw-fit\b/);
  assert.match(movedHtml, /\bmax-w-full\b/);

  const parent: ThreadSummary = {
    ...thread,
    id: 'parent-1',
    workspaceId: 'proj-1',
    waitingFrom: undefined,
  };

  const sameWorkspaceHtml = renderToStaticMarkup(
    createElement(
      ThreadsProvider,
      {
        threads: [parent, thread],
        projects: [{id: 'proj-1', name: 'Renamed project'}],
        shown: 'parent-1',
      },
      createElement(StartedThreadsCard, {started: [{proposal: queued}]}),
    ),
  );

  assert.doesNotMatch(sameWorkspaceHtml, /Renamed project/);

  const otherWorkspaceHtml = renderToStaticMarkup(
    createElement(
      ThreadsProvider,
      {
        threads: [parent, {...thread, workspaceId: 'proj-2'}],
        projects: [
          {id: 'proj-1', name: 'Renamed project'},
          {id: 'proj-2', name: 'Other workspace'},
        ],
        shown: 'parent-1',
      },
      createElement(StartedThreadsCard, {started: [{proposal: queued}]}),
    ),
  );

  assert.match(otherWorkspaceHtml, /Other workspace/);
});
