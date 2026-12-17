import assert from 'node:assert/strict';
import {describe, test} from 'node:test';

import type {RawToolResult} from '@n8n-loop/mcp';
import {
  type LinkPreviewResult,
  matchLinkPreview,
} from '@n8n-loop/protocol/host-api/link-preview';

import {
  githubResolverWith,
  mapGitHubIssue,
  mapGitHubPull,
} from '../src/link-previews/github';
import {linearResolver, mapLinearIssue} from '../src/link-previews/linear';
import {LinkPreviewService} from '../src/link-previews/link-preview-service';
import type {LinkPreviewMcp} from '../src/link-previews/resolvers';

/** The GitHub state of a result, when it's a GitHub item. */
const githubState = (result: LinkPreviewResult) =>
  result.state === 'ok' && result.preview.source === 'github'
    ? result.preview.state
    : undefined;

const URL_GOV =
  'https://linear.app/n8n/issue/GOV-616/return-the-policy-as-a-nested-object';

// What the Linear MCP's get_issue returns with a field selection (December 2026).
const GOV_616 = {
  id: 'GOV-616',
  title: 'Return the policy as a nested object',
  url: URL_GOV,
  status: 'In Review',
  statusType: 'started',
  priority: {value: 3, name: 'Medium'},
  assignee: 'Tania Silva',
  team: 'Governance & Observability',
  updatedAt: '2026-12-16T16:21:06.127Z',
};

const URL_ISSUE = 'https://github.com/n8n-io/n8n/issues/20000';
const URL_PULL = 'https://github.com/n8n-io/n8n/pull/20001';

// What the GitHub MCP's issue_read and pull_request_read return (December 2026), without the long fields.
const ISSUE_20000 = {
  assignees: [],
  html_url: URL_ISSUE,
  number: 20000,
  state: 'closed',
  state_reason: 'completed',
  title: 'No project ID on the intranet',
  updated_at: '2025-11-25T05:20:03Z',
  user: {login: 'ickyr819'},
};

const PULL_20001 = {
  number: 20001,
  title: 'perf(editor): Omit execution data from executionFinished event',
  state: 'closed',
  draft: false,
  merged: true,
  html_url: URL_PULL,
  user: {login: 'autologie'},
  additions: 51,
  deletions: 227,
  updated_at: '2025-10-06T13:35:57Z',
};

// issue_read on a pull request's number: the issue shape, with the /pull/ link.
const PULL_AS_ISSUE = {
  number: 20001,
  title: PULL_20001.title,
  state: 'closed',
  html_url: URL_PULL,
  user: {login: 'autologie'},
  assignees: [],
};

