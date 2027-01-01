import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {sections, type Source, type Thread, type View} from '../src/items';
import {
  type Prefs,
  readPrefs,
  recordUse,
  setAlias,
  toggleHidden,
  togglePin,
} from '../src/rank';

const thread = (
  id: string,
  title: string,
  more: Partial<Thread> = {},
): Thread => ({
  id,
  title,
  workspaceId: 'shop',
  running: false,
  waiting: false,
  updatedAt: 0,
  ...more,
});

const source: Source = {
  commands: [
    {
      id: 'explorer:files',
      title: 'Search file names…',
      group: 'Explorer',
      opensList: true,
    },
    {id: 'new-thread', title: 'New thread', group: 'Actions'},
    {id: 'sidebar', title: 'Toggle sidebar', group: 'Actions'},
    {id: 'toggle-terminal', title: 'Toggle terminal', group: 'Actions'},
    {
      id: 'close-tab',
      title: 'Close tab',
      group: 'Actions',
      unavailable: 'The chat can’t be closed.',
    },
    {
      id: 'mod:inbox/open',
      title: 'PR inbox',
      group: 'Mods',
      mod: {id: 'inbox', name: 'Inbox'},
    },
  ],
  threads: [
    thread('here', 'Make checkout faster'),
    thread('asks', 'Fix the login test', {running: true, waiting: true}),
    thread('notes', 'Release notes', {workspaceId: 'docs'}),
  ],
  workspaces: [
    {id: 'shop', name: 'storefront'},
    {id: 'docs', name: 'handbook'},
    {id: 'none', name: 'empty'},
  ],
  files: [],
  current: 'here',
};

const empty = (): Prefs => readPrefs(() => undefined);

const list = (
  view: Partial<View> = {},
  prefs = empty(),
  from: Partial<Source> = {},
) =>
  Object.fromEntries(
    sections({...source, ...from}, prefs, {
      scope: 'all',
      query: '',
      now: 0,
      ...view,
    }).map(s => [s.name, s.items.map(i => i.id)]),
  );

describe('with nothing typed', () => {
  it('begins with what needs you, then where you were, then commands', () => {
    assert.deepEqual(list(), {
      'Needs you': ['thread:asks'],
      'Recent threads': ['thread:notes'],
      Suggested: ['new-thread', 'toggle-terminal'],
      Explorer: ['explorer:files'],
      Actions: ['sidebar'],
      Mods: ['mod:inbox/open'],
    });
  });

  it('lists pinned commands and threads once, as they were pinned', () => {
    const prefs = togglePin(togglePin(empty(), 'thread:notes'), 'sidebar');
    const shown = list({}, prefs);
    assert.deepEqual(shown.Pinned, ['thread:notes', 'sidebar']);
    assert.equal(shown['Recent threads'], undefined);
    assert.equal(shown.Actions, undefined);
  });

  it('suggests what is used before what most people start with', () => {
    const prefs = recordUse(empty(), 'sidebar', 0);
    assert.deepEqual(list({}, prefs).Suggested, [
      'sidebar',
      'new-thread',
      'toggle-terminal',
    ]);
  });

  it('has the threads of this workspace first in their own list', () => {
    const threads = [...source.threads, thread('old', 'Older')];
    assert.deepEqual(list({scope: 'threads'}, empty(), {threads}), {
      'Needs you': ['thread:asks'],
      storefront: ['thread:old'],
      'Other workspaces': ['thread:notes'],
    });
  });

  it('works without any thread', () => {
    const shown = list({}, empty(), {threads: [], workspaces: []});
    assert.equal(Object.keys(shown)[0], 'Suggested');
  });
});

describe('typed', () => {
  it('finds a thread by its title or workspace, and offers a new one last', () => {
    assert.deepEqual(list({query: 'login'}), {
      Threads: ['thread:asks'],
      'Start something new': ['draft'],
    });

    const shown = list({query: 'handbook'});
    assert.deepEqual(shown.Workspaces, ['workspace:docs']);
    assert.deepEqual(shown.Threads, ['thread:notes']);
  });

  it('has the section with the best match first, and files after what is there at once', () => {
    const files = ['src/release.ts'];
    assert.deepEqual(Object.keys(list({query: 'release'}, empty(), {files})), [
      'Threads',
      'Files',
      'Start something new',
    ]);
  });

  it('cuts a long section short, and says how many there are', () => {
    const threads = Array.from({length: 9}, (_, i) =>
      thread(String(i), `Fix ${i}`),
    );

    const all = sections({...source, threads}, empty(), {
      scope: 'all',
      query: 'fix',
    });

    assert.equal(all[0]?.items.length, 6);
    assert.equal(all[0]?.items.at(-1)?.title, 'All 9 threads');
    assert.equal(
      list({query: 'fix', scope: 'threads'}, empty(), {threads}).Threads
        ?.length,
      9,
    );
  });

  it('leaves the room to other sections when only part of a word fits', () => {
    const commands = [
      'Report',
      'Archive thread',
      'New thread',
      'Next thread',
      'Sub-thread',
    ].map(title => ({id: title, title, group: 'x'}));

    const shown = list({query: 're'}, empty(), {commands});
    assert.deepEqual(shown.Commands, [
      'Report',
      'Archive thread',
      'more:Commands',
    ]);

    assert.equal(shown.Threads?.[0], 'thread:notes');
  });

  it('puts what can’t run last', () => {
    const shown = list({query: 'to', scope: 'commands'}, empty(), {
      commands: [
        {id: 'a', title: 'To do', group: 'x', unavailable: 'No.'},
        {id: 'b', title: 'Go to', group: 'x'},
      ],
    });

    assert.deepEqual(shown.Commands, ['b', 'a']);
  });

  it('puts an alias before everything, however much the rest is used', () => {
    let prefs = setAlias(empty(), 'sidebar', 'pr');
    prefs = recordUse(prefs, 'mod:inbox/open', 0);
    assert.equal(list({query: 'pr'}, prefs).Commands?.[0], 'sidebar');
  });

  it('puts what is used often first among equals', () => {
    const prefs = recordUse(empty(), 'toggle-terminal', 0);
    assert.deepEqual(list({query: 'toggle'}, prefs).Commands, [
      'toggle-terminal',
      'sidebar',
    ]);
  });

  it('keeps hidden commands away until asked', () => {
    const prefs = toggleHidden(empty(), 'sidebar');
    assert.equal(list({query: 'sidebar'}, prefs).Commands, undefined);
    assert.deepEqual(list({query: 'sidebar', showHidden: true}, prefs).Hidden, [
      'sidebar',
    ]);
  });
});
