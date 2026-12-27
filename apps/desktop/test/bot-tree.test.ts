import assert from 'node:assert/strict';
import test from 'node:test';

import {
  type BotWaitingNodeLike,
  botsInWorkspace,
  buildBotTree,
  canMoveBotUnder,
  computeBotWaitingMap,
  computeDropTarget,
  descendantIdsOf,
  flattenBotTree,
  formatWaitingSource,
  fullSiblingIndex,
  type ThreadWaitingLike,
  validMoveTargets,
  waitingLabel,
} from '../src/renderer/src/features/bots/bot-tree';

function bot(id: string, parentId?: string): BotWaitingNodeLike {
  return {id, name: id, threadId: `t-${id}`, parentId};
}

const bots = [
  bot('lead', 'vp'),
  bot('vp'),
  bot('other', 'vp'),
  bot('dev', 'lead'),
  bot('solo'),
];

const tree = buildBotTree(bots);

test('preorder preserves sibling order, including when parent arrives later, and skips folded descendants', () => {
  const rows = flattenBotTree(tree, new Set(['lead', 'missing']));
  assert.deepEqual(
    rows.map(row => [
      row.bot.id,
      row.depth,
      row.collapsed,
      row.descendantCount,
    ]),
    [
      ['vp', 0, false, 3],
      ['lead', 1, true, 1],
      ['other', 1, false, 0],
      ['solo', 0, false, 0],
    ],
  );
});

test('Move to excludes current parent, self, cycles and destinations too deep for the subtree', () => {
  assert.deepEqual(
    validMoveTargets(bots, 'lead', 3).parents.map(p => p.bot.id),
    ['solo'],
  );

  assert.equal(validMoveTargets(bots, 'lead', 2).canMoveToTopLevel, true);
  assert.equal(canMoveBotUnder(bots, 'vp', 'dev'), false);
  assert.equal(canMoveBotUnder(bots, 'vp', 'solo'), true);
  assert.equal(canMoveBotUnder(bots, 'vp', 'solo', 3), false);
});

test('a filtered list still counts hidden reports towards the depth limit', () => {
  // A workspace's sidebar shows lead but not its report dev.
  const shown = bots.filter(b => b.id !== 'dev');
  const parents = (all?: typeof bots) =>
    validMoveTargets(shown, 'lead', 2, all).parents.map(p => p.bot.id);

  assert.deepEqual(parents(), ['solo']);
  assert.deepEqual(parents(bots), []);

  const solo = flattenBotTree(buildBotTree(shown), new Set()).find(
    row => row.bot.id === 'solo',
  )!;

  assert.equal(computeDropTarget(shown, 'lead', solo, 0.5, 2).valid, true);
  assert.equal(
    computeDropTarget(shown, 'lead', solo, 0.5, 2, {all: bots}).valid,
    false,
  );
});

test('drop quarters reorder relative to remaining siblings; center appends a child within depth limits', () => {
  const rows = flattenBotTree(tree, new Set());
  const other = rows.find(row => row.bot.id === 'other');
  const lead = rows.find(row => row.bot.id === 'lead');
  assert.ok(other && lead);
  assert.equal(computeDropTarget(bots, 'lead', other, 0.1).index, 0);
  assert.equal(computeDropTarget(bots, 'lead', other, 0.9).index, 1);
  assert.equal(computeDropTarget(bots, 'other', lead, 0.1).index, 0);
  assert.equal(computeDropTarget(bots, 'other', lead, 0.1, 1).valid, true);
  const into = computeDropTarget(bots, 'solo', lead, 0.5);
  assert.equal(into.kind, 'into');
  assert.equal(into.index, 1);
  assert.equal(into.parentId, 'lead');
  assert.equal(computeDropTarget(bots, 'solo', lead, 0.5, 2).valid, false);
  assert.equal(computeDropTarget(bots, 'vp', lead, 0.5).valid, false);
});