describe('matchLinkPreview', () => {
  test('matches Linear issue links, with or without the slug', () => {
    const eng12 = {source: 'linear', key: 'ENG-12', kind: 'issue'};

    assert.deepEqual(matchLinkPreview(URL_GOV), {
      source: 'linear',
      key: 'GOV-616',
      kind: 'issue',
    });

    assert.deepEqual(
      matchLinkPreview('https://linear.app/acme/issue/eng-12'),
      eng12,
    );

    assert.deepEqual(
      matchLinkPreview('https://linear.app/acme/issue/ENG-12/'),
      eng12,
    );

    assert.deepEqual(
      matchLinkPreview('https://linear.app/acme/issue/ENG-12/fix-it?x=1#c'),
      eng12,
    );
  });

  test('matches GitHub issue and pull request links, and a pull request tab', () => {
    assert.deepEqual(matchLinkPreview(URL_ISSUE), {
      source: 'github',
      key: 'n8n-io/n8n#20000',
      kind: 'issue',
    });

    const pull = {
      source: 'github',
      key: 'n8n-io/n8n#20001',
      kind: 'pull-request',
    };

    for (const href of [
      URL_PULL,
      `${URL_PULL}/`,
      `${URL_PULL}/files`,
      `${URL_PULL}/commits/fe52876c`,
      `${URL_PULL}#issuecomment-1`,
      'https://www.github.com/n8n-io/n8n/pull/20001',
    ])
      assert.deepEqual(matchLinkPreview(href), pull, href);

    assert.equal(
      matchLinkPreview('https://github.com/a/b.js/issues/7?q=1')?.key,
      'a/b.js#7',
    );
  });

  test('leaves every other link alone', () => {
    for (const href of [
      undefined,
      '',
      'http://linear.app/acme/issue/ENG-12',
      'https://linear.app/acme/project/thing-123',
      'https://linear.app/acme/issue/ENG-12/slug/comments',
      'https://linear.app/acme/issue/not-a-key',
      'https://evil.example/linear.app/acme/issue/ENG-12',
      'https://linear.app.evil.example/acme/issue/ENG-12',
      'https://github.com/o/r',
      'https://github.com/o/r/issues',
      'https://github.com/o/r/pulls',
      'https://github.com/o/r/issues/new',
      'https://github.com/o/r/issues/1/comments',
      'https://github.com/o/r/pull/1/merge',
      'https://github.com/o/r/blob/main/issues/1',
      'https://gist.github.com/o/r/issues/1',
      'https://github.com.evil.example/o/r/issues/1',
      'http://github.com/o/r/issues/1',
      'loop://thread/abc',
      'not a url',
    ])
      assert.equal(matchLinkPreview(href), undefined, String(href));
  });
});

describe('mapLinearIssue', () => {
  const target = {key: 'GOV-616', url: URL_GOV};

  test('maps the current get_issue shape', () => {
    assert.deepEqual(mapLinearIssue(GOV_616, target), {
      kind: 'issue',
      source: 'linear',
      key: 'GOV-616',
      title: 'Return the policy as a nested object',
      url: URL_GOV,
      status: {name: 'In Review', type: 'started'},
      assignee: 'Tania Silva',
      priority: 'Medium',
      team: 'Governance & Observability',
      updatedAt: Date.parse('2026-12-16T16:21:06.127Z'),
    });
  });

  test('reads older nested shapes', () => {
    const preview = mapLinearIssue(
      {
        issue: {
          id: '3a41de47-uuid',
          identifier: 'ENG-9',
          title: 'Old shape',
          state: {name: 'Triage', type: 'triage'},
          assignee: {name: 'Riqwan'},
          team: {name: 'Platform'},
        },
      },
      {key: 'ENG-9', url: 'https://linear.app/a/issue/ENG-9'},
    );

    assert.equal(preview?.key, 'ENG-9');
    assert.equal(preview?.url, 'https://linear.app/a/issue/ENG-9');
    assert.deepEqual(preview?.status, {name: 'Triage', type: 'backlog'});
    assert.equal(preview?.assignee, 'Riqwan');
    assert.equal(preview?.team, 'Platform');
  });

  test('drops what says nothing, and needs a title', () => {
    const preview = mapLinearIssue(
      {title: 'Bare', priority: {value: 0, name: 'No priority'}},
      target,
    );

    assert.deepEqual(preview, {
      kind: 'issue',
      source: 'linear',
      key: 'GOV-616',
      title: 'Bare',
      url: URL_GOV,
    });

    assert.equal(mapLinearIssue({id: 'GOV-616'}, target), undefined);
    assert.equal(mapLinearIssue(null, target), undefined);
  });
});

