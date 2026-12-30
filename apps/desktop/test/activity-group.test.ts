import assert from 'node:assert/strict';
import test, {before, mock} from 'node:test';

import type {McpServerStatus} from '@n8n-werk/protocol';
import {type ComponentType, type Context, createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

import type {Item} from '../src/renderer/src/features/transcript/transcript-reducer';

type ToolItem = Extract<Item, {kind: 'tool'}>;
type McpBrand = Pick<McpServerStatus, 'icon' | 'catalogName'>;

mock.module('@/lib/vim-mode', {
  exports: {useVimMode: () => false, setVimMode: () => {}},
});

mock.module('@/features/vim/vim-key-hint', {
  exports: {VimKeyHint: () => null},
});

let ActivityGroup: ComponentType<{items: ToolItem[]}>;
let McpBrandsContext: Context<Record<string, McpBrand>>;

before(async () => {
  const groupFile =
    '../src/renderer/src/features/transcript/activity-group.tsx';

  const brandsFile = '../src/renderer/src/features/mcp/use-mcp-brands.ts';

  ({ActivityGroup} = (await import(groupFile)) as {
    ActivityGroup: typeof ActivityGroup;
  });

  ({McpBrandsContext} = (await import(brandsFile)) as {
    McpBrandsContext: typeof McpBrandsContext;
  });
});

const call = (server: string): ToolItem => ({
  kind: 'tool',
  id: server,
  tool: `mcp__${server}__search`,
  input: {},
  output: '',
  status: 'ok',
});

const summary = (servers: string[], brands: Record<string, McpBrand>) =>
  renderToStaticMarkup(
    createElement(
      McpBrandsContext.Provider,
      {value: brands},
      createElement(ActivityGroup, {items: servers.map(call)}),
    ),
  );

test('the activity summary spells catalog servers like the catalog and others as the user named them', () => {
  const html = summary(['n8n', 'github', 'n8n-sasha'], {
    n8n: {catalogName: 'n8n'},
    github: {catalogName: 'GitHub'},
    'n8n-sasha': {},
  });

  assert.match(html, />n8n</);
  assert.match(html, />GitHub</);
  assert.match(html, />n8n-sasha</);
  assert.doesNotMatch(html, /\bcapitalize\b/);
});

test('servers folded into "more" keep their catalog spelling in the tooltip', () => {
  const html = summary(['n8n', 'linear', 'slack', 'incident-io'], {
    'incident-io': {catalogName: 'incident.io'},
  });

  assert.match(html, /title="incident\.io search"/);
});

test('a server that is no longer connected shows the name it was called by', () => {
  assert.match(summary(['n8n'], {}), />n8n</);
});
