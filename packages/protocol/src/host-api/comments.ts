import {z} from 'zod';

/**
 * Comments on a page artifact, FigJam style: the user pins a thread to an element of the page or to a free point on
 * it, sends it to the agent at once or later, and the agent answers on the pin. Threads belong to an artifact (its
 * `group`) and one of its pages, not to a version: when a new version is shown, each pin finds its element again or
 * is listed as outdated.
 */

export const REPLY_TO_COMMENT = 'reply_to_comment';
export const LIST_COMMENTS = 'list_comments';

/** The most threads one thread keeps; old resolved ones go first. */
export const MAX_COMMENT_THREADS = 500;
export const MAX_COMMENT_TEXT = 4000;

/**
 * Where a thread is pinned. An element pin names the element by a CSS path and the start of its text, and the point
 * inside its box as fractions, so it moves with the element. A free pin is a point in the page's document, in CSS px.
 */
export const CommentAnchor = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('element'),
    selector: z.string().min(1).max(2000),
    /** The element's tag, e.g. "h2" or "img". */
    tag: z.string().max(40),
    /** The start of its text (or alt or aria-label), to find it again and to name it to the agent. */
    text: z.string().max(200),
    fx: z.number().min(0).max(1),
    fy: z.number().min(0).max(1),
  }),
  z.object({
    kind: z.literal('point'),
    x: z.number().min(-10_000).max(100_000),
    y: z.number().min(-10_000).max(1_000_000),
  }),
]);
export type CommentAnchor = z.infer<typeof CommentAnchor>;

/** One message in a thread. A user's message is `unsent` until the user sends it to the agent; the agent's are `sent`. */
export interface CommentMessage {
  id: string;
  author: 'user' | 'agent';
  text: string;
  state: 'unsent' | 'sent';
  at: number;
}

export interface CommentThread {
  id: string;
  /** Short number shown on the pin and used by the agent: #1, #2… within the thread. */
  n: number;
  /** The artifact (its `group`) and the page of it (its file) the pin is on. */
  group: string;
  page: string;
  /** The version the pin was made on. */
  version: number;
  anchor: CommentAnchor;
  status: 'open' | 'resolved';
  messages: CommentMessage[];
  createdAt: number;
}

const Text = z.string().trim().min(1).max(MAX_COMMENT_TEXT);
const ThreadId = z.string().min(1).max(100);

/** What the app asks of a thread's comments. Each returns every thread of the thread after it. */
export const CommentOp = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('add'),
    group: z.string().min(1).max(500),
    page: z.string().min(1).max(1000),
    version: z.number().int().min(1),
    anchor: CommentAnchor,
    text: Text,
  }),
  z.object({op: z.literal('reply'), id: ThreadId, text: Text}),
  z.object({
    op: z.literal('status'),
    id: ThreadId,
    status: z.enum(['open', 'resolved']),
  }),
  /** Marks the unsent messages of these threads sent, once the app has sent them. */
  z.object({
    op: z.literal('sent'),
    ids: z.array(ThreadId).max(MAX_COMMENT_THREADS),
  }),
  z.object({op: z.literal('delete'), id: ThreadId}),
]);
export type CommentOp = z.infer<typeof CommentOp>;

/** Whether a thread has messages the user has not sent to the agent yet. */
export const isUnsent = (t: CommentThread): boolean =>
  t.messages.some(m => m.state === 'unsent');

/** Whether an open thread went to the agent and has no answer yet. */
export function awaitsReply(t: CommentThread): boolean {
  const last = t.messages.at(-1);

  return (
    t.status === 'open' && last?.author === 'user' && last.state === 'sent'
  );
}

/** Where an element pin points, for the agent: `<h2> "TTL rules"`. */
export function anchorLabel(a: CommentAnchor): string {
  if (a.kind === 'point')
    return `a free pin at ${Math.round(a.x)},${Math.round(a.y)} px of the page`;
  const text = a.text.replace(/\s+/g, ' ').trim();

  return `<${a.tag}>${text ? ` "${text.length > 80 ? `${text.slice(0, 77)}...` : text}"` : ''}`;
}

/**
 * The message that takes comments to the agent: each thread's new messages, with where its pin is, on which page of
 * the artifact (its file, and its label when the version has several pages). The agent answers with
 * reply_to_comment, so the reply shows on the pin.
 */
export function commentsMessage(
  title: string,
  version: number,
  threads: readonly CommentThread[],
  page?: {file: string; label?: string},
): string {
  const parts = threads.map(t => {
    const fresh = t.messages.filter(
      m => m.author === 'user' && m.state === 'unsent',
    );

    const earlier = t.messages.length - fresh.length;
    const lines = fresh
      .map(m => `> ${m.text.replace(/\n/g, '\n> ')}`)
      .join('\n');

    const where = `on ${anchorLabel(t.anchor)}${t.anchor.kind === 'element' ? ` (selector \`${t.anchor.selector}\`)` : ''}`;
    const context =
      earlier > 0
        ? ` (reply in a thread of ${t.messages.length} messages)`
        : '';

    return `#${t.n} ${where}${t.version !== version ? `, made on v${t.version}` : ''}${context}\n${lines}`;
  });

  const which = page
    ? `, ${page.label ? `page "${page.label}", ` : ''}file \`${page.file}\``
    : '';

  return [
    `${threads.length === 1 ? 'A comment' : `${threads.length} comments`} on the page "${title}" (v${version}${which}):`,
    ...parts,
    `Answer each with ${REPLY_TO_COMMENT} (its # number). If the page must change, show a new version with show_page and say so in the reply.`,
  ].join('\n\n');
}

/** A page posts this up when the user clicks it in comment mode. x and y are in the page's viewport. */
export interface CommentPickMessage {
  type: 'comment-pick';
  anchor: CommentAnchor;
  x: number;
  y: number;
}

/**
 * A page posts where each pin it was given is now, in its viewport, after a scroll, resize or change; `found: false`
 * when the element is gone.
 */
export interface CommentPlacesMessage {
  type: 'comment-places';
  /** `hidden` when the element is there but not drawn (a closed menu or tab), so its pin is not shown. */
  places: {
    id: string;
    x: number;
    y: number;
    found: boolean;
    hidden?: boolean;
  }[];
}

/** A page posts this once it has loaded (a new frame or a reload), so the app sends it the mode and the pins again. */
export interface CommentReadyMessage {
  type: 'comment-ready';
}

/** Marks the messages the app posts down to a page's frame. */
export const COMMENT_FRAME_SOURCE = 'loop-comments';

/** What the app posts down to a page's frame: comment mode on or off, the pins to place, a pin to scroll to. */
export type CommentFrameMessage = {source: typeof COMMENT_FRAME_SOURCE} & (
  | {type: 'mode'; on: boolean}
  | {type: 'pins'; pins: {id: string; anchor: CommentAnchor}[]}
  | {type: 'reveal'; id: string}
);
