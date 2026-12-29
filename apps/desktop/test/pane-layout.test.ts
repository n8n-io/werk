import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  besideChat,
  placeTab,
  CHAT,
  closeTab,
  focusFront,
  isPaneLayout,
  kept,
  leaves,
  moveTab,
  openInSplit,
  type PaneLayout,
  resizeSplit,
  resolve,
  splitTab,
} from '../src/renderer/src/features/panes/layout.ts';

const all = () => true;

/** The layout a thread with these tabs open starts with. */
const start = (...ids: string[]) => resolve(undefined, ids, null).layout;

/** The panes as drawn: each one's tabs, with the one in front in brackets. */
const drawn = (
  layout: PaneLayout | undefined,
  ids: string[],
  viewTab: string | null = null,
) =>
  resolve(layout, ids, viewTab).panes.map(p =>
    p.tabs.map(t => (t === p.front ? `[${t}]` : t)).join(' '),
  );

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9);

test('links share a right pane whether the tab arrives before or after placement', () => {
  const browser = (id: string) => id.startsWith('web');
  const first = besideChat(resolve(undefined, [], null), 'web1', browser, 0.6);
  const next = resolve(first, ['web1', 'web2'], null);
  const both = besideChat(next, 'web2', browser, 0.5);
  const shown = resolve(both, ['web1', 'web2'], 'web2');
  assert.deepEqual(drawn(both, ['web1', 'web2'], 'web2'), [
    '[chat]',
    'web1 [web2]',
  ]);

  near(shown.panes[0]!.rect.w, 0.6);
});

test('a terminal above chat does not prevent reuse of the full-height browser on the right', () => {
  const right = splitTab(start('term', 'web1'), 'web1', 'p1', 'right', all);
  const stacked = splitTab(right, 'term', 'p1', 'top', all);
  const ids = ['term', 'web1', 'web2'];
  const next = besideChat(
    resolve(stacked, ids, null),
    'web2',
    id => id.startsWith('web'),
    0.5,
  );

  assert.deepEqual(drawn(next, ids, 'web2'), [
    '[term]',
    '[chat]',
    'web1 [web2]',
  ]);
});

test('a thread starts as one pane: the chat, then its tabs in the order they opened', () => {
  const r = resolve(undefined, ['a', 'b'], null);

  assert.deepEqual(drawn(undefined, ['a', 'b']), ['[chat] a b']);
  assert.deepEqual(r.panes[0]!.rect, {x: 0, y: 0, w: 1, h: 1});
  assert.equal(r.focusTab, null);
  assert.equal(r.dividers.length, 0);
  // One pane is how every thread starts, so there's nothing to keep.
  assert.equal(kept(r.layout), undefined);
});

test('the tab the view has in front is in front of its pane, which has the focus', () => {
  const r = resolve(undefined, ['a', 'b'], 'b');

  assert.deepEqual(drawn(undefined, ['a', 'b'], 'b'), ['chat a [b]']);
  assert.equal(r.focusTab, 'b');
});

test('splitting a tab to the right gives it a pane of its own beside the one it was in', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const r = resolve(split, ['a', 'b'], 'b');

  assert.deepEqual(drawn(split, ['a', 'b'], 'b'), ['[chat] a', '[b]']);
  assert.deepEqual(r.panes[0]!.rect, {x: 0, y: 0, w: 0.5, h: 1});
  assert.deepEqual(r.panes[1]!.rect, {x: 0.5, y: 0, w: 0.5, h: 1});
  assert.equal(r.focus, r.panes[1]!.id);
  assert.equal(r.dividers.length, 1);
  assert.equal(r.dividers[0]!.dir, 'row');
  assert.equal(r.dividers[0]!.at, 0.5);
});

test('splitting down stacks, and splits nest', () => {
  let layout = splitTab(start('a', 'b', 'c'), 'b', 'p1', 'right', all);
  layout = splitTab(layout, 'c', 'p2', 'bottom', all);
  const r = resolve(layout, ['a', 'b', 'c'], null);

  assert.deepEqual(
    r.panes.map(p => p.rect),
    [
      {x: 0, y: 0, w: 0.5, h: 1},
      {x: 0.5, y: 0, w: 0.5, h: 0.5},
      {x: 0.5, y: 0.5, w: 0.5, h: 0.5},
    ],
  );

  // The line that runs through comes after the one that ends on it: drawn in this order, it's on top where they meet.
  assert.deepEqual(
    r.dividers.map(d => d.dir),
    ['column', 'row'],
  );
});

