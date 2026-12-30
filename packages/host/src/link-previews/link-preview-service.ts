import {
  type LinkPreviewMatch,
  type LinkPreviewResult,
  type LinkPreviewSource,
  matchLinkPreview,
} from '@n8n-werk/protocol/host-api/link-preview';

import {githubResolver} from './github';
import {linearResolver} from './linear';
import {plainResolver} from './plain';
import type {
  LinkPreviewMcp,
  LinkPreviewResolver,
  ResolverOutcome,
} from './resolvers';

/** Each connector's resolver, in its own file. */
const LINK_PREVIEW_RESOLVERS: Record<LinkPreviewSource, LinkPreviewResolver> = {
  linear: linearResolver,
  github: githubResolver,
  plain: plainResolver,
};

/** How long an answer is shown again without asking the app. */
const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 200;
/** A hover card nobody sees after this long isn't worth waiting for. */
const FETCH_TIMEOUT_MS = 15_000;

/**
 * Server states in which the server isn't asked: an app the user hasn't signed in to, or turned off, and one that
 * failed. The link stays a plain link, unless its resolver can read it another way. A hover doesn't restart a failed
 * server; the next message to the model does.
 */
const NO_CARD_STATES: ReadonlySet<string> = new Set([
  'disabled',
  'needs-auth',
  'authorizing',
  'error',
]);

/**
 * Hover-card details for links to items in connected apps, read straight from their MCP servers. Answers are kept for
 * a few minutes, and hovering the same item twice while it loads asks once.
 */
export class LinkPreviewService {
  private readonly cache = new Map<
    string,
    {at: number; result: LinkPreviewResult}
  >();

  private readonly pending = new Map<string, Promise<LinkPreviewResult>>();

  /** `mcp` is undefined when MCP is off or overridden, with no connected apps to read from. */
  constructor(
    private readonly mcp: () => LinkPreviewMcp | undefined,
    private readonly resolvers: Record<
      string,
      LinkPreviewResolver
    > = LINK_PREVIEW_RESOLVERS,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = FETCH_TIMEOUT_MS,
  ) {}

  /** `signal` stops this caller waiting; a fetch others are waiting on goes on. */
  async get(url: string, signal?: AbortSignal): Promise<LinkPreviewResult> {
    const match = matchLinkPreview(url);
    const resolver = match && this.resolvers[match.source];
    if (!match || !resolver) return {state: 'unsupported'};

    const mcp = this.mcp();
    const status = mcp?.server(resolver.server);
    const usable =
      status && !NO_CARD_STATES.has(status.state) ? mcp : undefined;

    if (!usable && !resolver.standalone) return {state: 'unsupported'};

    // An answer read without the server is kept apart from one read with it, so signing in to the app asks again
    // instead of showing what was found without it, such as "not found" for a repo only the app can see.
    const id = `${match.source}:${match.key}${usable ? '' : ':without-server'}`;
    const hit = this.cache.get(id);
    if (hit && this.now() - hit.at < TTL_MS) return hit.result;

    let request = this.pending.get(id);

    if (!request) {
      request = this.load(id, resolver, usable, match, url).finally(() =>
        this.pending.delete(id),
      );

      this.pending.set(id, request);
    }

    return signal ? untilAborted(request, signal) : request;
  }

  private async load(
    id: string,
    resolver: LinkPreviewResolver,
    mcp: LinkPreviewMcp | undefined,
    match: LinkPreviewMatch,
    url: string,
  ): Promise<LinkPreviewResult> {
    let outcome: ResolverOutcome;

    // The timeout covers the whole fetch: the MCP service waits for a server that is still connecting without it.
    const timeout = AbortSignal.timeout(this.timeoutMs);

    try {
      outcome = await untilAborted(
        resolver.fetch(mcp, {...match, url}, timeout),
        timeout,
      );
    } catch (err) {
      outcome = {
        state: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }

    // A sign-in that ran out during the call gets no card either, as if the app had been signed out already; nor
    // does an item with no way to read it.
    if (outcome.state === 'needs-auth' || outcome.state === 'unsupported')
      return {state: 'unsupported'};

    const result: LinkPreviewResult =
      outcome.state === 'ok' ? outcome : {...outcome, ...match};

    // Only answers are kept: a sign-in or a server that failed once can come right on the next hover.
    if (result.state === 'ok' || result.state === 'not-found') {
      this.cache.delete(id);
      this.cache.set(id, {at: this.now(), result});
      if (this.cache.size > MAX_ENTRIES)
        this.cache.delete(this.cache.keys().next().value as string);
    }

    return result;
  }
}

function untilAborted<T>(request: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);

  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, {once: true});
    request
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
