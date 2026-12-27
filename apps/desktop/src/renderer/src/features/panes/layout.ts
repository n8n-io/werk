/**
 * The thread area split into panes, as an editor splits its groups: each pane has its own tabs and its own tab in
 * front, and the panes sit side by side or stacked, nested as deep as they were split. The conversation is a tab
 * like the others (`CHAT`), in exactly one pane and first there; its pages (Code Review, Context, …) go where it goes.
 *
 * Everything here is plain data and pure functions over it, so it can be kept, read back and tested as it is.
 */

/** The conversation's id among a pane's tabs. */
export const CHAT = 'chat';

export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** How a split lays its children out: side by side, or stacked. */
type Dir = 'row' | 'column';

interface PaneLeaf {
  kind: 'pane';
  id: string;
}

interface PaneSplit {
  kind: 'split';
  id: string;
  dir: Dir;
  /** Each child's share of the split, in the children's order. */
  sizes: number[];
  children: PaneNode[];
}

type PaneNode = PaneLeaf | PaneSplit;

interface PaneTabs {
  /** In the order the strip lists them. Tabs that aren't open right now keep their place until they're closed. */
  tabs: string[];
  /** The tab in front. */
  front: string;
}

export interface PaneLayout {
  root: PaneNode;
  /** Each pane's tabs, by the pane's id. */
  panes: Record<string, PaneTabs>;
  /** The panes by how recently they had the focus, the latest first. */
  recent: string[];
}

/** A box in the thread area, as fractions of its width and height. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A pane as it's drawn: only the tabs that are open, and the one of them in front. */
export interface ShownPane {
  id: string;
  tabs: string[];
  front: string;
  rect: Rect;
}

/** The line between two panes (or groups of them), which drags to resize them. */
export interface Divider {
  /** The split it's in, and where the children on either side sit among that split's children. */
  split: string;
  before: number;
  after: number;
  dir: Dir;
  /** Where the line is along the split, and where it starts and how far it runs across it. */
  at: number;
  from: number;
  length: number;
  /** How much of the area each side takes along the split. */
  sizes: [number, number];
}

/** Two neighbours in a split, and the first one's part of the space they share: where a divider was dragged to. */
export interface PaneResize {
  split: string;
  before: number;
  after: number;
  share: number;
}

interface Resolved {
  /** The whole layout as it stands, with what just opened placed: what the next change starts from. */
  layout: PaneLayout;
  /** The panes with something open, left to right and top to bottom. */
  panes: ShownPane[];
  dividers: Divider[];
  /** The pane with the focus. */
  focus: string;
  /** The tab in front of it, or null for the conversation. */
  focusTab: string | null;
  /**
   * Whether the view's tab is still on its way (a terminal or a page, which arrive a moment after their thread): its
   * pane keeps its place, and the focus is only lent to another until it's there.
   */
  awaiting: boolean;
  /** The pane the conversation is in. */
  chatPane: string;
}

type Open = (id: string) => boolean;

/** A pane's tabs in the order its strip lists them, where that's not the order they're kept in: pinned ones first. */
export type Listed = (tabs: readonly string[]) => readonly string[];

const FIRST = 'p1';

/** Everything in one pane: how a thread starts, and what it goes back to when its other panes close. */
const singlePane = (): PaneLayout => ({
  root: {kind: 'pane', id: FIRST},
  panes: {[FIRST]: {tabs: [CHAT], front: CHAT}},
  recent: [FIRST],
});

/** The panes' ids, left to right and top to bottom. */
export const leaves = (node: PaneNode): string[] =>
  node.kind === 'pane' ? [node.id] : node.children.flatMap(leaves);

const splits = (node: PaneNode): string[] =>
  node.kind === 'pane' ? [] : [node.id, ...node.children.flatMap(splits)];

/** The pane a tab has its place in, open or not. */
export const paneOf = (layout: PaneLayout, tab: string): string | undefined =>
  leaves(layout.root).find(id => layout.panes[id]?.tabs.includes(tab));

/** The layout worth keeping: nothing for a single pane, which is how every thread starts anyway. */
export const kept = (layout: PaneLayout): PaneLayout | undefined =>
  layout.root.kind === 'split' ? layout : undefined;

/**
 * The tab a kept layout was left on: the one in front of the pane that last had the focus, or null for the
 * conversation. Where its thread comes back to when nothing else remembers (after a restart).
 */
