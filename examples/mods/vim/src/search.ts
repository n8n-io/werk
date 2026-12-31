// `/`: where a text says what was typed. Lower case finds any case, as with Vim's `smartcase`.

import {blockOf, textsOf} from './cursor.ts';

export interface Match {
  readonly node: Text;
  readonly offset: number;
  readonly range: Range;
}

const MATCHES = 'werk-vim-search';
/** More than this and the letters typed so far say too little to paint. */
const MOST = 2000;

/**
 * `text` to look for `query` in: lower case finds any case. Each letter stays where it was, so what is found there is
 * found in `text`: one that would take more places in lower case, such as `İ`, stays as it is.
 */
export function folded(text: string, query: string): string {
  if (query !== query.toLowerCase()) return text;
  const lower = text.toLowerCase();
  if (lower.length === text.length) return lower;

  return Array.from(text, letter => {
    const small = letter.toLowerCase();

    return small.length === letter.length ? small : letter;
  }).join('');
}

/** Every place `query` is read in `region`, in order. A match may cross a link or a bold word, not a paragraph. */
export function matchesIn(region: HTMLElement, query: string): Match[] {
  if (query === '') return [];
  let all = '';
  const parts: {node: Text; from: number}[] = [];
  let block: Element | null = null;

  for (const node of textsOf(region, 'forward')) {
    const now = blockOf(node);
    if (block !== null && now !== block) all += '\n';
    block = now;
    parts.push({node, from: all.length});
    all += node.data;
  }

  const text = folded(all, query);
  const found: Match[] = [];
  let part = 0;

  const at = (index: number) => {
    while ((parts[part + 1]?.from ?? Infinity) <= index) part++;
    const {node, from} = parts[part] as {node: Text; from: number};

    return {node, offset: Math.min(index - from, node.length)};
  };

  for (
    let index = text.indexOf(query);
    index !== -1 && found.length < MOST;
    index = text.indexOf(query, index + query.length)
  ) {
    const start = at(index);
    const end = at(index + query.length - 1);
    const range = document.createRange();
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, Math.min(end.offset + 1, end.node.length));
    found.push({...start, range});
  }

  return found;
}

export function paintMatches(ranges: readonly Range[]): void {
  if (ranges.length === 0) CSS.highlights.delete(MATCHES);
  else CSS.highlights.set(MATCHES, new Highlight(...ranges));
}
