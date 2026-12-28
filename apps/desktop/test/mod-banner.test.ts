import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {ModComposerBannerContribution} from '@n8n-werk/protocol/host-api/mods';

import {
  bannerKey,
  bannerPayload,
  keepDismissed,
  pickBanner,
} from '../src/renderer/src/features/mods/mod-banner.ts';

const banner = (
  id: string,
  extra: Partial<ModComposerBannerContribution> = {},
): ModComposerBannerContribution => ({
  id,
  modId: 'deploys',
  modName: 'Deploys',
  text: id,
  tone: 'neutral',
  ...extra,
});

const none = new Set<string>();

test('shows the most urgent banner, then one about this thread, then the oldest', () => {
  const first = banner('first');
  const second = banner('second');
  const here = banner('here', {threadId: 't1'});
  const bad = banner('bad', {tone: 'bad'});

  assert.equal(pickBanner([first, second], 't1', none), first);
  assert.equal(pickBanner([first, here], 't1', none), here);
  assert.equal(pickBanner([first, here, bad], 't1', none), bad);
  assert.equal(pickBanner([], 't1', none), null);
});

test("never shows one thread's banner in another thread or a new one", () => {
  const here = banner('here', {threadId: 't1'});

  assert.equal(pickBanner([here], 't2', none), null);
  assert.equal(pickBanner([here], null, none), null);
});

test('a dismissed banner stays away until its message changes', () => {
  const down = banner('staging', {text: 'Staging is down', detail: '1 min'});
  const dismissed = new Set([bannerKey(down)]);
  const show = (b: ModComposerBannerContribution) =>
    pickBanner([b], 't1', dismissed);

  assert.equal(show({...down, detail: '2 min'}), null);
  assert.notEqual(show({...down, text: 'Staging is up'}), null);
  assert.notEqual(show({...down, tone: 'bad'}), null);
  assert.equal(pickBanner([down, banner('next')], 't1', dismissed)?.id, 'next');
});

test('a dismissal is forgotten once the banner is gone', () => {
  const down = banner('staging');
  const dismissed = new Set([bannerKey(down)]);

  assert.equal(keepDismissed(dismissed, [down]), dismissed);
  assert.equal(keepDismissed(dismissed, []).size, 0);
});

test('filters banners by workspaceId and mod enabledWorkspaces, ranking thread > workspace > global', () => {
  const globalBanner = banner('global');
  const wsBanner = banner('ws', {workspaceId: 'ws-1'});
  const threadBanner = banner('thread', {threadId: 't1'});

  // In ws-1: thread-specific beats workspace-specific beats global.
  assert.equal(
    pickBanner([globalBanner, wsBanner], 't1', none, 'ws-1')?.id,
    'ws',
  );

  assert.equal(
    pickBanner([globalBanner, wsBanner, threadBanner], 't1', none, 'ws-1')?.id,
    'thread',
  );

  // In ws-2: ws-1 banner never appears.
  assert.equal(pickBanner([wsBanner], 't1', none, 'ws-2'), null);
  assert.equal(
    pickBanner([globalBanner, wsBanner], 't1', none, 'ws-2')?.id,
    'global',
  );

  // When the mod itself is restricted to ws-1, even its global banner stays hidden in ws-2 or when no workspace is active.
  const enabledWorkspaces = {deploys: ['ws-1']};
  assert.equal(
    pickBanner([globalBanner], 't1', none, 'ws-2', enabledWorkspaces),
    null,
  );

  assert.equal(
    pickBanner([globalBanner], 't1', none, null, enabledWorkspaces),
    null,
  );

  assert.equal(
    pickBanner([globalBanner], 't1', none, 'ws-1', enabledWorkspaces)?.id,
    'global',
  );

  // Empty enabledWorkspaces array blocks banners everywhere.
  assert.equal(
    pickBanner([globalBanner], 't1', none, 'ws-1', {deploys: []}),
    null,
  );

  assert.equal(
    pickBanner([globalBanner], 't1', none, null, {deploys: []}),
    null,
  );
});

test('adds the thread to what the button sends, without replacing what the mod set', () => {
  const context = {threadId: 't1', workspaceId: 'p1'};

  assert.deepEqual(bannerPayload(undefined, context), {
    ...context,
    projectId: 'p1',
  });

  assert.deepEqual(bannerPayload({env: 'staging', threadId: 't9'}, context), {
    env: 'staging',
    threadId: 't9',
    workspaceId: 'p1',
    projectId: 'p1',
  });

  assert.equal(bannerPayload('staging', context), 'staging');
});
