import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {ThreadIssueLink} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../src/app-context';
import {
  issueService,
  parseIssue,
  parseStatuses,
} from '../src/issues/issue-service';

interface FakeThread {
  id: string;
  projectId: string;
  worktreeId: string | null;
  placement: 'local' | 'cloud';
  issue?: ThreadIssueLink;
}

// Shapes as the live Linear MCP server gives them.
const ISSUE = {
  id: 'CET-1296',
  title: 'Tool node step',
  url: 'https://linear.app/n8n/issue/CET-1296/tool-node-step',
  status: 'In Progress',
  statusType: 'started',
  team: 'Core Execution',
  teamId: 't1',
  assignee: 'Florian Gößler',
  priority: {value: 2, name: 'High'},
  labels: ['backend'],
  description: 'Steps for the tool node.',
  attachments: [{title: 'PR #1', url: 'https://github.com/o/r/pull/1'}],
};

const STATUSES = [
  {id: 's1', type: 'started', name: 'Blocked'},
  {id: 's2', type: 'started', name: 'Review'},
  {id: 's3', type: 'started', name: 'In Progress'},
  {id: 's4', type: 'unstarted', name: 'Todo'},
];

function setup(
  opts: {
    connected?: boolean;
    state?: string;
    onPeek?: (id: string) => void;
    getIssue?: (
      id: string,
    ) => {ok: boolean; text: string; error?: string} | undefined;
    now?: () => number;
  } = {},
) {
  const connected = opts.connected ?? true;
  const calls: {tool: string; args: Record<string, unknown>}[] = [];
  let broadcasts = 0;
  const threads: FakeThread[] = [];
  const firstMessages = new Map<string, string>();
  let reads = 0;

  const project = {
    id: 'p1',
    sources: [],
    worktrees: [
      {
        id: 'w1',
        repos: [
          {
            name: 'r',
            path: '/tmp/w1',
            repoRoot: '/tmp/r',
            branch: 'flo/cet-1296-tool-node-step',
            baseBranch: 'main',
          },
        ],
        createdAt: 0,
      },
    ],
  };

  const ctx = {
    store: {
      project: (id: string) => (id === project.id ? project : undefined),
      get threads() {
        return threads;
      },
      thread: (id: string) => threads.find(t => t.id === id),
      updateThread(id: string, patch: Partial<FakeThread>) {
        Object.assign(threads.find(t => t.id === id) ?? {}, patch);
      },
    },
    threads: {
      async peekEvents(id: string) {
        reads++;
        opts.onPeek?.(id);
        const text = firstMessages.get(id);

        return text === undefined ? [] : [{type: 'turn.started', text}];
      },
    },
    mcpService: {
      server: (name: string) =>
        connected && name === 'linear'
          ? {
              name,
              state: opts.state ?? 'connected',
              signedIn: true,
              tools: [],
            }
          : undefined,
      async callToolRaw(
        _server: string,
        tool: string,
        args: Record<string, unknown>,
      ) {
        calls.push({tool, args});
        if (tool === 'get_user')
          return {
            ok: true,
            text: JSON.stringify({
              teams: [{id: 't1', name: 'Core', key: 'CET'}],
            }),
          };

        if (tool === 'get_issue') {
          const custom = opts.getIssue?.(String(args.id ?? ''));
          if (custom) return custom;
        }

        if (tool === 'get_issue' && args.id === 'CET-1296')
          return {ok: true, text: JSON.stringify(ISSUE)};
        // An issue moved to another team: its old ID still finds it.
        if (tool === 'get_issue' && args.id === 'CET-12')
          return {
            ok: true,
            text: JSON.stringify({...ISSUE, id: 'ENG-40', team: 'Engine'}),
          };
        if (tool === 'list_issue_statuses')
          return {ok: true, text: JSON.stringify(STATUSES)};

        return {ok: false, text: '', error: 'Not found'};
      },
    },
    todos: {linearServer: () => 'linear'},
    broadcastWorkspace() {
      broadcasts++;
    },
  } as unknown as AppContext;

  const thread = (t: Partial<FakeThread> & {id: string}) => {
    const made: FakeThread = {
      projectId: 'p1',
      worktreeId: null,
      placement: 'local',
      ...t,
    };

    threads.push(made);

    return made;
  };

  return {
    service: issueService(ctx, opts.now),
    ctx,
    calls,
    thread,
    firstMessages,
    broadcasts: () => broadcasts,
    reads: () => reads,
  };
}