test('splitting the same way again adds a sibling rather than nesting', () => {
  let layout = splitTab(start('a', 'b'), 'a', 'p1', 'right', all);
  layout = splitTab(layout, 'b', 'p1', 'right', all);

  assert.equal(layout.root.kind, 'split');
  assert.deepEqual(leaves(layout.root), ['p1', 'p3', 'p2']);
  assert.deepEqual(
    layout.root.kind === 'split' && layout.root.sizes,
    [0.25, 0.25, 0.5],
  );
});

test("a pane's only tab can't split away from itself", () => {
  const layout = splitTab(start('a'), 'a', 'p1', 'right', all);

  assert.equal(splitTab(layout, 'a', 'p2', 'bottom', all), layout);
  assert.equal(splitTab(start(), CHAT, 'p1', 'right', all).root.kind, 'pane');
});

test('the chat moves like any tab, and stays first in its pane', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const moved = moveTab(split, CHAT, 'p2', all);
  const r = resolve(moved, ['a', 'b'], null);

  assert.deepEqual(drawn(moved, ['a', 'b']), ['[a]', '[chat] b']);
  assert.equal(r.chatPane, 'p2');
  assert.equal(r.focus, 'p2');
});

test('moving the last tab out of a pane closes the pane', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const back = moveTab(split, 'b', 'p1', all);

  assert.equal(back.root.kind, 'pane');
  assert.equal(kept(back), undefined);
  assert.deepEqual(drawn(back, ['a', 'b'], 'b'), ['chat a [b]']);
});

test('closing a tab brings its left neighbour to the front, as in a browser', () => {
  const {layout, focus} = closeTab(
    resolve(undefined, ['a', 'b', 'c'], 'b').layout,
    'b',
    all,
  );

  assert.equal(focus, 'a');
  assert.deepEqual(drawn(layout, ['a', 'c'], focus), ['chat [a] c']);
  assert.equal(closeTab(start('a'), 'a', all).focus, CHAT);
});

test("closing a pane's last tab closes the pane and returns to the one in focus before", () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  // The chat's pane had the focus, then the new one.
  const focused = resolve(
    resolve(split, ['a', 'b'], 'a').layout,
    ['a', 'b'],
    'b',
  ).layout;

  const {layout, focus} = closeTab(focused, 'b', all);

  assert.equal(layout.root.kind, 'pane');
  assert.equal(focus, 'a');
});

test('closing a tab brings forward the one beside it in the strip, which lists pinned tabs first', () => {
  // Opened as a, b, c with c pinned: the strip reads chat, c, a, b.
  const listed = (tabs: readonly string[]) => [
    ...tabs.filter(t => t === CHAT || t === 'c'),
    ...tabs.filter(t => t !== CHAT && t !== 'c'),
  ];

  const layout = resolve(undefined, ['a', 'b', 'c'], 'a').layout;

  assert.equal(closeTab(layout, 'a', all, listed).focus, 'c');
  // In the order they're kept, the chat is the one to its left.
  assert.equal(closeTab(layout, 'a', all).focus, CHAT);
});

test('a pane that loses its only open tab stays for a tab still on its way, and is not drawn', () => {
  let layout = splitTab(start('a', 'b', 't'), 'b', 'p1', 'right', all);
  layout = moveTab(layout, 't', 'p2', all);
  // After a reload the terminal `t` has yet to arrive. The chat's pane had the focus, then the one with `b`.
  const open = (id: string) => id !== 't';
  const ids = ['a', 'b'];
  const before = resolve(resolve(layout, ids, 'a').layout, ids, 'b').layout;

  const {layout: after, focus} = closeTab(before, 'b', open);

  assert.deepEqual(leaves(after.root), ['p1', 'p2']);
  assert.deepEqual(drawn(after, ['a'], 'a'), ['chat [a]']);
  // The focus goes back to a pane that's drawn.
  assert.equal(focus, 'a');
  // The terminal arrives where it was left.
  assert.deepEqual(drawn(after, ['a', 't'], 'a'), ['chat [a]', '[t]']);
  // Moved away rather than closed, the same holds.
  assert.deepEqual(leaves(moveTab(before, 'b', 'p1', open).root), ['p1', 'p2']);
});

