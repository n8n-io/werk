import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {ModPanelContribution} from '@n8n-werk/protocol/host-api/mods';

import {
  isBotPanelTab,
  modPanelSurface,
  resolveBotPanelTab,
  visibleBotPanelTabs,
  visiblePanelTabs,
  whyNoPanelTab,
} from '../src/renderer/src/app/panel-state';

const panel = (
  id: string,
  rest: Partial<ModPanelContribution> = {},
): ModPanelContribution => ({
  id,
  modId: 'm',
  modName: 'M',
  title: id,
  mode: 'view',
  ...rest,
});

describe('visiblePanelTabs', () => {
  it('keeps git, schedule and issue tabs to where they apply', () => {
    assert.deepEqual(visiblePanelTabs(true), [
      'changes',
      'files',
      'agents',
      'ports',
      'scripts',
    ]);

    assert.deepEqual(visiblePanelTabs(false, true), [
      'files',
      'agents',
      'scripts',
      'schedules',
    ]);
  });

  it('shows Issue right after Source control, only for a linked thread', () => {
    assert.deepEqual(visiblePanelTabs(true, true, true), [
      'changes',
      'issue',
      'files',
      'agents',
      'ports',
      'scripts',
      'schedules',
    ]);

    assert.deepEqual(visiblePanelTabs(false, false, true), [
      'issue',
      'files',
      'agents',
      'scripts',
    ]);
  });

  it('shows project pull requests only when asked to', () => {
    assert.ok(!visiblePanelTabs(true, true, true).includes('pulls'));
    assert.ok(visiblePanelTabs(true, true, true, [], true).includes('pulls'));
  });

  it('gives the same list for the same tabs', () => {
    assert.equal(visiblePanelTabs(true, true), visiblePanelTabs(true, true));
  });
});

describe('mod panels by conversation', () => {
  const panels = [
    panel('old'),
    panel('thread', {surfaces: ['thread']}),
    panel('both', {surfaces: ['thread', 'bot']}),
    panel('bot', {surfaces: ['bot']}),
    panel('rail', {surfaces: ['thread', 'bot'], railPage: 'page'}),
  ];

  const mods = (tabs: readonly string[]) =>
    tabs.filter(t => t.startsWith('mod:'));

  it('shows a panel in bot chats only when it opted in', () => {
    assert.deepEqual(visibleBotPanelTabs(false, panels), [
      'requests',
      'folders',
      'mod:m:both',
      'mod:m:bot',
    ]);

    assert.deepEqual(mods(visiblePanelTabs(false, true, false, panels)), [
      'mod:m:old',
      'mod:m:thread',
      'mod:m:both',
    ]);
  });

  it('still applies when: a bot chat is an open conversation, with or without git', () => {
    const conditional = [
      panel('git', {surfaces: ['bot'], when: 'git'}),
      panel('open', {surfaces: ['bot'], when: 'thread'}),
    ];

    assert.deepEqual(mods(visibleBotPanelTabs(false, conditional)), [
      'mod:m:open',
    ]);

    assert.deepEqual(mods(visibleBotPanelTabs(true, conditional)), [
      'mod:m:git',
      'mod:m:open',
    ]);
  });

  it('goes back to Requests when the open panel is gone', () => {
    assert.equal(
      resolveBotPanelTab('mod:m:both', visibleBotPanelTabs(false, panels)),
      'mod:m:both',
    );

    assert.equal(
      resolveBotPanelTab('mod:m:both', visibleBotPanelTabs(false)),
      'requests',
    );

    assert.ok(isBotPanelTab('mod:m:both'));
    assert.ok(!isBotPanelTab('changes'));
    assert.ok(!isBotPanelTab(null));
  });

  it('opens a panel where it shows, preferring the open conversation', () => {
    assert.equal(modPanelSurface(panels[0], 'bot'), 'thread');
    assert.equal(modPanelSurface(panels[2], 'bot'), 'bot');
    assert.equal(modPanelSurface(panels[2], 'thread'), 'thread');
    assert.equal(modPanelSurface(panels[3], 'thread'), 'bot');
    assert.equal(modPanelSurface(undefined, 'bot'), 'bot');
  });
});

describe('whyNoPanelTab', () => {
  it('opens a tab the panel in front has', () => {
    assert.equal(whyNoPanelTab('ports', visiblePanelTabs(true)), null);
  });

  it("names a thread's own tabs when one isn't there now", () => {
    assert.equal(
      whyNoPanelTab('ports', visiblePanelTabs(false)),
      'This panel has no ports tab. It has files, agents, scripts.',
    );
  });

  it("doesn't take a thread's tab for one of a bot chat's, and leaves out mods' ids", () => {
    assert.equal(
      whyNoPanelTab(
        'files',
        visibleBotPanelTabs(true, [panel('notes', {surfaces: ['bot']})]),
      ),
      'This panel has no files tab. It has requests, folders.',
    );
  });

  it('says no for a panel without tabs, such as a task beside its list', () => {
    assert.equal(whyNoPanelTab('files', []), 'This panel has no files tab.');
  });
});
