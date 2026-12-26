export type LinkTarget = 'system' | 'tab' | 'side';

export interface OpenWebLinkOptions {
  /** Opened with a modifier key or the middle button, which always means the default browser. */
  modified?: boolean;
}

/** Opens a web link the user activated where "Open web links in" says. */
export type OpenWebLink = (url: string, options?: OpenWebLinkOptions) => void;

const STORAGE_KEY = 'rokura:open-links-in-loop';
let fallback: LinkTarget = 'system';

/** The user's "Open web links in" choice. */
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

/** Where one link goes: the user's choice, or the default browser when it's modified or no tab can open here. */
export const webLinkTarget = (
  canOpenTab: boolean,
  {modified = false}: OpenWebLinkOptions = {},
): LinkTarget => (canOpenTab && !modified ? linkTarget() : 'system');

/** Whether a click asks for the default browser. */
export const modifiedClick = (
  event: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>,
): boolean => event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** The address when it's a web page's: http(s), with no name or password in it. */
export function webUrl(input: unknown): string | undefined {
  if (typeof input !== 'string') return;

  try {
    const url = new URL(input.trim());
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    if (web && !url.username && !url.password) return url.href;
  } catch {
    // Not an address.
  }
}

/** The app window hands a new window's web address to the default browser; a browser opens a tab. */
export const openInSystemBrowser: OpenWebLink = url =>
  void window.open(url, '_blank', 'noopener,noreferrer');
