import type {McpService} from '@n8n-werk/mcp';
import type {
  BranchPr,
  IssueLinkSource,
  LinearIssue,
  LinearStatus,
  Placement,
  ProjectIssues,
} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../app-context';
import {ProjectNotFoundError} from '../dispatcher';
import {
  cachedBranchPr,
  cachedBranchPrFromGitHub,
  prMatchesCheckout,
} from '../git/branch-pr';
import {mapLimit} from '../map-limit';
import type {StoredWorktree} from '../sources';
import type {ThreadMeta} from '../stores/workspace/types';
import {
  asRecord,
  asString,
  extractArray,
  extractLabels,
  mcpConnectionState,
  parseJsonLoose,
} from '../todos/adapters';
import {placementOf, projectGitHubSlug} from '../worktrees/worktree-service';
import {couldReplace, issueIdsIn, nextLink, parseIssueRef} from './issue-link';

/** The user's teams change rarely. */
const TEAMS_MS = 10 * 60_000;
/** An issue's status moves while the user works on it; cached 2 min to keep background polling light. */
const ISSUE_MS = 120_000;
/** Confirmed non-existent IDs (like `loop-515720`) are cached longer so we don't re-query Linear every poll. */
const MISSING_ISSUE_MS = 30 * 60_000;
/** Only scan first-message event logs on cold start for threads active within the last 14 days. */
const MESSAGE_SCAN_WINDOW_MS = 14 * 24 * 60 * 60_000;
/** Recent/assigned issues list for the picker. */
const RECENT_MS = 60_000;
/** A team's workflow statuses change rarely. */
const STATUSES_MS = 10 * 60_000;
/** Linear calls at once: enough to overlap the waits, few enough not to be rate limited. */
const CONCURRENCY = 4;
/** Cap candidate lookups per source so a pasted log with many false matches can't flood Linear. */
const MAX_CANDIDATES = 5;
/** Auto-detected link sources (verified against Linear before persisting, and cleared if Linear confirms not found). */
const AUTO_SOURCES: ReadonlySet<IssueLinkSource> = new Set([
  'branch',
  'pr',
  'message',
]);

const NOT_FOUND = /\bnot found\b|\bdoes not exist\b/i;

function isNotFoundError(msg: string | undefined): boolean {
  return Boolean(msg && NOT_FOUND.test(msg) && !/\btool\b/i.test(msg));
}

/** What's shown when Linear can't be asked: nothing, and no error. */
const disconnected = (): ProjectIssues => ({
  issues: {},
  statuses: {},
  connected: false,
});

type IssueContext = Pick<
  AppContext,
  'store' | 'threads' | 'mcpService' | 'todos' | 'broadcastWorkspace'
>;

export interface IssueService {
  getProjectIssues(
    projectId: string,
    placement?: Placement,
    include?: readonly string[],
  ): Promise<ProjectIssues>;
  setThreadIssue(threadId: string, issue: string | null): void;
  listRecentIssues(query?: string): Promise<LinearIssue[]>;
}

/** Values kept for a while; a load that fails (gives undefined) isn't kept, so the next ask tries again. */
class Expiring<T> {
  private readonly entries = new Map<
    string,
    {at: number; ms: number; value: Promise<T | undefined>}
  >();

  constructor(
    private readonly ms: number,
    private readonly now: () => number,
    private readonly ttl?: (value: T) => number,
  ) {}

  get(key: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < hit.ms) return hit.value;

    const entry = {
      at: this.now(),
      ms: this.ms,
      value: load().catch(() => undefined),
    };

    this.entries.set(key, entry);
    void entry.value.then(v => {
      if (this.entries.get(key) !== entry) return;
      if (v === undefined) this.entries.delete(key);
      else if (this.ttl) entry.ms = this.ttl(v);
    });

    return entry.value;
  }
}

/**
 * Links threads to Linear issues and reads those issues, through the Linear MCP connection the Todos feature uses. It
 * only reads Linear. Links found automatically are saved when a project's issues are asked for (see
 * `getProjectIssues`); the renderer asks about once a minute while the window is focused.
 */
