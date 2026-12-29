import assert from 'node:assert/strict';
import {test} from 'node:test';

import {LUCIDE_ICON_NAMES} from '../src/host-api/icons.ts';
import {WORKSPACE_COLORS, type WorkspaceIcon} from '../src/host-api/types.ts';
import {
  isWorkspaceGlyph,
  WORKSPACE_GLYPHS,
  randomWorkspaceIcon,
} from '../src/host-api/workspace-icons.ts';

test('random project icons spread over the colors and glyphs before repeating', () => {
  const icons: WorkspaceIcon[] = [];
  for (let i = 0; i < 14; i++) icons.push(randomWorkspaceIcon(icons));

  // Fourteen colors are in the draw: not gray (the default's look) or white.
  assert.equal(new Set(icons.map(i => i.color)).size, 14);
  assert.equal(new Set(icons.map(i => i.glyph)).size, 14);

  for (const icon of icons) {
    assert.ok(WORKSPACE_COLORS.includes(icon.color));
    assert.ok((WORKSPACE_GLYPHS as readonly string[]).includes(icon.glyph));
    assert.ok(!['gray', 'white'].includes(icon.color));
    assert.notEqual(icon.glyph, 'stack');
  }
});

test('projects without an icon, or with an emoji, do not upset the pick', () => {
  const icon = randomWorkspaceIcon(
    [undefined, {glyph: '🐇', color: 'blush'}],
    () => 0,
  );

  assert.deepEqual(icon, {glyph: 'box', color: 'red'});
});

test('a glyph can be an original id, any Lucide name, or one emoji', () => {
  for (const id of WORKSPACE_GLYPHS) assert.ok(isWorkspaceGlyph(id), id);
  assert.ok(LUCIDE_ICON_NAMES.length > 1500);
  for (const name of ['git-branch', 'flask-conical', 'arrow-down-0-1', 'home'])
    assert.ok(isWorkspaceGlyph(name), name);
  for (const emoji of ['🐇', '🇩🇪', '👩‍💻'])
    assert.ok(isWorkspaceGlyph(emoji), emoji);

  for (const bad of ['not-a-glyph', 'GitBranch', '', '🐇🐇', 'a🐇'])
    assert.ok(!isWorkspaceGlyph(bad), bad);
});
