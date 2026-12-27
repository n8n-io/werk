import {renderToStaticMarkup} from 'react-dom/server';

import type {Mention} from './mention';
import {ChipBody} from './mention-chip';
import {chipClass, chipStyle, chipTitle} from './mention-chip-style';
import type {MentionDirectory} from './mention-directory';

export const MENTION_CHIP = '[data-mention]';

let chips = 0;

/**
 * The same chip as a DOM node for the composer's editable box: not editable, so the caret skips it and one Backspace
 * takes it whole. It holds its mention as JSON, to be read back into a segment.
 */
export function mentionChipNode(
  m: Mention,
  dir: MentionDirectory,
): HTMLElement {
  // Each render numbers its SVG gradient ids from scratch; give this chip's its own, or two bots' faces would share one.
  chips += 1;
  const html = renderToStaticMarkup(<ChipBody m={m} dir={dir} />);
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(x => x[1]!);
  const escaped = ids.map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const unique = ids.length
    ? html.replace(
        new RegExp(`(?<=id="|#)(${escaped.join('|')})(?=[")])`, 'g'),
        `$1m${chips}`,
      )
    : html;

  const chip = document.createElement('span');
  chip.contentEditable = 'false';
  chip.dir = 'ltr';
  chip.dataset.mention = JSON.stringify(m);
  chip.title = chipTitle(m);
  chip.className = chipClass;
  Object.assign(chip.style, chipStyle(m, dir));
  chip.innerHTML = unique;

  return chip;
}

/** The mention a chip node holds, if it's one. */
export function mentionOfNode(node: HTMLElement): Mention | undefined {
  const raw = node.dataset.mention;
  if (!raw) return undefined;

  try {
    const m = JSON.parse(raw) as Mention;

    return typeof m.target === 'string' && typeof m.label === 'string'
      ? m
      : undefined;
  } catch {
    return undefined;
  }
}
