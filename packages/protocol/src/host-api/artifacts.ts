import {SHOW_CANVAS, SHOW_PAGE} from './canvas.ts';
import {SHOW_CODE_GUIDE} from './code-guide.ts';
import {SHOW_PREVIEW} from './preview.ts';

/**
 * Artifacts are views beside the conversation: pages the agent showed (drawn canvases and built prototypes alike),
 * saved code guides, files and browsers. Presentation tools group their saved output into versions by `group`. Pages
 * use preview.ts; code guides keep source snapshots and line-linked guidance. Each kind has its own label and icon.
 */
export type ArtifactKind =
  | 'page'
  | 'code-guide'
  | 'file'
  | 'browser'
  | 'explorer'
  | 'command';

/**
 * What users call each kind. A file is one of the project's own files the user opened from the transcript; a browser
 * is a tab of the app's built-in browser, opened by the user or the agent; the explorer browses the project's files;
 * a command is a shell command's output, full size.
 */
export const ARTIFACT_KIND_LABEL: Record<ArtifactKind, string> = {
  page: 'Page',
  'code-guide': 'Code guide',
  file: 'File',
  browser: 'Browser',
  explorer: 'Files',
  command: 'Command',
};

/**
 * A project file read to show in a tab: text (Markdown, code, anything readable), an HTML page served sandboxed like a
 * preview, an image as a data URL, a PDF, video or audio file served for Chromium to show, or a file too big or binary
 * to show.
 */
/** `folder` is the name of the project folder the file is in, `relative` its path there; never a host path. */
export type FileArtifact = {relative: string; folder: string} & (
  | {type: 'text'; text: string}
  | {type: 'html'; url: string}
  | {type: 'image'; url: string}
  | {type: 'pdf'; url: string}
  | {type: 'video'; url: string}
  | {type: 'audio'; url: string}
  | {
      type: 'unsupported';
      reason: string;
      /** The path is a folder. */
      dir?: true;
    }
);

/** One entry of a project folder, as the file explorer lists it. */
export interface DirEntry {
  name: string;
  dir: boolean;
}

/** A line that matched a code search: path as "folder-name/rest", 1-based line, the line's text (trimmed). */
export interface CodeMatch {
  path: string;
  line: number;
  text: string;
}

/** An artifact another thread showed: its newest version, for listing and opening it there. */
export interface ThreadArtifact {
  threadId: string;
  threadTitle: string;
  group: string;
  title: string;
  kind: ArtifactKind;
  versions: number;
  /** When the thread was last updated, newest first in lists. */
  updatedAt: number;
}

const KINDS: ReadonlyMap<string, ArtifactKind> = new Map([
  [SHOW_PAGE, 'page'],
  // Older threads' tools, before they became show_page.
  [SHOW_PREVIEW, 'page'],
  [SHOW_CANVAS, 'page'],
  [SHOW_CODE_GUIDE, 'code-guide'],
]);

/** Tools whose successful calls are artifacts. */
export const ARTIFACT_TOOLS: ReadonlySet<string> = new Set(KINDS.keys());

/** The kind of artifact a tool makes, or undefined for any other tool. */
export const artifactKind = (tool: string): ArtifactKind | undefined =>
  KINDS.get(tool);
