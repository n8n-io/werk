import {execFile} from 'node:child_process';

import type {RawToolResult} from '@n8n-loop/mcp';
import {
  type GitHubIssuePreview,
  type GitHubIssueState,
  type GitHubPullPreview,
  type GitHubPullState,
  matchLinkPreview,
} from '@n8n-loop/protocol/host-api/link-preview';

import {asRecord, asString, parseJsonLoose} from '../mcp-results';
import {
  type LinkPreviewMcp,
  type LinkPreviewResolver,
  outcome,
  type PreviewTarget,
  type ResolverOutcome,
} from './resolvers';

/** GitHub's HTTP status for an item that doesn't exist or the user can't see: `…/pulls/1: 404 Not Found`. */
const GITHUB_NOT_FOUND = /\b404 Not Found\b/i;

/** `gh auth token` only reads the CLI's own config, so it answers at once or not at all. */
const GH_TOKEN_TIMEOUT_MS = 5_000;

/** How long the CLI's token, or its absence, is kept, so a hover doesn't start `gh` each time. */
const GH_TOKEN_TTL_MS = 60_000;

interface GitHubRef {
  owner: string;
  repo: string;
  number: number;
}

/** GitHub's `owner/repo#123` key, split back into the tools' arguments. */
function githubRef(key: string): GitHubRef | undefined {
  const [, owner, repo, number] = /^([^/]+)\/([^#]+)#(\d+)$/.exec(key) ?? [];

  return owner && repo && number
    ? {owner, repo, number: Number(number)}
    : undefined;
}

/** The login of a user field, which the GitHub MCP gives as an object or a bare login. */
const login = (v: unknown): string | undefined =>
  asString(v) ?? asString(asRecord(v)?.login);

function githubCommon(
  r: Record<string, unknown>,
  title: string,
  target: PreviewTarget,
): Omit<GitHubIssuePreview, 'kind' | 'state'> {
  const url = asString(r.html_url) ?? target.url;
  const assignees = Array.isArray(r.assignees)
    ? r.assignees.map(login).filter((a): a is string => Boolean(a))
    : [];

  const updatedAt = Date.parse(asString(r.updated_at) ?? '');

  return {
    source: 'github',
    // From GitHub's own link when it sends one, so the key has the repo's real spelling.
    key: matchLinkPreview(url)?.key ?? target.key,
    title,
    url,
    ...(assignees.length ? {assignees} : {}),
    ...(login(r.user) ? {author: login(r.user)} : {}),
    ...(Number.isFinite(updatedAt) ? {updatedAt} : {}),
  };
}

function issueState(r: Record<string, unknown>): GitHubIssueState {
  if (asString(r.state)?.toLowerCase() === 'open') return 'open';

  switch (asString(r.state_reason)?.toLowerCase()) {
    case 'not_planned':
      return 'not-planned';
    case 'duplicate':
      return 'duplicate';
    default:
      return 'closed';
  }
}

function pullState(r: Record<string, unknown>): GitHubPullState {
  if (r.merged === true || asString(r.merged_at)) return 'merged';
  if (asString(r.state)?.toLowerCase() !== 'open') return 'closed';

  return r.draft === true ? 'draft' : 'open';
}

/** A GitHub issue as `issue_read` returns it, in the card's shape; undefined when it has no title. */
export function mapGitHubIssue(
  raw: unknown,
  target: PreviewTarget,
): GitHubIssuePreview | undefined {
  const r = asRecord(raw);
  const title = asString(r?.title);
  if (!r || !title) return undefined;

  return {
    kind: 'issue',
    ...githubCommon(r, title, target),
    state: issueState(r),
  };
}

/** A GitHub pull request as `pull_request_read` returns it, in the card's shape; undefined when it has no title. */
export function mapGitHubPull(
  raw: unknown,
  target: PreviewTarget,
): GitHubPullPreview | undefined {
  const r = asRecord(raw);
  const title = asString(r?.title);
  if (!r || !title) return undefined;

  return {
    kind: 'pull-request',
    ...githubCommon(r, title, target),
    state: pullState(r),
    // GitHub's MCP leaves out a count that's zero.
    ...(typeof r.additions === 'number' || typeof r.deletions === 'number'
      ? {
          diff: {
            additions: typeof r.additions === 'number' ? r.additions : 0,
            deletions: typeof r.deletions === 'number' ? r.deletions : 0,
          },
        }
      : {}),
  };
}

/** `issue_read` answers for pull requests too, with a `/pull/` link, since GitHub counts them as issues. */
function isPull(raw: unknown): boolean {
  const r = asRecord(raw);

  return (
    Boolean(r?.pull_request) || /\/pull\/\d+/.test(asString(r?.html_url) ?? '')
  );
}

/**
 * One way of asking GitHub for an item: GitHub's REST API with a token, or the GitHub connection's tools. Both answer
 * with GitHub's REST shape, and fail with its words for a missing item, so the same reading fills the card.
 */
interface GitHubReader {
  pull(): Promise<RawToolResult>;
  issue(): Promise<RawToolResult>;
}

/** A GitHub token to read items with, or undefined when there's none. */
export type GitHubToken = () => Promise<string | undefined>;

let cliToken: {at: number; token: Promise<string | undefined>} | undefined;

/**
 * The GitHub CLI's token on this machine, as the PR panel signs in: `gh auth token`. Undefined without `gh` or signed
 * out of it, as on a cloud server.
 */
export const ghCliToken: GitHubToken = () => {
  if (cliToken && Date.now() - cliToken.at < GH_TOKEN_TTL_MS)
    return cliToken.token;

  const token = new Promise<string | undefined>(resolve =>
    execFile(
      'gh',
      ['auth', 'token', '--hostname', 'github.com'],
      {timeout: GH_TOKEN_TIMEOUT_MS},
      (error, stdout) =>
        resolve(error ? undefined : stdout.trim() || undefined),
    ),
  );

  cliToken = {at: Date.now(), token};

  return token;
};

function apiReader(
  token: string,
  {owner, repo, number}: GitHubRef,
  signal: AbortSignal,
  fetchFn: typeof fetch,
): GitHubReader {
  const get = async (kind: 'pulls' | 'issues'): Promise<RawToolResult> => {
    const path = `repos/${owner}/${repo}/${kind}/${number}`;

    try {
      const res = await fetchFn(`https://api.github.com/${path}`, {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'n8n-loop',
        },
        signal,
      });

      if (res.ok) return {ok: true, text: await res.text()};
      // A token GitHub turns down counts as having none, as a connection that needs signing in again does.
      if (res.status === 401) return {ok: false, text: '', needsAuth: true};

      return {
        ok: false,
        text: '',
        error:
          res.status === 404
            ? `GET ${path}: 404 Not Found`
            : `GitHub answered ${res.status} for ${path}.`,
      };
    } catch (err) {
      return {
        ok: false,
        text: '',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  return {pull: () => get('pulls'), issue: () => get('issues')};
}

function mcpReader(
  mcp: LinkPreviewMcp,
  {owner, repo, number}: GitHubRef,
  signal: AbortSignal,
): GitHubReader {
  return {
    pull: () =>
      mcp.callToolRaw(
        'github',
        'pull_request_read',
        {method: 'get', owner, repo, pullNumber: number},
        signal,
      ),
    issue: () =>
      mcp.callToolRaw(
        'github',
        'issue_read',
        {method: 'get', owner, repo, issue_number: number},
        signal,
      ),
  };
}

async function readItem(
  reader: GitHubReader,
  target: PreviewTarget,
): Promise<ResolverOutcome> {
  const readPull = async () =>
    outcome(await reader.pull(), {
      map: raw => mapGitHubPull(raw, target),
      notFound: GITHUB_NOT_FOUND,
      noTitle: 'GitHub sent a pull request with no title.',
    });

  if (target.kind === 'pull-request') {
    const pull = await readPull();
    // GitHub sends a /pull/ link for an issue on to the issue, so this does too.
    if (pull.state !== 'not-found') return pull;
  }

  const res = await reader.issue();

  // An /issues/ link to a pull request: only the pull request answer says whether it's a draft or merged. If it
  // can't say, the issue's answer still fills the card.
  if (
    target.kind === 'issue' &&
    res.ok &&
    isPull(parseJsonLoose(res.text, res.structuredContent))
  ) {
    const pull = await readPull();
    if (pull.state === 'ok') return pull;
  }

  return outcome(res, {
    map: raw => mapGitHubIssue(raw, target),
    notFound: GITHUB_NOT_FOUND,
    noTitle: 'GitHub sent an issue with no title.',
  });
}

/**
 * Reads the item with the GitHub CLI's sign-in first, as the PR panel does: it is the user's own, so it sees the
 * private repos the user can, where the GitHub connection's app may not be installed (GitHub answers 404 then). The
 * connection, when it's usable, is the backup: for people without `gh`, and for an item the token can't load. With
 * neither, the link gets no card.
 */
export function githubResolverWith({
  token,
  fetch: fetchFn = fetch,
}: {
  token: GitHubToken;
  fetch?: typeof fetch;
}): LinkPreviewResolver {
  return {
    server: 'github',
    standalone: true,
    async fetch(mcp, target, signal) {
      const ref = githubRef(target.key);
      if (!ref) return {state: 'not-found'};

      const key = await token();
      const viaToken = key
        ? await readItem(apiReader(key, ref, signal, fetchFn), target)
        : undefined;

      if (viaToken?.state === 'ok') return viaToken;
      // A token GitHub turned down is as good as none.
      const tokenAnswer =
        viaToken?.state === 'needs-auth' ? undefined : viaToken;

      if (!mcp) return tokenAnswer ?? {state: 'unsupported'};
      const viaConnection = await readItem(mcpReader(mcp, ref, signal), target);

      // When neither loads it, the token's answer stands: the connection may only be failing on a repo it can't see.
      return viaConnection.state === 'ok'
        ? viaConnection
        : (tokenAnswer ?? viaConnection);
    },
  };
}

export const githubResolver = githubResolverWith({token: ghCliToken});