test('closing the first tab of a pane without the chat brings the next one forward', () => {
  let layout = splitTab(start('a', 'b', 'c'), 'b', 'p1', 'right', all);
  layout = moveTab(layout, 'c', 'p2', all);
  layout = resolve(layout, ['a', 'b', 'c'], 'b').layout;

  assert.equal(closeTab(layout, 'b', all).focus, 'c');
});

test('a tab opened from the chat opens in the pane beside it', () => {
  const split = splitTab(start('a'), 'a', 'p1', 'right', all);
  const atChat = resolve(split, ['a'], null).layout;

  assert.deepEqual(drawn(atChat, ['a', 'new'], 'new'), ['[chat]', 'a [new]']);
});

test('a tab opened from another tab opens in the pane with the focus', () => {
  let layout = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  layout = resolve(layout, ['a', 'b'], 'a').layout;

  assert.deepEqual(drawn(layout, ['a', 'b', 'new'], 'new'), [
    'chat a [new]',
    '[b]',
  ]);
});

test('a tab opens in the pane it was opened for', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const atB = resolve(split, ['a', 'b'], 'b').layout;
  const r = resolve(atB, ['a', 'b', 'new'], 'b', {
    openIn: {tab: 'new', pane: 'p1'},
  });

  assert.deepEqual(
    r.panes.map(p => p.tabs),
    [[CHAT, 'a', 'new'], ['b']],
  );
});

test('a tab that opens while another is on its way to a pane goes where it would have', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const atB = resolve(split, ['a', 'b'], 'b').layout;
  const openIn = {tab: 'picked', pane: 'p1'};

  // The agent's page is there first: the pane isn't its to take.
  const first = resolve(atB, ['a', 'b', 'agent'], 'b', {openIn});

  assert.deepEqual(
    first.panes.map(p => p.tabs),
    [
      [CHAT, 'a'],
      ['b', 'agent'],
    ],
  );

  const then = resolve(first.layout, ['a', 'b', 'agent', 'picked'], 'b', {
    openIn,
  });

  assert.deepEqual(
    then.panes.map(p => p.tabs),
    [
      [CHAT, 'a', 'picked'],
      ['b', 'agent'],
    ],
  );

  // Both at once, too.
  assert.deepEqual(
    resolve(atB, ['a', 'b', 'agent', 'picked'], 'b', {openIn}).panes.map(
      p => p.tabs,
    ),
    [
      [CHAT, 'a', 'picked'],
      ['b', 'agent'],
    ],
  );
});

test('a tab opened for a pane that has gone opens where it would have', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const atB = resolve(split, ['a', 'b'], 'b').layout;
  const r = resolve(atB, ['a', 'b', 'new'], 'b', {
    openIn: {tab: 'new', pane: 'p9'},
  });

  assert.deepEqual(
    r.panes.map(p => p.tabs),
    [
      [CHAT, 'a'],
      ['b', 'new'],
    ],
  );
});

test('a tab opened for a pane whose own tabs are still on their way opens there, and the pane is drawn again', () => {
  // The chat, a terminal's pane beside it and a file's below that, which is where a new tab would open.
  let layout = splitTab(start('term', 'file'), 'term', 'p1', 'right', all);
  const termPane = resolve(layout, ['term', 'file'], 'term').focus;
  layout = splitTab(layout, 'file', termPane, 'bottom', all);
  layout = resolve(layout, ['term', 'file'], 'file').layout;
  layout = resolve(layout, ['term', 'file'], null).layout;

  // A thread just started from a new thread's page lists its terminals a moment after its layout.
  const openIn = {tab: 'picked', pane: termPane};
  const waiting = resolve(layout, ['file'], null, {openIn});

  assert.deepEqual(
    waiting.panes.map(p => p.tabs),
    [[CHAT], ['file']],
  );

  assert.ok(termPane in waiting.layout.panes);

  // Before the terminal it was opened beside.
  const first = resolve(waiting.layout, ['file', 'picked'], null, {openIn});

  assert.deepEqual(
    first.panes.map(p => [p.id, p.tabs]),
    [
      ['p1', [CHAT]],
      [termPane, ['picked']],
      [first.panes[2]!.id, ['file']],
    ],
  );

  assert.deepEqual(first.panes[1]!.rect, {x: 0.5, y: 0, w: 0.5, h: 0.5});

  // Or along with it. It was picked, so its pane shows it; the chat the view is on keeps the focus.
  const both = resolve(waiting.layout, ['file', 'term', 'picked'], null, {
    openIn,
  });

  assert.deepEqual(
    both.panes.map(p => [p.tabs, p.front]),
    [
      [[CHAT], CHAT],
      [['term', 'picked'], 'picked'],
      [['file'], 'file'],
    ],
  );

  assert.equal(both.focusTab, null);
});

