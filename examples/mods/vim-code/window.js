// @ts-check
/// <reference path="../.types/werk.d.ts" />

// Motions for the Vim mod. In a conversation or a document it finds the cursor as the page's selection, in the code
// editor as that of a text field with the file, and goes where a command leaves it (the Vim mod's README, "Plugins").

const count = () => Number(document.documentElement.dataset.vimCount ?? 1);

/** Shown where Vim shows its own notes. @param {string} why */
const say = why =>
  document.dispatchEvent(new CustomEvent('vim-note', {detail: why}));

/** The `count`th of those ahead, else the last. @template T @param {T[]} ahead */
const pick = ahead => {
  if (ahead.length === 0) say('No more code blocks this way');

  return ahead[count() - 1] ?? ahead.at(-1);
};

// ---- On the page: a block is a <pre> ----

/** The code blocks of the text the cursor is in, as they stand on the page. @param {Node} at */
const blocks = at => {
  const text = (at instanceof Element ? at : at.parentElement)?.closest(
    '[data-nav-region=transcript], [data-pane-content]',
  );

  // Not one that is folded away or has nothing to stand on.
  return [...(text?.querySelectorAll('pre') ?? [])].filter(
    block => block.checkVisibility() && edge(block),
  );
};

/** The first or last piece of text in it with something to read. @param {Element} block */
const edge = (block, last = false) => {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let found = null;

  while (walker.nextNode())
    if (/\S/.test(walker.currentNode.nodeValue ?? '')) {
      found = walker.currentNode;
      if (!last) break;
    }

  return found;
};

/** @param {1 | -1} way */
const go = way => {
  const file = fileShown();
  if (file) return goInFile(file, way);
  const cursor = getSelection();
  const at = cursor?.focusNode;
  if (!cursor || !at) return say('No text here to move in');
  const AFTER = Node.DOCUMENT_POSITION_FOLLOWING;

  const ahead = blocks(at).filter(block => {
    if (block.contains(at)) return false;

    return Boolean(at.compareDocumentPosition(block) & AFTER) === way > 0;
  });

  const to = pick(way > 0 ? ahead : ahead.reverse());
  const start = to && edge(to);
  if (start) cursor.collapse(start, 0);
};

const select = () => {
  const file = fileShown();
  if (file) return selectInFile(file);
  const cursor = getSelection();
  const at = cursor?.focusNode;
  const block = at && blocks(at).find(b => b.contains(at));
  const [start, end] = block ? [edge(block), edge(block, true)] : [];
  if (cursor && start && end)
    cursor.setBaseAndExtent(start, 0, end, end.nodeValue?.length ?? 0);
  else say('The cursor is in no code block');
};

// ---- In the code editor: a block is a part of the text ----

/** The file Vim lends while a key runs a command, if the cursor is in one. @returns {HTMLTextAreaElement | null} */
const fileShown = () => document.querySelector('textarea[data-vim-file]');

/** In Markdown, what is between two fences. */
const FENCED =
  /^[ \t]*(`{3,}|~{3,})[^`\n]*\n([\s\S]*?)(?:\n|^)[ \t]*\1[`~]*[ \t]*$/dgm;

/** In code, a function, a class or the like: from a line with no indent to the empty line before the next one. */
const PART = /^\S.*(?:\n[ \t]*\S.*|(?:\n[ \t]*)+\n[ \t]+\S.*)*/dgm;

/** Where each block starts and ends. @param {HTMLTextAreaElement} file */
const blocksIn = file => {
  const markdown = /^(markdown|mdx)$/.test(file.dataset.vimFile ?? '');

  return [...file.value.matchAll(markdown ? FENCED : PART)].map(
    ({indices}) => indices?.[markdown ? 2 : 0] ?? [0, 0],
  );
};

/** The cursor: the end of the selection that moves. @param {HTMLTextAreaElement} file */
const cursorIn = ({selectionStart, selectionEnd, selectionDirection}) =>
  selectionDirection === 'backward'
    ? selectionStart
    : Math.max(selectionStart, selectionEnd - 1);

/** @param {HTMLTextAreaElement} file @param {1 | -1} way */
const goInFile = (file, way) => {
  const at = cursorIn(file);
  const ahead = blocksIn(file).filter(([start, end]) =>
    // An empty block the cursor is on is neither.
    way > 0 ? start > at : start < at && end <= at,
  );

  const to = pick(way > 0 ? ahead : ahead.reverse());
  if (to) file.setSelectionRange(to[0], to[0]);
};

/** @param {HTMLTextAreaElement} file */
const selectInFile = file => {
  const at = cursorIn(file);
  const block = blocksIn(file).find(([start, end]) => start <= at && at < end);
  if (block) file.setSelectionRange(...block);
  else say('The cursor is in no code block');
};

werk.commands.register({
  id: 'next',
  title: 'Vim: next code block',
  run: () => go(1),
});

werk.commands.register({
  id: 'previous',
  title: 'Vim: previous code block',
  run: () => go(-1),
});

werk.commands.register({
  id: 'select',
  title: 'Vim: select the code block',
  run: select,
});

// The Vim mod reads these: where, the keys, a command above, and a name for its menu.
werk.ui.root().dataset.vimKeys = `
  text ] c = next (Next code block)
  text [ c = previous (Previous code block)
  text g c = select (Select the code block)
`;
