/** A place in a conversation: how it is read from the page's selection, written down and found again. */

export interface Mark {
  readonly thread: string;
  /** The thread's, when the mark was set: shown for an upper case mark. */
  readonly title: string;
  /** Which turn of the thread. */
  readonly turn: number;
  /** The line of text it's on, */
  readonly line: string;
  /** which of the equal lines in that turn, */
  readonly nth: number;
  /** and the column. */
  readonly column: number;
}

const TRANSCRIPT = '[data-nav-region=transcript]';
/** The row of the thread on screen, which stays in the page while the sidebar is hidden. */
const CURRENT = '[data-archive-row] [data-thread-row][aria-current=page]';
/** What a line of text belongs to. A code block is one, split at its line breaks. */
const BLOCK = 'p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, div';

/** The thread on screen. The window API doesn't say which it is, so the sidebar's row does. */
export function currentThread(): {id: string; title: string} | undefined {
  const button = document.querySelector(CURRENT);
  const row = button?.closest('[data-archive-row]');
  const id = row?.getAttribute('data-archive-row');
  const title = button?.querySelector('[dir=auto]') ?? button;

  return id ? {id, title: title?.textContent?.trim() ?? ''} : undefined;
}

/** The conversation on screen. */
export const transcript = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(TRANSCRIPT)].find(each =>
    each.checkVisibility(),
  );

interface Part<Node> {
  node: Node;
  /** Where in the node it begins, */
  from: number;
  /** and where in the line. */
  at: number;
  length: number;
}

interface Line<Node = Text> {
  text: string;
  /** The pieces of text nodes it's made of. */
  readonly parts: Part<Node>[];
}

/**
 * Which of `lines` has the character of `node` at `offset`, and the column there. A line without words isn't one of
 * them: from it, the line before.
 */
export function placeAt<Node>(
  lines: readonly Line<Node>[],
  node: Node,
  offset: number,
): {index: number; column: number} | undefined {
  for (let index = lines.length - 1; index >= 0; index--) {
    const part = lines[index]!.parts.findLast(
      p => p.node === node && p.from <= offset,
    );

    if (part)
      return {
        index,
        column: part.at + Math.min(offset - part.from, part.length),
      };
  }

  return undefined;
}

export function linesOf(turn: Element): Line[] {
  const lines: Line[] = [];
  const walker = document.createTreeWalker(turn, NodeFilter.SHOW_TEXT);
  let block: Element | null = null;
  let line: Line | undefined;

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    // Times and what's only for screen readers change by themselves.
    if (!parent || parent.closest('time, [aria-hidden=true]')) continue;
    const own = parent.closest('pre') ?? parent.closest(BLOCK);
    if (own !== block) line = undefined;
    block = own;
    let from = 0;

    for (const [i, piece] of node.data.split('\n').entries()) {
      if (i > 0) line = undefined;
      if (!line) lines.push((line = {text: '', parts: []}));
      line.parts.push({node, from, at: line.text.length, length: piece.length});
      line.text += piece;
      from += piece.length + 1;
    }
  }

  return lines.filter(each => each.text.trim() !== '');
}

/**
 * Which of `texts` is the marked line: the same one, or else one that begins with it, as a paragraph that went on
 * being written does. -1 when the line is gone.
 */
export function pickLine(
  texts: readonly string[],
  mark: Pick<Mark, 'line' | 'nth'>,
): number {
  const where = (fits: (text: string) => boolean) =>
    texts.flatMap((text, i) => (fits(text) ? [i] : []));

  let found = where(text => text === mark.line);
  // A short line such as `}` begins too many others.
  if (!found.length && mark.line.length >= 12)
    found = where(text => text.startsWith(mark.line));

  return found[Math.min(mark.nth, found.length - 1)] ?? -1;
}

/** The place under the cursor, which the Vim mod lends as the page's selection. */
export function here(): Mark | undefined {
  const selection = getSelection();
  const node = selection?.focusNode;
  const thread = currentThread();
  if (!selection || !(node instanceof Text) || !thread) return undefined;
  const turn = node.parentElement?.closest('[data-turn]');
  if (!turn?.closest(TRANSCRIPT) || !turn.checkVisibility()) return undefined;
  let offset = selection.focusOffset;

  // A selection ends after its last character; the cursor is on it.
  if (!selection.isCollapsed && selection.anchorNode) {
    const anchor = document.createRange();
    anchor.setStart(selection.anchorNode, selection.anchorOffset);
    if (anchor.comparePoint(node, offset) > 0) offset = Math.max(0, offset - 1);
  }

  const lines = linesOf(turn);
  const place = placeAt(lines, node, offset);
  if (!place) return undefined;
  const {text} = lines[place.index]!;

  return {
    thread: thread.id,
    title: thread.title,
    turn: Number(turn.getAttribute('data-turn')),
    line: text,
    nth: lines.slice(0, place.index).filter(each => each.text === text).length,
    column: place.column,
  };
}
