import type {MouseEvent} from 'react';

export function transcriptLink(event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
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
    const target = linkTarget();
    if (target !== 'system') return {url: link.href, target};
  }
}

const STORAGE_KEY = 'rokura:open-links-in-loop';
export type LinkTarget = 'system' | 'tab' | 'side';
let fallback: LinkTarget = 'system';

export function linkTarget(): LinkTarget {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'true') return 'tab';

    return value === 'side' || value === 'tab' ? value : 'system';
  } catch {
    return fallback;
  }
}

export function setLinkTarget(target: LinkTarget): void {
  fallback = target;

  try {
    localStorage.setItem(STORAGE_KEY, target);
  } catch {
    // Keep the choice for this session when storage is unavailable.
  }
}
