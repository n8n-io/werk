import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';

import {chromium} from 'playwright-core';
import {build, type Rollup} from 'vite';

/** The palette, as `window.palette`. */
async function bundle(): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    define: {'process.env.NODE_ENV': '"production"'},
    resolve: {
      alias: {'@': join(import.meta.dirname, '../src/renderer/src')},
    },
    // What's loaded only when it's needed isn't here.
    plugins: [{name: 'no-chunks', resolveDynamicImport: () => false}],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: join(import.meta.dirname, 'fixtures/palette-entry.js'),
        formats: ['iife'],
        name: 'palette',
      },
    },
  })) as Rollup.RollupOutput[];

  return result[0]!.output[0].code;
}

test('a mod opening the palette with the same words again finds what is there now', async t => {
  const browser = await chromium
    .launch()
    // CI has Chrome, not Playwright's own Chromium.
    .catch(() => chromium.launch({channel: 'chrome'}))
    .catch((err: unknown) => String(err).split('\n')[0]);

  // Not installed here (`npx playwright-core install`).
  if (typeof browser !== 'object') return t.skip(browser);
  t.after(() => browser.close());

  const page = await browser.newPage();
  page.on('pageerror', err => assert.fail(err));
  await page.setContent('<!doctype html>');
  await page.evaluate('window.n8nWerk = {}');
  await page.addScriptTag({content: await bundle()});
  const row = (name: string) => page.getByText(name, {exact: true});

  await page.evaluate("palette.openOwn('thread')");
  await row('Thread one').waitFor();

  // Closed and opened again.
  await page.evaluate('palette.close()');
  await row('Thread two').waitFor({state: 'detached'});
  await page.evaluate("palette.threads.delete('Thread one')");
  await page.evaluate("palette.openOwn('thread')");
  await row('Thread two').waitFor();
  assert.equal(await row('Thread one').count(), 0);

  // Opened again by the command that closes it, so it never went.
  await page.evaluate("palette.threads.delete('Thread two')");
  await page.evaluate("palette.threads.add('Thread three')");
  await page.evaluate("palette.close(), palette.openOwn('thread')");
  await row('Thread three').waitFor();
  assert.equal(await row('Thread two').count(), 0);
});
