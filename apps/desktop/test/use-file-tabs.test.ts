import assert from 'node:assert/strict';
import test from 'node:test';

import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

import {
  fileTabId,
  type OpenFileTabOptions,
} from '../src/renderer/src/features/artifacts/file-tabs.ts';

interface FileTabs {
  open: (path: string, options?: OpenFileTabOptions) => string;
  close: (id: string) => void;
  revealLine: (id: string, line: number) => void;
  jump: {line: number} | null;
}

Object.defineProperty(globalThis, 'localStorage', {
  value: {getItem: () => null, setItem: () => {}, removeItem: () => {}},
});

// Loaded through a variable so tsconfig.node.json doesn't pull renderer aliases into its program.
const tabsModule = '../src/renderer/src/features/artifacts/use-file-tabs.ts';

/** The line still waiting after these clicks, all made before a file is read. Each click gets a render of its own. */
async function waitingAfter(...clicks: ((tabs: FileTabs) => void)[]) {
  const {useFileTabs} = await import(tabsModule);

  function Clicks() {
    const tabs: FileTabs = useFileTabs('thread-1');
    clicks.shift()?.(tabs);

    return tabs.jump?.line ?? 'none';
  }

  const line = renderToStaticMarkup(createElement(Clicks));
  assert.equal(clicks.length, 0);

  return line;
}

const pick = (path: string) => (tabs: FileTabs) => {
  tabs.open(path, {from: 'tree'});
};

const pickMatch = (options?: OpenFileTabOptions) => (tabs: FileTabs) => {
  tabs.revealLine(tabs.open('shop/orders.ts', options), 216);
};

test('a file opened again does not jump to the line of an earlier click', async () => {
  const again = pick('shop/orders.ts');

  // Another file took its tab.
  assert.equal(
    await waitingAfter(pickMatch({from: 'tree'}), pick('shop/cart.ts'), again),
    'none',
  );

  // Its tab was closed.
  assert.equal(
    await waitingAfter(
      pickMatch(),
      tabs => tabs.close(fileTabId('shop/orders.ts')),
      again,
    ),
    'none',
  );

  // Its tab is still open.
  assert.equal(
    await waitingAfter(pickMatch(), pick('shop/cart.ts'), again),
    'none',
  );
});

test('a match in a tab of its own keeps its line when another file is picked', async () => {
  assert.equal(await waitingAfter(pickMatch(), pick('shop/cart.ts')), '216');
});
