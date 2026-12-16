import {
  type Bot,
  DEFAULT_BOT_TEAM_MAX_DEPTH,
} from '@n8n-loop/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-loop/protocol/host-api/types';

export type BotNodeLike = Pick<Bot, 'id' | 'name' | 'parentId'>;
export type BotWaitingNodeLike = BotNodeLike & Pick<Bot, 'threadId'>;
export type ThreadWaitingLike = Pick<
  ThreadSummary,
  'id' | 'title' | 'status' | 'archivedAt' | 'startedBy'
>;

export interface BotTreeNode<T extends BotNodeLike = Bot> {
  bot: T;
  depth: number;
  children: BotTreeNode<T>[];
}

export interface FlatBotNode<T extends BotNodeLike = Bot> {
  bot: T;
  depth: number;
  parentId: string | null;
  hasChildren: boolean;
  collapsed: boolean;
  siblingIndex: number;
  siblingCount: number;
}

export interface BotDropTarget {
  targetId: string | null;
  kind: 'before' | 'into' | 'after' | 'top-level-end';
  parentId: string | null;
  /** Sibling index after removing the dragged bot. */
  index: number;
  depth: number;
  valid: boolean;
  reason?: string;
}

/** Keep missing parents at root and preserve sibling order even if a child arrives first. */
export function buildBotTree<T extends BotNodeLike>(
  bots: readonly T[],
): BotTreeNode<T>[] {
  const byId = new Map(bots.map(bot => [bot.id, bot]));
  const children = new Map<string | null, T[]>();

  for (const bot of bots) {
    const parent = bot.parentId && byId.has(bot.parentId) ? bot.parentId : null;
    const list = children.get(parent);
    if (list) list.push(bot);
    else children.set(parent, [bot]);
  }

  const seen = new Set<string>();

  function build(parent: string | null, depth: number): BotTreeNode<T>[] {
    const nodes: BotTreeNode<T>[] = [];

    for (const bot of children.get(parent) ?? []) {
      if (seen.has(bot.id)) continue;
      seen.add(bot.id);
      nodes.push({bot, depth, children: build(bot.id, depth + 1)});
    }

    return nodes;
  }

  return build(null, 0);
}

export function flattenBotTree<T extends BotNodeLike>(
  roots: readonly BotTreeNode<T>[],
  folds: ReadonlySet<string>,
): FlatBotNode<T>[] {
  const rows: FlatBotNode<T>[] = [];

  function visit(nodes: readonly BotTreeNode<T>[], parentId: string | null) {
    nodes.forEach(({bot, depth, children}, siblingIndex) => {
      const hasChildren = children.length > 0;
      const collapsed = hasChildren && folds.has(bot.id);
      rows.push({
        bot,
        depth,
        parentId,
        hasChildren,
        collapsed,
        siblingIndex,
        siblingCount: nodes.length,
      });

      if (!collapsed && hasChildren) visit(children, bot.id);
    });
  }

  visit(roots, null);

  return rows;
}

function ancestors(bots: readonly BotNodeLike[], id: string): Set<string> {
  const byId = new Map(bots.map(bot => [bot.id, bot]));
  const result = new Set<string>();
  let parent = byId.get(id)?.parentId;

  while (parent && parent !== id && byId.has(parent) && !result.has(parent)) {
    result.add(parent);
    parent = byId.get(parent)?.parentId;
  }

  return result;
}

function subtreeHeight(
  bots: readonly BotNodeLike[],
  id: string,
  seen = new Set<string>(),
): number {
  seen.add(id);
  let height = 0;

  for (const bot of bots) {
    if (bot.parentId === id && !seen.has(bot.id))
      height = Math.max(height, 1 + subtreeHeight(bots, bot.id, seen));
  }

  return height;
}