test('a tab opened for the pane the view is on leaves the view what that pane shows', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const atChat = resolve(split, ['a', 'b'], null).layout;
  const r = resolve(atChat, ['a', 'b', 'picked'], null, {
    openIn: {tab: 'picked', pane: 'p1'},
  });

  assert.deepEqual(
    r.panes.map(p => [p.tabs, p.front]),
    [
      [[CHAT, 'a', 'picked'], CHAT],
      [['b'], 'b'],
    ],
  );
});

test("a tab that opens without coming to the front leaves its pane's front as it was", () => {
  const split = splitTab(start('a'), 'a', 'p1', 'right', all);
  const atChat = resolve(split, ['a'], null).layout;

  assert.deepEqual(drawn(atChat, ['a', 'new']), ['[chat]', '[a] new']);
});

test('a pane whose tabs have not arrived yet is not drawn, and comes back with them', () => {
  const split = resolve(
    splitTab(start('a', 'term'), 'term', 'p1', 'right', all),
    ['a', 'term'],
    null,
  ).layout;

  const before = resolve(split, ['a'], null);

  assert.deepEqual(
    before.panes.map(p => p.rect),
    [{x: 0, y: 0, w: 1, h: 1}],
  );

  assert.equal(before.dividers.length, 0);
  // Its place is kept.
  assert.deepEqual(before.layout, split);
  assert.deepEqual(drawn(before.layout, ['a', 'term']), ['[chat] a', '[term]']);
});

test('a tab the view names that is not open leaves the panes as they were left', () => {
  let layout = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  layout = resolve(layout, ['a', 'b'], 'a').layout;
  layout = resolve(layout, ['a', 'b'], 'b').layout;
  const r = resolve(layout, ['a', 'b'], 'gone');

  assert.deepEqual(drawn(layout, ['a', 'b'], 'gone'), ['chat [a]', '[b]']);
  assert.equal(r.focusTab, 'b');
  assert.deepEqual(r.layout, layout);
});

test('a file picked in the tree takes the place of the file tab it replaced', () => {
  const file = (id: string) => id.startsWith('file:');
  let layout = splitTab(start('file:a', 'b'), 'file:a', 'p1', 'right', all);
  layout = resolve(layout, ['file:a', 'b'], null).layout;
  const r = resolve(layout, ['b', 'file:c'], 'file:c', {swaps: file});

  assert.deepEqual(
    r.panes.map(p => [p.tabs, p.front]),
    [
      [[CHAT, 'b'], CHAT],
      [['file:c'], 'file:c'],
    ],
  );
});

test('a pane whose only file is gone goes with it', () => {
  const file = (id: string) => id.startsWith('file:');
  const layout = splitTab(start('file:a', 'b'), 'file:a', 'p1', 'right', all);
  const r = resolve(layout, ['b'], null, {swaps: file});

  assert.equal(r.layout.root.kind, 'pane');
  assert.equal(kept(r.layout), undefined);
});

test('a tab that will not come back loses its place, and a pane left with none goes', () => {
  const split = splitTab(start('a', 'term'), 'term', 'p1', 'right', all);
  // The terminal ended with the app: nothing is kept for it, and the thread is back to how every thread starts.
  const r = resolve(split, ['a'], null, {gone: id => id === 'term'});

  assert.deepEqual(
    r.panes.map(p => p.tabs),
    [[CHAT, 'a']],
  );

  assert.equal(r.layout.root.kind, 'pane');
  assert.equal(kept(r.layout), undefined);
});

