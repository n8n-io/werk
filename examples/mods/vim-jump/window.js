// @ts-check
/// <reference path="../.types/werk.d.ts" />

// Jump to anything in sight, as flash.nvim does: `s`, two letters, then the letter on the place you want to be.
// A motion for the Vim mod, which lends its cursor as the page's selection (its README, "Plugins"):
//
//   text s = werk:mod:vim-jump/jump (Jump)

const LETTERS = 'asdfghjklqwertyuiopzxcvbnm';
/** As many as two letters can label. */
const MOST = LETTERS.length ** 2;
/** What a match doesn't reach across. */
const BLOCKS = 'p, li, pre, h1, h2, h3, h4, h5, h6, td, th, div';

/** @typedef {{node: Text, offset: number, to: {node: Text, offset: number}, range: Range, label: string, tag?: HTMLElement}} Place */

// The labels look like the Vim mod's link hints.
werk.ui.style(`
.vim-jump-label{position:fixed;padding:0 4px;font:700 11px/15px var(--font-mono);text-transform:uppercase;color:var(--color-surface);background:var(--color-ink);border-radius:var(--radius-xs);box-shadow:var(--shadow-sm)}
.vim-jump-label[hidden]{display:none}
.vim-jump-note{position:fixed;right:10px;bottom:30px;padding:1px 7px;font:11px/16px var(--font-mono);color:var(--color-ink);background:var(--color-surface);border:1px solid var(--color-hairline);border-radius:var(--radius-xs)}
.vim-jump-keys{position:fixed;width:0;height:0;outline:none}
::highlight(vim-jump){background-color:color-mix(in srgb, var(--color-warning-ink) 35%, transparent)}`);

/** `count` labels, none the start of another: one letter for the first places, two for the rest. @param {number} count */
function labelsFor(count) {
  count = Math.min(count, MOST);
  const prefixes = Math.max(0, Math.ceil((count - 26) / 25));
  const single = LETTERS.slice(0, 26 - prefixes);
  const double = Array.from(LETTERS.slice(26 - prefixes)).flatMap(first =>
    [...LETTERS].map(second => first + second),
  );

  return [...single, ...double].slice(0, count);
}

/** `text` in lower case, each letter where it was: one that would take more places, such as `İ`, stays. @param {string} text */
function lowered(text) {
  const lower = text.toLowerCase();

  return lower.length === text.length
    ? lower
    : Array.from(text, letter => {
        const small = letter.toLowerCase();

        return small.length === letter.length ? small : letter;
      }).join('');
}

/** Where `query` is in `text`. Lower case finds any case, as Vim's search does. @param {string} text @param {string} query */
function placesOf(text, query) {
  const read = query === query.toLowerCase() ? lowered(text) : text;
  const found = [];

  for (
    let at = read.indexOf(query);
    at !== -1;
    at = read.indexOf(query, at + query.length)
  )
    found.push(at);

  return found;
}

/** The box of one character. @param {Node} node @param {number} offset */
function boxOf(node, offset) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, offset + 1);

  return range.getBoundingClientRect();
}

/** Whether a reader sees that character: on screen, not covered, not hidden. @param {Text} node @param {number} offset */
function seen(node, offset) {
  const parent = node.parentElement;
  const box = boxOf(node, offset);
  if (!parent || !box.width || !box.height) return false;
  const top = document.elementFromPoint(
    box.left + box.width / 2,
    box.top + box.height / 2,
  );

  return (
    top !== null &&
    parent.contains(top) &&
    parent.checkVisibility({opacityProperty: true}) &&
    !parent.closest('time, [aria-hidden=true]') &&
    // What the Vim cursor may not stand on either.
    (parent.closest('button') !== null ||
      getComputedStyle(parent).webkitUserSelect !== 'none')
  );
}

/** Every place `query` is in sight in `region`. @param {Element} region @param {string} query */
function inSight(region, query) {
  /** @type {Place[]} */
  const found = [];
  /** The text of one block, and where in it each of its nodes begins. */
  let text = '';
  /** @type {{from: number, node: Text}[]} */
  let parts = [];
  /** @type {Element | null} */
  let block = null;

  const point = (/** @type {number} */ at) => {
    const {from, node} = /** @type {{from: number, node: Text}} */ (
      parts.findLast(part => part.from <= at)
    );

    return {node, offset: at - from};
  };

  const read = () => {
    for (const at of placesOf(text, query)) {
      const start = point(at);
      if (!seen(start.node, start.offset)) continue;
      const end = point(at + query.length - 1);
      const range = document.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset + 1);
      const to = {node: end.node, offset: end.offset + 1};
      found.push({...start, to, range, label: ''});
    }

    text = '';
    parts = [];
  };

  const walker = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);

  while (walker.nextNode()) {
    const node = /** @type {Text} */ (walker.currentNode);
    const parent = /** @type {Element} */ (node.parentElement);
    const now = parent.closest(BLOCKS);
    if (now !== block) read();
    block = now;
    parts.push({from: text.length, node});
    // Outside code a line break is drawn as a space.
    text += parent.closest('pre') ? node.data : node.data.replace(/\s/g, ' ');
  }

  read();

  return found;
}

/** The conversation of the pane the Vim cursor is in. */
function conversation() {
  const pane =
    document.activeElement?.closest('[data-pane-content]') ??
    [...document.querySelectorAll('[data-pane-content]:not([inert])')].find(
      each => each.checkVisibility(),
    );

  const region = pane?.querySelector('[data-nav-region=transcript]');

  return pane && region?.checkVisibility() ? {pane, region} : undefined;
}

