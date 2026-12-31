// Text objects for the Vim mod. A command finds the cursor as the page's selection and leaves the object selected
// there; Vim takes it from that (the Vim mod's README, "Plugins"). The keys are in this mod's README.
//
// Each object is a list of ranges around the cursor, the smallest first. A command takes the first one; used again on
// what it selected, the next bigger one.

import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods.ts';
import {No, type Objects, OBJECTS, TEXT} from './objects.ts';
import {choose} from './pairs.ts';
import {around} from './text.ts';

declare const werk: WerkWindow;

// ---- Selecting ----

let shown: HTMLElement | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;

/** Says why nothing was selected, where Vim says such things. */
function say(text: string): void {
  clearTimeout(timer);
  shown ??= document.createElement('div');
  shown.className = 'vim-objects-note';
  shown.setAttribute('role', 'status');
  shown.textContent = text;
  werk.ui.root().append(shown);
  timer = setTimeout(() => shown?.remove(), 2000);
}

werk.ui.style(`.vim-objects-note {
  position: fixed; right: 10px; bottom: 32px; padding: 1px 7px;
  font: 11px/16px var(--font-sans); color: var(--color-ink);
  background: var(--color-surface); border: 1px solid var(--color-hairline);
  border-radius: var(--radius-xs);
}`);

werk.onStop(() => clearTimeout(timer));

const PANE = '[data-pane-content], [data-nav-region=panel]';
const OWN_CURSOR = '.monaco-editor, .ProseMirror:not([data-composer-input])';
const TRANSCRIPT = '[data-nav-region=transcript]';
const same = (a: Range, b: Range) =>
  a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
  a.compareBoundaryPoints(Range.END_TO_END, b) === 0;

const covers = (a: Range, b: Range) =>
  a.compareBoundaryPoints(Range.START_TO_START, b) <= 0 &&
  a.compareBoundaryPoints(Range.END_TO_END, b) >= 0;

/** What a command here selected, for as long as it is: a single character may as well be the cursor of `v` alone. */
let last: Range | undefined;

const forget = () => {
  const selection = getSelection();
  if (!last || !selection?.rangeCount || !same(selection.getRangeAt(0), last))
    last = undefined;
};

document.addEventListener('selectionchange', forget);
werk.onStop(() => document.removeEventListener('selectionchange', forget));

function select(object: Objects, outer: boolean): void {
  // The pane Vim works in: a code editor or document there keeps a cursor of its own, which Vim doesn't lend.
  const pane =
    around(document.activeElement, PANE) ??
    [...document.querySelectorAll('[data-pane-content]:not([inert])')].find(
      each => each.checkVisibility({visibilityProperty: true}),
    );

  if (pane?.querySelector(OWN_CURSOR) && !pane.querySelector(TRANSCRIPT))
    throw new No('Not in the code editor or documents');
  const selection = getSelection();
  if (
    !selection?.rangeCount ||
    !around(selection.getRangeAt(0).startContainer, TEXT)
  )
    throw new No('Press its Vim key with the cursor in a conversation');

  const now = selection.getRangeAt(0).cloneRange();
  const at = now.startContainer;
  // Normal mode, or `v` alone: nothing but the cursor is selected yet.
  const fresh = now.toString().length <= 1;
  const again = last !== undefined && same(last, now);
  const found = choose(object(at, outer, now), {
    now,
    fresh,
    again,
    count: Number(document.documentElement.dataset.vimCount ?? 1),
    same,
    covers,
  });

  if (!found)
    throw new No(
      fresh && !again ? 'Nothing to select here' : 'Nothing bigger here',
    );
  last = found;
  selection.setBaseAndExtent(
    found.startContainer,
    found.startOffset,
    found.endContainer,
    found.endOffset,
  );
}

for (const [id, [name, object]] of Object.entries(OBJECTS))
  for (const [which, outer] of [
    ['inner', false],
    ['around', true],
  ] as const)
    werk.commands.register({
      id: `${which}-${id}`,
      title: `Vim: select ${which} ${name}`,
      keywords: 'text object',
      run: () => {
        try {
          select(object, outer);
        } catch (err) {
          if (!(err instanceof No)) throw err;
          say(err.message);
        }
      },
    });

// The Vim mod reads these: where, the keys, a command above, and a name for its menu.
werk.ui.root().dataset.vimKeys = [
  'visual i p = inner-paragraph (Paragraph)',
  'visual i c = inner-code (Code block)',
  'visual i m = inner-message (Message)',
  'visual i s = inner-sentence (Sentence)',
  'visual i " = inner-double-quote (Double quotes)',
  "visual i ' = inner-single-quote (Single quotes)",
  'visual i ` = inner-backtick (Backticks)',
  'visual i ( = inner-paren (Round brackets)',
  'visual i ) = inner-paren (Round brackets)',
  'visual i [ = inner-square (Square brackets)',
  'visual i { = inner-curly (Curly braces)',
  'visual i < = inner-angle (Angle brackets)',
  'visual i t = inner-cell (Table cell)',
  'visual i l = inner-item (List item)',
  'visual a p = around-paragraph (Paragraph)',
  'visual a c = around-code (Code block)',
  'visual a m = around-message (Message)',
  'visual a s = around-sentence (Sentence)',
  'visual a " = around-double-quote (Double quotes)',
  "visual a ' = around-single-quote (Single quotes)",
  'visual a ` = around-backtick (Backticks)',
  'visual a ( = around-paren (Round brackets)',
  'visual a ) = around-paren (Round brackets)',
  'visual a [ = around-square (Square brackets)',
  'visual a { = around-curly (Curly braces)',
  'visual a < = around-angle (Angle brackets)',
  'visual a t = around-cell (Table cell)',
  'visual a l = around-item (List item)',
].join('\n');