describe('mapGitHubIssue and mapGitHubPull', () => {
  const issueTarget = {
    source: 'github' as const,
    key: 'n8n-io/n8n#20000',
    kind: 'issue' as const,
    url: URL_ISSUE,
  };

  const pullTarget = {
    ...issueTarget,
    key: 'n8n-io/n8n#20001',
    kind: 'pull-request' as const,
    url: URL_PULL,
  };

  test('maps an issue as issue_read returns it', () => {
    assert.deepEqual(mapGitHubIssue(ISSUE_20000, issueTarget), {
      kind: 'issue',
      source: 'github',
      key: 'n8n-io/n8n#20000',
      title: 'No project ID on the intranet',
      url: URL_ISSUE,
      author: 'ickyr819',
      updatedAt: Date.parse('2025-11-25T05:20:03Z'),
      state: 'closed',
    });
  });

  test("tells an issue's states apart", () => {
    const state = (r: Record<string, unknown>) =>
      mapGitHubIssue({...ISSUE_20000, ...r}, issueTarget)?.state;

    assert.equal(state({state: 'open', state_reason: null}), 'open');
    assert.equal(state({state_reason: 'not_planned'}), 'not-planned');
    assert.equal(state({state_reason: 'duplicate'}), 'duplicate');
    assert.equal(state({state_reason: null}), 'closed');

    assert.deepEqual(
      mapGitHubIssue(
        {...ISSUE_20000, assignees: [{login: 'ana'}, 'bo', {}]},
        issueTarget,
      )?.assignees,
      ['ana', 'bo'],
    );
  });

  test('maps a pull request, with its state and size', () => {
    assert.deepEqual(mapGitHubPull(PULL_20001, pullTarget), {
      kind: 'pull-request',
      source: 'github',
      key: 'n8n-io/n8n#20001',
      title: PULL_20001.title,
      url: URL_PULL,
      author: 'autologie',
      updatedAt: Date.parse('2025-10-06T13:35:57Z'),
      state: 'merged',
      diff: {additions: 51, deletions: 227},
    });

    const state = (r: Record<string, unknown>) =>
      mapGitHubPull({...PULL_20001, ...r}, pullTarget)?.state;

    assert.equal(state({merged: false}), 'closed');
    assert.equal(state({merged: false, state: 'open'}), 'open');
    assert.equal(state({merged: false, state: 'open', draft: true}), 'draft');
    assert.equal(
      state({merged: undefined, merged_at: '2025-10-06T13:35:57Z'}),
      'merged',
    );

    // The MCP leaves out a zero count, as for a pull request that only adds lines.
    const {deletions: _, ...onlyAdds} = {...PULL_20001, additions: 4};
    assert.deepEqual(mapGitHubPull(onlyAdds, pullTarget)?.diff, {
      additions: 4,
      deletions: 0,
    });

    assert.equal(
      mapGitHubPull(
        {...PULL_20001, additions: undefined, deletions: undefined},
        pullTarget,
      )?.diff,
      undefined,
    );
  });

  test("takes the repo's spelling from GitHub, and needs a title", () => {
    assert.equal(
      mapGitHubIssue(ISSUE_20000, {...issueTarget, key: 'N8N-IO/N8N#20000'})
        ?.key,
      'n8n-io/n8n#20000',
    );

    assert.equal(mapGitHubIssue({number: 1}, issueTarget), undefined);
    assert.equal(mapGitHubPull(null, pullTarget), undefined);
  });
});

function fakeMcp(
  respond: (
    args: Record<string, unknown>,
    tool: string,
  ) => Promise<RawToolResult>,
  state: string | null = 'connected',
) {
  const calls: Array<{tool: string; args: Record<string, unknown>}> = [];
  const mcp = {
    server: (name: string) =>
      ['linear', 'github'].includes(name) && state ? {name, state} : undefined,
    callToolRaw: (
      _server: string,
      tool: string,
      args: Record<string, unknown>,
    ) => {
      calls.push({tool, args});

      return respond(args, tool);
    },
  } as unknown as LinkPreviewMcp;

  return {mcp, calls};
}

const ok = (body: unknown): Promise<RawToolResult> =>
  Promise.resolve({ok: true, text: JSON.stringify(body)});

