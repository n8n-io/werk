import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {McpService} from '@n8n-werk/mcp';
import type {TodoSourceConfig} from '@n8n-werk/protocol/host-api/todos';

import {TODO_ADAPTERS} from '../src/todos/adapters';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const DB = 'https://www.notion.so/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const SOURCE = 'collection://bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function pageUrl(n: number) {
  return `https://www.notion.so/Row-${String(n).repeat(32)}`;
}

const SEARCH = {
  type: 'workspace_search',
  results: [
    {
      id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      title: 'Tasks',
      url: DB,
      type: 'database',
    },
    {
      id: 'cccccccccccccccccccccccccccccccc',
      title: 'Notes about task planning',
      url: 'https://www.notion.so/cccccccccccccccccccccccccccccccc',
      type: 'page',
    },
    {
      id: '33333333333333333333333333333333',
      title: 'Assigned row',
      url: pageUrl(3),
      type: 'page',
    },
  ],
};

// notion-fetch returns Notion-flavoured text with the data source's schema in JSON.
const DATABASE_FETCH = {
  metadata: {type: 'database'},
  title: 'Tasks',
  url: DB,
  text: [
    `<database url="${DB}">`,
    `<data-source url="${SOURCE}">`,
    '<data-source-state>',
    JSON.stringify({
      name: 'Tasks',
      schema: {
        Name: {type: 'title'},
        Assignee: {type: 'person'},
        Status: {type: 'status'},
        'Created by': {type: 'created_by'},
        Notes: {type: 'text'},
      },
    }),
    '</data-source-state>',
    '</data-source>',
    '</database>',
  ].join('\n'),
};

const ROWS = {
  has_more: false,
  results: [
    {
      url: pageUrl(1),
      Name: 'Mine in progress',
      Assignee: `["user://${ME}"]`,
      Status: 'In progress',
    },
    {
      url: pageUrl(2),
      Name: 'Someone else',
      Assignee: `["user://${OTHER}"]`,
      Status: 'Not started',
      'Created by': `["user://${ME}"]`,
      Notes: `Ask user://${ME} later`,
    },
    {
      url: pageUrl(3),
      Name: 'Mine done',
      Assignee: [`user://${ME}`, `user://${OTHER}`],
      Status: 'Done',
    },
    {
      url: pageUrl(4),
      Name: 'Mine blocked',
      Assignee: `["user://${ME}"]`,
      Status: 'Blocked',
    },
    {
      url: pageUrl(5),
      Name: 'Unassigned',
      Assignee: '[]',
      Status: 'Not started',
    },
  ],
};

interface Reply {
  ok: boolean;
  text: string;
  error?: string;
  needsAuth?: boolean;
}

function fakeMcp(
  replies: Partial<Record<string, (args: Record<string, unknown>) => Reply>>,
  tools = Object.keys(replies),
  {idle = false} = {},
) {
  const calls: Array<{tool: string; args: Record<string, unknown>}> = [];
  // Like McpService, an idle server lists no tools until a call starts it.
  const started = () => !idle || calls.length > 0;
  const mcp = {
    server: () => ({
      name: 'notion',
      state: started() ? 'connected' : 'idle',
      signedIn: true,
      tools: started() ? tools.map(name => ({name})) : [],
    }),
    async callToolRaw(
      _server: string,
      tool: string,
      args: Record<string, unknown>,
    ): Promise<Reply> {
      calls.push({tool, args});
      const reply = replies[tool];

      return reply ? reply(args) : {ok: false, text: '', error: 'no tool'};
    },
  } as unknown as McpService;

  return {mcp, calls};
}

const json = (v: unknown): Reply => ({ok: true, text: JSON.stringify(v)});

/** Extract the required top-level data object from a notion-query-data-sources call. */
function queryData(args: Record<string, unknown>): Record<string, unknown> {
  assert.ok(
    args.data && typeof args.data === 'object',
    'notion-query-data-sources requires a top-level data object',
  );

  return args.data as Record<string, unknown>;
}

/** The page and properties of each status write, in order. */
function updates(calls: Array<{tool: string; args: Record<string, unknown>}>) {
  return calls
    .filter(c => c.tool === 'notion-update-page')
    .map(c => {
      assert.equal(
        c.args.data,
        undefined,
        'notion-update-page takes top-level args, not a data wrapper',
      );

      assert.equal(c.args.command, 'update_properties');

      return c.args as {page_id: string; properties: unknown};
    });
}

const workspace = {
  'notion-get-self': () =>
    json({
      workspace: {id: 'w', name: 'W'},
      user: {id: ME, type: 'person'},
    }),
  'notion-search': () => json(SEARCH),
  'notion-fetch': (args: Record<string, unknown>) =>
    args.id === DB || args.id === 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      ? json(DATABASE_FETCH)
      : json({
          metadata: {type: 'page'},
          title: 'Page',
          text: '<page></page>',
        }),
  'notion-query-data-sources': (args: Record<string, unknown>) =>
    queryData(args).data_source_url === SOURCE
      ? json(ROWS)
      : {ok: false, text: '', error: 'unknown data source'},
};

type Props = Record<string, string | Record<string, unknown>>;

/** A tasks data source with a title, an Assignee and the given property types or schemas. */
function tasksSource(props: Props) {
  return [
    `<data-source url="${SOURCE}">`,
    '<data-source-state>',
    JSON.stringify({
      name: 'Tasks',
      schema: Object.fromEntries(
        Object.entries({Name: 'title', Assignee: 'person', ...props}).map(
          ([k, type]) => [k, typeof type === 'string' ? {type} : type],
        ),
      ),
    }),
    '</data-source-state>',
    '</data-source>',
  ].join('\n');
}

const config: TodoSourceConfig = {
  id: 'notion',
  enabled: true,
  mcpServer: 'notion',
  scope: 'assigned-to-me',
};

/** Syncs one tasks source with the given property types and rows. */
async function syncSource(
  props: Props,
  results: Array<Record<string, unknown>>,
) {
  const {mcp, calls} = fakeMcp({
    ...workspace,
    'notion-fetch': () => json({...DATABASE_FETCH, text: tasksSource(props)}),
    'notion-query-data-sources': () => json({has_more: false, results}),
    'notion-update-page': () => json({}),
  });

  return {mcp, calls, res: await TODO_ADAPTERS.notion.sync(mcp, config)};
}