test('only the tabs that will not come back are dropped: one on its way keeps its place', () => {
  let layout = splitTab(start('a', 'page', 'term'), 'page', 'p1', 'right', all);
  layout = moveTab(layout, 'term', 'p2', all);
  // The agent closed its page; the terminal hasn't been listed yet.
  const r = resolve(layout, ['a'], null, {gone: id => id === 'page'});

  assert.deepEqual(r.layout.panes.p2, {tabs: ['term'], front: 'term'});
  assert.deepEqual(drawn(r.layout, ['a']), ['[chat] a']);
  assert.deepEqual(drawn(r.layout, ['a', 'term']), ['[chat] a', '[term]']);
});

test('when the tab in front will not come back, the one beside it comes to the front', () => {
  let layout = splitTab(start('a', 'b', 'term'), 'a', 'p1', 'right', all);
  layout = moveTab(layout, 'b', 'p2', all);
  layout = moveTab(layout, 'term', 'p2', all);
  // The terminal in front of the second pane ended with the app.
  const r = resolve(layout, ['a', 'b'], null, {gone: id => id === 'term'});

  assert.deepEqual(r.layout.panes.p2, {tabs: ['a', 'b'], front: 'b'});
  assert.deepEqual(drawn(r.layout, ['a', 'b']), ['[chat]', 'a [b]']);
});

test('a tab that is open is never taken for gone', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  const r = resolve(split, ['a', 'b'], 'b', {gone: all});

  assert.deepEqual(drawn(r.layout, ['a', 'b'], 'b'), ['[chat] a', '[b]']);
  assert.deepEqual(r.layout, resolve(split, ['a', 'b'], 'b').layout);
});

test('resolving what was resolved changes nothing', () => {
  let layout = splitTab(start('a', 'b', 'c'), 'b', 'p1', 'right', all);
  layout = splitTab(layout, 'c', 'p2', 'bottom', all);

  for (const tab of [null, 'a', 'b', 'c', 'new']) {
    const ids = ['a', 'b', 'c', 'new'];
    const once = resolve(layout, ids, tab).layout;
    assert.deepEqual(resolve(once, ids, tab).layout, once);
  }
});

test('dragging a divider shares the space between its two neighbours only', () => {
  let layout = splitTab(start('a', 'b'), 'a', 'p1', 'right', all);
  layout = splitTab(layout, 'b', 'p1', 'right', all);
  const [first] = resolve(layout, ['a', 'b'], null).dividers;
  const resized = resizeSplit(layout, {...first!, share: 0.2});

  const sizes = resized.root.kind === 'split' ? resized.root.sizes : [];
  near(sizes[0]!, 0.1);
  near(sizes[1]!, 0.4);
  near(sizes[2]!, 0.5);
});

test('a divider between panes on either side of one that is not drawn resizes those two', () => {
  let layout = splitTab(start('a', 'term', 'b'), 'term', 'p1', 'right', all);
  layout = splitTab(layout, 'b', 'p2', 'right', all);
  // The middle pane's terminal hasn't arrived.
  const r = resolve(layout, ['a', 'b'], null);

  assert.equal(r.dividers.length, 1);
  assert.deepEqual([r.dividers[0]!.before, r.dividers[0]!.after], [0, 2]);
  near(r.dividers[0]!.at, 2 / 3);
});

test('a kept layout says which tab it was left on: the front of the pane last in focus', () => {
  const split = splitTab(start('a', 'b'), 'b', 'p1', 'right', all);
  // Left with a file in front of the chat, in the chat's pane.
  const onFile = resolve(split, ['a', 'b'], 'a').layout;

  assert.equal(focusFront(onFile), 'a');
  // Shown again on that tab, every pane is as it was left; told nothing, the chat's pane goes back to the chat.
  assert.deepEqual(drawn(onFile, ['a', 'b'], focusFront(onFile)), [
    'chat [a]',
    '[b]',
  ]);

  assert.deepEqual(drawn(onFile, ['a', 'b'], null), ['[chat] a', '[b]']);

  assert.equal(focusFront(resolve(split, ['a', 'b'], 'b').layout), 'b');
  assert.equal(focusFront(resolve(onFile, ['a', 'b'], null).layout), null);
  // A pane that's gone from the tree no longer counts as the last in focus.
  assert.equal(focusFront({...onFile, recent: ['p9', 'p2']}), 'b');
});