function validateMoveUnder(
  bots: readonly BotNodeLike[],
  id: string,
  parentId: string | null,
  maxLevels: number = DEFAULT_BOT_TEAM_MAX_DEPTH,
): {valid: true} | {valid: false; reason: string} {
  if (parentId === null) return {valid: true};
  if (id === parentId)
    return {valid: false, reason: 'Cannot nest a bot under itself'};
  if (!bots.some(b => b.id === parentId))
    return {valid: false, reason: 'Target bot not found'};
  const path = ancestors(bots, parentId);
  if (path.has(id))
    return {valid: false, reason: 'Cannot nest a bot under its own report'};
  if (path.size + 2 + subtreeHeight(bots, id) > maxLevels)
    return {
      valid: false,
      reason: `Max depth is ${maxLevels} ${maxLevels === 1 ? 'level' : 'levels'}`,
    };

  return {valid: true};
}

export function canMoveBotUnder(
  bots: readonly BotNodeLike[],
  id: string,
  parentId: string | null,
  maxLevels?: number,
): boolean {
  return validateMoveUnder(bots, id, parentId, maxLevels).valid;
}

export function validMoveTargets<T extends BotNodeLike>(
  bots: readonly T[],
  id: string,
  maxLevels: number = DEFAULT_BOT_TEAM_MAX_DEPTH,
): {canMoveToTopLevel: boolean; parents: {bot: T; depth: number}[]} {
  const current = bots.find(bot => bot.id === id);
  if (!current) return {canMoveToTopLevel: false, parents: []};
  const parents: {bot: T; depth: number}[] = [];
  const height = subtreeHeight(bots, id);

  function visit(nodes: BotTreeNode<T>[]) {
    for (const {bot, depth, children} of nodes) {
      if (bot.id === id || depth + 2 + height > maxLevels) continue;
      if (bot.id !== current?.parentId) parents.push({bot, depth});
      visit(children);
    }
  }

  visit(buildBotTree(bots));

  return {canMoveToTopLevel: Boolean(current.parentId), parents};
}

export function siblingCountOf(
  bots: readonly BotNodeLike[],
  parentId: string | null,
  excludeId?: string,
): number {
  const ids = new Set(bots.map(bot => bot.id));

  return bots.filter(
    bot =>
      bot.id !== excludeId &&
      (bot.parentId && ids.has(bot.parentId) ? bot.parentId : null) ===
        parentId,
  ).length;
}

/** Outer quarters reorder; the center half nests as the last child. */
export function computeDropTarget(
  bots: readonly BotNodeLike[],
  dragId: string,
  row: FlatBotNode<BotNodeLike>,
  ratio: number,
  maxLevels?: number,
): BotDropTarget {
  let kind: BotDropTarget['kind'] = 'into';
  if (ratio < 0.25) kind = 'before';
  else if (ratio > 0.75) kind = 'after';
  const targetId = row.bot.id;
  const parentId = kind === 'into' ? targetId : row.parentId;
  const dragged = bots.find(bot => bot.id === dragId);
  const sameParent = (dragged?.parentId ?? null) === parentId;
  // Lowering the limit must not prevent existing siblings from reordering.
  const check = sameParent
    ? ({valid: true} as const)
    : validateMoveUnder(bots, dragId, parentId, maxLevels);

  let index = row.siblingIndex;

  if (kind === 'into') index = siblingCountOf(bots, parentId, dragId);
  else {
    if (
      sameParent &&
      dragged &&
      bots.indexOf(dragged) < bots.findIndex(bot => bot.id === targetId)
    )
      index--;
    if (kind === 'after') index++;
  }

  return {
    targetId,
    kind,
    parentId,
    index,
    depth: row.depth + (kind === 'into' ? 1 : 0),
    ...check,
    valid: Boolean(dragged) && targetId !== dragId && check.valid,
  };
}

type WaitingSourceKind =
  | 'self'
  | 'started-thread'
  | 'descendant-bot'
  | 'descendant-thread';