test('computeDropTarget flags no-op drops and supports horizontal outdenting on trailing branch rows', () => {
  const rows = flattenBotTree(tree, new Set());
  const other = rows.find(row => row.bot.id === 'other');
  const lead = rows.find(row => row.bot.id === 'lead');
  const dev = rows.find(row => row.bot.id === 'dev');
  assert.ok(other && lead && dev);

  // Dropping lead right before its immediate next sibling (other) is a no-op.
  assert.equal(computeDropTarget(bots, 'lead', other, 0.1).noop, true);
  // Dropping lead after other actually moves it.
  assert.equal(computeDropTarget(bots, 'lead', other, 0.9).noop, false);

  // Dragging dev after itself/other at depth 0 outdents to top-level after vp.
  const outdentToRoot = computeDropTarget(bots, 'dev', other, 0.9, 4, {
    projectedDepth: 0,
    rows,
  });

  assert.equal(outdentToRoot.parentId, null);
  assert.equal(outdentToRoot.depth, 0);
  assert.equal(outdentToRoot.index, 1);
  assert.equal(outdentToRoot.valid, true);

  // Dragging solo after dev at depth 1 outdents to sibling of lead under vp.
  const outdentToParent = computeDropTarget(bots, 'solo', dev, 0.9, 4, {
    projectedDepth: 1,
    rows,
  });

  assert.equal(outdentToParent.parentId, 'vp');
  assert.equal(outdentToParent.depth, 1);
  assert.equal(outdentToParent.index, 1);
  assert.equal(outdentToParent.valid, true);

  // Subtree descendants helper returns all nested reports.
  assert.deepEqual([...descendantIdsOf(bots, 'vp')].sort(), [
    'dev',
    'lead',
    'other',
  ]);
});

function waiting(id: string, startedBy?: string): ThreadWaitingLike {
  return {id, title: id, status: 'waiting', archivedAt: null, startedBy};
}

test('waiting propagates active threads, deduplicated in self, started, descendant, delegated order', () => {
  const map = computeBotWaitingMap(bots, [
    waiting('task', 't-dev'),
    waiting('t-dev'),
    waiting('t-vp'),
    waiting('direct', 't-vp'),
    waiting('task', 't-dev'),
    {...waiting('hidden', 't-dev'), archivedAt: 1},
  ]);

  const vp = map.get('vp');
  assert.ok(vp?.selfWaiting && vp.directWaiting && vp.subtreeWaiting);
  assert.equal(waitingLabel(vp, true), '4 items need your input');
  assert.equal(waitingLabel(vp, false), '2 items need your input');
  const lead = map.get('lead');
  assert.ok(lead);
  assert.equal(waitingLabel(lead, false), null);
  assert.equal(waitingLabel(lead, true), '2 items need your input');
  assert.deepEqual(vp.delegatedWaiting.map(formatWaitingSource), [
    'direct',
    'lead › dev',
    'lead › dev › task',
  ]);

  assert.equal(map.get('lead')?.subtreeWaiting, true);
  assert.equal(map.get('other')?.waiting, false);
  assert.equal(computeBotWaitingMap(bots, []).get('vp')?.waiting, false);
});

test('waiting traversal tolerates cycles', () => {
  const map = computeBotWaitingMap(
    [bot('a', 'b'), bot('b', 'a')],
    [waiting('t-b')],
  );

  assert.equal(map.get('a')?.allWaiting.length, 1);
  assert.equal(map.get('b')?.delegatedWaiting.length, 0);
});

test('a workspace lists bots scoped to it or to none, plus the managers above them', () => {
  const known = new Set(['w1', 'w2']);
  const scoped = [
    {...bot('vp'), workspaces: ['w2']},
    {...bot('lead', 'vp'), workspaces: ['w1']},
    {...bot('other', 'vp'), workspaces: ['w2']},
    bot('solo'),
    {...bot('gone'), workspaces: ['deleted']},
  ];

  const ids = (ws: string | null) =>
    botsInWorkspace(scoped, ws, known).map(b => b.id);

  assert.deepEqual(ids('w1'), ['vp', 'lead', 'solo', 'gone']);
  assert.deepEqual(ids('w2'), ['vp', 'other', 'solo', 'gone']);
  // No workspace open, or one it doesn't know: every bot.
  assert.equal(botsInWorkspace(scoped, null, known), scoped);
  assert.equal(botsInWorkspace(scoped, 'w3', known), scoped);
});

test('a move among shown bots lands at the same place among every sibling', () => {
  const all = [bot('a'), bot('h1'), bot('b'), bot('h2'), bot('c')];
  const shown = all.filter(b => !b.id.startsWith('h'));

  // c moved to the top or between a and b; a moved past the last shown one.
  assert.equal(fullSiblingIndex(shown, all, 'c', 0, null), 0);
  assert.equal(fullSiblingIndex(shown, all, 'c', 1, null), 2);
  assert.equal(fullSiblingIndex(shown, all, 'a', 2, null), 4);
  // Under a parent with no shown children: the end of its children.
  assert.equal(
    fullSiblingIndex(shown, [...all, bot('k', 'a')], 'b', 0, 'a'),
    1,
  );
});
