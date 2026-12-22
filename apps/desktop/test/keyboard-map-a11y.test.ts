import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  buildKeyboardRows,
  formatKeyAriaLabel,
  formatKeyBadge,
} from '../src/renderer/src/features/settings/keyboard-map-keys.ts';
import {
  SHORTCUT_ENTRIES,
  shortcutsForKey,
} from '../src/renderer/src/features/settings/shortcut-catalog.ts';

const normalizeText = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

test('every keyboard map keycap accessible name contains its visible text (WCAG label-content-name-mismatch)', () => {
  for (const isMac of [true, false]) {
    const rows = buildKeyboardRows(isMac);

    for (const row of rows) {
      for (const key of row) {
        const visible = formatKeyBadge(key);
        const boundLabels = shortcutsForKey(
          SHORTCUT_ENTRIES,
          key.id,
          isMac,
          'all',
        ).map(entry => entry.label);

        const ariaLabel = formatKeyAriaLabel(key, boundLabels);
        const normalizedVisible = normalizeText(visible);
        const normalizedAria = normalizeText(ariaLabel);

        if (normalizedVisible) {
          assert.ok(
            normalizedAria.includes(normalizedVisible),
            `Expected aria-label "${ariaLabel}" to include visible text "${visible}" (key=${key.id}, isMac=${isMac})`,
          );
        }
      }
    }
  }
});
