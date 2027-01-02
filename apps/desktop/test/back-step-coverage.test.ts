import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import test from 'node:test';

const src = resolve(import.meta.dirname, '../src/renderer/src');

const files = readdirSync(src, {recursive: true, encoding: 'utf8'})
  .filter(f => f.endsWith('.tsx'))
  .map(f => ({
    path: f.replaceAll('\\', '/'),
    text: readFileSync(join(src, f), 'utf8'),
  }));

const POPUP_IMPORT =
  /import\s*\{([^}]*)\}\s*from\s*["']@base-ui\/react\/(?:alert-dialog|combobox|autocomplete|context-menu|dialog|drawer|menu|popover|select)["']/g;

/** Whether a file renders the root of a Base UI popup itself, under whatever name it imports it. */
function rendersPopupRoot(text: string): boolean {
  return [...text.matchAll(POPUP_IMPORT)].some(([, names]) =>
    names!
      .split(',')
      .map(n =>
        n
          .trim()
          .split(/\s+as\s+/)
          .at(-1)!,
      )
      .some(
        name => name && new RegExp(`\\b${name}\\.Root\\b(?!\\.)`).test(text),
      ),
  );
}

test('Base UI popups are opened through components/ui, where Back closes them on a phone', () => {
  const roots = files.filter(f => rendersPopupRoot(f.text));
  assert.ok(
    roots.length >= 6,
    'the check no longer finds the popups it is for',
  );

  assert.deepEqual(
    roots.filter(f => !f.path.startsWith('components/ui/')).map(f => f.path),
    [],
    'Use the root from components/ui instead of the one from @base-ui/react',
  );

  assert.deepEqual(
    roots
      .filter(f => !/\{\.\.\.use(?:Popup|Picker)BackStep\(/.test(f.text))
      .map(f => f.path),
    [],
    'Spread usePopupBackStep or usePickerBackStep (lib/use-back-steps.ts) over the root',
  );
});

test('overlays made by hand give Back a step too', () => {
  const own = files.filter(
    f =>
      !f.path.startsWith('components/ui/') &&
      f.text
        .split('\n')
        .some(
          l =>
            l.includes('fixed inset-0') && !l.includes('pointer-events-none'),
        ),
  );

  assert.ok(own.length > 0, 'the check no longer finds the overlays it is for');

  assert.deepEqual(
    own.filter(f => !f.text.includes('useOverlayBackStep(')).map(f => f.path),
    [],
    'Call useOverlayBackStep (lib/use-back-steps.ts) with how to close it',
  );
});
