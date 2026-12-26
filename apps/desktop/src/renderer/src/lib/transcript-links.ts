import type {MouseEvent} from 'react';

import {linkTarget, modifiedClick} from './web-links';

/** The web page a click in the transcript opens in the app; undefined leaves the click to the browser. */
export function transcriptLink(event: MouseEvent): string | undefined {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    modifiedClick(event) ||
    !(event.target instanceof Element) ||
    // React also bubbles clicks from dialogs rendered in portals outside the transcript.
    !event.currentTarget.contains(event.target)
  )
    return;

  const link = event.target.closest('a[target="_blank"][href]:not([download])');

  if (
    link instanceof HTMLAnchorElement &&
    /^https?:\/\//i.test(link.getAttribute('href') ?? '')
  ) {
    if (linkTarget() !== 'system') return link.href;
  }
}
