import {LEGACY_PREVIEW_SCHEME, PREVIEW_SCHEME} from '../constants/index.ts';
import type {
  CommentPickMessage,
  CommentPlacesMessage,
  CommentReadyMessage,
} from './comments.ts';

export {LEGACY_PREVIEW_SCHEME, PREVIEW_SCHEME};

/** Replaced by `show_page`; kept so threads that used it still show their previews. */
export const SHOW_PREVIEW = 'show_preview';

/** Path prefix the HTTP server mounts `previewHandler` at for browsers that don't have `PREVIEW_SCHEME`. */
export const PREVIEW_HTTP_PATH = '/_preview/';

/**
 * Rewrites a `werk-preview://<host>/<path>` (or legacy `rokura-preview://`) URL to the HTTP server's
 * `/_preview/<host>/<path>` path when the app runs in a normal browser. Leaves other URLs (like `data:`) alone.
 */
export const previewHttpUrl = (url: string, base = ''): string => {
  for (const scheme of [PREVIEW_SCHEME, LEGACY_PREVIEW_SCHEME]) {
    const prefix = `${scheme}://`;
    if (url.startsWith(prefix))
      return `${base}${PREVIEW_HTTP_PATH}${url.slice(prefix.length)}`;
  }

  return url;
};

/**
 * A page shown in a browser runs in a sandbox with an opaque origin, so the files it loads go without cookies. The
 * server hands each page a ticket for its own preview host instead, as the path segment after `/_preview/`:
 * `/_preview/~<ticket>/<host>/<path>`. Splits it from the rest of the path; undefined when there is none.
 */
export function splitPreviewTicket(
  rest: string,
): {ticket: string; rest: string} | undefined {
  const match = /^~([A-Za-z0-9_-]{16,64})\/(.*)$/s.exec(rest);

  return match ? {ticket: match[1]!, rest: match[2]!} : undefined;
}

/** Most versions one preview shows side by side. */
export const MAX_PREVIEW_PAGES = 6;

/** Path prefix under a preview's host that serves a page's thumbnail instead of the page. */
export const THUMB_PATH = '/__thumb__/';

/** The size pages without a fixed width are laid out, captured and shown at. */
export const DESKTOP_WIDTH = 1280;
export const DESKTOP_HEIGHT = 800;

/** The width a page written as HTML is checked at: the chat's column, where it sits as part of the reply. */
export const INLINE_WIDTH = 772;

/**
 * A page's address for a frame, telling the page what's around it: the app's light or dark mode, and whether it sits
 * in the chat (`inline`) rather than in its own tab. The design kit reads it; other pages ignore it.
 */
export const pageFrameUrl = (
  url: string,
  opts: {mode: 'light' | 'dark'; inline?: boolean},
): string => `${url}#mode=${opts.mode}${opts.inline ? '&inline' : ''}`;

/** A page of a preview: an HTML file in its folder, and the label it's chosen by. */
export interface PreviewPage {
  file: string;
  label: string;
  /** A fixed width in pixels, e.g. a sidebar's; absent shares the card's width. */
  width?: number;
}

function fnv1a(s: string, seed: number): string {
  let h = seed >>> 0;

  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }

  return h.toString(16).padStart(8, '0');
}

/**
 * Where a tool call's preview is saved, and part of its host. Call ids come from the model provider and may mix case,
 * which hosts don't keep, so they're hashed to 16 lowercase hex digits.
 */
export const previewKey = (callId: string): string =>
  fnv1a(callId, 0x811c9dc5) + fnv1a(callId, 0x050c5d1f);

const encodePath = (file: string): string =>
  file
    .replace(/^\.?\//, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');

export const previewUrl = (
  threadId: string,
  callId: string,
  file: string,
): string =>
  `${PREVIEW_SCHEME}://${threadId.toLowerCase()}.${previewKey(callId)}/${encodePath(file)}`;

/** The host that serves the canvas kit's shared files (Mermaid, the font), bundled with the app, to every page. */
export const KIT_HOST = 'kit';

export const kitUrl = (file: string): string =>
  `${PREVIEW_SCHEME}://${KIT_HOST}/${file}`;

/** The host part that serves a thread's attached files instead of a preview. */
export const ATTACHMENT_KEY = 'attachments';

/** How the app shows a file itself, rather than handing it to another app. */
export type FileViewKind = 'page' | 'pdf' | 'video' | 'audio' | 'svg' | 'text';

/**
 * Files the app shows in its own viewer, by extension, and the type each is served as. Pages, PDFs, media and SVGs are
 * served on the preview scheme; text is read and shown by the app.
 */
const VIEWED_FILES: Record<string, {kind: FileViewKind; type: string}> = {
  '.html': {kind: 'page', type: 'text/html; charset=utf-8'},
  '.htm': {kind: 'page', type: 'text/html; charset=utf-8'},
  '.pdf': {kind: 'pdf', type: 'application/pdf'},
  '.mp4': {kind: 'video', type: 'video/mp4'},
  '.m4v': {kind: 'video', type: 'video/mp4'},
  // QuickTime files are nearly always H.264 in an MP4-like container, which Chromium plays when it's told it's MP4.
  '.mov': {kind: 'video', type: 'video/mp4'},
  '.webm': {kind: 'video', type: 'video/webm'},
  '.mp3': {kind: 'audio', type: 'audio/mpeg'},
  '.wav': {kind: 'audio', type: 'audio/wav'},
  '.m4a': {kind: 'audio', type: 'audio/mp4'},
  '.aac': {kind: 'audio', type: 'audio/aac'},
  '.ogg': {kind: 'audio', type: 'audio/ogg'},
  '.flac': {kind: 'audio', type: 'audio/flac'},
  '.svg': {kind: 'svg', type: 'image/svg+xml'},
  '.txt': {kind: 'text', type: 'text/plain; charset=utf-8'},
  '.md': {kind: 'text', type: 'text/markdown; charset=utf-8'},
  '.markdown': {kind: 'text', type: 'text/markdown; charset=utf-8'},
  '.csv': {kind: 'text', type: 'text/csv; charset=utf-8'},
  '.json': {kind: 'text', type: 'application/json; charset=utf-8'},
};

/** How the app shows a file of this name itself, and what it's served as; undefined for anything else. */
export function fileView(
  name: string,
): {kind: FileViewKind; type: string} | undefined {
  const dot = name.lastIndexOf('.');

  return dot < 0 ? undefined : VIEWED_FILES[name.slice(dot).toLowerCase()];
}

const BROWSER_IMAGES: ReadonlySet<string> = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.avif',
  '.ico',
  '.bmp',
]);