/** The resolvers with no GitHub CLI token, so a GitHub link only goes to the connection and tests never run `gh`. */
const WITHOUT_GH = {
  linear: linearResolver,
  github: githubResolverWith({token: async () => undefined}),
};

describe('LinkPreviewService', () => {
  test('reads the issue from get_issue with just the fields the card shows', async () => {
    const {mcp, calls} = fakeMcp(() => ok(GOV_616));
    const result = await new LinkPreviewService(() => mcp).get(URL_GOV);

    assert.equal(result.state, 'ok');
    assert.equal(result.state === 'ok' && result.preview.title, GOV_616.title);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.tool, 'get_issue');
    assert.equal(calls[0]?.args.id, 'GOV-616');
    assert.ok(Array.isArray(calls[0]?.args.fields));
  });

  test('shows no card when Linear is not set up or is turned off', async () => {
    for (const state of [null, 'disabled']) {
      const {mcp, calls} = fakeMcp(() => ok(GOV_616), state);
      assert.deepEqual(await new LinkPreviewService(() => mcp).get(URL_GOV), {
        state: 'unsupported',
      });

      assert.equal(calls.length, 0);
    }

    const {mcp} = fakeMcp(() => ok(GOV_616));
    assert.deepEqual(
      await new LinkPreviewService(() => mcp).get('https://example.com/x'),
      {state: 'unsupported'},
    );
  });

  test('shows no card for an app that needs sign-in, without calling it', async () => {
    for (const state of ['needs-auth', 'authorizing']) {
      const {mcp, calls} = fakeMcp(() => ok(GOV_616), state);
      assert.deepEqual(await new LinkPreviewService(() => mcp).get(URL_GOV), {
        state: 'unsupported',
      });

      assert.equal(calls.length, 0);
    }
  });

  test('shows no card for an app whose server failed, without restarting it', async () => {
    const {mcp, calls} = fakeMcp(() => ok(GOV_616), 'error');
    assert.deepEqual(await new LinkPreviewService(() => mcp).get(URL_GOV), {
      state: 'unsupported',
    });

    assert.equal(calls.length, 0);
  });

  test('a sign-in that runs out during the call shows no card, and is asked again', async () => {
    let signedIn = false;
    const {mcp, calls} = fakeMcp(() =>
      signedIn
        ? ok(GOV_616)
        : Promise.resolve({ok: false, text: '', needsAuth: true}),
    );

    const previews = new LinkPreviewService(() => mcp);
    assert.deepEqual(await previews.get(URL_GOV), {state: 'unsupported'});
    signedIn = true;
    assert.equal((await previews.get(URL_GOV)).state, 'ok');
    assert.equal(calls.length, 2);
  });

  test('tells a missing issue from a failure', async () => {
    const missing = fakeMcp(() =>
      Promise.resolve({
        ok: false,
        text: '',
        error: 'Could not find referenced Issue.',
      }),
    );

    assert.equal(
      (await new LinkPreviewService(() => missing.mcp).get(URL_GOV)).state,
      'not-found',
    );

    const down = fakeMcp(() =>
      Promise.resolve({ok: false, text: '', error: 'socket hang up'}),
    );

    assert.deepEqual(
      await new LinkPreviewService(() => down.mcp).get(URL_GOV),
      {
        state: 'error',
        source: 'linear',
        key: 'GOV-616',
        kind: 'issue',
        error: 'socket hang up',
      },
    );

    const thrown = fakeMcp(() => Promise.reject(new Error('boom')));
    const result = await new LinkPreviewService(() => thrown.mcp).get(URL_GOV);
    assert.equal(result.state === 'error' && result.error, 'boom');
  });

  test('an error that only mentions 404 or a missing tool is a failure, not a missing item', async () => {
    const errors: Array<[string, string]> = [
      [
        'https://github.com/o/r/pull/404',
        'failed to get pull request: GET https://api.github.com/repos/o/r/pulls/404: 502 Bad Gateway []',
      ],
      [
        'https://linear.app/n8n/issue/ENG-404',
        'Something went wrong loading ENG-404',
      ],
      [URL_PULL, 'MCP error -32602: Tool pull_request_read not found'],
      [URL_GOV, 'MCP error -32602: Tool get_issue not found'],
    ];

    for (const [url, error] of errors) {
      const {mcp, calls} = fakeMcp(() =>
        Promise.resolve({ok: false, text: '', error}),
      );

      const previews = new LinkPreviewService(() => mcp, WITHOUT_GH);
      assert.equal((await previews.get(url)).state, 'error', error);
      // A failure isn't kept, so the next hover asks again.
      const asked = calls.length;
      await previews.get(url);
      assert.equal(calls.length, asked * 2, error);
    }
  });

  test("each app's not-found message only counts for that app", async () => {
    const cases: Array<[string, string]> = [
      [
        URL_GOV,
        'failed to get issue: GET https://x/issues/1: 404 Not Found []',
      ],
      [URL_PULL, 'Could not find referenced Issue.'],
    ];

    for (const [url, error] of cases) {
      const {mcp} = fakeMcp(() =>
        Promise.resolve({ok: false, text: '', error}),
      );

      assert.equal(
        (await new LinkPreviewService(() => mcp, WITHOUT_GH).get(url)).state,
        'error',
        url,
      );
    }
  });

  test('gives up on a fetch that takes too long, including the wait for the server', async () => {
    const {mcp} = fakeMcp(() => new Promise<RawToolResult>(() => {}));
    const result = await new LinkPreviewService(
      () => mcp,
      undefined,
      undefined,
      20,
    ).get(URL_GOV);

    assert.equal(result.state, 'error');
  });

  test('asks again without fields when an older server rejects them', async () => {
    const {mcp, calls} = fakeMcp(args =>
      args.fields
        ? Promise.resolve({
            ok: false,
            text: '',
            error: 'Invalid arguments: unrecognized key "fields"',
          })
        : ok(GOV_616),
    );

    assert.equal(
      (await new LinkPreviewService(() => mcp).get(URL_GOV)).state,
      'ok',
    );

    assert.equal(calls.length, 2);
    assert.ok(calls[1] && !('fields' in calls[1].args));
  });

  test('keeps answers a few minutes, and failures not at all', async () => {
    let now = 0;
    let fail = true;
    const {mcp, calls} = fakeMcp(() =>
      fail
        ? Promise.resolve({ok: false, text: '', error: 'flaky'})
        : ok(GOV_616),
    );

    const previews = new LinkPreviewService(
      () => mcp,
      undefined,
      () => now,
    );

    assert.equal((await previews.get(URL_GOV)).state, 'error');
    fail = false;
    assert.equal((await previews.get(URL_GOV)).state, 'ok');
    // Another link to the same issue, with a different slug, is the same answer.
    assert.equal(
      (await previews.get('https://linear.app/n8n/issue/gov-616')).state,
      'ok',
    );

    assert.equal(calls.length, 2);

    now += 6 * 60_000;
    await previews.get(URL_GOV);
    assert.equal(calls.length, 3);
  });

  test('asks once for the same issue while it loads', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const {mcp, calls} = fakeMcp(() => gate.then(() => ok(GOV_616)));
    const previews = new LinkPreviewService(() => mcp);

    const both = Promise.all([previews.get(URL_GOV), previews.get(URL_GOV)]);
    release();
    const [a, b] = await both;

    assert.equal(calls.length, 1);
    assert.deepEqual(a, b);
  });

  test('a caller that stops waiting leaves the fetch for the others', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => (release = resolve));
    const {mcp, calls} = fakeMcp(() => gate.then(() => ok(GOV_616)));
    const previews = new LinkPreviewService(() => mcp);
    const controller = new AbortController();

    const gaveUp = previews.get(URL_GOV, controller.signal);
    const waited = previews.get(URL_GOV);
    controller.abort(new Error('closed'));

    await assert.rejects(gaveUp, /closed/);
    release();
    assert.equal((await waited).state, 'ok');
    assert.equal(calls.length, 1);
  });
});

