import {execFile} from 'node:child_process';

import type {BranchPr} from '@n8n-loop/protocol/host-api/types';

/** `gh` asks GitHub, so a slow network mustn't hold the panel. */
const GH_TIMEOUT_MS = 10_000;

/** The panel asks again after every commit and push; GitHub is asked at most this often per branch. */
const CACHE_MS = 60_000;

const cache = new Map<string, {at: number; pr: Promise<BranchPr | null>}>();

/**
 * The pull request opened from `branch` in the repository at `root`, the newest when there were several, as the GitHub
 * CLI finds it. Null when there is none, and whenever it can't be told: no `gh`, not signed in, not a GitHub remote.
 */
export function branchPr(
  root: string,
  branch: string,
): Promise<BranchPr | null> {
  const key = `${root}\0${branch}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.pr;

  const pr = ghPr(root, branch);
  cache.set(key, {at: Date.now(), pr});

  return pr;
}

const BASE_GH_FIELDS =
  'number,title,url,state,isDraft,headRefOid,mergedAt,closedAt';

const FULL_GH_FIELDS = `${BASE_GH_FIELDS},reviewDecision,statusCheckRollup`;

function runGhPr(
  root: string,
  branch: string,
  fields: string,
): Promise<{pr: BranchPr | null; stderr: string; failed: boolean}> {
  return new Promise(done =>
    execFile(
      'gh',
      ['pr', 'view', branch, '--json', fields],
      {cwd: root, timeout: GH_TIMEOUT_MS},
      (error, stdout, stderr) =>
        done(
          error
            ? {pr: null, stderr: stderr ?? '', failed: true}
            : {pr: parsePr(stdout), stderr: '', failed: false},
        ),
    ),
  );
}

async function ghPr(root: string, branch: string): Promise<BranchPr | null> {
  const full = await runGhPr(root, branch, FULL_GH_FIELDS);
  if (!full.failed) return full.pr;

  // Restricted tokens or older GitHub servers can reject optional review/check fields; keep the PR itself.
  if (/statusCheckRollup|reviewDecision|not accessible/i.test(full.stderr))
    return (await runGhPr(root, branch, BASE_GH_FIELDS)).pr;

  return null;
}

/**
 * The newest pull request opened from `branch` in a `owner/repo` on GitHub, looked up via the REST API with the
 * account's GitHub token (used for cloud threads where `gh` isn't signed in on the host).
 */
export function branchPrFromGitHub(
  slug: string,
  branch: string,
  token: string,
): Promise<BranchPr | null> {
  const key = `gh:${slug}\0${branch}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.pr;

  const pr = fetchGitHubPr(slug, branch, token).then(result => {
    if (result.failed) cache.delete(key);

    return result.pr;
  });

  cache.set(key, {at: Date.now(), pr});

  return pr;
}

