import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

import * as react from 'react';

interface View {
  covers: {kind: string}[];
}

const page = (covers: object[]) => ({
  thread: 't1',
  overview: null,
  groupId: null,
  board: null,
  settingsTab: 'general',
  settingsProvider: null,
  memoryView: '',
  view: {page: {kind: 'conversation'}, covers, tab: null},
});

const thread = page([]);
const workspace = page([
  {kind: 'workspace', editor: {workspaceId: 'w1', tab: 'general'}},
]);

// One render of the hook, with a history of the thread and then the workspace's settings.
mock.module('react', {
  namedExports: {
    ...react,
    useState: () => [{stack: [thread, workspace], index: 1}, () => {}],
    useRef: (current: unknown) => ({current}),
    useEffect: () => {},
  },
});

// All it takes from there; the rest of that file needs Vite.
mock.module('../src/renderer/src/app/use-view.ts', {
  namedExports: {
    frontCover: (view: View) => view.covers.at(-1),
    coverOf: (view: View, kind: string) =>
      view.covers.find(c => c.kind === kind),
  },
});

mock.module('../src/renderer/src/lib/host.ts', {namedExports: {host: {}}});

// Loaded through variables so tsconfig.node.json doesn't pull renderer aliases into its program.
const historyModule = '../src/renderer/src/app/use-nav-history.ts';
const changesModule = '../src/renderer/src/lib/unsaved-changes.ts';

test('a step back says whether it went ahead, or the open page asks first', async () => {
  const {useNavHistory} = await import(historyModule);
  const {blockLeave} = await import(changesModule);
  const restored: unknown[] = [];

  const history = useNavHistory(
    workspace,
    () => true,
    (to: unknown) => restored.push(to),
    [],
  );

  let leave = () => {};

  const unblock = blockLeave((proceed: () => void) => {
    leave = proceed;

    return true;
  });

  assert.equal(history.back(), false);
  assert.deepEqual(restored, []);

  // The user agrees to leave.
  unblock();
  leave();
  assert.deepEqual(restored, [thread]);
  assert.equal(history.back(), true);
  assert.equal(history.forward(), false);
});