/**
 * GitHub's REST API, as the GitHub CLI's token reads it: records the paths and tokens it's asked with, and answers
 * with `respond`'s status and body. A thrown error is a network failure.
 */
function fakeGitHubApi(respond: (path: string) => [number, unknown?]) {
  const asked: Array<{path: string; auth: string | null}> = [];

  const api: typeof fetch = async (url, init) => {
    const path = String(url).replace('https://api.github.com/', '');
    asked.push({path, auth: new Headers(init?.headers).get('Authorization')});
    const [status, body] = respond(path);

    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  };

  return {api, asked, paths: () => asked.map(a => a.path)};
}

/**
 * GitHub previews with stand-ins for the GitHub CLI's token and GitHub's API, so tests never run `gh`. Without `api`
 * there's no token, as without `gh`; `mcp` undefined is MCP turned off.
 */
const githubPreviews = (mcp: LinkPreviewMcp | undefined, api?: typeof fetch) =>
  new LinkPreviewService(() => mcp, {
    github: githubResolverWith({
      token: async () => (api ? 'gho_test' : undefined),
      fetch: api ?? (() => Promise.reject(new Error('no token, no fetch'))),
    }),
  });

describe('LinkPreviewService for GitHub', () => {
  const missing = (): Promise<RawToolResult> =>
    Promise.resolve({
      ok: false,
      text: '',
      error:
        'failed to get pull request: GET https://api.github.com/repos/o/r/pulls/1: 404 Not Found []',
    });

  test('reads a pull request link with pull_request_read', async () => {
    const {mcp, calls} = fakeMcp(() => ok(PULL_20001));
    const result = await githubPreviews(mcp).get(URL_PULL);

    assert.equal(githubState(result), 'merged');

    assert.deepEqual(calls, [
      {
        tool: 'pull_request_read',
        args: {method: 'get', owner: 'n8n-io', repo: 'n8n', pullNumber: 20001},
      },
    ]);
  });

  test('reads an issue link with issue_read', async () => {
    const {mcp, calls} = fakeMcp(() => ok(ISSUE_20000));
    const result = await githubPreviews(mcp).get(URL_ISSUE);

    assert.equal(result.state === 'ok' && result.preview.kind, 'issue');
    assert.deepEqual(calls, [
      {
        tool: 'issue_read',
        args: {
          method: 'get',
          owner: 'n8n-io',
          repo: 'n8n',
          issue_number: 20000,
        },
      },
    ]);
  });

  test('an /issues/ link to a pull request shows the pull request', async () => {
    const {mcp, calls} = fakeMcp((_args, tool) =>
      ok(tool === 'issue_read' ? PULL_AS_ISSUE : PULL_20001),
    );

    const result = await githubPreviews(mcp).get(
      'https://github.com/n8n-io/n8n/issues/20001',
    );

    assert.equal(result.state === 'ok' && result.preview.kind, 'pull-request');
    assert.equal(githubState(result), 'merged');

    assert.deepEqual(
      calls.map(c => c.tool),
      ['issue_read', 'pull_request_read'],
    );
  });

  test("an /issues/ link to a pull request falls back to the issue when the pull request can't load", async () => {
    const {mcp, calls} = fakeMcp((_args, tool) =>
      tool === 'issue_read'
        ? ok(PULL_AS_ISSUE)
        : Promise.resolve({
            ok: false,
            text: '',
            error: 'API rate limit exceeded',
          }),
    );

    const result = await githubPreviews(mcp).get(
      'https://github.com/n8n-io/n8n/issues/20001',
    );

    assert.equal(result.state, 'ok');
    assert.equal(
      result.state === 'ok' && result.preview.title,
      PULL_AS_ISSUE.title,
    );

    assert.deepEqual(
      calls.map(c => c.tool),
      ['issue_read', 'pull_request_read'],
    );
  });

  test('a /pull/ link to an issue shows the issue, as GitHub does', async () => {
    const {mcp, calls} = fakeMcp((_args, tool) =>
      tool === 'pull_request_read' ? missing() : ok(ISSUE_20000),
    );

    const result = await githubPreviews(mcp).get(
      'https://github.com/n8n-io/n8n/pull/20000',
    );

    assert.equal(result.state === 'ok' && result.preview.kind, 'issue');
    assert.deepEqual(
      calls.map(c => c.tool),
      ['pull_request_read', 'issue_read'],
    );
  });

  test("says when GitHub can't find it, or a link to it can't load", async () => {
    const gone = fakeMcp(() => missing());
    assert.deepEqual(await githubPreviews(gone.mcp).get(URL_PULL), {
      state: 'not-found',
      source: 'github',
      key: 'n8n-io/n8n#20001',
      kind: 'pull-request',
    });

    const down = fakeMcp(() =>
      Promise.resolve({ok: false, text: '', error: 'API rate limit exceeded'}),
    );

    const result = await githubPreviews(down.mcp).get(URL_PULL);
    assert.equal(result.state, 'error');
    // A failure stops there: the issue tool isn't asked as well.
    assert.equal(down.calls.length, 1);
  });

  test("reads with the GitHub CLI's token first, without asking the connection", async () => {
    const {mcp, calls} = fakeMcp(() => ok(PULL_20001));
    const github = fakeGitHubApi(() => [200, PULL_20001]);

    const result = await githubPreviews(mcp, github.api).get(URL_PULL);

    assert.equal(githubState(result), 'merged');
    assert.equal(
      result.state === 'ok' && result.preview.title,
      PULL_20001.title,
    );

    assert.deepEqual(github.asked, [
      {path: 'repos/n8n-io/n8n/pulls/20001', auth: 'Bearer gho_test'},
    ]);

    assert.equal(calls.length, 0);
  });

  test("shows a card with the GitHub CLI's token when the connection can't be used", async () => {
    for (const state of [null, 'disabled', 'needs-auth', 'error']) {
      const {mcp, calls} = fakeMcp(() => ok(PULL_20001), state);
      const github = fakeGitHubApi(() => [200, PULL_20001]);

      assert.equal(
        githubState(await githubPreviews(mcp, github.api).get(URL_PULL)),
        'merged',
        String(state),
      );

      assert.equal(calls.length, 0, String(state));
    }

    // MCP turned off altogether.
    const github = fakeGitHubApi(() => [200, PULL_20001]);
    assert.equal(
      githubState(await githubPreviews(undefined, github.api).get(URL_PULL)),
      'merged',
    );
  });

  test('shows no card with neither the GitHub CLI nor the connection', async () => {
    for (const state of [null, 'disabled', 'needs-auth']) {
      const {mcp, calls} = fakeMcp(() => ok(PULL_20001), state);
      assert.deepEqual(await githubPreviews(mcp).get(URL_PULL), {
        state: 'unsupported',
      });

      assert.equal(calls.length, 0);
    }

    assert.deepEqual(await githubPreviews(undefined).get(URL_PULL), {
      state: 'unsupported',
    });
  });

  test("falls back to the connection when the token can't load it", async () => {
    const failures: Array<[string, (path: string) => [number, unknown?]]> = [
      ['missing for this account', () => [404, {message: 'Not Found'}]],
      ['token turned down', () => [401, {message: 'Bad credentials'}]],
      ['rate limited', () => [403, {message: 'API rate limit exceeded'}]],
      [
        'network down',
        () => {
          throw new TypeError('fetch failed');
        },
      ],
    ];

    for (const [why, respond] of failures) {
      const {mcp, calls} = fakeMcp(() => ok(PULL_20001));
      const github = fakeGitHubApi(respond);

      assert.equal(
        githubState(await githubPreviews(mcp, github.api).get(URL_PULL)),
        'merged',
        why,
      );

      assert.equal(calls[0]?.tool, 'pull_request_read', why);
    }
  });

  test('signing in to the connection asks again after the token alone found nothing', async () => {
    let state = 'needs-auth';
    const calls: string[] = [];
    const mcp = {
      server: (name: string) => ({name, state}),
      callToolRaw: (_server: string, tool: string) => {
        calls.push(tool);

        return ok(PULL_20001);
      },
    } as unknown as LinkPreviewMcp;

    const github = fakeGitHubApi(() => [404, {message: 'Not Found'}]);
    const previews = githubPreviews(mcp, github.api);

    assert.equal((await previews.get(URL_PULL)).state, 'not-found');
    assert.equal(calls.length, 0);

    // Hovering again before signing in keeps the answer, without asking GitHub again.
    const asked = github.asked.length;
    assert.equal((await previews.get(URL_PULL)).state, 'not-found');
    assert.equal(github.asked.length, asked);

    state = 'connected';
    assert.equal(githubState(await previews.get(URL_PULL)), 'merged');
    assert.equal(calls[0], 'pull_request_read');
  });

  test("says not found when neither finds it, and the token's answer when the connection can't help", async () => {
    const notFound = {
      state: 'not-found',
      source: 'github',
      key: 'n8n-io/n8n#20001',
      kind: 'pull-request',
    };

    const gone = () => fakeGitHubApi(() => [404, {message: 'Not Found'}]);

    // Both miss it.
    assert.deepEqual(
      await githubPreviews(fakeMcp(() => missing()).mcp, gone().api).get(
        URL_PULL,
      ),
      notFound,
    );

    // No connection to ask.
    assert.deepEqual(
      await githubPreviews(undefined, gone().api).get(URL_PULL),
      notFound,
    );

    // The connection fails, maybe on a repo its app can't see: the token's answer stands.
    const down = fakeMcp(() =>
      Promise.resolve({ok: false, text: '', error: 'API rate limit exceeded'}),
    );

    assert.deepEqual(
      await githubPreviews(down.mcp, gone().api).get(URL_PULL),
      notFound,
    );

    // A token GitHub turns down, with no connection: no card, as without `gh`.
    const rejected = fakeGitHubApi(() => [401, {message: 'Bad credentials'}]);
    assert.deepEqual(
      await githubPreviews(undefined, rejected.api).get(URL_PULL),
      {state: 'unsupported'},
    );
  });

  test('reads an /issues/ link to a pull request, and a /pull/ link to an issue, with the token', async () => {
    const toPull = fakeGitHubApi(path => [
      200,
      path.includes('/issues/') ? PULL_AS_ISSUE : PULL_20001,
    ]);

    assert.equal(
      githubState(
        await githubPreviews(undefined, toPull.api).get(
          'https://github.com/n8n-io/n8n/issues/20001',
        ),
      ),
      'merged',
    );

    assert.deepEqual(toPull.paths(), [
      'repos/n8n-io/n8n/issues/20001',
      'repos/n8n-io/n8n/pulls/20001',
    ]);

    const toIssue = fakeGitHubApi(path =>
      path.includes('/pulls/')
        ? [404, {message: 'Not Found'}]
        : [200, ISSUE_20000],
    );

    const result = await githubPreviews(undefined, toIssue.api).get(
      'https://github.com/n8n-io/n8n/pull/20000',
    );

    assert.equal(result.state === 'ok' && result.preview.kind, 'issue');
    assert.deepEqual(toIssue.paths(), [
      'repos/n8n-io/n8n/pulls/20000',
      'repos/n8n-io/n8n/issues/20000',
    ]);
  });
});