async function fetchGitHubPr(
  slug: string,
  branch: string,
  token: string,
): Promise<{pr: BranchPr | null; failed: boolean}> {
  const [owner, repo] = slug.split('/');
  if (!owner || !repo) return {pr: null, failed: false};
  const url =
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls` +
    `?state=all&head=${encodeURIComponent(`${owner}:${branch}`)}&per_page=10&sort=updated&direction=desc`;

  try {
    const res = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'n8n-loop',
      },
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
    });

    if (!res.ok) return {pr: null, failed: true};
    const list = (await res.json()) as {
      number?: unknown;
      title?: unknown;
      html_url?: unknown;
      state?: unknown;
      draft?: unknown;
      merged_at?: unknown;
      closed_at?: unknown;
      head?: {sha?: unknown};
    }[];

    // Prefer an open PR over a recently commented-on closed/merged PR, matching `gh pr view`.
    const first = Array.isArray(list)
      ? (list.find(p => p.state === 'open') ?? list[0])
      : undefined;

    if (
      !first ||
      typeof first.number !== 'number' ||
      typeof first.title !== 'string' ||
      typeof first.html_url !== 'string' ||
      !first.html_url.startsWith('https://')
    )
      return {pr: null, failed: false};

    let state: BranchPr['state'] = first.draft ? 'draft' : 'open';
    if (first.merged_at) state = 'merged';
    else if (first.state === 'closed') state = 'closed';

    const headSha =
      typeof first.head?.sha === 'string' && first.head.sha
        ? first.head.sha
        : undefined;

    const closedAt =
      state === 'merged' || state === 'closed'
        ? parseTimestamp(first.merged_at ?? first.closed_at)
        : undefined;

    return {
      pr: {
        ...(state === 'open' || state === 'draft'
          ? await cloudSignals(owner, repo, first.number, token)
          : {}),
        number: first.number,
        title: first.title,
        url: first.html_url,
        state,
        ...(headSha && {headSha}),
        ...(closedAt != null && {closedAt}),
      },
      failed: false,
    };
  } catch {
    return {pr: null, failed: true};
  }
}

/** The REST list omits review and check decisions. Keep the PR if the token can't read them. */
async function cloudSignals(
  owner: string,
  repo: string,
  number: number,
  token: string,
) {
  try {
    const res = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': 'n8n-loop',
      },
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
      body: JSON.stringify({
        query: `query($owner:String!, $repo:String!, $number:Int!) {
          repository(owner:$owner, name:$repo) { pullRequest(number:$number) {
            reviewDecision commits(last:1) { nodes { commit { statusCheckRollup { state } } } }
          } }
        }`,
        variables: {owner, repo, number},
      }),
    });

    if (!res.ok) return {};

    interface Signals {
      reviewDecision?: string | null;
      commits?: {nodes?: {commit?: {statusCheckRollup?: {state: string}}}[]};
    }

    const {data} = (await res.json()) as {
      data?: {repository?: {pullRequest?: Signals}};
    };

    const pr = data?.repository?.pullRequest;
    const rollup = pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup;

    return {
      review: reviewState(pr?.reviewDecision),
      checks: rollup ? checkState([rollup]) : undefined,
    };
  } catch {
    return {};
  }
}

function reviewState(decision: unknown): BranchPr['review'] {
  if (decision === 'APPROVED') return 'approved';
  if (decision === 'CHANGES_REQUESTED') return 'changes';
  if (decision === 'REVIEW_REQUIRED') return 'awaiting';

  return undefined;
}

interface RollupEntry {
  name?: unknown;
  workflowName?: unknown;
  context?: unknown;
  state?: unknown;
  conclusion?: unknown;
  status?: unknown;
  startedAt?: unknown;
  completedAt?: unknown;
  createdAt?: unknown;
}

function checkKey(check: RollupEntry): string | null {
  if (typeof check.name === 'string' && check.name) {
    const workflow =
      typeof check.workflowName === 'string' ? check.workflowName : '';

    return `run:${workflow}\0${check.name}`;
  }

  if (typeof check.context === 'string' && check.context)
    return `status:${check.context}`;

  return null;
}

function checkTime(check: RollupEntry): number | undefined {
  let latest: number | undefined;

  for (const raw of [check.completedAt, check.startedAt, check.createdAt]) {
    const ts = parseTimestamp(raw);
    if (ts != null && ts > 0 && (latest == null || ts > latest)) latest = ts;
  }

  return latest;
}

/**
 * `gh pr view --json statusCheckRollup` lists every check run on the head commit, including replaced attempts after a
 * re-run. Keep only the latest entry per check name/context, matching `gh pr checks`.
 */
function latestChecks(checks: RollupEntry[]): RollupEntry[] {
  const byKey = new Map<
    string,
    {check: RollupEntry; time: number | undefined}
  >();
  const unnamed: RollupEntry[] = [];

  for (const check of checks) {
    if (!check || typeof check !== 'object') continue;
    const key = checkKey(check);

    if (!key) {
      unnamed.push(check);
      continue;
    }

    const time = checkTime(check);
    const prev = byKey.get(key);
    if (!prev || prev.time == null || time == null || time >= prev.time)
      byKey.set(key, {check, time});
  }

  return [...unnamed, ...Array.from(byKey.values(), entry => entry.check)];
}

// gh pr view expands the rollup into individual CheckRuns and legacy StatusContexts.
function checkState(checks: unknown): BranchPr['checks'] {
  if (!Array.isArray(checks) || !checks.length) return undefined;
  let pending = false;

  for (const check of latestChecks(checks as RollupEntry[])) {
    const state = String(check.state || check.conclusion || check.status || '');

    if (
      [
        'FAILURE',
        'ERROR',
        'TIMED_OUT',
        'ACTION_REQUIRED',
        'CANCELLED',
        'STARTUP_FAILURE',
      ].includes(state)
    )
      return 'failure';

    if (!['SUCCESS', 'SKIPPED', 'NEUTRAL', 'STALE'].includes(state))
      pending = true;
  }

  return pending ? 'pending' : 'success';
}

export function parsePr(json: string): BranchPr | null {
  try {
    const raw = JSON.parse(json) as {
      number?: unknown;
      title?: unknown;
      url?: unknown;
      state?: unknown;
      isDraft?: unknown;
      reviewDecision?: unknown;
      statusCheckRollup?: unknown;
      headRefOid?: unknown;
      mergedAt?: unknown;
      closedAt?: unknown;
    };

    if (
      typeof raw.number !== 'number' ||
      typeof raw.title !== 'string' ||
      typeof raw.url !== 'string' ||
      !raw.url.startsWith('https://')
    )
      return null;

    let state: BranchPr['state'] = raw.isDraft ? 'draft' : 'open';
    if (raw.state === 'MERGED') state = 'merged';
    else if (raw.state === 'CLOSED') state = 'closed';

    const headSha =
      typeof raw.headRefOid === 'string' && raw.headRefOid
        ? raw.headRefOid
        : undefined;

    const closedAt =
      state === 'merged' || state === 'closed'
        ? parseTimestamp(raw.mergedAt ?? raw.closedAt)
        : undefined;

    const active = state === 'open' || state === 'draft';
    const review = active ? reviewState(raw.reviewDecision) : undefined;
    const checks = active ? checkState(raw.statusCheckRollup) : undefined;

    return {
      ...(review && {review}),
      ...(checks && {checks}),
      number: raw.number,
      title: raw.title,
      url: raw.url,
      state,
      ...(headSha && {headSha}),
      ...(closedAt != null && {closedAt}),
    };
  } catch {
    return null;
  }
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const ms = Date.parse(value);

  return Number.isFinite(ms) ? ms : undefined;
}

export interface PrCheckoutContext {
  /** Current HEAD commit SHA of the branch, when readable. */
  headSha?: string | null;
  /** Committer timestamp of HEAD in Unix ms, when readable. */
  headCommitAt?: number | null;
  /** Unix ms when the worktree was created, if this is a worktree. */
  worktreeCreatedAt?: number | null;
}

/**
 * Whether a pull request looked up by branch name actually belongs to this checkout, rather than an older merged or
 * closed PR from a previously deleted branch of the same name, or a PR that ended before new commits were made here.
 */
export function prMatchesCheckout(
  pr: BranchPr,
  ctx: PrCheckoutContext,
): boolean {
  if (pr.state === 'open' || pr.state === 'draft') return true;

  const endedAt = pr.closedAt;

  if (
    endedAt != null &&
    ctx.worktreeCreatedAt != null &&
    endedAt < ctx.worktreeCreatedAt
  ) {
    return false;
  }

  if (pr.headSha && ctx.headSha && ctx.headSha === pr.headSha) return true;

  if (
    endedAt != null &&
    ctx.headCommitAt != null &&
    ctx.headCommitAt > endedAt
  ) {
    return false;
  }

  return true;
}
