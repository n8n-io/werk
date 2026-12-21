/** Which artifact frame a preview error came from. */
export interface PreviewErrorFrame {
  title: string;
  n: number;
  /** The page's label, when the version has several. */
  label?: string;
}

export interface PreviewErrorMessage {
  title: string;
  version: number;
  pageLabel?: string;
  error: string;
}

const PREFIX = 'The preview "';
const HEADER_TAIL_RE = / v(\d+) throws an error:$/;
const FENCE_OPEN = '\n\n```\n';
const FOOTER = '\n```\n\nFix it and show the preview again.';

/** Names an artifact's version in a fix; a queued fix with it is the one a newer error replaces. */
export function previewErrorKey(of: PreviewErrorFrame): string {
  return `"${of.title}"${of.label ? ` (${of.label})` : ''} v${of.n}`;
}

/** Formats the Fix it prompt sent to the assistant when a preview throws an error. */
export function previewErrorMessage(
  of: PreviewErrorFrame,
  error: string,
): string {
  return `The preview ${previewErrorKey(of)} throws an error:\n\n\`\`\`\n${error}\n\`\`\`\n\nFix it and show the preview again.`;
}

/**
 * Parses a preview-error fix prompt produced by `previewErrorMessage()` so the transcript can render it as a
 * structured card instead of raw Markdown. Returns null for any normal user message.
 */
export function parsePreviewErrorMessage(
  text: string,
): PreviewErrorMessage | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX) || !trimmed.endsWith(FOOTER)) return null;

  const fenceIdx = trimmed.indexOf(FENCE_OPEN);
  if (fenceIdx < 0) return null;

  const header = trimmed.slice(0, fenceIdx);
  const tailMatch = HEADER_TAIL_RE.exec(header);
  if (!tailMatch) return null;

  const version = Number(tailMatch[1]);
  const rest = header.slice(PREFIX.length, tailMatch.index);

  let title: string;
  let pageLabel: string | undefined;

  if (rest.endsWith('"')) {
    title = rest.slice(0, -1);
  } else if (rest.endsWith(')')) {
    const sep = rest.lastIndexOf('" (');
    if (sep < 0) return null;
    title = rest.slice(0, sep);
    pageLabel = rest.slice(sep + 3, -1);
    if (!pageLabel) return null;
  } else {
    return null;
  }

  if (!title) return null;

  const error = trimmed
    .slice(fenceIdx + FENCE_OPEN.length, trimmed.length - FOOTER.length)
    .trim();

  if (!error) return null;

  return {
    title,
    version,
    ...(pageLabel ? {pageLabel} : {}),
    error,
  };
}
