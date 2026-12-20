/**
 * Something named with `@` in a message: a file or folder of the project, a thread, a bot, a connected app or a
 * project. In the text that's sent and stored it's a markdown link, `[@label](target)`, which the agent reads as it is
 * (a file's path, or a `loop://` address naming a thread, bot, app or project by id) and the transcript draws as a chip
 * again.
 */
import {LOOP_SCHEME_PREFIX} from '@n8n-werk/protocol/constants';

export type MentionKind =
  | 'file'
  | 'folder'
  | 'thread'
  | 'bot'
  | 'app'
  | 'project';

export interface Mention {
  kind: MentionKind;
  /** A file's path from the project's folder (a folder's ends in `/`), or the thing's `loop://kind/id` address. */
  target: string;
  /** The name it shows by, without the `@`. */
  label: string;
}

/** The kinds a `loop://` address names. */
const LOOP_KINDS = ['thread', 'bot', 'app', 'project'] as const;
type LoopKind = (typeof LOOP_KINDS)[number];

const LOOP_RE = /^(?:werk|loop):\/\/(thread|bot|app|project)\/(.+)$/;

/** The `loop://` address of a thread, bot, app (by name) or project. */
export const loopTarget = (kind: LoopKind, id: string) =>
  `${LOOP_SCHEME_PREFIX}${kind}/${encodeURIComponent(id)}`;

/** The id a `loop://` target names, or undefined for a file's path. */
export function targetId(target: string): string | undefined {
  const m = LOOP_RE.exec(target);
  if (!m?.[2]) return undefined;

  try {
    return decodeURIComponent(m[2]);
  } catch {
    return m[2];
  }
}

/** What a target names: its kind comes from its address, or for a path from its trailing `/`. */
export function kindOf(target: string): MentionKind {
  const m = LOOP_RE.exec(target);
  if (m) return m[1] as LoopKind;

  return target.endsWith('/') ? 'folder' : 'file';
}

/** Brackets and parentheses would end the link early; a label never needs them. */
const cleanLabel = (label: string) =>
  label.replace(/[[\]\n]/g, ' ').trim() || 'untitled';

/** The mention as it's sent and stored. */
export const mentionText = (m: Mention) =>
  `[@${cleanLabel(m.label)}](${m.target.replace(/[\s()]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)})`;

/**
 * A mention in text. The target is a `loop://` address or a relative path (no scheme, no spaces), so a markdown link the
 * user wrote to a web page stays a link.
 */
export const MENTION_RE =
  /\[@([^\]\n]{1,200})\]\(((?:(?:werk|loop):\/\/(?:thread|bot|app|project)\/[^\s()]+)|(?![a-z][a-z0-9+.-]*:)[^\s()]{1,1000})\)/g;

/** The mention a match of MENTION_RE stands for. */
export function mentionOf(match: RegExpMatchArray): Mention {
  const target = match[2]!;

  return {kind: kindOf(target), target, label: match[1]!};
}

/** A folder by its last two parts, which tell same-named files apart: `…/features/composer`. */
export function shortDir(dir: string): string {
  const parts = dir.split('/').filter(Boolean);

  return parts.length > 2 ? `…/${parts.slice(-2).join('/')}` : parts.join('/');
}

/** The mention for a file or folder path from the project's folder. */
export function pathMention(path: string, folder = false): Mention {
  const clean = path.replace(/\/+$/, '');

  return {
    kind: folder ? 'folder' : 'file',
    target: folder ? `${clean}/` : clean,
    label: clean.slice(clean.lastIndexOf('/') + 1),
  };
}

/** What picking a mention tells the agent, shown under the list for the highlighted row. */
export function mentionDoes(m: Mention): string {
  switch (m.kind) {
    case 'file':
      return `Points the agent at ${m.target}.`;
    case 'folder':
      return `Points the agent at ${m.target} to look in.`;
    case 'thread':
      return `Tags the thread “${m.label}”.`;
    case 'bot':
      return `Names ${m.label}: say what to hand it, and the agent passes it on.`;
    case 'app':
      return `Points the agent at ${m.label}'s tools for this message.`;
    case 'project':
      return `Links ${m.label}. Say what to do with it, or the agent decides from the message.`;
  }
}
