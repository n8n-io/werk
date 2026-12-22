import assert from 'node:assert/strict';
import {test} from 'node:test';

import {kitUrl} from '@n8n-werk/protocol/host-api/preview';

import {canvasDocument} from '../src/canvas/canvas-kit';

const parts = (doc: string) => {
  const style = /<style>([\s\S]*?)<\/style>/.exec(doc)?.[1] ?? '';
  const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    m => m[1] ?? '',
  );

  return {style, scripts};
};

test('canvasDocument wraps a fragment in a page with the kit and an escaped title', () => {
  const doc = canvasDocument('A <b> & c', '<p>hi</p>');

  assert.match(doc, /^<!doctype html><html><head><meta charset="utf-8">/);
  assert.match(doc, /<title>A &lt;b&gt; &amp; c<\/title>/);
  assert.match(doc, /<body><p>hi<\/body>|<body><p>hi<\/p><\/body>/);

  const {style, scripts} = parts(doc);

  // The mode script runs first, then the kit's.
  const [mode = '', kit = ''] = scripts;

  assert.equal(scripts.length, 2);
  assert.match(mode, /dataset\.mode/);
  assert.match(kit, /window\.canvas = \{/);
  assert.match(style, /--color-canvas/);
});

test("canvasDocument fills in the kit files' addresses", () => {
  const doc = canvasDocument('t', '');

  assert.ok(!doc.includes('__KIT__'));
  assert.ok(doc.includes(kitUrl('inter.woff2')));
  assert.ok(doc.includes(kitUrl('mermaid.js')));
  assert.ok(doc.includes(kitUrl('elk.js')));
});

test('the kit script is valid JavaScript', () => {
  const {scripts} = parts(canvasDocument('t', ''));

  for (const script of scripts) assert.doesNotThrow(() => new Function(script));
});

test('the kit disables Mermaid startOnLoad immediately on script load and passes darkMode', () => {
  const {scripts} = parts(canvasDocument('t', ''));
  const kit = scripts[1] ?? '';

  assert.match(
    kit,
    /s\.onload\s*=\s*\(\)\s*=>\s*\{[\s\S]*?window\.mermaid\.initialize\(\{startOnLoad:\s*false\}\)/,
  );

  assert.match(kit, /darkMode:\s*isDark/);
});

test('canvasDocument puts the kit into a page that has its own head or html', () => {
  const withHead = canvasDocument(
    't',
    '<html><head><title>Mine</title></head><body>x</body></html>',
    ':root{--theme:1}',
  );

  assert.match(withHead, /^<html><head><meta charset="utf-8">/);
  assert.match(withHead, /<title>Mine<\/title>/);
  assert.ok(!withHead.includes('<title>t</title>'));
  // A theme goes after the kit's own CSS so it wins.
  assert.match(
    parts(withHead).style,
    /--color-canvas[\s\S]*:root\{--theme:1\}$/,
  );

  const withHtml = canvasDocument('t', '<html lang="en"><body>z</body></html>');

  assert.match(withHtml, /^<html lang="en"><head><meta charset="utf-8">/);
  assert.match(withHtml, /<\/head><body>z<\/body><\/html>$/);
});