describe('notion todo sync', () => {
  it('returns only database rows assigned to the connected user', async () => {
    const {mcp} = fakeMcp(workspace);
    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.equal(res.error, undefined);
    assert.deepEqual(
      res.items.map(i => i.title),
      ['Mine in progress', 'Mine blocked', 'Mine done'],
    );

    assert.deepEqual(
      res.items.map(i => i.externalId),
      ['1'.repeat(32), '4'.repeat(32), '3'.repeat(32)],
    );

    assert.equal(res.items[0]!.url, pageUrl(1));
  });

  it('reads each row’s real status', async () => {
    const {mcp} = fakeMcp(workspace);
    const res = await TODO_ADAPTERS.notion.sync(mcp, config);
    const byTitle = new Map(res.items.map(i => [i.title, i]));

    assert.deepEqual(byTitle.get('Mine in progress')!.remoteStatus, {
      id: 'in-progress',
      label: 'In progress',
      type: 'started',
    });

    assert.equal(byTitle.get('Mine in progress')!.completed, false);
    assert.equal(byTitle.get('Mine done')!.remoteStatus!.id, 'done');
    assert.equal(byTitle.get('Mine done')!.completed, true);
    assert.deepEqual(byTitle.get('Mine blocked')!.remoteStatus, {
      id: 'blocked',
      label: 'Blocked',
      type: 'unstarted',
    });
  });

  it('reads rows without a keyword search and fetches only databases', async () => {
    const {mcp, calls} = fakeMcp(workspace);
    await TODO_ADAPTERS.notion.sync(mcp, config);

    const query = calls.find(c => c.tool === 'notion-query-data-sources');
    assert.equal(
      query ? queryData(query.args).data_source_url : undefined,
      SOURCE,
    );

    assert.equal(query ? queryData(query.args).mode : undefined, 'rows');
    assert.ok(!('query' in (query?.args ?? {})));
    assert.deepEqual(
      calls.filter(c => c.tool === 'notion-fetch').map(c => c.args.id),
      [DB],
    );
  });

  it('fetches untyped search results to find the tasks database', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-search': () =>
        json({
          results: SEARCH.results.map(({type: _, ...rest}) => rest),
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      res.items.map(i => i.title),
      ['Mine in progress', 'Mine blocked', 'Mine done'],
    );
  });

  it('skips databases without a people property', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({
          ...DATABASE_FETCH,
          text: DATABASE_FETCH.text.replace('"person"', '"text"'),
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.deepEqual(res.items, []);
    assert.match(res.error ?? '', /tasks database/i);
  });

  it('uses notion-get-users when notion-get-self is missing', async () => {
    const {'notion-get-self': _, ...rest} = workspace;
    const {mcp, calls} = fakeMcp({
      ...rest,
      'notion-get-users': () => json({id: ME, type: 'person', name: 'Me'}),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(calls.find(c => c.tool === 'notion-get-users')?.args, {
      user_id: 'self',
    });

    assert.equal(res.items.length, 3);
  });

  it('clears items with a message when the user cannot be resolved', async () => {
    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-get-self': () =>
        json({user: {id: 'bot-id', type: 'bot'}, workspace: {id: 'w'}}),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.deepEqual(res.items, []);
    assert.match(res.error ?? '', /Notion user/);
    assert.ok(!calls.some(c => c.tool === 'notion-query-data-sources'));
  });

  it('clears items with a message when rows cannot be listed', async () => {
    const {'notion-query-data-sources': _, ...rest} = workspace;
    const {mcp} = fakeMcp(rest);
    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.deepEqual(res.items, []);
    assert.ok(res.error);
  });

  it('reports needs-auth when Notion asks for sign-in', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-get-self': () => ({
        ok: false,
        text: '',
        needsAuth: true,
        error: 'sign in',
      }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'needs-auth');
  });

  it('queries only the data sources a database lists, each with its own schema', async () => {
    const notes = 'collection://dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const projects = 'collection://eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const state = (name: string, schema: Record<string, unknown>) => [
      '<data-source-state>',
      JSON.stringify({name, schema}),
      '</data-source-state>',
    ];

    const text = [
      `<database url="${DB}">`,
      `<data-source url="${SOURCE}">`,
      ...state('Tasks', {
        Name: {type: 'title'},
        Assignee: {type: 'person'},
        Status: {type: 'status'},
        Project: {type: 'relation', data_source_url: projects},
      }),
      '</data-source>',
      `<data-source url="${notes}">`,
      ...state('Notes', {Name: {type: 'title'}, Tags: {type: 'select'}}),
      '</data-source>',
      '</database>',
    ].join('\n');

    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-fetch': () => json({...DATABASE_FETCH, text}),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      calls
        .filter(c => c.tool === 'notion-query-data-sources')
        .map(c => queryData(c.args).data_source_url),
      [SOURCE],
    );

    assert.equal(res.items.length, 3);
  });

  it('reads rows from at most three data sources per sync', async () => {
    const dbs = [1, 2, 3, 4, 5].map(n => ({
      url: `https://www.notion.so/${String(n).repeat(32)}`,
      source: `collection://${String(n).repeat(8)}-0000-4000-8000-000000000000`,
    }));

    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-search': () =>
        json({
          results: dbs.map((d, i) => ({
            id: String(i + 1).repeat(32),
            title: `Tasks ${i + 1}`,
            url: d.url,
            type: 'database',
          })),
        }),
      'notion-fetch': args => {
        const db = dbs.find(d => d.url === args.id)!;

        return json({
          ...DATABASE_FETCH,
          text: DATABASE_FETCH.text.replaceAll(SOURCE, db.source),
        });
      },
      'notion-query-data-sources': () => json(ROWS),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(
      calls.filter(c => c.tool === 'notion-query-data-sources').length,
      3,
    );

    assert.equal(res.connectionState, 'connected');
    assert.match(res.error ?? '', /may be missing/);
    assert.match(res.error ?? '', /only 3 of the 5 task data sources/);
  });

  it('says which limit left assigned tasks out, and nothing at the limits', async () => {
    const hex = (n: number, len: number) => n.toString(16).padStart(len, '0');
    const source = (db: number, s: number) =>
      `collection://${hex(db, 8)}-0000-4000-8000-${hex(s, 12)}`;

    const taskSchema = {
      Name: {type: 'title'},
      Assignee: {type: 'person'},
      Status: {type: 'status'},
    };

    /** Search finds `databases`; those in `tasks` hold `sources` sources of `rows` rows for the user. */
    const run = ({databases = 1, tasks = [1], sources = 1, rows = 1}) => {
      const {mcp} = fakeMcp({
        ...workspace,
        'notion-search': () =>
          json({
            results: Array.from({length: databases}, (_, i) => ({
              id: hex(i + 1, 32),
              title: `Tasks ${i + 1}`,
              url: `https://www.notion.so/${hex(i + 1, 32)}`,
              type: 'database',
            })),
          }),
        'notion-fetch': args => {
          const db = parseInt(String(args.id).slice(-32), 16);
          const schema = tasks.includes(db)
            ? taskSchema
            : {Name: {type: 'title'}, Notes: {type: 'text'}};

          const text = Array.from({length: sources}, (_, s) =>
            [
              `<data-source url="${source(db, s + 1)}">`,
              '<data-source-state>',
              JSON.stringify({name: 'Tasks', schema}),
              '</data-source-state>',
              '</data-source>',
            ].join('\n'),
          ).join('\n');

          return json({...DATABASE_FETCH, text});
        },
        'notion-query-data-sources': args => {
          const url = String(queryData(args).data_source_url);
          const key = url.slice(13, 21) + url.slice(-12);

          return json({
            has_more: false,
            results: Array.from({length: rows}, (_, i) => ({
              url: `https://www.notion.so/${key}${hex(i, 12)}`,
              Name: `Task ${key} ${i}`,
              Assignee: `["user://${ME}"]`,
              Status: 'Not started',
            })),
          });
        },
      });

      return TODO_ADAPTERS.notion.sync(mcp, config);
    };

    // Each limit reached but not passed leaves nothing out.
    for (const res of [
      await run({databases: 5, tasks: [1, 2, 3]}),
      await run({sources: 3}),
      await run({rows: 50}),
    ]) {
      assert.equal(res.connectionState, 'connected');
      assert.equal(res.error, undefined);
    }

    const fourDatabases = await run({databases: 4, tasks: [1, 2, 3, 4]});
    assert.equal(fourDatabases.items.length, 3);
    assert.match(fourDatabases.error ?? '', /may be missing/);
    assert.match(
      fourDatabases.error ?? '',
      /only 3 of the 4 task data sources were read/,
    );

    const fourSources = await run({sources: 4});
    assert.match(
      fourSources.error ?? '',
      /only 3 of the 4 task data sources were read/,
    );

    const sixDatabases = await run({databases: 6, tasks: [1]});
    assert.equal(sixDatabases.items.length, 1);
    assert.match(
      sixDatabases.error ?? '',
      /only the first 5 databases the search found were read/,
    );

    assert.doesNotMatch(sixDatabases.error ?? '', /data sources|rows|shown/);

    // The sixth database, unread, may hold the tasks the first five don't.
    const sixthOnly = await run({databases: 6, tasks: [6]});
    assert.deepEqual(sixthOnly.items, []);
    assert.match(sixthOnly.error ?? '', /first 5 databases/);
    assert.match(sixthOnly.error ?? '', /may be missing/);

    const sixtyRows = await run({rows: 60});
    assert.equal(sixtyRows.items.length, 50);
    assert.match(
      sixtyRows.error ?? '',
      /only 50 of your 60 assigned tasks are shown/,
    );

    assert.doesNotMatch(sixtyRows.error ?? '', /data sources|rows|databases/);
  });

  it('keeps open rows ahead of done ones when the list is capped', async () => {
    const row = (n: number, status: string) => ({
      url: `https://www.notion.so/${n.toString(16).padStart(32, '0')}`,
      Name: `${status} ${n}`,
      Assignee: `["user://${ME}"]`,
      Status: status,
    });

    const results = [
      ...Array.from({length: 60}, (_, i) => row(i + 1, 'Done')),
      ...Array.from({length: 40}, (_, i) => row(i + 61, 'In progress')),
    ];

    const {mcp} = fakeMcp({
      ...workspace,
      'notion-query-data-sources': () => json({has_more: false, results}),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.items.length, 50);
    assert.equal(res.items.filter(i => !i.completed).length, 40);
    assert.equal(res.items[0]!.title, 'In progress 61');
  });

  it('keeps a custom search but drops databases from it', async () => {
    const {mcp, calls} = fakeMcp(workspace);
    const res = await TODO_ADAPTERS.notion.sync(mcp, {
      ...config,
      scope: 'roadmap',
    });

    assert.equal(calls[0]!.tool, 'notion-search');
    assert.equal(calls[0]!.args.query, 'roadmap');
    assert.deepEqual(
      res.items.map(i => i.title),
      ['Notes about task planning', 'Assigned row'],
    );
  });

  it('pages through a source until it finds the user’s rows', async () => {
    const other = (n: number) => ({
      url: `https://www.notion.so/${n.toString(16).padStart(32, '0')}`,
      Name: `Other ${n}`,
      Assignee: `["user://${OTHER}"]`,
      Status: 'Not started',
    });

    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-query-data-sources': args =>
        queryData(args).start_cursor === 'page-2'
          ? json({...ROWS, has_more: false})
          : json({
              has_more: true,
              next_cursor: 'page-2',
              results: Array.from({length: 100}, (_, i) => other(i + 100)),
            }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);
    const queries = calls.filter(c => c.tool === 'notion-query-data-sources');

    assert.equal(queries.length, 2);
    assert.equal(queryData(queries[1]!.args).start_cursor, 'page-2');
    assert.equal(res.error, undefined);
    assert.equal(res.items.length, 3);
  });

  it('says so when a source has more rows than one sync reads', async () => {
    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-query-data-sources': args =>
        json({
          ...ROWS,
          has_more: true,
          next_cursor: `after-${String(queryData(args).start_cursor ?? '0')}`,
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.equal(res.items.length, 3);
    assert.match(res.error ?? '', /rows/i);
    assert.ok(
      calls.filter(c => c.tool === 'notion-query-data-sources').length <= 5,
    );
  });

  it('reports a failed user lookup as an error, not an empty list', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-get-self': () => ({ok: false, text: '', error: 'rate limited'}),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'error');
    assert.equal(res.error, 'rate limited');
  });

  it('reports a failed fallback lookup as an error when the other found no user', async () => {
    const bot = () => json({user: {id: 'bot-id', type: 'bot'}});
    const fail = () => ({ok: false, text: '', error: 'rate limited'});

    for (const [self, users] of [
      [bot, fail],
      [fail, bot],
    ]) {
      const {mcp} = fakeMcp({
        ...workspace,
        'notion-get-self': self,
        'notion-get-users': users,
      });

      const res = await TODO_ADAPTERS.notion.sync(mcp, config);

      assert.equal(res.connectionState, 'error');
      assert.equal(res.error, 'rate limited');
    }
  });

  it('reports a failed database fetch as an error, or needs-auth', async () => {
    for (const [reply, state] of [
      [{ok: false, text: '', error: 'rate limited'}, 'error'],
      [{ok: false, text: '', error: 'sign in', needsAuth: true}, 'needs-auth'],
    ] as const) {
      const {mcp} = fakeMcp({...workspace, 'notion-fetch': () => reply});
      const res = await TODO_ADAPTERS.notion.sync(mcp, config);

      assert.equal(res.connectionState, state);
      assert.deepEqual(res.items, []);
    }
  });

  it('reports a failed rows query as an error, or needs-auth', async () => {
    for (const [reply, state] of [
      [{ok: false, text: '', error: 'rate limited'}, 'error'],
      [{ok: false, text: '', error: 'sign in', needsAuth: true}, 'needs-auth'],
    ] as const) {
      const {mcp} = fakeMcp({
        ...workspace,
        'notion-query-data-sources': () => reply,
      });

      const res = await TODO_ADAPTERS.notion.sync(mcp, config);

      assert.equal(res.connectionState, state);
      assert.deepEqual(res.items, []);
    }
  });

  it('reports an error when one of several sources fails', async () => {
    const second = 'collection://ffffffff-ffff-4fff-8fff-ffffffffffff';
    const text = DATABASE_FETCH.text.replace(
      '</database>',
      DATABASE_FETCH.text
        .split('\n')
        .slice(1, -1)
        .join('\n')
        .replace(SOURCE, second) + '\n</database>',
    );

    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () => json({...DATABASE_FETCH, text}),
      'notion-query-data-sources': args =>
        queryData(args).data_source_url === SOURCE
          ? json(ROWS)
          : {ok: false, text: '', error: 'timed out'},
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'error');
    assert.deepEqual(res.items, []);
  });

  it('checks the assignee property, not every person property', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({
          ...DATABASE_FETCH,
          text: DATABASE_FETCH.text.replace(
            '"Notes":',
            '"Reviewer":{"type":"person"},"Notes":',
          ),
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            ...ROWS.results,
            {
              url: pageUrl(6),
              Name: 'Reviewing only',
              Assignee: `["user://${OTHER}"]`,
              Reviewer: `["user://${ME}"]`,
              Status: 'Not started',
            },
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      res.items.map(i => i.title),
      ['Mine in progress', 'Mine blocked', 'Mine done'],
    );
  });

  it('uses any person property when none is named like an assignee', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({
          ...DATABASE_FETCH,
          text: DATABASE_FETCH.text.replace('"Assignee"', '"Who"'),
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: ROWS.results.map(({Assignee, ...r}) => ({
            ...r,
            Who: Assignee,
          })),
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.items.length, 3);
  });

  it('never counts an Assigned by column as the assignee', async () => {
    const mine = `["user://${ME}"]`;
    const other = `["user://${OTHER}"]`;
    const rows = (assignee: string) => [
      {url: pageUrl(1), Name: 'Mine', [assignee]: mine, 'Assigned by': other},
      {
        url: pageUrl(2),
        Name: 'Handed out',
        [assignee]: other,
        'Assigned by': mine,
      },
    ];

    const titles = (res: {items: Array<{title: string}>}) =>
      res.items.map(i => i.title);

    const beside = await syncSource(
      {'Assigned by': 'person', Done: 'checkbox'},
      rows('Assignee'),
    );

    // Assignee holds text here, so the other person columns say who a task is for.
    const fallback = await syncSource(
      {
        Assignee: 'text',
        Who: 'person',
        'Assigned by': 'person',
        Done: 'checkbox',
      },
      rows('Who'),
    );

    const unknown = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({...DATABASE_FETCH, text: `<data-source url="${SOURCE}">`}),
      'notion-query-data-sources': () =>
        json({has_more: false, results: rows('Assignee')}),
    });

    const unknownRes = await TODO_ADAPTERS.notion.sync(unknown.mcp, config);

    assert.deepEqual([beside.res, fallback.res, unknownRes].map(titles), [
      ['Mine'],
      ['Mine'],
      ['Mine'],
    ]);

    // A source whose only person column is Assigned by holds no one's tasks.
    const byOnly = await syncSource(
      {Assignee: 'text', 'Assigned by': 'person', Done: 'checkbox'},
      rows('Assignee'),
    );

    assert.deepEqual(byOnly.res.items, []);
    assert.match(byOnly.res.error ?? '', /tasks database/i);
  });

  it('reads a done checkbox as status, but not any other checkbox', async () => {
    const row = {
      url: pageUrl(1),
      Name: 'Urgent open task',
      Assignee: `["user://${ME}"]`,
      Priority: 'High',
      Urgent: '__YES__',
      Done: '__NO__',
    };

    const run = (props: Record<string, string>) => syncSource(props, [row]);

    const withDone = await run({
      Priority: 'select',
      Urgent: 'checkbox',
      Done: 'checkbox',
    });

    assert.equal(withDone.res.items[0]!.remoteStatus!.id, 'not-started');
    assert.equal(withDone.res.items[0]!.completed, false);

    const urgentOnly = await run({Priority: 'select', Urgent: 'checkbox'});
    assert.deepEqual(urgentOnly.res.items, []);
    assert.match(urgentOnly.res.error ?? '', /tasks database/i);
    assert.ok(
      !urgentOnly.calls.some(c => c.tool === 'notion-query-data-sources'),
    );
  });

  it('reads rows of a source whose schema is unknown by property name', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({
          ...DATABASE_FETCH,
          text: `<database url="${DB}">\n<data-source url="${SOURCE}">\n</data-source>\n</database>`,
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            ...ROWS.results,
            {
              url: pageUrl(6),
              Name: 'Reviewing only',
              Reviewer: `["user://${ME}"]`,
              Status: 'Not started',
            },
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      res.items.map(i => [i.title, i.remoteStatus!.label]),
      [
        ['Mine in progress', 'In progress'],
        ['Mine blocked', 'Blocked'],
        ['Mine done', 'Done'],
      ],
    );
  });

  it('without a schema, lets an exact assignee name win only where it holds a person', async () => {
    const mine = `["user://${ME}"]`;
    const other = `["user://${OTHER}"]`;
    const row = (n: number, name: string, props: Record<string, string>) => ({
      url: pageUrl(n),
      Name: name,
      Status: 'Not started',
      ...props,
    });

    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({...DATABASE_FETCH, text: `<data-source url="${SOURCE}">`}),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            // Owner holds text, so Task assignee says who the task is for.
            row(1, 'Mine', {Owner: 'Platform team', 'Task assignee': mine}),
            row(2, 'Handed out', {
              Owner: 'Platform team',
              'Task assignee': other,
              'Assigned by': mine,
            }),
            // An Owner that holds a person still wins over a name like it.
            row(3, 'Theirs', {Owner: other, 'Task assignee': mine}),
            row(4, 'Also mine', {
              Owner: `[{"object":"user","id":"${ME}"}]`,
              'Task assignee': other,
            }),
            // An exact name that holds no person form is still read with the rest.
            row(5, 'Bare id', {DRI: `["${ME}"]`}),
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      res.items.map(i => i.title),
      ['Mine', 'Also mine', 'Bare id'],
    );
  });

  it('ignores a user list from notion-get-users that holds other people', async () => {
    const {'notion-get-self': _, ...rest} = workspace;
    const {mcp} = fakeMcp({
      ...rest,
      'notion-get-users': () =>
        json({
          results: [
            {id: OTHER, type: 'person'},
            {id: ME, type: 'person'},
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(res.items, []);
    assert.match(res.error ?? '', /Notion user/);
  });

  it('reads the status a custom search result carries', async () => {
    const {mcp} = fakeMcp({
      ...workspace,
      'notion-search': () =>
        json({
          results: [
            {
              id: '4'.repeat(32),
              title: 'Shipped page',
              type: 'page',
              properties: {Status: {name: 'Done'}},
            },
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, {...config, scope: 'x'});

    assert.equal(res.items[0]!.remoteStatus!.id, 'done');
    assert.equal(res.items[0]!.completed, true);
  });

  it('starts an idle server before choosing its tools, so its tasks stay', async () => {
    const {mcp} = fakeMcp(workspace, undefined, {idle: true});
    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.equal(res.connectionState, 'connected');
    assert.equal(res.error, undefined);
    assert.equal(res.items.length, 3);
  });

  it('writes status to the property it was read from', async () => {
    const mine = `["user://${ME}"]`;
    const stage = await syncSource(
      {Stage: {type: 'select', options: ['In progress', 'Done']}},
      [{url: pageUrl(1), Name: 'Staged', Assignee: mine, Stage: 'In progress'}],
    );

    const staged = stage.res.items[0]!;
    assert.equal(staged.remoteStatus!.id, 'in-progress');
    await TODO_ADAPTERS.notion.update!(stage.mcp, config, staged, {
      statusId: 'done',
    });

    await TODO_ADAPTERS.notion.update!(stage.mcp, config, staged, {
      completed: true,
    });

    assert.deepEqual(
      updates(stage.calls).map(d => [d.page_id, d.properties]),
      [
        ['1'.repeat(32), {Stage: 'Done'}],
        ['1'.repeat(32), {Stage: 'Done'}],
      ],
    );

    const box = await syncSource({Resolved: 'checkbox'}, [
      {url: pageUrl(1), Name: 'Boxed', Assignee: mine, Resolved: '__NO__'},
    ]);

    const boxed = box.res.items[0]!;
    // A checkbox holds only open or done.
    assert.deepEqual(
      boxed.statusOptions!.map(s => s.id),
      ['not-started', 'done'],
    );

    const done = await TODO_ADAPTERS.notion.update!(box.mcp, config, boxed, {
      completed: true,
    });

    const reopened = await TODO_ADAPTERS.notion.update!(
      box.mcp,
      config,
      boxed,
      {completed: false},
    );

    // In progress isn't one of a checkbox's options.
    await assert.rejects(
      TODO_ADAPTERS.notion.update!(box.mcp, config, boxed, {
        statusId: 'in-progress',
      }),
    );

    assert.deepEqual(
      updates(box.calls).map(d => d.properties),
      [{Resolved: '__YES__'}, {Resolved: '__NO__'}],
    );

    assert.deepEqual(
      [done, reopened].map(p => [p?.remoteStatus?.id, p?.completed]),
      [
        ['done', true],
        ['not-started', false],
      ],
    );
  });

  it('reads Incomplete and Not done as open, not complete', async () => {
    const mine = `["user://${ME}"]`;
    const {res} = await syncSource({Status: 'status'}, [
      {url: pageUrl(1), Name: 'Half', Assignee: mine, Status: 'Incomplete'},
      {url: pageUrl(2), Name: 'Later', Assignee: mine, Status: 'Not done'},
      {url: pageUrl(3), Name: 'Held', Assignee: mine, Status: 'Not shipped'},
      {url: pageUrl(4), Name: 'Soon', Assignee: mine, Status: 'Not yet done'},
    ]);

    assert.deepEqual(
      res.items.map(i => [i.title, i.remoteStatus!.type, i.completed]),
      [
        ['Half', 'unstarted', false],
        ['Later', 'unstarted', false],
        ['Held', 'unstarted', false],
        ['Soon', 'unstarted', false],
      ],
    );

    // Its checked box means open, so it can't be read as the done flag.
    const box = await syncSource({Incomplete: 'checkbox'}, [
      {url: pageUrl(1), Name: 'Half', Assignee: mine, Incomplete: '__YES__'},
    ]);

    assert.deepEqual(box.res.items, []);
    assert.match(box.res.error ?? '', /tasks database/i);
  });

  it('reads a Resolved or Status checkbox as the done flag', async () => {
    const mine = `["user://${ME}"]`;

    for (const name of ['Resolved', 'Status']) {
      const {res} = await syncSource({[name]: 'checkbox'}, [
        {url: pageUrl(1), Name: 'Open', Assignee: mine, [name]: '__NO__'},
        {url: pageUrl(2), Name: 'Closed', Assignee: mine, [name]: '__YES__'},
      ]);

      assert.equal(res.error, undefined);
      assert.deepEqual(
        res.items.map(i => [i.title, i.remoteStatus!.id, i.completed]),
        [
          ['Open', 'not-started', false],
          ['Closed', 'done', true],
        ],
      );
    }
  });

  it('reads Resolved, Closed, Finished and Shipped as done, and Won’t do as canceled', async () => {
    const mine = `["user://${ME}"]`;
    const labels = [
      'Resolved',
      'Closed',
      'Finished',
      'Shipped',
      'Won’t do',
      "Won't do",
      'Unresolved',
    ];

    const {res} = await syncSource(
      {Status: 'status'},
      labels.map((label, i) => ({
        url: pageUrl(i + 1),
        Name: label,
        Assignee: mine,
        Status: label,
      })),
    );

    assert.deepEqual(
      res.items.map(i => [i.title, i.remoteStatus!.type, i.completed]),
      [
        ['Unresolved', 'unstarted', false],
        ['Resolved', 'completed', true],
        ['Closed', 'completed', true],
        ['Finished', 'completed', true],
        ['Shipped', 'completed', true],
        ['Won’t do', 'canceled', true],
        ["Won't do", 'canceled', true],
      ],
    );
  });

  it('offers and writes only the options the schema lists for the status', async () => {
    const mine = `["user://${ME}"]`;
    const {mcp, calls, res} = await syncSource(
      {
        Status: {
          type: 'status',
          options: [
            {id: 'o1', name: 'Not started'},
            {id: 'o2', name: 'In progress'},
            {id: 'o3', name: 'Done'},
            {id: 'o4', name: 'Approved'},
          ],
          // Groups name their options, or list their ids.
          groups: [
            {name: 'To-do', optionNames: ['Not started']},
            {name: 'In progress', optionNames: ['In progress']},
            {name: 'Complete', optionIds: ['o3', 'o4']},
          ],
        },
      },
      [{url: pageUrl(1), Name: 'Review', Assignee: mine, Status: 'Approved'}],
    );

    const item = res.items[0]!;
    // The Complete group makes a label done, whatever it says.
    assert.deepEqual(
      [item.remoteStatus, item.completed],
      [{id: 'o4', label: 'Approved', type: 'completed'}, true],
    );

    assert.deepEqual(
      item.statusOptions!.map(s => [s.id, s.type]),
      [
        ['o1', 'unstarted'],
        ['o2', 'started'],
        ['o3', 'completed'],
        ['o4', 'completed'],
      ],
    );

    const reopened = await TODO_ADAPTERS.notion.update!(mcp, config, item, {
      statusId: 'o2',
    });

    assert.deepEqual(
      [reopened?.remoteStatus?.id, reopened?.completed],
      ['o2', false],
    );

    await TODO_ADAPTERS.notion.update!(mcp, config, item, {completed: true});

    // Blocked isn't one of the property's options, so nothing is written.
    await assert.rejects(
      TODO_ADAPTERS.notion.update!(mcp, config, item, {statusId: 'blocked'}),
    );

    assert.deepEqual(
      updates(calls).map(d => d.properties),
      [{Status: 'In progress'}, {Status: 'Done'}],
    );
  });

  it('offers no status change unless the schema confirms the property and its options', async () => {
    const mine = `["user://${ME}"]`;
    const row = {
      url: pageUrl(1),
      Name: 'Read only',
      Assignee: mine,
      Status: 'In progress',
      'Status notes': 'Waiting on legal',
    };

    // The schema names Status a status but lists none of its options.
    const unlisted = await syncSource(
      {Status: 'status', 'Status notes': 'text'},
      [row],
    );

    // No schema at all: status is read by its exact name, never written.
    const unknown = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({...DATABASE_FETCH, text: `<data-source url="${SOURCE}">`}),
      'notion-query-data-sources': () =>
        json({has_more: false, results: [row]}),
      'notion-update-page': () => json({}),
    });

    const unknownRes = await TODO_ADAPTERS.notion.sync(unknown.mcp, config);

    // A custom search result carries no schema either.
    const search = fakeMcp({
      ...workspace,
      'notion-search': () =>
        json({
          results: [
            {
              id: '4'.repeat(32),
              title: 'Found page',
              type: 'page',
              properties: {Status: {name: 'In progress'}},
            },
          ],
        }),
      'notion-update-page': () => json({}),
    });

    const searchRes = await TODO_ADAPTERS.notion.sync(search.mcp, {
      ...config,
      scope: 'x',
    });

    const cases = [
      {mcp: unlisted.mcp, calls: unlisted.calls, item: unlisted.res.items[0]!},
      {mcp: unknown.mcp, calls: unknown.calls, item: unknownRes.items[0]!},
      {mcp: search.mcp, calls: search.calls, item: searchRes.items[0]!},
    ];

    assert.deepEqual(
      cases.map(c => [c.item.remoteStatus!.label, c.item.statusOptions]),
      [
        ['In progress', []],
        ['In progress', []],
        ['In progress', []],
      ],
    );

    for (const {mcp, calls, item} of cases) {
      assert.equal(item.statusProperty, undefined);
      await assert.rejects(
        TODO_ADAPTERS.notion.update!(mcp, config, item, {completed: true}),
        /status/i,
      );

      await assert.rejects(
        TODO_ADAPTERS.notion.update!(mcp, config, item, {statusId: 'done'}),
      );

      assert.deepEqual(updates(calls), []);
    }

    // A record cached before the property was kept names none, so it isn't written either.
    const {statusProperty: _, ...cached} = {
      ...unlisted.res.items[0]!,
      statusOptions: undefined,
    };

    await assert.rejects(
      TODO_ADAPTERS.notion.update!(unlisted.mcp, config, cached, {
        statusId: 'done',
      }),
    );

    assert.deepEqual(updates(unlisted.calls), []);
  });

  it('matches done checkbox names exactly', async () => {
    const mine = `["user://${ME}"]`;
    const row = {
      url: pageUrl(1),
      Name: 'Report',
      Assignee: mine,
      'Status update sent': '__YES__',
      Done: '__NO__',
    };

    const {mcp, calls, res} = await syncSource(
      {'Status update sent': 'checkbox', Done: 'checkbox'},
      [row],
    );

    const item = res.items[0]!;
    assert.deepEqual(
      [item.remoteStatus!.id, item.completed, item.statusProperty],
      ['not-started', false, {name: 'Done', checkbox: true}],
    );

    await TODO_ADAPTERS.notion.update!(mcp, config, item, {completed: true});
    assert.deepEqual(
      updates(calls).map(d => d.properties),
      [{Done: '__YES__'}],
    );

    // Only a checkbox that merely mentions a done word: not a tasks database.
    const mention = await syncSource({'Status update sent': 'checkbox'}, [row]);
    assert.deepEqual(mention.res.items, []);
    assert.match(mention.res.error ?? '', /tasks database/i);
  });
});

describe('notion todo status options', () => {
  const mine = `["user://${ME}"]`;

  it('never completes a task by writing Canceled or Not shipped', async () => {
    const status = await syncSource(
      {
        Status: {
          type: 'status',
          options: ['Not started', 'Canceled', 'Archived', 'Done'],
          // Notion's Complete group often holds Canceled beside Done.
          groups: [
            {name: 'To-do', optionNames: ['Not started']},
            {name: 'Complete', optionNames: ['Canceled', 'Archived', 'Done']},
          ],
        },
      },
      [
        {url: pageUrl(1), Name: 'Open', Assignee: mine, Status: 'Not started'},
        {url: pageUrl(2), Name: 'Dropped', Assignee: mine, Status: 'Canceled'},
      ],
    );

    const [open, dropped] = status.res.items;
    assert.equal(dropped!.remoteStatus!.type, 'canceled');
    assert.deepEqual(
      open!.statusOptions!.map(s => [s.label, s.type]),
      [
        ['Not started', 'unstarted'],
        ['Canceled', 'canceled'],
        ['Archived', 'completed'],
        ['Done', 'completed'],
      ],
    );

    const done = await TODO_ADAPTERS.notion.update!(status.mcp, config, open!, {
      completed: true,
    });

    assert.equal(done?.remoteStatus?.label, 'Done');

    const select = await syncSource(
      {Status: {type: 'select', options: ['Not shipped', 'Shipped', 'Done']}},
      [{url: pageUrl(1), Name: 'Held', Assignee: mine, Status: 'Not shipped'}],
    );

    const held = select.res.items[0]!;
    assert.deepEqual(
      [held.remoteStatus!.type, held.completed],
      ['unstarted', false],
    );

    await TODO_ADAPTERS.notion.update!(select.mcp, config, held, {
      completed: true,
    });

    assert.deepEqual(
      [...updates(status.calls), ...updates(select.calls)].map(
        d => d.properties,
      ),
      [{Status: 'Done'}, {Status: 'Shipped'}],
    );
  });

  it('keeps status options apart when their names collide', async () => {
    const {mcp, calls, res} = await syncSource(
      {
        Status: {
          type: 'select',
          options: [
            // Notion's own ids are kept where the schema gives them.
            {id: 'a1', name: 'In-progress'},
            {id: 'b2', name: 'In progress'},
            // Without ids, these would share one.
            'To do',
            'To-do',
            'Done',
            'DONE',
          ],
        },
      },
      [{url: pageUrl(1), Name: 'Loud', Assignee: mine, Status: 'DONE'}],
    );

    const item = res.items[0]!;
    assert.deepEqual(
      item.statusOptions!.map(s => s.id),
      ['a1', 'b2', 'to-do', 'to-do-2', 'done', 'done-2'],
    );

    assert.deepEqual(item.remoteStatus, {
      id: 'done-2',
      label: 'DONE',
      type: 'completed',
    });

    for (const label of ['In progress', 'To-do', 'Done']) {
      const opt = item.statusOptions!.find(s => s.label === label)!;
      await TODO_ADAPTERS.notion.update!(mcp, config, item, {statusId: opt.id});
    }

    assert.deepEqual(
      updates(calls).map(d => d.properties),
      [{Status: 'In progress'}, {Status: 'To-do'}, {Status: 'Done'}],
    );
  });

  it('reads a data source’s own schema, not one nested under it', async () => {
    const other = 'collection://ffffffff-ffff-4fff-8fff-ffffffffffff';
    const {mcp, calls} = fakeMcp({
      ...workspace,
      'notion-fetch': () =>
        json({
          metadata: {type: 'database'},
          url: DB,
          data_sources: [
            {
              url: SOURCE,
              schema: {
                Name: {type: 'title'},
                Assignee: {type: 'person'},
                Status: {type: 'select', options: ['Todo', 'Done']},
                Project: {
                  type: 'relation',
                  // A relation can carry its target's data source and schema.
                  data_source: {
                    url: other,
                    schema: {
                      Owner: {type: 'person'},
                      Status: {type: 'select', options: ['Active', 'Archived']},
                    },
                  },
                },
              },
            },
          ],
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            {url: pageUrl(1), Name: 'Mine', Assignee: mine, Status: 'Todo'},
          ],
        }),
    });

    const res = await TODO_ADAPTERS.notion.sync(mcp, config);

    assert.deepEqual(
      calls
        .filter(c => c.tool === 'notion-query-data-sources')
        .map(c => queryData(c.args).data_source_url),
      [SOURCE],
    );

    assert.deepEqual(
      res.items[0]!.statusOptions!.map(s => s.label),
      ['Todo', 'Done'],
    );
  });

  it('reads only a final label such as Canceled as canceled', async () => {
    const labels = ['Cancellation requested', 'Canceled', 'Cancelled'];
    const rows = labels.map((label, i) => ({
      url: pageUrl(i + 1),
      Name: label,
      Assignee: mine,
      Status: label,
    }));

    const grouped = await syncSource(
      {
        Status: {
          type: 'status',
          options: labels,
          groups: [
            {name: 'In progress', optionNames: ['Cancellation requested']},
            {name: 'Complete', optionNames: ['Canceled', 'Cancelled']},
          ],
        },
      },
      rows,
    );

    const plain = await syncSource(
      {Status: {type: 'select', options: labels}},
      rows,
    );

    for (const {res} of [grouped, plain]) {
      assert.deepEqual(
        res.items.map(i => [
          i.title,
          i.remoteStatus!.type === 'canceled',
          i.completed,
        ]),
        [
          ['Cancellation requested', false, false],
          ['Canceled', true, true],
          ['Cancelled', true, true],
        ],
      );
    }
  });

  it('never reads or writes Abandoned as done', async () => {
    const rows = [
      {url: pageUrl(1), Name: 'Open', Assignee: mine, Status: 'To do'},
      {url: pageUrl(2), Name: 'Dropped', Assignee: mine, Status: 'Abandoned'},
    ];

    // Notion's Complete group can list Abandoned ahead of the done option.
    const status = await syncSource(
      {
        Status: {
          type: 'status',
          options: ['To do', 'Doing', 'Abandoned', 'Released'],
          groups: [
            {name: 'To-do', optionNames: ['To do']},
            {name: 'In progress', optionNames: ['Doing']},
            {name: 'Complete', optionNames: ['Abandoned', 'Released']},
          ],
        },
      },
      rows,
    );

    const select = await syncSource(
      {
        Status: {
          type: 'select',
          options: ['To do', 'Doing', 'Released', 'Abandoned'],
        },
      },
      rows,
    );

    for (const {res} of [status, select]) {
      assert.deepEqual(
        res.items.map(i => [i.title, i.remoteStatus!.type]),
        [
          ['Open', 'unstarted'],
          ['Dropped', 'canceled'],
        ],
      );
    }

    const complete = ({mcp, res}: typeof status) =>
      TODO_ADAPTERS.notion.update!(mcp, config, res.items[0]!, {
        completed: true,
      });

    await complete(status);
    // No select option says done, so completing writes nothing rather than Abandoned.
    await assert.rejects(complete(select));

    assert.deepEqual(
      [...updates(status.calls), ...updates(select.calls)].map(
        d => d.properties,
      ),
      [{Status: 'Released'}],
    );
  });

  it('reads underscores in a status as spaces, so CANCELED_BY_USER is canceled', async () => {
    const labels = [
      'CANCELED_BY_USER',
      'TO_DO',
      'CANCELLATION_REQUESTED',
      'SHIPPED_TO_PROD',
    ];

    const select = await syncSource(
      {Status: {type: 'select', options: labels}},
      labels.map((label, i) => ({
        url: pageUrl(i + 1),
        Name: label,
        Assignee: mine,
        Status: label,
      })),
    );

    assert.deepEqual(
      select.res.items.map(i => [i.title, i.remoteStatus!.type, i.completed]),
      [
        ['TO_DO', 'unstarted', false],
        ['CANCELLATION_REQUESTED', 'unstarted', false],
        ['CANCELED_BY_USER', 'canceled', true],
        ['SHIPPED_TO_PROD', 'completed', true],
      ],
    );

    const item = (title: string) =>
      select.res.items.find(i => i.title === title)!;

    // Reopening writes the open status, never the canceled one listed ahead of it.
    await TODO_ADAPTERS.notion.update!(
      select.mcp,
      config,
      item('SHIPPED_TO_PROD'),
      {completed: false},
    );

    await TODO_ADAPTERS.notion.update!(select.mcp, config, item('TO_DO'), {
      completed: true,
    });

    // A Complete group can list ARCHIVED ahead of the label that says done.
    const status = await syncSource(
      {
        Status: {
          type: 'status',
          options: ['TO_DO', 'ARCHIVED', 'DONE_BY_QA'],
          groups: [
            {name: 'To-do', optionNames: ['TO_DO']},
            {name: 'Complete', optionNames: ['ARCHIVED', 'DONE_BY_QA']},
          ],
        },
      },
      [{url: pageUrl(1), Name: 'Open', Assignee: mine, Status: 'TO_DO'}],
    );

    await TODO_ADAPTERS.notion.update!(
      status.mcp,
      config,
      status.res.items[0]!,
      {completed: true},
    );

    assert.deepEqual(
      [...updates(select.calls), ...updates(status.calls)].map(
        d => d.properties,
      ),
      [{Status: 'TO_DO'}, {Status: 'SHIPPED_TO_PROD'}, {Status: 'DONE_BY_QA'}],
    );
  });
});

describe('notion official MCP protocol and URL scopes', () => {
  it('parses official Notion MCP status groups object, sends server-side me filter, and extracts due/priority/team/assignee', async () => {
    const dbFetch = {
      metadata: {type: 'database'},
      title: 'Tasks',
      url: DB,
      text: [
        `<database url="${DB}">`,
        `<data-source url="${SOURCE}" database-url="${DB}">`,
        '<data-source-state>',
        JSON.stringify({
          name: 'Engineering Tasks',
          schema: {
            Name: {name: 'Name', type: 'title'},
            Assign: {name: 'Assign', type: 'person'},
            'Due Date': {name: 'Due Date', type: 'date'},
            Priority: {
              name: 'Priority',
              type: 'select',
              options: [{name: 'P0'}, {name: 'P1'}],
            },
            Status: {
              name: 'Status',
              type: 'status',
              groups: {
                to_do: [{name: 'Backlog'}, {name: 'Next'}],
                in_progress: [{name: 'In progress'}],
                complete: [{name: 'Done'}, {name: 'Canceled'}],
              },
            },
          },
        }),
        '</data-source-state>',
        '</data-source>',
        '</database>',
      ].join('\n'),
    };

    const {mcp, calls} = fakeMcp({
      'notion-get-self': () =>
        json({
          workspace: {id: 'w', name: 'n8n'},
          user: {id: ME, type: 'person', name: 'Riqwan'},
        }),
      'notion-search': () => json(SEARCH),
      'notion-fetch': () => json(dbFetch),
      'notion-query-data-sources': args => {
        const d = queryData(args);
        assert.equal(d.mode, 'rows');
        assert.equal(d.data_source_url, SOURCE);
        assert.deepEqual(d.filter, {
          type: 'group',
          operator: 'or',
          filters: [
            {
              type: 'property',
              property: 'Assign',
              propertyType: 'person',
              operator: 'person_contains',
              value: {type: 'relative', value: 'me'},
            },
          ],
        });

        return json({
          has_more: false,
          results: [
            {
              url: pageUrl(1),
              Name: 'Ship Notion sync',
              Assign: `["user://${ME}"]`,
              Status: 'Next',
              'date:Due Date:start': '2026-12-30T09:00:00.000Z',
              Priority: 'P0',
            },
          ],
        });
      },
      'notion-update-page': () => json({ok: true}),
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: 'assigned-to-me',
    });

    assert.equal(synced.connectionState, 'connected');
    assert.equal(synced.error, undefined);
    assert.equal(synced.items.length, 1);

    const item = synced.items[0]!;
    assert.equal(item.title, 'Ship Notion sync');
    assert.equal(item.remoteDue, '2026-12-30');
    assert.equal(item.priority, 'P0');
    assert.equal(item.team, 'Engineering Tasks');
    assert.equal(item.assignee, 'Riqwan');
    assert.equal(item.remoteStatus?.label, 'Next');
    assert.equal(item.remoteStatus?.type, 'unstarted');
    assert.deepEqual(
      item.statusOptions?.map(o => [o.label, o.type]),
      [
        ['Backlog', 'backlog'],
        ['Next', 'unstarted'],
        ['In progress', 'started'],
        ['Done', 'completed'],
        ['Canceled', 'canceled'],
      ],
    );

    const updated = await TODO_ADAPTERS.notion.update!(
      mcp,
      {id: 'notion', enabled: true},
      item,
      {completed: true},
    );

    assert.equal(updated?.remoteStatus?.label, 'Done');
    assert.deepEqual(updates(calls), [
      {
        page_id: item.externalId,
        command: 'update_properties',
        properties: {Status: 'Done'},
      },
    ]);
  });

  it('keeps readOnly status properties read-only and refuses to write them', async () => {
    const dbFetch = {
      text: [
        `<data-source url="${SOURCE}">`,
        '<data-source-state>',
        JSON.stringify({
          name: 'Synced DB',
          schema: {
            Name: {type: 'title'},
            Assignee: {type: 'person'},
            Status: {
              type: 'status',
              readOnly: true,
              groups: {to_do: [{name: 'Open'}], complete: [{name: 'Done'}]},
            },
          },
        }),
        '</data-source-state>',
        '</data-source>',
      ].join('\n'),
    };

    const {mcp} = fakeMcp({
      ...workspace,
      'notion-fetch': () => json(dbFetch),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            {
              url: pageUrl(1),
              Name: 'Synced row',
              Assignee: `["user://${ME}"]`,
              Status: 'Open',
            },
          ],
        }),
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: 'assigned-to-me',
    });

    assert.equal(synced.items.length, 1);
    assert.deepEqual(synced.items[0]!.statusOptions, []);
    assert.equal(synced.items[0]!.statusProperty, undefined);
  });

  it('syncs a specific Notion database URL directly without searching for task', async () => {
    const roadmapDb =
      'https://app.notion.com/p/99999999999999999999999999999999';

    const roadmapSrc = 'collection://99999999-9999-4999-8999-999999999999';
    const {mcp, calls} = fakeMcp({
      'notion-get-self': () =>
        json({user: {id: ME, type: 'person', name: 'Riqwan'}}),
      'notion-fetch': args => {
        assert.equal(args.id, roadmapDb);

        return json({
          text: [
            `<data-source url="${roadmapSrc}">`,
            '<data-source-state>',
            JSON.stringify({
              name: 'Product Roadmap',
              schema: {
                Name: {type: 'title'},
                Owner: {type: 'person'},
                Status: {
                  type: 'status',
                  groups: {
                    to_do: [{name: 'Planned'}],
                    complete: [{name: 'Shipped'}],
                  },
                },
              },
            }),
            '</data-source-state>',
            '</data-source>',
          ].join('\n'),
        });
      },
      'notion-query-data-sources': args => {
        const d = queryData(args);
        assert.equal(d.mode, 'rows');
        assert.equal(d.data_source_url, roadmapSrc);

        return json({
          has_more: false,
          results: [
            {
              url: pageUrl(7),
              Name: 'Q1 launch',
              Owner: `["user://${ME}"]`,
              Status: 'Planned',
            },
          ],
        });
      },
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: roadmapDb,
    });

    assert.equal(synced.connectionState, 'connected');
    assert.equal(synced.error, undefined);
    assert.ok(!calls.some(c => c.tool === 'notion-search'));
    assert.equal(synced.items.length, 1);
    assert.equal(synced.items[0]!.title, 'Q1 launch');
    assert.equal(synced.items[0]!.team, 'Product Roadmap');
  });

  it('syncs a Notion saved view URL using mode: view and keeps schema status options', async () => {
    const viewUrl =
      'https://www.notion.so/n8n/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa?v=1234567890abcdef1234567890abcdef';

    const {mcp} = fakeMcp({
      'notion-fetch': args => {
        assert.equal(
          args.id,
          'https://www.notion.so/n8n/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        );

        return json({
          text: [
            `<data-source url="${SOURCE}">`,
            '<data-source-state>',
            JSON.stringify({
              name: 'My View DB',
              schema: {
                Name: {type: 'title'},
                Status: {
                  type: 'status',
                  groups: {to_do: [{name: 'Todo'}], complete: [{name: 'Done'}]},
                },
              },
            }),
            '</data-source-state>',
            '</data-source>',
          ].join('\n'),
        });
      },
      'notion-query-data-sources': args => {
        const d = queryData(args);
        assert.equal(d.mode, 'view');
        assert.equal(d.view_url, viewUrl);

        return json({
          has_more: false,
          results: [
            {
              url: pageUrl(8),
              Name: 'From saved view',
              Status: 'Todo',
            },
          ],
        });
      },
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: viewUrl,
    });

    assert.equal(synced.connectionState, 'connected');
    assert.equal(synced.items.length, 1);
    assert.equal(synced.items[0]!.title, 'From saved view');
    assert.equal(synced.items[0]!.team, 'My View DB');
    assert.equal(synced.items[0]!.statusOptions?.length, 2);
  });

  it('disables status updates for a saved view when the database has multiple ambiguous data sources', async () => {
    const viewUrl =
      'https://www.notion.so/acme/db111111111111111111111111111111?v=22222222222222222222222222222222';

    const {mcp} = fakeMcp({
      'notion-fetch': () =>
        json({
          text: [
            '<database><data-sources>',
            '<data-source url="collection://ds-1"><data-source-state>',
            JSON.stringify({
              name: 'Source One',
              schema: {
                Name: {type: 'title'},
                Stage: {
                  type: 'select',
                  options: [{name: 'Open'}, {name: 'Done'}],
                },
              },
            }),
            '</data-source-state></data-source>',
            '<data-source url="collection://ds-2"><data-source-state>',
            JSON.stringify({
              name: 'Source Two',
              schema: {
                Name: {type: 'title'},
                Stage: {type: 'text'},
                State: {
                  type: 'status',
                  groups: {
                    to_do: [{name: 'Open'}],
                    complete: [{name: 'Closed'}],
                  },
                },
              },
            }),
            '</data-source-state></data-source>',
            '</data-sources></database>',
          ].join('\n'),
        }),
      'notion-query-data-sources': args => {
        const d = queryData(args);
        assert.equal(d.mode, 'view');
        assert.equal(d.view_url, viewUrl);

        return json({
          has_more: false,
          results: [
            {
              url: pageUrl(9),
              Name: 'Saved view task from second source',
              Stage: 'Important customer notes',
              State: 'Open',
            },
          ],
        });
      },
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: viewUrl,
    });

    assert.equal(synced.items.length, 1);
    assert.deepEqual(synced.items[0]!.statusOptions, []);
    assert.equal(synced.items[0]!.statusProperty, undefined);
  });

  it('resolves the matching data source schema for a saved view when its view id is listed in the data source block', async () => {
    const viewUrl =
      'https://www.notion.so/acme/db111111111111111111111111111111?v=22222222222222222222222222222222';

    const {mcp} = fakeMcp({
      'notion-fetch': () =>
        json({
          text: [
            '<database><data-sources>',
            '<data-source url="collection://ds-1"><views><view url="view://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"/></views><data-source-state>',
            JSON.stringify({
              name: 'Source One',
              schema: {
                Name: {type: 'title'},
                Stage: {
                  type: 'select',
                  options: [{name: 'Open'}, {name: 'Done'}],
                },
              },
            }),
            '</data-source-state></data-source>',
            '<data-source url="collection://ds-2"><views><view url="view://22222222-2222-2222-2222-222222222222"/></views><data-source-state>',
            JSON.stringify({
              name: 'Source Two',
              schema: {
                Name: {type: 'title'},
                Stage: {type: 'text'},
                State: {
                  type: 'status',
                  groups: {
                    to_do: [{name: 'Open'}],
                    complete: [{name: 'Closed'}],
                  },
                },
              },
            }),
            '</data-source-state></data-source>',
            '</data-sources></database>',
          ].join('\n'),
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            {
              url: pageUrl(10),
              Name: 'Saved view task from resolved source',
              Stage: 'Customer notes',
              State: 'Open',
            },
          ],
        }),
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: viewUrl,
    });

    assert.equal(synced.items.length, 1);
    assert.deepEqual(synced.items[0]!.statusProperty, {
      name: 'State',
      checkbox: false,
    });

    assert.deepEqual(
      synced.items[0]!.statusOptions?.map(o => o.label),
      ['Open', 'Closed'],
    );
  });

  it('ignores view URLs inside property descriptions and keeps shared custom title columns readable', async () => {
    const viewUrl =
      'https://www.notion.so/acme/db111111111111111111111111111111?v=22222222222222222222222222222222';

    const {mcp} = fakeMcp({
      'notion-fetch': () =>
        json({
          text: [
            '<database><data-sources>',
            '<data-source url="collection://ds-1"><data-source-state>',
            JSON.stringify({
              name: 'Source One',
              schema: {
                Deliverable: {type: 'title'},
                Stage: {type: 'text'},
                State: {
                  type: 'status',
                  groups: {
                    to_do: [{name: 'Open'}],
                    complete: [{name: 'Done'}],
                  },
                },
              },
            }),
            '</data-source-state></data-source>',
            '<data-source url="collection://ds-2"><data-source-state>',
            JSON.stringify({
              name: 'Source Two',
              schema: {
                Deliverable: {
                  type: 'title',
                  description: `See ${viewUrl}`,
                },
                Stage: {
                  type: 'select',
                  options: [{name: 'Open'}, {name: 'Done'}],
                },
              },
            }),
            '</data-source-state></data-source>',
            '</data-sources></database>',
          ].join('\n'),
        }),
      'notion-query-data-sources': () =>
        json({
          has_more: false,
          results: [
            {
              url: pageUrl(11),
              Deliverable: 'Ship Q4 launch checklist',
              Stage: 'Do not overwrite these notes',
              Status: 'Done',
            },
            {
              url: pageUrl(12),
              Deliverable: 'Follow up with design',
              Stage: 'Active notes',
              Status: 'In Progress',
            },
          ],
        }),
    });

    const synced = await TODO_ADAPTERS.notion.sync(mcp, {
      id: 'notion',
      enabled: true,
      scope: viewUrl,
    });

    assert.equal(synced.items.length, 2);
    assert.equal(synced.items[0]!.title, 'Follow up with design');
    assert.equal(synced.items[0]!.completed, false);
    assert.equal(synced.items[1]!.title, 'Ship Q4 launch checklist');
    assert.equal(synced.items[1]!.completed, true);
    assert.deepEqual(synced.items[0]!.statusOptions, []);
    assert.equal(synced.items[0]!.statusProperty, undefined);
  });
});