export function issueService(
  ctx: IssueContext,
  now: () => number = Date.now,
): IssueService {
  const teams = new Expiring<ReadonlySet<string>>(TEAMS_MS, now);
  const issues = new Expiring<LinearIssue | null>(ISSUE_MS, now, v =>
    v === null ? MISSING_ISSUE_MS : ISSUE_MS,
  );

  const statuses = new Expiring<LinearStatus[]>(STATUSES_MS, now);
  const recent = new Expiring<LinearIssue[]>(RECENT_MS, now);
  /** Candidate issue IDs in the first message of threads already read, so each is read once per run of the host. */
  const firstMessageIds = new Map<string, readonly string[]>();

  const server = () => ctx.todos?.linearServer() ?? 'linear';

  /**
   * The MCP service when the Linear server is connected, by the rule Todos uses. Asking one that's absent, signed out
   * or failing would restart it on every poll and still get nothing.
   */
  function linear(): McpService | undefined {
    const mcp = ctx.mcpService;
    if (!mcp || mcpConnectionState(mcp, server()) !== 'connected')
      return undefined;

    return mcp;
  }

  async function call(
    mcp: McpService,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const res = await mcp.callToolRaw(server(), tool, args);
    if (!res.ok) return undefined;

    return parseJsonLoose(res.text, res.structuredContent) ?? undefined;
  }

  /** The keys of the user's teams, like `CET`; undefined when Linear couldn't be asked. */
  const teamKeys = (mcp: McpService) =>
    teams.get('me', async () => {
      const user = asRecord(await call(mcp, 'get_user', {query: 'me'}));
      if (!user) return undefined;

      return new Set(
        extractArray(user, ['teams'])
          .map(t => asString(asRecord(t)?.key)?.toUpperCase())
          .filter((k): k is string => Boolean(k)),
      );
    });

  const issue = (mcp: McpService, id: string) =>
    issues.get(id, async () => {
      const res = await mcp.callToolRaw(server(), 'get_issue', {id});

      if (!res.ok) {
        const msg = res.error || res.text;

        return !res.needsAuth && isNotFoundError(msg) ? null : undefined;
      }

      const raw = parseJsonLoose(res.text, res.structuredContent);

      return raw === undefined ? null : parseIssue(raw, id);
    });

  const teamStatuses = (mcp: McpService, team: string) =>
    statuses.get(team, async () => {
      const raw = await call(mcp, 'list_issue_statuses', {team});

      return raw === undefined ? undefined : parseStatuses(raw);
    });

  /** Candidate issue IDs in the thread's first message, read from its events once per run of the host. */
  async function firstMessageCandidates(
    t: ThreadMeta,
    keys: ReadonlySet<string>,
  ): Promise<readonly string[]> {
    const cached = firstMessageIds.get(t.id);
    if (cached) return cached;

    if (t.updatedAt > 0 && now() - t.updatedAt > MESSAGE_SCAN_WINDOW_MS) {
      firstMessageIds.set(t.id, []);

      return [];
    }

    const events = await ctx.threads.peekEvents(t.id).catch(() => []);
    const first = events.find(e => e.type === 'turn.started');
    // A thread whose first turn hasn't started yet is read again next time.
    if (first?.type !== 'turn.started') return [];

    const ids = issueIdsIn(first.text, keys);
    firstMessageIds.set(t.id, ids);

    return ids;
  }

  /** First candidate ID that Linear confirms exists. */
  async function firstValidIssue(
    mcp: McpService,
    ids: readonly string[],
  ): Promise<string | undefined> {
    for (const id of ids.slice(0, MAX_CANDIDATES)) {
      if (await issue(mcp, id)) return id;
    }

    return undefined;
  }

  /** The cached pull request of a worktree's branch; GitHub isn't asked here, the sidebar's PR lookups fill the cache. */
  async function worktreePr(
    w: StoredWorktree,
    slug: string | null,
  ): Promise<BranchPr | null> {
    const repo = w.repos[0];
    if (!repo?.branch || repo.branch === repo.baseBranch) return null;

    const pr = await cachedPr(w, repo.repoRoot, repo.branch, slug)?.catch(
      () => null,
    );

    // A PR that ended before the worktree was made belongs to an older branch of the same name.
    return pr && prMatchesCheckout(pr, {worktreeCreatedAt: w.createdAt})
      ? pr
      : null;
  }

  /** The first verified issue ID each source finds for the thread now, looking only where a find could change its link. */
  async function candidates(
    mcp: McpService,
    t: ThreadMeta,
    current: ThreadMeta['issue'],
    w: StoredWorktree | undefined,
    slug: string | null,
    keys: ReadonlySet<string>,
  ): Promise<Partial<Record<IssueLinkSource, string>>> {
    const found: Partial<Record<IssueLinkSource, string>> = {};
    const repo = w?.repos[0];

    if (w && repo?.branch && couldReplace(current, 'branch')) {
      found.branch = await firstValidIssue(mcp, issueIdsIn(repo.branch, keys));
    }

    if (w && !found.branch && couldReplace(current, 'pr')) {
      const pr = await worktreePr(w, slug);

      if (pr) {
        found.pr = await firstValidIssue(
          mcp,
          issueIdsIn(`${pr.title}\n${pr.body ?? ''}`, keys),
        );
      }
    }

    if (!found.branch && !found.pr && couldReplace(current, 'message')) {
      found.message = await firstValidIssue(
        mcp,
        await firstMessageCandidates(t, keys),
      );
    }

    return found;
  }

  /** Saves the links the project's threads should have now; whether any changed. */
  async function reconcile(
    mcp: McpService,
    threads: readonly ThreadMeta[],
    worktrees: readonly StoredWorktree[],
    slug: string | null,
    keys: ReadonlySet<string>,
  ): Promise<boolean> {
    const changed = await mapLimit(threads, CONCURRENCY, async t => {
      const w = t.worktreeId
        ? worktrees.find(x => x.id === t.worktreeId)
        : undefined;

      const initial = ctx.store.thread(t.id)?.issue;
      const autoId =
        initial?.id && AUTO_SOURCES.has(initial.source)
          ? initial.id
          : undefined;

      // Clear stale auto-detected links when Linear confirms the issue doesn't exist (keep on transient errors).
      const staleAuto =
        autoId !== undefined && (await issue(mcp, autoId)) === null;

      const base = staleAuto ? undefined : initial;

      const found = await candidates(mcp, t, base, w, slug, keys);
      // The user may have set or removed the link while the sources were read; decide from the link as it is now.
      const latest = ctx.store.thread(t.id)?.issue;

      if (latest !== initial) {
        const next = nextLink(latest, found);
        if (next === latest || !next) return false;
        ctx.store.updateThread(t.id, {issue: next});

        return true;
      }

      const next = nextLink(base, found);
      if (next === initial) return false;
      ctx.store.updateThread(t.id, {issue: next});

      return true;
    });

    return changed.some(Boolean);
  }

  const getProjectIssues: IssueService['getProjectIssues'] = async (
    projectId,
    placement = 'local',
    include = [],
  ) => {
    const p = ctx.store.project(projectId);
    if (!p) throw new ProjectNotFoundError();

    const mcp = linear();
    if (!mcp) return disconnected();
    const keys = await teamKeys(mcp);
    if (!keys) return disconnected();

    const own = () =>
      ctx.store.threads.filter(
        t =>
          t.projectId === projectId &&
          t.placement === placement &&
          !t.reviewOf &&
          !t.archivedAt,
      );

    if (
      await reconcile(mcp, own(), p.worktrees ?? [], projectGitHubSlug(p), keys)
    )
      ctx.broadcastWorkspace();

    // Archived threads aren't read on every poll; the renderer names the one whose Issue tab is open.
    const ids = [
      ...new Set([
        ...own().flatMap(t => (t.issue?.id ? [t.issue.id] : [])),
        ...include.flatMap(ref => parseIssueRef(ref) ?? []),
      ]),
    ];

    // Keyed by the ID asked for: an issue moved to another team answers to its old ID with a new one.
    const fetched = (
      await mapLimit(
        ids,
        CONCURRENCY,
        async id => [id, await issue(mcp, id)] as const,
      )
    ).filter((e): e is readonly [string, LinearIssue] => Boolean(e[1]));

    const teamList = [...new Set(fetched.map(([, i]) => i.team.key))];
    const lists = await mapLimit(teamList, CONCURRENCY, team =>
      teamStatuses(mcp, team),
    );

    return {
      issues: Object.fromEntries(fetched),
      statuses: Object.fromEntries(
        teamList.flatMap((team, i) => (lists[i] ? [[team, lists[i]]] : [])),
      ),
      connected: true,
    };
  };

  const setThreadIssue: IssueService['setThreadIssue'] = (threadId, input) => {
    if (!ctx.store.thread(threadId)) throw new Error('Thread not found.');
    const id = input === null ? null : parseIssueRef(input);

    if (input !== null && !id)
      throw new Error(
        'Give a Linear issue ID, like ENG-123, or a link to the issue.',
      );

    ctx.store.updateThread(threadId, {
      issue: {id, source: 'user', ...(id ? {provider: 'linear'} : {})},
    });

    ctx.broadcastWorkspace();
  };

  const listRecentIssues: IssueService['listRecentIssues'] = async (
    query?: string,
  ) => {
    const mcp = linear();
    if (!mcp) return [];

    const q = query?.trim() ?? '';
    const cacheKey = q ? `q:${q.toLowerCase()}` : 'me';

    return (
      (await recent.get(cacheKey, async () => {
        const args: Record<string, unknown> = q
          ? {query: q, limit: 20}
          : {assignee: 'me', limit: 20};

        const raw = await call(mcp, 'list_issues', args);
        if (raw === undefined) return undefined;

        const list = Array.isArray(raw)
          ? raw
          : extractArray(asRecord(raw) ?? {}, ['issues', 'nodes', 'items']);

        return list
          .map(item => parseIssue(item, ''))
          .filter((i): i is LinearIssue => Boolean(i));
      })) ?? []
    );
  };

  return {getProjectIssues, setThreadIssue, listRecentIssues};
}

