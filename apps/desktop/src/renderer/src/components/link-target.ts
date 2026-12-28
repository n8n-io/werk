import {parseScratchpadDeepLink} from '@n8n-werk/protocol';

import {kindOf, targetId} from '../features/mentions/mention';

/** What a link's right-click menu offers: the text to copy, and how the link opens, when it can. */
export interface LinkTarget {
  /** What Copy puts on the clipboard: the link's address, not its text. */
  copy: string;
  copyLabel: 'Copy link' | 'Copy email address';
  /** A web page opens in the system browser; a thread or scratchpad entry opens here. */
  open?:
    | {kind: 'web'; url: string}
    | {kind: 'thread'; id: string}
    | {kind: 'scratchpad'; padId: string; key?: string};
}

/**
 * The menu for a link in rendered Markdown, from its href. Local files get FileLink's menu instead, so this sees web,
 * mail and `loop://` links; a link within the page (`#…`) or with no address has nothing to copy, and gets no menu.
 */
export function linkTarget(href: string | undefined): LinkTarget | null {
  const url = href?.trim();
  if (!url || url.startsWith('#')) return null;

  if (/^mailto:/i.test(url)) {
    const address = url.slice('mailto:'.length).split('?')[0] ?? '';
    let decoded = address;

    try {
      decoded = decodeURIComponent(address);
    } catch {
      // A malformed escape is copied as it was written.
    }

    return decoded
      ? {copy: decoded, copyLabel: 'Copy email address'}
      : {copy: url, copyLabel: 'Copy link'};
  }

  if (kindOf(url) === 'thread') {
    const id = targetId(url);

    return {
      copy: url,
      copyLabel: 'Copy link',
      open: id ? {kind: 'thread', id} : undefined,
    };
  }

  const scratchpad = parseScratchpadDeepLink(url);

  if (scratchpad) {
    return {
      copy: url,
      copyLabel: 'Copy link',
      open: {kind: 'scratchpad', ...scratchpad},
    };
  }

  if (/^https?:\/\//i.test(url))
    return {copy: url, copyLabel: 'Copy link', open: {kind: 'web', url}};

  return {copy: url, copyLabel: 'Copy link'};
}
