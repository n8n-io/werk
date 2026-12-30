import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

mock.module('@/lib/host', {
  exports: {
    host: {
      searchCode: async () => [
        {path: 'shop/src/orders.ts', line: 216, text: 'refund(order);'},
      ],
    },
    local: () => null,
  },
});

// Loaded through a variable so tsconfig.node.json doesn't pull renderer aliases into its program.
const commandsModule =
  '../src/renderer/src/features/command-palette/explorer-commands.tsx';

test('picking a match of the search in file contents opens its file at its line', async () => {
  const {explorerCommands} = await import(commandsModule);
  const opened: unknown[][] = [];

  const search = explorerCommands({
    open: (...args: unknown[]) => opened.push(args),
  }).find((c: {id: string}) => c.id === 'explorer:search');

  const [match] = await search.search('refund');
  match.run();

  assert.deepEqual(opened, [['shop/src/orders.ts', 216]]);
});
