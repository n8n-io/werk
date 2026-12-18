import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {McpFollow} from '@n8n-loop/protocol';

import {currentNotices} from '../src/threads/follow-updates.ts';

const pagedFollow: McpFollow = {
  name: 'example',
  event: 'conveyor.run',
  arguments: {runId: 1},
  notices: [
    {
      label: 'Item',
      key: 'id',
      detail: 'text',
      snapshot: {
        tool: 'list_items',
        rows: 'items',
        page: {next: 'nextBefore', before: 'before'},
      },
    },
  ],
};

test('currentNotices rejects repeated page cursors', async () => {
  await assert.rejects(
    currentNotices(pagedFollow, async () => ({
      items: [{id: 'a', text: 'hello'}],
      nextBefore: 'same-cursor',
    })),
    /Repeated page cursor/,
  );
});

test('currentNotices enforces MAX_PAGES pagination limit', async () => {
  let page = 0;
  await assert.rejects(
    currentNotices(pagedFollow, async () => {
      page += 1;

      return {
        items: [{id: `item-${page}`, text: `row ${page}`}],
        nextBefore: `cursor-${page}`,
      };
    }),
    /Too many snapshot pages/,
  );

  assert.equal(page, 50);
});
