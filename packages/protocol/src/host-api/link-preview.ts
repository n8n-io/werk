import {z} from 'zod';

import type {WorkflowStatusType} from './workflow-status.ts';

/*
 * Each connector says here which links it previews and what its card is told about the item; the host maps the app's
 * answer to that shape, and the renderer draws it.
 */

// --- Linear --------------------------------------------------------------------------------------------------------

/** A Linear issue, as its hover card shows it. */
export interface LinearIssuePreview {
  source: 'linear';
  kind: 'issue';
  /** The issue's key, e.g. "ENG-123". */
  key: string;
  title: string;
  url: string;
  /** `name` is the team's own label ("In Review"), shown as text; `type` is the category behind it, which picks the icon. */
  status?: {name: string; type?: WorkflowStatusType};
  assignee?: string;
  priority?: string;
  team?: string;
  updatedAt?: number;
}

// linear.app/<workspace>/issue/<KEY-123>, with or without the title slug after it.
const LINEAR_ISSUE = /^\/[^/]+\/issue\/([a-z][a-z0-9]*-\d+)(?:\/[^/]*)?\/?$/i;

function matchLinear(url: URL): Matched<LinearIssuePreview> | undefined {
  if (url.hostname !== 'linear.app') return undefined;
  const key = LINEAR_ISSUE.exec(url.pathname)?.[1]?.toUpperCase();

  return key ? {key, kind: 'issue'} : undefined;
}

// --- GitHub --------------------------------------------------------------------------------------------------------

interface GitHubItemPreview {
  source: 'github';
  /** `owner/repo#123`. */
  key: string;
  title: string;
  url: string;
  /** Who opened it. */
  author?: string;
  assignees?: string[];
  updatedAt?: number;
}

/** An issue's state as GitHub shows it: closed as completed, or as not planned or a duplicate. */
export type GitHubIssueState = 'open' | 'closed' | 'not-planned' | 'duplicate';

export type GitHubPullState = 'open' | 'draft' | 'merged' | 'closed';

export interface GitHubIssuePreview extends GitHubItemPreview {
  kind: 'issue';
  state: GitHubIssueState;
}

export interface GitHubPullPreview extends GitHubItemPreview {
  kind: 'pull-request';
  state: GitHubPullState;
  /** Lines the pull request adds and removes. */
  diff?: {additions: number; deletions: number};
}

// github.com/<owner>/<repo>/issues/<n>, or /pull/<n> with one of its tabs (files, commits, checks) after it.
const GITHUB_ITEM =
  /^\/([a-z\d][a-z\d-]*)\/([\w.-]+)\/(?:issues\/(\d+)|pull\/(\d+)(?:\/(?:files|commits|checks|changes)(?:\/[^/]+)?)?)\/?$/i;

/** The kind is a guess for an `/issues/` link, which may lead to a pull request. */
function matchGitHub(
  url: URL,
): Matched<GitHubIssuePreview | GitHubPullPreview> | undefined {
  if (url.hostname !== 'github.com' && url.hostname !== 'www.github.com')
    return undefined;
  const m = GITHUB_ITEM.exec(url.pathname);
  if (!m) return undefined;

  return {
    key: `${m[1]}/${m[2]}#${m[3] ?? m[4]}`,
    kind: m[4] ? 'pull-request' : 'issue',
  };
}

// --- Plain ---------------------------------------------------------------------------------------------------------

/** A Plain support thread, as its hover card shows it. */
export interface PlainThreadPreview {
  source: 'plain';
  kind: 'thread';
  /** Short display key, e.g. "T-482" or thread id. */
  key: string;
  title: string;
  url: string;
  status?: {name: string; type?: WorkflowStatusType};
  customer?: string;
  company?: string;
  priority?: string;
  updatedAt?: number;
}

// app.plain.com/workspace/<ws>/thread/<id> or app.plain.com/thread/<id>
const PLAIN_THREAD =
  /^\/(?:workspace\/[^/]+\/)?thread\/([a-z0-9_-]+)(?:\/[^/]*)?\/?$/i;

function matchPlain(url: URL): Matched<PlainThreadPreview> | undefined {
  if (url.hostname !== 'app.plain.com') return undefined;
  const key = PLAIN_THREAD.exec(url.pathname)?.[1];

  return key ? {key, kind: 'thread'} : undefined;
}

// --- All connectors ------------------------------------------------------------------------------------------------

/** An item from a connected app, in its connector's shape. */
export type LinkPreview =
  | LinearIssuePreview
  | GitHubIssuePreview
  | GitHubPullPreview
  | PlainThreadPreview;

/** The connectors whose links can be previewed. */
export type LinkPreviewSource = LinkPreview['source'];

export type LinkPreviewKind = LinkPreview['kind'];

/** The items one connector previews. */
export type LinkPreviewOf<S extends LinkPreviewSource> = Extract<
  LinkPreview,
  {source: S}
>;

/**
 * What a preview lookup found. `unsupported` means no card at all: the link isn't one we preview, or its app isn't
 * connected or signed in, so the link stays a plain link.
 */
export type LinkPreviewResult =
  | {state: 'ok'; preview: LinkPreview}
  | {state: 'unsupported'}
  | ({state: 'not-found'} & LinkPreviewMatch)
  | ({state: 'error'; error?: string} & LinkPreviewMatch);

export const LinkPreviewUrl = z.string().url().max(2000);

/** A link one connector can preview: which connector, the key it looks the item up by, and what the link says the item is. */
export interface LinkPreviewMatch {
  source: LinkPreviewSource;
  key: string;
  kind: LinkPreviewKind;
}

interface Matched<P extends LinkPreview> {
  key: string;
  kind: P['kind'];
}

/** One matcher per connector; the host has a resolver for each source here, and the renderer a card. */
const MATCHERS: {
  [S in LinkPreviewSource]: (url: URL) => Matched<LinkPreviewOf<S>> | undefined;
} = {
  linear: matchLinear,
  github: matchGitHub,
  plain: matchPlain,
};

/**
 * The connector that can preview `href`, or undefined. Cheap and synchronous, so the renderer can call it for every
 * link it draws and leave the others untouched.
 */
export function matchLinkPreview(
  href: string | undefined,
): LinkPreviewMatch | undefined {
  if (!href || !href.startsWith('https://')) return undefined;
  let url: URL;

  try {
    url = new URL(href);
  } catch {
    return undefined;
  }

  for (const [source, match] of Object.entries(MATCHERS)) {
    const found = match(url);
    if (found) return {source: source as LinkPreviewSource, ...found};
  }

  return undefined;
}
