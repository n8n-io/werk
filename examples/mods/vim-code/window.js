// @ts-check
/// <reference path="../.types/werk.d.ts" />

// Motions for the Vim mod. It finds the cursor as the page's selection, and goes where a command leaves that
// (the Vim mod's README, "Plugins"). Give them keys in Settings → Mods → Vim → Your own keys:
//
//   text ] c = werk:mod:vim-code/next (Next code block)
//   text [ c = werk:mod:vim-code/previous (Previous code block)
//   text g c = werk:mod:vim-code/select (Select the code block)
//   visual ] c = werk:mod:vim-code/next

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
  const cursor = getSelection();
  const at = cursor?.focusNode;
  if (!cursor || !at) return;
  const count = Number(document.documentElement.dataset.vimCount ?? 1);
  const AFTER = Node.DOCUMENT_POSITION_FOLLOWING;

  const ahead = blocks(at).filter(block => {
    if (block.contains(at)) return false;

    return Boolean(at.compareDocumentPosition(block) & AFTER) === way > 0;
  });

  if (way < 0) ahead.reverse();
  const to = ahead[count - 1] ?? ahead.at(-1);
  const start = to && edge(to);
  if (start) cursor.collapse(start, 0);
};

const select = () => {
  const cursor = getSelection();
  const at = cursor?.focusNode;
  const block = at && blocks(at).find(b => b.contains(at));
  const [start, end] = block ? [edge(block), edge(block, true)] : [];
  if (cursor && start && end)
    cursor.setBaseAndExtent(start, 0, end, end.nodeValue?.length ?? 0);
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