const note = document.createElement('div');
note.className = 'vim-jump-note';
note.setAttribute('role', 'status');
let noteTimer = 0;

/** @param {string} text */
function say(text, ms = 1600) {
  clearTimeout(noteTimer);
  note.textContent = text;
  werk.ui.root().append(note);
  if (ms) noteTimer = window.setTimeout(() => note.remove(), ms);
}

/** Ends the jump under way. @type {(() => void) | undefined} */
let giveUp;

function jump() {
  giveUp?.();
  const at = conversation();
  if (!at)
    return say('Jump works in a conversation, not in files or documents');
  const {pane, region} = at;
  const cursor = getSelection();
  const from = cursor?.focusNode;
  const here =
    from instanceof Text && cursor && from.length > cursor.focusOffset
      ? boxOf(from, cursor.focusOffset)
      : region.getBoundingClientRect();

  // Vim gets no key while the keyboard is in another mod's element. It is in the pane, so Vim's cursor stays there.
  const back = werk.focus.save();
  const keys = document.createElement('div');
  keys.dataset.werkMod = werk.mod.id;
  keys.className = 'vim-jump-keys';
  keys.tabIndex = -1;
  keys.setAttribute('aria-label', 'Jump');
  pane.append(keys);
  keys.focus({preventScroll: true});

  let query = '';
  let typed = '';
  let frame = 0;
  /** @type {Place[]} */
  let places = [];

  const close = (restore = true) => {
    giveUp = undefined;
    keys.onblur = null;
    cancelAnimationFrame(frame);
    CSS.highlights.delete('vim-jump');
    for (const {tag} of places) tag?.remove();
    note.remove();
    if (restore) back();
    keys.remove();
  };

  /** @param {Place} to */
  const go = to => {
    close();
    if (!to.node.isConnected) return say('Jump: that text changed');
    // A button pressed before would keep the keyboard, and Enter would press it again.
    if (document.activeElement?.matches('button, a[href], [role=button]'))
      werk.focus.set('transcript');
    // In visual mode Vim takes this as the other end of the selection.
    getSelection()?.collapse(to.node, to.offset);
    document.dispatchEvent(new Event('vim-follow'));
  };

  // After the match, and again each frame: an answer streaming in moves the text.
  const place = () => {
    const view = region.getBoundingClientRect();

    for (const {node, offset, to, range, label, tag} of places) {
      if (!tag) continue;

      // Text written again, as an answer's is while it streams in, takes a range back to its start.
      if (
        range.collapsed &&
        node.length > offset &&
        to.node.length >= to.offset
      ) {
        range.setStart(node, offset);
        range.setEnd(to.node, to.offset);
      }

      const box = range.collapsed
        ? undefined
        : [...range.getClientRects()].at(-1);

      tag.hidden =
        !box ||
        !label.startsWith(typed) ||
        box.bottom < view.top ||
        box.top > view.bottom;

      if (!box) continue;
      tag.style.left = `${box.right}px`;
      tag.style.top = `${box.top + (box.height - 15) / 2}px`;
    }

    frame = requestAnimationFrame(place);
  };

  const search = () => {
    const away = (/** @type {Place} */ each) => {
      const box = each.range.getBoundingClientRect();

      return Math.hypot(box.left - here.left, box.top - here.top);
    };

    // The nearest get the single letters, and those past the last label none, nor any colour.
    places = inSight(region, query)
      .sort((a, b) => away(a) - away(b))
      .slice(0, MOST);

    const [only] = places;

    if (!only) {
      close();

      return say(`No “${query}” in sight`);
    }

    if (places.length === 1) return go(only);

    for (const [i, label] of labelsFor(places.length).entries()) {
      const each = /** @type {Place} */ (places[i]);
      each.label = label;
      each.tag = document.createElement('span');
      each.tag.className = 'vim-jump-label';
      each.tag.textContent = label;
      werk.ui.root().append(each.tag);
    }

    CSS.highlights.set(
      'vim-jump',
      new Highlight(...places.map(each => each.range)),
    );

    place();
  };

  keys.onkeydown = event => {
    if (/^(Shift|Control|Alt|Meta|CapsLock|Dead)$/.test(event.key)) return;
    // A shortcut ends the jump and is left to do its own.
    if (event.metaKey || (event.ctrlKey && !event.altKey)) return close();
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || event.isComposing) return;
    // Esc, or any key that types nothing.
    if (event.key.length !== 1) return close();

    if (query.length < 2) {
      query += event.key;
      say(`jump: ${query}`, 0);
      if (query.length === 2) search();

      return;
    }

    typed += event.key.toLowerCase();
    const to = places.find(each => each.label === typed);
    if (to) return go(to);
    if (!places.some(each => each.label.startsWith(typed))) close();
  };

  // A click or a dialog took the keyboard.
  keys.onblur = () => close(false);
  giveUp = close;
  say('jump:', 0);
}

werk.commands.register({
  id: 'jump',
  title: 'Vim: jump to two letters',
  keywords: 'flash hop leap sneak motion',
  run: jump,
});

// The Vim mod reads these: where, the keys, a command above, and a name for its menu.
werk.ui.root().dataset.vimKeys = 'text s = jump (Jump)';

werk.onStop(() => {
  giveUp?.();
  clearTimeout(noteTimer);
});
