import assert from 'node:assert/strict';
import {join} from 'node:path';
import {test} from 'node:test';

import {type Browser, chromium, firefox, type Page} from 'playwright-core';
import {build, type Rollup} from 'vite';

/** The web app's side of a mod link, as `window.links`. */
async function bundle(): Promise<string> {
  const result = (await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      minify: false,
      lib: {
        entry: join(import.meta.dirname, 'fixtures/mod-links-entry.ts'),
        formats: ['iife'],
        name: 'links',
      },
    },
  })) as Rollup.RollupOutput[];

  return result[0]!.output[0].code;
}

const appPage = (script: string) => `<!doctype html>
<button id="own">Werk's own button</button>
<iframe id="frame" sandbox="allow-scripts allow-forms" src="https://mod.test/"></iframe>
<script>${script}</script>
<script>
var ran = {};
addEventListener('message', links.modMessageHandler({
  frame: () => frame.contentWindow,
  nonce: 'n',
  modId: 'mod',
  ready() {},
  // The mod goes on to run something in the app after wait ms.
  rpc: async (name, wait) => {
    const pressed = links.frameCallGesture(undefined, frame, 'n');
    await new Promise(resolve => setTimeout(resolve, wait));
    ran[name] = await pressed();
  },
  browserOpenModIds: async () => [],
  openBrowserTab: async () => {},
  userGesture: () => links.frameGesture(undefined, frame, 'n'),
  openWebLink: links.openInSystemBrowser,
}));
</script>`;

const MOD_PAGE = `<!doctype html>
<a id="link" href="https://example.com/">link</a> <button id="button">button</button> <button id="calls">calls</button>
<script>
const ask = () => parent.postMessage(
  {__loopModNonce: 'n', type: 'open-link', reqId: 1, payload: {url: link.href}}, '*');
link.onclick = event => { event.preventDefault(); ask(); };
const call = (method, payload) => parent.postMessage(
  {__loopModNonce: 'n', type: 'rpc', reqId: 1, method, payload}, '*');
calls.onclick = () => { call('first', 0); call('later', 600); };
onmessage = event => { if (event.data === 'call') call('byItself', 600); else for (let i = 0; i < event.data; i++) ask(); };
</script>`;

for (const type of [chromium, firefox]) {
  test(`a mod's link opens one window per press in ${type.name()}`, async t => {
    let browser: Browser;

    try {
      browser = await type
        // Playwright turns Firefox's popup blocker off.
        .launch({firefoxUserPrefs: {'dom.disable_open_during_load': true}})
        // CI has Chrome, not Playwright's own Chromium.
        .catch(err =>
          type === chromium
            ? type.launch({channel: 'chrome'})
            : Promise.reject(err),
        );
    } catch (err) {
      // Not installed here (`npx playwright-core install`).
      return t.skip(String(err).split('\n')[0]);
    }

    t.after(() => browser.close());
    const app = appPage(await bundle());

    /** How many windows open when the user, or the mod's script, does this on a fresh page. */
    const windows = async (act: (page: Page) => Promise<unknown>) => {
      const context = await browser.newContext();
      await context.route('**/*', route => {
        const {hostname} = new URL(route.request().url());
        const body = {'app.test': app, 'mod.test': MOD_PAGE}[hostname];

        return route.fulfill({contentType: 'text/html', body: body ?? 'page'});
      });

      const page = await context.newPage();
      await page.goto('https://app.test/');
      await page.frameLocator('#frame').locator('#link').waitFor();
      let count = 0;
      context.on('page', () => (count += 1));
      await act(page);
      await page.waitForTimeout(400);
      await context.close();

      return count;
    };

    const inFrame = (page: Page, id: string) =>
      page.frameLocator('#frame').locator(id);

    const script = (page: Page, asks: number) =>
      page.evaluate(
        `document.querySelector('#frame').contentWindow.postMessage(${asks}, '*')`,
      );

    assert.equal(await windows(page => inFrame(page, '#link').click()), 1);

    assert.equal(
      await windows(async page => {
        await inFrame(page, '#link').focus();
        await page.keyboard.press('Enter');
      }),
      1,
      'with the keyboard',
    );

    assert.equal(
      await windows(async page => {
        await page.click('#own');
        await inFrame(page, '#link').click();
      }),
      1,
      "right after a press in Werk's page",
    );

    assert.equal(await windows(page => script(page, 1)), 0, 'with no press');

    assert.equal(
      await windows(async page => {
        await page.click('#own');
        await script(page, 1);
      }),
      0,
      "with only a press in Werk's page",
    );

    assert.equal(
      await windows(async page => {
        await inFrame(page, '#button').click();
        await script(page, 3);
      }),
      1,
      'when one press is used three times',
    );

    assert.equal(
      await windows(async page => {
        await page.evaluate(
          "document.querySelector('#frame').contentWindow.postMessage('call', '*')",
        );

        await page.waitForTimeout(100);
        await inFrame(page, '#calls').click();
        await page.waitForFunction('Object.keys(ran).length === 3');

        assert.deepEqual(await page.evaluate('ran'), {
          first: true,
          byItself: false,
          later: false,
        });
      }),
      0,
      'a call uses only a press made before it, once',
    );
  });
}