export function focusFront(layout: PaneLayout): string | null {
  const panes = leaves(layout.root);
  const focus = layout.recent.find(id => panes.includes(id)) ?? panes[0];
  const front = focus === undefined ? undefined : layout.panes[focus]?.front;

  return front === undefined || front === CHAT ? null : front;
}

function normalize(sizes: number[]): number[] {
  const total = sizes.reduce((sum, s) => sum + s, 0);

  return total > 0
    ? sizes.map(s => s / total)
    : sizes.map(() => 1 / sizes.length);
}

const withoutKey = <T>(record: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

/** An id no pane or split has yet. */
function freshId(layout: PaneLayout, prefix: 'p' | 's'): string {
  const taken = new Set([...leaves(layout.root), ...splits(layout.root)]);

  for (let n = 1; ; n++)
    if (!taken.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

/**
 * The tree without a pane. A split left with one child gives way to it, and one left inside a split of the same
 * direction joins it, so the tree stays as shallow as what's drawn.
 */
function withoutPane(node: PaneNode, gone: string): PaneNode | null {
  if (node.kind === 'pane') return node.id === gone ? null : node;

  const children: PaneNode[] = [];
  const sizes: number[] = [];

  node.children.forEach((child, i) => {
    const left = withoutPane(child, gone);
    if (!left) return;
    const size = node.sizes[i] ?? 0;

    if (left.kind === 'split' && left.dir === node.dir) {
      children.push(...left.children);
      sizes.push(...normalize(left.sizes).map(s => s * size));
    } else {
      children.push(left);
      sizes.push(size);
    }
  });

  if (children.length === 0) return null;
  if (children.length === 1) return children[0]!;

  return {...node, children, sizes: normalize(sizes)};
}

/** The tree with a new pane on one edge of another: a sibling in a split that already runs that way, or a new split. */
function withPaneBeside(
  node: PaneNode,
  beside: string,
  id: string,
  edge: Edge,
  splitId: string,
): PaneNode {
  const dir: Dir = edge === 'left' || edge === 'right' ? 'row' : 'column';
  const first = edge === 'left' || edge === 'top';
  const leaf: PaneLeaf = {kind: 'pane', id};

  if (node.kind === 'pane') {
    if (node.id !== beside) return node;

    return {
      kind: 'split',
      id: splitId,
      dir,
      sizes: [0.5, 0.5],
      children: first ? [leaf, node] : [node, leaf],
    };
  }

  const at = node.children.findIndex(c => c.kind === 'pane' && c.id === beside);

  if (at !== -1 && node.dir === dir) {
    const half = (node.sizes[at] ?? 0) / 2;
    const children = [...node.children];
    const sizes = [...node.sizes];
    children.splice(first ? at : at + 1, 0, leaf);
    sizes.splice(at, 1, half, half);

    return {...node, children, sizes};
  }

  return {
    ...node,
    children: node.children.map(c =>
      withPaneBeside(c, beside, id, edge, splitId),
    ),
  };
}

/** The tab a pane shows: the one it had in front while that's open, else the conversation, else its last tab. */
function frontOf(pane: PaneTabs, open: Open): string | undefined {
  const tabs = pane.tabs.filter(open);
  if (tabs.includes(pane.front)) return pane.front;

  return tabs.includes(CHAT) ? CHAT : tabs.at(-1);
}

/**
 * The layout without a tab in its pane. The tab to its left in the strip comes to the front in its place, as in a
 * browser, or the one to its right when it was the first. A pane left with no tabs goes, and its neighbours take its
 * space; one whose other tabs are still on their way stays for them, and isn't drawn until one arrives.
 */
function detach(
  layout: PaneLayout,
  tab: string,
  open: Open,
  listed?: Listed,
): PaneLayout {
  const from = paneOf(layout, tab);
  const pane = from ? layout.panes[from] : undefined;
  if (!from || !pane) return layout;

  const tabs = pane.tabs.filter(t => t !== tab);
  const strip = listed?.(pane.tabs) ?? pane.tabs;
  const at = strip.indexOf(tab);
  const beside = strip.filter(t => t !== tab);

  if (!tabs.some(open)) {
    // The last pane stays too, however little it holds.
    const root = tabs.length > 0 ? null : withoutPane(layout.root, from);

    if (!root) {
      const front = tabs.includes(pane.front)
        ? pane.front
        : (beside[Math.max(at - 1, 0)] ?? pane.front);

      return {...layout, panes: {...layout.panes, [from]: {tabs, front}}};
    }

    return {
      root,
      panes: withoutKey(layout.panes, from),
      recent: layout.recent.filter(id => id !== from),
    };
  }

  const front =
    pane.front !== tab
      ? pane.front
      : (beside.slice(0, at).reverse().find(open) ??
        beside.slice(at).find(open)!);

  return {...layout, panes: {...layout.panes, [from]: {tabs, front}}};
}

/** A tab into a pane, in front there: the conversation first, anything else at the end. */
function attach(layout: PaneLayout, tab: string, to: string): PaneLayout {
  const pane = layout.panes[to];
  if (!pane) return layout;
  const tabs = tab === CHAT ? [tab, ...pane.tabs] : [...pane.tabs, tab];

  return {...layout, panes: {...layout.panes, [to]: {tabs, front: tab}}};
}

/**
 * Places a tab in a pane to the right of the conversation: reuses an existing right pane (preferring one matching
 * `prefer`, else the most recently focused right pane, else the first right pane), or splits right of chat using
 * `share`. A tab can arrive before or after it appears in the open tabs list.
 */
export function besideChat(
  {layout, panes, chatPane}: Resolved,
  tab: string,
  prefer: (id: string) => boolean,
  share: number,
): PaneLayout {
  const chat = panes.find(p => p.id === chatPane)!;
  const rights = panes.filter(
    p =>
      p.rect.x > chat.rect.x &&
      p.rect.y < chat.rect.y + chat.rect.h &&
      chat.rect.y < p.rect.y + p.rect.h,
  );

  const rightById = new Map(rights.map(p => [p.id, p]));
  const recentRightId = layout.recent.find(id => rightById.has(id));
  const right =
    rights.find(p => p.tabs.some(id => id !== tab && prefer(id))) ??
    (recentRightId ? rightById.get(recentRightId) : undefined) ??
    rights[0];

  const open = (id: string) => panes.some(p => p.tabs.includes(id));
  const base = detach(layout, tab, open);
  if (right && base.panes[right.id]) return attach(base, tab, right.id);

  const id = freshId(base, 'p');
  const root = withPaneBeside(
    base.root,
    chatPane,
    id,
    'right',
    freshId(base, 's'),
  );

  if (
    base.root.kind === 'pane' &&
    root.kind === 'split' &&
    share > 0 &&
    share < 1
  )
    root.sizes = [share, 1 - share];

  return {
    ...base,
    root,
    panes: {...base.panes, [id]: {tabs: [tab], front: tab}},
  };
}

/**
 * Unified placement for agent-driven tab opens & moves:
 * - With `split`: opens/moves `tab` into a new pane on `split` edge of `pane` (defaults to chatPane).
 * - With `pane` (no `split`): places `tab` in that pane (bringing it to front there).
 * - With neither: uses `besideChat` (reusing an existing right pane or splitting right of chat).
 */
export function placeTab(
  resolved: Resolved,
  tab: string,
  opts: {
    pane?: string;
    split?: Edge;
    prefer?: (id: string) => boolean;
  },
  share: number,
  listed?: Listed,
): PaneLayout {
  const {layout, panes, chatPane} = resolved;
  const open = (id: string) => panes.some(p => p.tabs.includes(id));

  if (opts.split) {
    const beside = opts.pane && layout.panes[opts.pane] ? opts.pane : chatPane;
    const next = openInSplit(layout, tab, beside, opts.split, open, listed);

    const root =
      layout.root.kind === 'pane' &&
      next.root.kind === 'split' &&
      opts.split === 'right' &&
      share > 0 &&
      share < 1
        ? {...next.root, sizes: [share, 1 - share]}
        : next.root;

    return {
      ...next,
      root,
      // Preserve focus history unless the caller explicitly focuses the new tab.
      recent: layout.recent,
    };
  }

  if (opts.pane && layout.panes[opts.pane]) {
    const existing = paneOf(layout, tab);

    if (existing === opts.pane) {
      const p = layout.panes[opts.pane]!;

      return {
        ...layout,
        panes: {...layout.panes, [opts.pane]: {...p, front: tab}},
      };
    }

    const base = detach(layout, tab, open, listed);

    return base.panes[opts.pane] ? attach(base, tab, opts.pane) : layout;
  }

  return besideChat(resolved, tab, opts.prefer ?? (() => false), share);
}

/** Moves a tab to another pane, where it comes to the front. */
export function moveTab(
  layout: PaneLayout,
  tab: string,
  to: string,
  open: Open,
  listed?: Listed,
): PaneLayout {
  const from = paneOf(layout, tab);
  if (!from || from === to || !layout.panes[to]) return layout;

  return attach(detach(layout, tab, open, listed), tab, to);
}

/** Whether a tab can split away on an edge of a pane: not from its own pane when it's the only tab open there. */
export function canSplit(
  layout: PaneLayout,
  tab: string,
  beside: string,
  open: Open,
): boolean {
  const from = paneOf(layout, tab);
  if (!from || !layout.panes[beside]) return false;

  return from !== beside || layout.panes[from]!.tabs.filter(open).length > 1;
}

/** Moves a tab into a new pane on one edge of another (or of its own). */
export function splitTab(
  layout: PaneLayout,
  tab: string,
  beside: string,
  edge: Edge,
  open: Open,
  listed?: Listed,
): PaneLayout {
  if (!canSplit(layout, tab, beside, open)) return layout;

  const id = freshId(layout, 'p');
  const left = detach(layout, tab, open, listed);

  return {
    root: withPaneBeside(left.root, beside, id, edge, freshId(layout, 's')),
    panes: {...left.panes, [id]: {tabs: [tab], front: tab}},
    recent: left.recent,
  };
}

/**
 * Opens a tab in a new pane on one edge of `beside`. When `tab` is already placed in a pane, it moves out of that
 * pane (as `splitTab` does); when it isn't placed yet (just opened), a new pane is created for it beside `beside`.
 */
export function openInSplit(
  layout: PaneLayout,
  tab: string,
  beside: string,
  edge: Edge,
  open: Open,
  listed?: Listed,
): PaneLayout {
  if (!layout.panes[beside]) return layout;
  if (paneOf(layout, tab) !== undefined)
    return splitTab(layout, tab, beside, edge, open, listed);

  const id = freshId(layout, 'p');

  return {
    root: withPaneBeside(layout.root, beside, id, edge, freshId(layout, 's')),
    panes: {...layout.panes, [id]: {tabs: [tab], front: tab}},
    recent: [id, ...layout.recent.filter(p => p !== id)],
  };
}

/**
 * Closes a tab. `focus` is what takes the focus when the tab had it: its pane's new front, or with its pane gone,
 * the front of the pane that had the focus before.
 */
export function closeTab(
  layout: PaneLayout,
  tab: string,
  open: Open,
  listed?: Listed,
): {layout: PaneLayout; focus: string} {
  const from = paneOf(layout, tab);
  const next = detach(layout, tab, open, listed);

  // Only a pane that's drawn can take the focus: not one kept for tabs still on their way.
  const shown = leaves(next.root).filter(id => next.panes[id]?.tabs.some(open));

  const to =
    from && shown.includes(from)
      ? from
      : (next.recent.find(id => shown.includes(id)) ?? shown[0]);

  const pane = to === undefined ? undefined : next.panes[to];

  return {layout: next, focus: (pane && frontOf(pane, open)) ?? CHAT};
}

/** Sets how two neighbours in a split share the space they have between them. */
export function resizeSplit(
  layout: PaneLayout,
  {split, before, after, share}: PaneResize,
): PaneLayout {
  const resize = (node: PaneNode): PaneNode => {
    if (node.kind === 'pane') return node;

    if (node.id !== split)
      return {...node, children: node.children.map(resize)};

    const a = node.sizes[before];
    const b = node.sizes[after];
    if (a === undefined || b === undefined) return node;
    const sizes = [...node.sizes];
    sizes[before] = (a + b) * share;
    sizes[after] = (a + b) * (1 - share);

    return {...node, sizes};
  };

  return {...layout, root: resize(layout.root)};
}

/** Where each pane with something open is drawn, and the lines between them. */
function place(
  node: PaneNode,
  shown: Open,
  box: Rect,
  rects: Map<string, Rect>,
  dividers: Divider[],
): boolean {
  if (node.kind === 'pane') {
    if (!shown(node.id)) return false;
    rects.set(node.id, box);

    return true;
  }

  // Only the children with a pane to show take space, sharing it as they share the split.
  const live = node.children.flatMap((child, i) =>
    leaves(child).some(shown) ? [{child, i, size: node.sizes[i] ?? 0}] : [],
  );

  const sizes = normalize(live.map(l => l.size));
  const row = node.dir === 'row';
  const span = row ? box.w : box.h;
  let at = row ? box.x : box.y;
  // After the lines inside its children, which end on these: drawn in this order, the line that runs through is the
  // one on top where two meet.
  const own: Divider[] = [];

  live.forEach(({child, i}, n) => {
    const size = sizes[n]! * span;

    place(
      child,
      shown,
      row ? {...box, x: at, w: size} : {...box, y: at, h: size},
      rects,
      dividers,
    );

    at += size;
    const next = live[n + 1];

    if (next)
      own.push({
        split: node.id,
        before: i,
        after: next.i,
        dir: node.dir,
        at,
        from: row ? box.y : box.x,
        length: row ? box.h : box.w,
        sizes: [size, sizes[n + 1]! * span],
      });
  });

  dividers.push(...own);

  return live.length > 0;
}

/**
 * The kept layout's panes brought up to date with the tabs that are open: the conversation has a pane, files that
 * are gone gave their place to ones that just opened or were dropped, tabs that won't come back were dropped, and a
 * pane left with nothing is gone. `fresh` is what just opened and has no pane yet.
 */
function current(
  base: PaneLayout,
  ids: readonly string[],
  open: Open,
  swaps: Open | undefined,
  gone: Open | undefined,
) {
  const all = leaves(base.root);
  let panes: Record<string, PaneTabs> = {};

  for (const id of all) {
    const pane = base.panes[id];
    panes[id] = {tabs: [...(pane?.tabs ?? [])], front: pane?.front ?? CHAT};
  }

  const placed = new Set(all.flatMap(id => panes[id]!.tabs));
  const fresh = ids.filter(id => !placed.has(id));

  for (const id of swaps || gone ? all : []) {
    const pane = panes[id]!;
    const before = pane.tabs;

    pane.tabs = before.flatMap(tab => {
      if (open(tab)) return [tab];
      // Waited for, unless it's known not to be coming.
      if (!swaps?.(tab)) return gone?.(tab) ? [] : [tab];
      const at = fresh.findIndex(swaps);
      if (at === -1) return [];
      const [next] = fresh.splice(at, 1);
      if (pane.front === tab) pane.front = next!;

      return [next!];
    });

    // The tab in front was dropped: the one to its left takes its place, as when a tab is closed, else the one to
    // its right. Nothing is kept in front that isn't among the pane's tabs.
    if (!pane.tabs.includes(pane.front)) {
      const at = before.indexOf(pane.front);
      const left = before.slice(0, Math.max(at, 0)).reverse();
      const right = before.slice(at + 1);
      const stays = (tab: string) => pane.tabs.includes(tab);
      const shows = (tab: string) => stays(tab) && open(tab);

      pane.front =
        left.find(shows) ??
        right.find(shows) ??
        left.find(stays) ??
        right.find(stays) ??
        pane.front;
    }
  }

  let chatPane = all.find(id => panes[id]!.tabs.includes(CHAT));

  if (!chatPane) {
    chatPane = all.find(id => panes[id]!.tabs.some(open)) ?? all[0]!;
    panes[chatPane]!.tabs.unshift(CHAT);
  }

  // A pane whose every tab was dropped has nothing to wait for.
  let root = base.root;

  for (const id of all) {
    if (panes[id]!.tabs.length > 0) continue;
    root = withoutPane(root, id) ?? root;
    panes = withoutKey(panes, id);
  }

  return {root, panes, fresh, chatPane};
}

/**
 * The layout as it's drawn now, from the one kept, the tabs that are open (`ids`, in the order they opened) and the
 * tab the view has in front (`viewTab`, null for the conversation).
 *
 * A tab that isn't in a pane yet just opened: it goes to the pane with the focus, or, when that pane shows the
 * conversation and there's another, to the other one, so what's opened from the chat opens beside it. `openIn`
 * names a tab that was opened for a pane (picked after its + was pressed) and goes there instead, in front; any
 * other tab that opens meanwhile goes where it would have. Tabs that aren't open keep their place in the layout,
 * since a thread's terminals and pages arrive a moment after it does, and a pane with none open isn't drawn. It's
 * still there for the tab opened for it, which then brings it back. Not the tabs `swaps` accepts (files), which are
 * there from the start: one that's gone gives its place to one that just opened (a file picked in the tree replaces
 * the file tab before it), or is dropped. Nor the ones `gone` accepts, which won't arrive: they ended with the app,
 * or something other than the user closed them. They lose their place, so nothing is kept for them.
 */
export function resolve(
  stored: PaneLayout | undefined,
  ids: readonly string[],
  viewTab: string | null,
  options: {
    openIn?: {tab: string; pane: string} | null;
    swaps?: Open;
    gone?: Open;
  } = {},
): Resolved {
  const base = stored ?? singlePane();
  const present = new Set<string>([CHAT, ...ids]);
  const open: Open = id => present.has(id);
  const {root, panes, fresh, chatPane} = current(
    base,
    ids,
    open,
    options.swaps,
    options.gone,
  );

  const shows = (id: string) => panes[id]!.tabs.some(open);
  const order = leaves(root);
  const seen = order.filter(shows);
  const was = base.recent.find(id => seen.includes(id)) ?? chatPane;

  if (fresh.length > 0) {
    const other =
      base.recent.find(id => id !== was && seen.includes(id)) ??
      seen.find(id => id !== was);

    const beside = other && frontOf(panes[was]!, open) === CHAT ? other : was;
    const {openIn} = options;

    for (const tab of fresh) {
      const asked = openIn?.tab === tab && openIn.pane in panes;
      const pane = panes[asked ? openIn.pane : beside]!;
      pane.tabs.push(tab);
      // Picked, so it's what its pane shows, even when the view has moved on (the thread it was picked for started).
      if (asked) pane.front = tab;
    }
  }

  // The view says which tab is in front, and so which pane has the focus. A tab it names that isn't open (it's on
  // its way, or it's gone) says nothing: the panes stay as they were left.
  const home =
    viewTab === null
      ? chatPane
      : open(viewTab)
        ? order.find(id => panes[id]!.tabs.includes(viewTab))
        : undefined;

  if (home) panes[home]!.front = viewTab ?? CHAT;
  const focus = home ?? was;

  const awaiting =
    viewTab !== null &&
    !home &&
    order.some(id => panes[id]!.tabs.includes(viewTab));

  const known = base.recent.filter(id => id in panes);

  const recent = home
    ? [home, ...known.filter(id => id !== home)]
    : known.length > 0
      ? known
      : [focus];

  const rects = new Map<string, Rect>();
  const dividers: Divider[] = [];
  place(root, shows, {x: 0, y: 0, w: 1, h: 1}, rects, dividers);

  const front = (id: string) => frontOf(panes[id]!, open) ?? CHAT;

  return {
    layout: {root, panes, recent},
    // Asked again: what just opened may be the first tab open in its pane.
    panes: order.filter(shows).map(id => ({
      id,
      tabs: panes[id]!.tabs.filter(open),
      front: front(id),
      rect: rects.get(id)!,
    })),
    dividers,
    focus,
    focusTab: front(focus) === CHAT ? null : front(focus),
    awaiting,
    chatPane,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

const isStrings = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every(s => typeof s === 'string');

function isNode(v: unknown): v is PaneNode {
  if (!isRecord(v) || typeof v.id !== 'string') return false;
  if (v.kind === 'pane') return true;

  return (
    v.kind === 'split' &&
    (v.dir === 'row' || v.dir === 'column') &&
    Array.isArray(v.children) &&
    v.children.length > 1 &&
    v.children.every(isNode) &&
    Array.isArray(v.sizes) &&
    v.sizes.length === v.children.length &&
    v.sizes.every(s => typeof s === 'number' && Number.isFinite(s) && s > 0)
  );
}

/** Whether a value read back from storage is a layout every pane of which has its tabs. */
export function isPaneLayout(v: unknown): v is PaneLayout {
  if (!isRecord(v) || !isNode(v.root) || !isRecord(v.panes)) return false;
  if (!isStrings(v.recent)) return false;
  const ids = leaves(v.root);
  const panes = v.panes;

  return (
    new Set(ids).size === ids.length &&
    ids.every(id => {
      const pane = panes[id];

      return (
        isRecord(pane) && isStrings(pane.tabs) && typeof pane.front === 'string'
      );
    })
  );
}