/** The PR lookup the sidebar last made for the worktree's branch: through `gh` here, or GitHub's API for Cloud. */
function cachedPr(
  w: StoredWorktree,
  root: string,
  branch: string,
  slug: string | null,
): Promise<BranchPr | null> | undefined {
  if (placementOf(w) !== 'cloud') return cachedBranchPr(root, branch);

  return slug ? cachedBranchPrFromGitHub(slug, branch) : undefined;
}

/**
 * An issue as `get_issue` gives it: `{id: 'CET-1296', title, url, status: 'In Progress', statusType: 'started',
 * team: 'Core Execution', assignee: 'Name', priority: {value, name}, labels: ['backend'], description, attachments}`.
 * Object-shaped fields (`state: {name, type}`, `team: {key, name}`) are read too. Null when it isn't an issue.
 */
export function parseIssue(raw: unknown, asked: string): LinearIssue | null {
  const r = asRecord(raw);
  if (!r) return null;
  const id = (asString(r.identifier) ?? asString(r.id) ?? asked).toUpperCase();
  const title = asString(r.title);
  const url = asString(r.url);
  if (!title || !url || !parseIssueRef(id)) return null;

  const assignee = asString(r.assignee) ?? asString(asRecord(r.assignee)?.name);
  const priority =
    asString(asRecord(r.priority)?.name) ??
    asString(r.priorityLabel) ??
    asString(r.priority);

  const description = asString(r.description);
  const attachments = issueAttachments(r);

  return {
    id,
    provider: 'linear',
    title,
    url,
    status: issueStatus(r),
    team: issueTeam(r, id),
    ...(assignee && {assignee}),
    ...(priority && {priority}),
    labels: extractLabels(r.labels) ?? [],
    ...(description && {description}),
    ...(attachments.length && {attachments}),
  };
}