export interface WaitingSource {
  threadId: string;
  kind: WaitingSourceKind;
  botId: string;
  botName: string;
  botPath: string[];
  threadTitle: string;
}
export interface BotWaitingSummary {
  selfWaiting: boolean;
  directWaiting: boolean;
  subtreeWaiting: boolean;
  waiting: boolean;
  delegatedWaiting: WaitingSource[];
  allWaiting: WaitingSource[];
}

/** Self, directly started threads, descendant bots, then their threads in tree order. */
export function computeBotWaitingMap(
  bots: readonly BotWaitingNodeLike[],
  threads: readonly ThreadWaitingLike[],
): Map<string, BotWaitingSummary> {
  const children = new Map<string, BotWaitingNodeLike[]>();
  const started = new Map<string, ThreadWaitingLike[]>();
  const waiting = new Map<string, ThreadWaitingLike>();

  for (const bot of bots) {
    if (!bot.parentId) continue;
    const list = children.get(bot.parentId) ?? [];
    list.push(bot);
    children.set(bot.parentId, list);
  }

  for (const thread of threads) {
    if (thread.archivedAt || thread.status !== 'waiting') continue;
    waiting.set(thread.id, thread);
    if (!thread.startedBy) continue;
    const list = started.get(thread.startedBy) ?? [];
    list.push(thread);
    started.set(thread.startedBy, list);
  }

  const result = new Map<string, BotWaitingSummary>();

  for (const root of bots) {
    const sources = new Map<string, WaitingSource>();

    function add(
      bot: BotWaitingNodeLike,
      botPath: string[],
      kind: WaitingSourceKind,
      thread?: ThreadWaitingLike,
    ) {
      if (!thread || sources.has(thread.id)) return;
      sources.set(thread.id, {
        kind,
        threadId: thread.id,
        threadTitle: thread.title,
        botId: bot.id,
        botName: bot.name,
        botPath,
      });
    }

    add(root, [], 'self', waiting.get(root.threadId));
    const selfWaiting = sources.size > 0;
    for (const thread of started.get(root.threadId) ?? [])
      add(root, [], 'started-thread', thread);
    const directCount = sources.size;
    const seen = new Set([root.id]);
    const descendants: {bot: BotWaitingNodeLike; path: string[]}[] = [];

    function visit(id: string, path: string[]) {
      for (const bot of children.get(id) ?? []) {
        if (seen.has(bot.id)) continue;
        seen.add(bot.id);
        const next = [...path, bot.name];
        add(bot, next, 'descendant-bot', waiting.get(bot.threadId));
        descendants.push({bot, path: next});
        visit(bot.id, next);
      }
    }

    visit(root.id, []);

    for (const {bot, path} of descendants) {
      for (const thread of started.get(bot.threadId) ?? [])
        add(bot, path, 'descendant-thread', thread);
    }

    const allWaiting = [...sources.values()];
    result.set(root.id, {
      selfWaiting,
      directWaiting: directCount > 0,
      subtreeWaiting: sources.size > directCount,
      waiting: sources.size > 0,
      allWaiting,
      delegatedWaiting: selfWaiting ? allWaiting.slice(1) : allWaiting,
    });
  }

  return result;
}

export function formatWaitingSource(source: WaitingSource): string {
  const title = source.threadTitle.trim() || 'A thread';
  const path = source.botPath.join(' › ') || source.botName;

  switch (source.kind) {
    case 'self':
      return source.botName;
    case 'started-thread':
      return title;
    case 'descendant-bot':
      return path;
    case 'descendant-thread':
      return `${path} › ${title}`;
  }
}

export function waitingLabel(
  summary: BotWaitingSummary,
  collapsed: boolean,
): string | null {
  const visible = collapsed
    ? summary.allWaiting
    : summary.allWaiting.filter(
        s => s.kind === 'self' || s.kind === 'started-thread',
      );

  if (visible.length > 1) return `${visible.length} items need your input`;
  const source = visible[0];
  if (!source) return null;

  return source.kind !== 'self'
    ? `${formatWaitingSource(source)} needs your input`
    : 'needs your input';
}
