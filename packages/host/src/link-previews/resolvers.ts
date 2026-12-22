import type {McpService, RawToolResult} from '@n8n-werk/mcp';
import type {
  LinkPreview,
  LinkPreviewMatch,
} from '@n8n-werk/protocol/host-api/link-preview';

import {parseJsonLoose} from '../mcp-results';

/** The part of the MCP service previews use, so tests can stand in for it. */
export type LinkPreviewMcp = Pick<McpService, 'server' | 'callToolRaw'>;

/** What a resolver found; the service adds the source and key. `unsupported`: no way to read it here, so no card. */
export type ResolverOutcome =
  | {state: 'ok'; preview: LinkPreview}
  | {state: 'needs-auth'}
  | {state: 'not-found'}
  | {state: 'unsupported'}
  | {state: 'error'; error?: string};

/**
 * Reads one connector's item for a preview card from its MCP server, without a model, and maps it to the connector's
 * preview shape. Adding a connector is a matcher and preview type in the protocol's `link-preview.ts`, a resolver file
 * beside this one, and a card in the renderer.
 */
export interface LinkPreviewResolver {
  /** The MCP server's name, as the catalog registers it. */
  server: string;
  /**
   * Whether it can read items without its MCP server too (GitHub with the GitHub CLI's sign-in). It is then asked
   * while the server is off or signed out, with no `mcp`, and answers `unsupported` when it can't read them either.
   */
  standalone?: boolean;
  /** `mcp` is left out when the server can't be used: not set up, off, signed out or failed. */
  fetch(
    mcp: LinkPreviewMcp | undefined,
    target: PreviewTarget,
    signal: AbortSignal,
  ): Promise<ResolverOutcome>;
}

/** The link being previewed: what its URL matched, and the URL itself. */
export type PreviewTarget = LinkPreviewMatch & {url: string};

/**
 * How a connector reads a tool's answer. `notFound` is the server's own words for a missing item, kept narrow so a 404
 * in an item's number or key, or a missing tool, isn't kept as a missing item. `noTitle` is the error when an answer
 * can't be read.
 */
export interface AnswerReading {
  map: (raw: unknown) => LinkPreview | undefined;
  notFound: RegExp;
  noTitle: string;
}

/** A tool's answer as an outcome, read the connector's way. */
export function outcome(
  res: RawToolResult,
  {map, notFound, noTitle}: AnswerReading,
): ResolverOutcome {
  if (!res.ok) {
    if (res.needsAuth) return {state: 'needs-auth'};
    if (notFound.test(res.error ?? res.text)) return {state: 'not-found'};

    return {state: 'error', error: res.error};
  }

  const preview = map(parseJsonLoose(res.text, res.structuredContent));
  if (preview) return {state: 'ok', preview};
  // Some servers answer a missing item with an error in a successful result.
  if (notFound.test(res.text)) return {state: 'not-found'};

  return {state: 'error', error: noTitle};
}