/** Whether a browser renders a file of this name itself (HTML, PDF, images, SVG, video, audio), rather than plain code. */
export function canOpenInBrowser(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot < 0) return false;
  const ext = name.slice(dot).toLowerCase();
  if (BROWSER_IMAGES.has(ext)) return true;
  const view = VIEWED_FILES[ext];

  return view !== undefined && view.kind !== 'text';
}

/** An attached file the app shows itself (see fileView): HTML sandboxed with no network, like a preview. */
export const attachmentUrl = (threadId: string, id: string): string =>
  `${PREVIEW_SCHEME}://${threadId.toLowerCase()}.${ATTACHMENT_KEY}/${encodeURIComponent(id)}`;

/** A PNG of the page as it first renders, made the first time it's asked for. */
export const previewThumbUrl = (
  threadId: string,
  callId: string,
  page: PreviewPage,
): string =>
  `${PREVIEW_SCHEME}://${threadId.toLowerCase()}.${previewKey(callId)}${THUMB_PATH}${encodePath(page.file)}?w=${page.width ?? DESKTOP_WIDTH}`;

/**
 * A show_page (or older show_preview or show_canvas) call's pages, read from its input as the transcript stored it. `group` ties iterations of one
 * exploration together: the call's own group, or else its title.
 */
export function previewPages(input: unknown): {
  title: string;
  group: string;
  pages: PreviewPage[];
  /** Written as HTML on the design kit, so it's shown in the chat itself; a built folder gets a card. */
  inline: boolean;
} {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<
    string,
    unknown
  >;

  const title = typeof raw.title === 'string' && raw.title ? raw.title : 'Page';

  const group =
    typeof raw.group === 'string' && raw.group.trim()
      ? raw.group.trim()
      : title;

  const pages = Array.isArray(raw.pages)
    ? raw.pages.flatMap((p): PreviewPage[] => {
        if (!p || typeof p !== 'object') return [];
        const {file, label, width} = p as Record<string, unknown>;
        if (typeof file !== 'string' || typeof label !== 'string') return [];

        return [{file, label, ...(typeof width === 'number' ? {width} : {})}];
      })
    : [];

  return {
    title,
    group,
    pages: pages.length ? pages : [{file: 'index.html', label: title}],
    inline: typeof raw.html === 'string',
  };
}

export type PreviewMessageSource =
  | typeof PREVIEW_SCHEME
  | typeof LEGACY_PREVIEW_SCHEME;

/** Matches `postMessage` sources from current pages (`werk-preview`) and pages saved before the rename. */
export const isPreviewMessageSource = (
  source: unknown,
): source is PreviewMessageSource =>
  source === PREVIEW_SCHEME || source === LEGACY_PREVIEW_SCHEME;

/** What a preview's page posts to the window that shows it. */
export type PreviewMessage =
  | {source: PreviewMessageSource; type: 'height'; height: number}
  | {source: PreviewMessageSource; type: 'error'; message: string}
  /** Escape pressed in the page, which didn't handle it. */
  | {source: PreviewMessageSource; type: 'escape'}
  /** Cmd+S (Ctrl+S elsewhere) pressed in the page: save it. */
  | {source: PreviewMessageSource; type: 'save'}
  /** Cmd/Ctrl +, -, 0 or pinch-to-zoom inside the page. */
  | {source: PreviewMessageSource; type: 'zoom'; dir: 'in' | 'out' | 'reset'}
  /** A right-click the page didn't handle, at a point in the page's own viewport. */
  | {source: PreviewMessageSource; type: 'contextmenu'; x: number; y: number}
  /** The page asks the app to show a project file, as "path" or "path:line". */
  | {source: PreviewMessageSource; type: 'open-file'; path: string}
  /** The page starts a question: text for the composer, which the user finishes and sends. */
  | {source: PreviewMessageSource; type: 'ask'; text: string}
  /** Comment mode: the page has loaded, the user clicked it to pin a comment, or it reports where the pins are. */
  | ({source: PreviewMessageSource} & CommentReadyMessage)
  | ({source: PreviewMessageSource} & CommentPickMessage)
  | ({source: PreviewMessageSource} & CommentPlacesMessage);
