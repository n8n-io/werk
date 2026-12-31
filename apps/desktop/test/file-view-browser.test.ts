import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';

import {chromium, type Page} from 'playwright-core';
import {build, type Rollup} from 'vite';

/** Heavy parts of the tab, which these tests don't look into, by the end of what they're imported as. */
const STUBS: Record<string, string[]> = {
  '/changes/lazy-viewers': ['CompareEditor', 'DiffViewer', 'FileEditor'],
  '/changes/changes-page': ['ReviewMenu', 'ViewedToggle'],
  '/components/markdown': ['Markdown'],
  '/doc-editor/doc-editor': ['DocEditor'],
};

const stubFor = (id: string) => {
  const end = Object.keys(STUBS).find(key => id.endsWith(key));

  return end ? `\0stub:${end}` : null;
};

/** The tab of one file, as `window.view`. */
async function bundle(): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    define: {'process.env.NODE_ENV': '"production"'},
    resolve: {
      alias: {'@': join(import.meta.dirname, '../src/renderer/src')},
    },
    plugins: [
      {
        name: 'stubs',
        enforce: 'pre',
        resolveId: stubFor,
        // What's loaded only when it's needed isn't here.
        resolveDynamicImport: id =>
          (typeof id === 'string' && stubFor(id)) || false,
        load: id =>
          id.startsWith('\0stub:')
            ? STUBS[id.slice('\0stub:'.length)]!.map(
                name => `export const ${name} = () => '${name}';`,
              ).join('\n')
            : null,
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: join(import.meta.dirname, 'fixtures/file-view-entry.js'),
        formats: ['iife'],
        name: 'view',
      },
    },
  })) as Rollup.RollupOutput[];

  return result[0]!.output[0].code;
}

test("a file's tab, as the file changes on disk under unsaved edits", async t => {
  const browser = await chromium
    .launch()
    // CI has Chrome, not Playwright's own Chromium.
    .catch(() => chromium.launch({channel: 'chrome'}))
    .catch((err: unknown) => String(err).split('\n')[0]);

  // Not installed here (`npx playwright-core install`).
  if (typeof browser !== 'object') return t.skip(browser);
  t.after(() => browser.close());
  const script = await bundle();

  const open = async (): Promise<Page> => {
    const page = await browser.newPage();
    page.on('pageerror', err => assert.fail(err));
    await page.setContent('<!doctype html>');
    await page.evaluate('window.n8nWerk = {}');
    await page.addScriptTag({content: script});

    return page;
  };

  const text = (value: string) =>
    `view.put(${JSON.stringify({type: 'text', text: value})})`;

  await t.test(
    'something that is no text keeps the edits to a file that was there',
    async () => {
      const page = await open();
      await page.evaluate(text(''));
      await page.evaluate("view.type('', 'mine')");
      await page.evaluate('view.put(null)');
      await page.evaluate("view.put({type: 'unsupported', reason: 'Binary'})");
      assert.equal(await page.evaluate('view.draft()?.text'), 'mine');
      await page.evaluate(text(''));
      assert.equal(await page.evaluate('view.draft()?.text'), 'mine');
    },
  );

  await t.test('comparing ends with the conflict', async () => {
    const page = await open();
    const views = page.getByRole('button', {name: 'Source', exact: true});
    const compare = page.getByRole('button', {name: 'Compare'});
    await page.evaluate(text('one'));
    await page.evaluate("view.type('one', 'mine')");
    await page.evaluate(text('theirs'));
    await compare.click();
    assert.equal(await views.count(), 0);

    await page.evaluate(text('one'));
    assert.equal(await compare.count(), 0);
    assert.equal(await views.count(), 1);

    await page.evaluate(text('theirs'));
    assert.equal(await compare.getAttribute('aria-pressed'), 'false');
  });
});
