import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  SETTINGS_INDEX,
  searchSettings,
  tabMatchCounts,
} from '../src/renderer/src/features/settings/settings-search-index';
import {
  type SettingsTabId,
  shownTabs,
} from '../src/renderer/src/features/settings/shown-tabs';

const ALL_TABS: readonly {
  id: SettingsTabId;
  flag?: string;
  localOnly?: boolean;
}[] = [
  {id: 'editor'},
  {id: 'accessibility'},
  {id: 'terminal'},
  {id: 'shortcuts'},
  {id: 'models'},
  {id: 'agent'},
  {id: 'mcp'},
  {id: 'skills'},
  {id: 'mods', flag: 'mods', localOnly: true},
  {id: 'cloud'},
  {id: 'updates', localOnly: true},
  {id: 'flags'},
  {id: 'advanced'},
];

describe('settings search', () => {
  it('every index entry points to a valid settings tab and has a unique id', () => {
    const validTabs = new Set(ALL_TABS.map(t => t.id));
    const seen = new Set<string>();

    for (const entry of SETTINGS_INDEX) {
      assert.ok(
        validTabs.has(entry.tab),
        `Unknown tab ${entry.tab} on ${entry.id}`,
      );

      assert.ok(!seen.has(entry.id), `Duplicate entry id: ${entry.id}`);
      seen.add(entry.id);
    }
  });

  it('finds settings by everyday synonyms and labels the matched synonym', () => {
    const yolo = searchSettings('yolo');
    assert.ok(yolo.length > 0);
    assert.equal(yolo[0]!.entry.id, 'agent-policy');
    assert.equal(yolo[0]!.entry.title, 'Approval policy');

    const mute = searchSettings('mute');
    assert.equal(mute[0]!.entry.id, 'editor-chime');
    assert.equal(mute[0]!.matchedSynonym, 'mute');

    const caffeine = searchSettings('caffeine');
    assert.equal(caffeine[0]!.entry.id, 'agent-awake');
    assert.equal(caffeine[0]!.entry.tab, 'agent');
    assert.equal(caffeine[0]!.matchedSynonym, 'caffeine');

    const termTheme = searchSettings('terminal theme');
    assert.equal(termTheme[0]!.entry.id, 'term-theme');
    assert.equal(termTheme[0]!.entry.title, 'Terminal theme');
  });

  it('tolerates minor typos in longer queries', () => {
    const typo = searchSettings('sanbox');
    assert.ok(
      typo.some(r => r.entry.id === 'agent-sandbox'),
      'Expected "sanbox" to match Sandbox commands',
    );
  });

  it('matches multi-word queries across title, section, and keywords', () => {
    const res = searchSettings('terminal font');
    assert.ok(res.length >= 2);
    assert.ok(res.every(r => r.entry.tab === 'terminal'));
  });

  it('respects allowedTabs so hidden or cloud-only tabs never leak into results', () => {
    const webTabs = new Set(
      shownTabs(ALL_TABS, () => false, false).map(t => t.id),
    );

    assert.ok(!webTabs.has('updates'));
    assert.ok(!webTabs.has('mods'));

    const updateResults = searchSettings('update', webTabs);
    assert.ok(updateResults.every(r => r.entry.tab !== 'updates'));

    const modResults = searchSettings('mods', webTabs);
    assert.ok(modResults.every(r => r.entry.tab !== 'mods'));
  });

  it('computes per-tab match counts accurately and avoids prose false positives', () => {
    const results = searchSettings('theme');
    assert.ok(
      results.every(r => r.entry.id !== 'term-ligatures'),
      'Expected "theme" not to fuzzy-match "them" in Font ligatures description',
    );

    const counts = tabMatchCounts(results);
    assert.ok((counts.get('editor') ?? 0) >= 2);
    assert.ok((counts.get('terminal') ?? 0) >= 2);
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    assert.equal(total, results.length);
  });

  it('returns an empty array for blank or gibberish queries', () => {
    assert.deepEqual(searchSettings(''), []);
    assert.deepEqual(searchSettings('   '), []);
    assert.deepEqual(searchSettings('zzzznotasetting'), []);
  });
});