test('while the tab a thread was left on is on its way, the focus is only lent to another pane', () => {
  // A file beside the chat and a terminal `t` in its own pane, left with the terminal in focus.
  const split = splitTab(start('a', 't'), 't', 'p1', 'right', all);
  const left = resolve(split, ['a', 't'], 't').layout;

  // Shown again before the terminal is back: another pane stands in, and what's kept stays as it was left.
  const waiting = resolve(left, ['a'], 't');
  assert.equal(waiting.awaiting, true);
  assert.deepEqual(waiting.layout, left);

  const back = resolve(waiting.layout, ['a', 't'], 't');
  assert.equal(back.awaiting, false);
  assert.equal(back.focusTab, 't');

  // A tab that won't come back isn't waited for, nor one no pane has.
  const ended = resolve(left, ['a'], 't', {gone: id => id === 't'});
  assert.equal(ended.awaiting, false);
  assert.equal(resolve(left, ['a'], 'x').awaiting, false);
  assert.equal(resolve(left, ['a', 't'], null).awaiting, false);
});

test('a layout read back is checked before it is used', () => {
  const layout = splitTab(start('a'), 'a', 'p1', 'right', all);

  assert.ok(isPaneLayout(JSON.parse(JSON.stringify(layout))));
  assert.ok(!isPaneLayout({root: {kind: 'pane', id: 'p1'}, panes: {}}));
  assert.ok(!isPaneLayout({...layout, panes: {p1: layout.panes.p1}}));
  assert.ok(!isPaneLayout(null));
});

test('openInSplit places a new tab in a new pane on the requested edge and moves an existing tab', () => {
  // Brand-new tab beside a single-tab pane (only Chat open): creates a new pane to the right.
  const base = start();
  const right = openInSplit(base, 'a', 'p1', 'right', all);
  assert.deepEqual(drawn(right, ['a'], 'a'), ['[chat]', '[a]']);

  // Brand-new tab stacked below the new pane: creates a vertical split on p2.
  const down = openInSplit(right, 'b', 'p2', 'bottom', all);
  assert.deepEqual(drawn(down, ['a', 'b'], 'b'), ['[chat]', '[a]', '[b]']);

  // Already-open tab moved out of a multi-tab pane into a split.
  const two = start('a', 'b');
  const moved = openInSplit(two, 'b', 'p1', 'left', all);
  assert.deepEqual(drawn(moved, ['a', 'b'], 'b'), ['[b]', '[chat] a']);

  // Sole tab in its own pane cannot split away from itself.
  assert.equal(openInSplit(right, 'a', 'p2', 'right', all), right);
});

test('besideChat reuses any existing right pane even when it has non-browser tabs', () => {
  const right = splitTab(start('file:a.ts'), 'file:a.ts', 'p1', 'right', all);
  const resolved = resolve(right, ['file:a.ts', 'web1'], null);
  const next = besideChat(resolved, 'web1', id => id.startsWith('web'), 0.5);
  assert.deepEqual(drawn(next, ['file:a.ts', 'web1'], null), [
    '[chat]',
    'file:a.ts [web1]',
  ]);
});

test('placeTab supports explicit pane targeting, split edge, and default right-split without stealing focus', () => {
  const single = resolve(undefined, ['file:a.ts'], null);
  const splitRight = placeTab(single, 'file:a.ts', {}, 0.6);
  assert.deepEqual(drawn(splitRight, ['file:a.ts'], null), [
    '[chat]',
    '[file:a.ts]',
  ]);

  const withRight = resolve(splitRight, ['file:a.ts', 'file:b.ts'], null);
  const rightId = withRight.panes[1]!.id;
  const intoRight = placeTab(withRight, 'file:b.ts', {pane: rightId}, 0.5);
  assert.deepEqual(drawn(intoRight, ['file:a.ts', 'file:b.ts'], null), [
    '[chat]',
    'file:a.ts [file:b.ts]',
  ]);

  const splitBottom = placeTab(
    resolve(intoRight, ['file:a.ts', 'file:b.ts', 'web1'], null),
    'web1',
    {pane: rightId, split: 'bottom'},
    0.5,
  );

  assert.deepEqual(
    drawn(splitBottom, ['file:a.ts', 'file:b.ts', 'web1'], null),
    ['[chat]', 'file:a.ts [file:b.ts]', '[web1]'],
  );
});