function issueStatus(r: Record<string, unknown>): LinearStatus {
  const state = asRecord(r.state) ?? asRecord(r.status);

  return {
    name: asString(state?.name) ?? asString(r.status) ?? 'Unknown',
    type: asString(state?.type) ?? asString(r.statusType) ?? 'unstarted',
  };
}

function issueTeam(
  r: Record<string, unknown>,
  id: string,
): LinearIssue['team'] {
  const team = asRecord(r.team);

  return {
    // The ID's prefix is the team's key; `get_issue` names the team but doesn't give its key.
    key: asString(team?.key) ?? id.slice(0, id.lastIndexOf('-')),
    name: asString(team?.name) ?? asString(r.team) ?? '',
  };
}

function issueAttachments(
  r: Record<string, unknown>,
): NonNullable<LinearIssue['attachments']> {
  return extractArray(r, ['attachments']).flatMap(a => {
    const title = asString(asRecord(a)?.title);
    const url = asString(asRecord(a)?.url);

    return title && url ? [{title, url}] : [];
  });
}

/**
 * A team's statuses as `list_issue_statuses` gives them (`[{id, type, name}]`), in the team's display order.
 * Within each type the call lists them in reverse (Linear shows In Progress, Review, Blocked; the call gives Blocked,
 * Review, In Progress), so each type's run is turned around; the types keep the order they first appear in.
 */
export function parseStatuses(raw: unknown): LinearStatus[] {
  const byType = new Map<string, LinearStatus[]>();

  for (const row of extractArray(raw, ['statuses', 'states', 'nodes'])) {
    const name = asString(asRecord(row)?.name);
    const type = asString(asRecord(row)?.type);
    if (!name || !type) continue;
    byType.set(type, [...(byType.get(type) ?? []), {name, type}]);
  }

  return [...byType.values()].flatMap(list => list.reverse());
}
