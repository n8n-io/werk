import {
  type GitHubIssuePreview,
  type GitHubIssueState,
  type GitHubPullPreview,
  type GitHubPullState,
  matchLinkPreview,
} from '@n8n-loop/protocol/host-api/link-preview';

import {asRecord, asString, parseJsonLoose} from '../mcp-results';
import {
  type LinkPreviewResolver,
  outcome,
  type PreviewTarget,
} from './resolvers';

/** GitHub's HTTP status for an item that doesn't exist or the user can't see: `…/pulls/1: 404 Not Found`. */
const GITHUB_NOT_FOUND = /\b404 Not Found\b/i;

/** GitHub's `owner/repo#123` key, split back into the tools' arguments. */
function githubRef(
  key: string,
): {owner: string; repo: string; number: number} | undefined {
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

export const githubResolver: LinkPreviewResolver = {
  server: 'github',
  async fetch(mcp, target, signal) {
    const ref = githubRef(target.key);
    if (!ref) return {state: 'not-found'};
    const {owner, repo, number} = ref;

    const readPull = async () =>
      outcome(
        await mcp.callToolRaw(
          'github',
          'pull_request_read',
          {method: 'get', owner, repo, pullNumber: number},
          signal,
        ),
        {
          map: raw => mapGitHubPull(raw, target),
          notFound: GITHUB_NOT_FOUND,
          noTitle: 'GitHub sent a pull request with no title.',
        },
      );

    if (target.kind === 'pull-request') {
      const pull = await readPull();
      // GitHub sends a /pull/ link for an issue on to the issue, so this does too.
      if (pull.state !== 'not-found') return pull;
    }

    const res = await mcp.callToolRaw(
      'github',
      'issue_read',
      {method: 'get', owner, repo, issue_number: number},
      signal,
    );

    // An /issues/ link to a pull request: only the pull request tool says whether it's a draft or merged. If it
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
  },
};