describe('issue service', () => {
  it("links a worktree's thread from its branch and reads the issue and its team's statuses", async () => {
    const {service, thread, broadcasts} = setup();
    const t = thread({id: 't1', worktreeId: 'w1'});

    const result = await service.getProjectIssues('p1');

    assert.deepEqual(t.issue, {id: 'CET-1296', source: 'branch'});
    assert.equal(broadcasts(), 1);
    assert.equal(result.connected, true);
    assert.deepEqual(result.issues['CET-1296']?.status, {
      name: 'In Progress',
      type: 'started',
    });

    assert.deepEqual(
      result.statuses.CET?.map(s => s.name),
      ['In Progress', 'Review', 'Blocked', 'Todo'],
    );

    // Nothing changes the second time, so nothing is broadcast.
    await service.getProjectIssues('p1');
    assert.equal(broadcasts(), 1);
  });

  it('links from the first message, reading each thread only once', async () => {
    const {service, thread, firstMessages, reads} = setup();
    const t = thread({id: 't1'});
    thread({id: 't2'});
    firstMessages.set('t1', 'Fix UTF-8 handling, see cet-1296');
    firstMessages.set('t2', 'Nothing to link here');

    await service.getProjectIssues('p1');
    assert.deepEqual(t.issue, {id: 'CET-1296', source: 'message'});
    assert.equal(reads(), 2);

    await service.getProjectIssues('p1');
    assert.equal(reads(), 2);
  });

  it("doesn't overwrite a link the user set, or link one they unlinked", async () => {
    const {service, thread, broadcasts} = setup();
    const set = thread({
      id: 't1',
      worktreeId: 'w1',
      issue: {id: 'CET-7', source: 'user'},
    });

    const unlinked = thread({
      id: 't2',
      worktreeId: 'w1',
      issue: {id: null, source: 'user'},
    });

    const result = await service.getProjectIssues('p1');

    assert.deepEqual(set.issue, {id: 'CET-7', source: 'user'});
    assert.deepEqual(unlinked.issue, {id: null, source: 'user'});
    assert.equal(broadcasts(), 0);
    // CET-7 isn't found, so it's left out rather than failing the call.
    assert.deepEqual(result.issues, {});
  });

  it('keeps an unlink the user makes while the sources are being read', async () => {
    const late: {unlink?: () => void} = {};
    const s = setup({onPeek: () => late.unlink?.()});
    late.unlink = () => s.service.setThreadIssue('t1', null);
    const t = s.thread({id: 't1'});
    s.firstMessages.set('t1', 'see CET-1296');

    await s.service.getProjectIssues('p1');

    assert.deepEqual(t.issue, {id: null, source: 'user'});
  });

  it('keys an issue moved to another team by the ID it was linked as', async () => {
    const {service, thread} = setup();
    thread({id: 't1', issue: {id: 'CET-12', source: 'user'}});

    const result = await service.getProjectIssues('p1');

    assert.equal(result.issues['CET-12']?.id, 'ENG-40');
    assert.equal(result.issues['ENG-40'], undefined);
  });

  it("reads an included issue no live thread links to, like an archived thread's", async () => {
    const {service} = setup();

    const result = await service.getProjectIssues('p1', 'local', ['cet-1296']);

    assert.equal(result.issues['CET-1296']?.title, 'Tool node step');
  });

  it("doesn't call a Linear server that is in error", async () => {
    const {service, calls} = setup({state: 'error'});

    assert.equal((await service.getProjectIssues('p1')).connected, false);
    assert.equal(calls.length, 0);
  });

  it('gives connected: false and changes nothing when Linear is not connected', async () => {
    const {service, thread, calls} = setup({connected: false});
    const t = thread({id: 't1', worktreeId: 'w1'});

    assert.deepEqual(await service.getProjectIssues('p1'), {
      issues: {},
      statuses: {},
      connected: false,
    });

    assert.equal(t.issue, undefined);
    assert.equal(calls.length, 0);
  });

  it('skips non-existent candidates and caches not-found results', async () => {
    const {service, thread, firstMessages, calls, broadcasts} = setup();
    const dead = thread({id: 't1'});
    const mixed = thread({id: 't2'});
    firstMessages.set('t1', 'Deploy to cet-515720');
    firstMessages.set('t2', 'Deploy to cet-515720 then fix cet-1296');

    await service.getProjectIssues('p1');

    assert.equal(dead.issue, undefined);
    assert.deepEqual(mixed.issue, {id: 'CET-1296', source: 'message'});
    assert.equal(broadcasts(), 1);

    const missingCalls = () =>
      calls.filter(c => c.tool === 'get_issue' && c.args.id === 'CET-515720')
        .length;

    assert.equal(missingCalls(), 1);

    // Second poll reuses the cached miss instead of querying Linear again.
    await service.getProjectIssues('p1');
    assert.equal(missingCalls(), 1);
  });

  it('clears stale auto-detected links when Linear confirms not found, but keeps user and start links', async () => {
    const {service, thread, broadcasts} = setup();
    const stale = thread({
      id: 't1',
      issue: {id: 'CET-515720', source: 'message'},
    });

    const started = thread({
      id: 't2',
      issue: {id: 'CET-515720', source: 'start'},
    });

    const manual = thread({
      id: 't3',
      issue: {id: 'CET-515720', source: 'user'},
    });

    await service.getProjectIssues('p1');

    assert.equal(stale.issue, undefined);
    assert.deepEqual(started.issue, {id: 'CET-515720', source: 'start'});
    assert.deepEqual(manual.issue, {id: 'CET-515720', source: 'user'});
    assert.equal(broadcasts(), 1);
  });

  it('keeps an existing auto-detected link on transient Linear errors and retries later', async () => {
    let fail = true;
    const {service, thread, broadcasts, calls} = setup({
      getIssue: id =>
        fail && id === 'CET-1296'
          ? {ok: false, text: '', error: 'Request timed out'}
          : undefined,
    });

    const t = thread({
      id: 't1',
      issue: {id: 'CET-1296', source: 'message'},
    });

    const first = await service.getProjectIssues('p1');
    assert.deepEqual(t.issue, {id: 'CET-1296', source: 'message'});
    assert.equal(broadcasts(), 0);
    assert.equal(first.issues['CET-1296'], undefined);
    const callsAfterFirst = calls.filter(
      c => c.tool === 'get_issue' && c.args.id === 'CET-1296',
    ).length;

    fail = false;
    const second = await service.getProjectIssues('p1');
    assert.deepEqual(t.issue, {id: 'CET-1296', source: 'message'});
    assert.equal(second.issues['CET-1296']?.title, 'Tool node step');
    assert.equal(
      calls.filter(c => c.tool === 'get_issue' && c.args.id === 'CET-1296')
        .length,
      callsAfterFirst + 1,
    );
  });

  it('sets and unlinks by hand, refusing what is not an issue', () => {
    const {service, thread, broadcasts} = setup();
    const t = thread({id: 't1'});

    service.setThreadIssue('t1', 'https://linear.app/n8n/issue/CET-5/x');
    assert.deepEqual(t.issue, {
      id: 'CET-5',
      source: 'user',
      provider: 'linear',
    });

    service.setThreadIssue('t1', null);
    assert.deepEqual(t.issue, {id: null, source: 'user'});
    assert.throws(() => service.setThreadIssue('t1', 'not an issue'));
    assert.equal(broadcasts(), 2);
  });
});

describe('parsing Linear', () => {
  it('reads get_issue as the live server gives it', () => {
    assert.deepEqual(parseIssue(ISSUE, 'CET-1296'), {
      id: 'CET-1296',
      provider: 'linear',
      title: 'Tool node step',
      url: 'https://linear.app/n8n/issue/CET-1296/tool-node-step',
      status: {name: 'In Progress', type: 'started'},
      team: {key: 'CET', name: 'Core Execution'},
      assignee: 'Florian Gößler',
      priority: 'High',
      labels: ['backend'],
      description: 'Steps for the tool node.',
      attachments: [{title: 'PR #1', url: 'https://github.com/o/r/pull/1'}],
    });
  });

  it("puts each type's statuses back in the team's order", () => {
    assert.deepEqual(parseStatuses(STATUSES), [
      {name: 'In Progress', type: 'started'},
      {name: 'Review', type: 'started'},
      {name: 'Blocked', type: 'started'},
      {name: 'Todo', type: 'unstarted'},
    ]);
  });
});
