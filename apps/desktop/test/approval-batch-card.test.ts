import assert from 'node:assert/strict';
import test, {before, mock} from 'node:test';

import {type ComponentType, createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

import type {
  Answer,
  Item,
} from '../src/renderer/src/features/transcript/transcript-reducer';

type Approval = Extract<Item, {kind: 'approval'}>;

// Both read stores that only exist in the browser, so a server render can't use them.
mock.module('@/lib/vim-mode', {
  exports: {useVimMode: () => false, setVimMode: () => {}},
});

mock.module('@/features/vim/vim-key-hint', {
  exports: {VimKeyHint: () => null},
});

let ApprovalBatchCard: ComponentType<{items: Approval[]; onAnswer: Answer}>;

before(async () => {
  // Loaded dynamically so tsconfig.node.json does not need JSX/DOM settings for renderer .tsx modules.
  const file = '../src/renderer/src/features/transcript/approval-card.tsx';

  ({ApprovalBatchCard} = (await import(file)) as {
    ApprovalBatchCard: typeof ApprovalBatchCard;
  });
});

const card = (...statuses: Approval['status'][]) =>
  renderToStaticMarkup(
    createElement(ApprovalBatchCard, {
      items: statuses.map((status, i): Approval => ({
        kind: 'approval',
        id: `${i}`,
        callId: `call-${i}`,
        status,
        action: {kind: 'exec', command: `git push origin branch-${i}`},
      })),
      onAnswer: async () => {},
    }),
  );

test('a batch nobody has answered counts every command', () => {
  const html = card('pending', 'pending', 'pending');
  assert.match(html, />3 commands waiting</);
  assert.doesNotMatch(html, /answered</);
});

test('a partly answered batch counts only the commands still waiting', () => {
  const html = card('approved', 'rejected', 'pending', 'pending', 'pending');
  assert.match(html, />3 commands waiting</);
  assert.match(html, />2 answered</);

  const last = card('approved', 'approved', 'pending');
  assert.match(last, />1 command waiting</);
  assert.match(last, />2 answered</);
});
