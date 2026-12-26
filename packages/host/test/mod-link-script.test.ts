import assert from 'node:assert/strict';
import {test} from 'node:test';

import {type Browser, chromium, firefox, type Frame} from 'playwright-core';

import {MOD_LINK_SCRIPT} from '../src/mods/mod-link-script.ts';

const HREF = 'https://example.com/page';

const link = (id: string, attributes = '', inside = id) =>
  `<p><a id="${id}" href="${HREF}" ${attributes}>${inside}</a></p>`;

/** A mod's page, with links handled in the ways mods handle them. */
const MOD_PAGE = `<!doctype html><script>
const request = (type, method, payload) => {
  parent.postMessage({type, ...payload}, '*');
  return Promise.resolve();
};
${MOD_LINK_SCRIPT}
</script>
${link('plain')}
${link('self', 'target="_self"')}
${link('blank', 'target="_blank"')}
${link('nested', '', '<b><i id="deep">nested</i></b>')}
${link('download', 'download')}
${link('mousedown', 'onmousedown="event.preventDefault()"')}
${link('stops', 'onclick="event.stopPropagation()"')}
${link('stops-now', 'onclick="event.stopImmediatePropagation()"')}
${link('stops-prevents', 'onclick="event.stopPropagation(); event.preventDefault()"')}
${link('stops-then-prevents')}
${link('stops-then-returns-false')}
${link('stops-twice')}
<div id="row">${link('row-stops')}</div>
${link('prevents', 'onclick="event.preventDefault()"')}
${link('returns-false', 'onclick="return false"')}
${link('window-prevents')}
${link('editable', 'contenteditable="true"')}
<p><svg width="60" height="20"><a id="svg" href="${HREF}"><text y="15">svg</text></a></svg></p>
<p id="shadow"></p>
<p><a id="anchor" href="#below">anchor</a></p>
<p><a id="mail" href="mailto:a@b.c">mail</a></p>
<p><button id="button">button</button> <button id="scripted" onclick="plain.click()">scripted</button></p>
<p id="below">below</p>
<script>
shadow.attachShadow({mode: 'open'}).innerHTML = '<a href="${HREF}">shadow</a>';
addEventListener('click', e => {
  if (e.target.id === 'window-prevents') e.preventDefault();
});
const on = (id, ...handlers) => {
  for (const handler of handlers)
    document.getElementById(id).addEventListener('click', handler);
};
const stop = e => e.stopPropagation();
on('stops-then-prevents', stop, e => e.preventDefault());
on('stops-then-returns-false', stop);
document.getElementById('stops-then-returns-false').onclick = () => false;
on('stops-twice', stop, stop);
document.getElementById('row').addEventListener('click', stop, true);
</script>`;

const APP_PAGE = `<!doctype html><script>
sent = [];
addEventListener('message', e => sent.push(e.data));
</script>
<iframe sandbox="allow-scripts allow-forms" src="https://mod.test/" width="600" height="900"></iframe>`;

interface Sent {
  type: string;
  url: string;
  modified: boolean;
}

for (const type of [chromium, firefox]) {
  test(`web links in a mod's frame reach Werk in ${type.name()}`, async t => {
    let browser: Browser;

    try {
      // CI has Chrome, not Playwright's own Chromium.
      browser = await type
        .launch()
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
    const page = await browser.newPage();
    await page.route('**/*', route => {
      const body = {'app.test': APP_PAGE, 'mod.test': MOD_PAGE}[
        new URL(route.request().url()).hostname
      ];

      return route.fulfill({contentType: 'text/html', body: body ?? 'away'});
    });

    await page.goto('https://app.test/');
    const mod = page.frames().find(f => f.url().includes('mod.test')) as Frame;
    await mod.waitForSelector('#below');

    const sentBy = async (act: () => Promise<void>) => {
      await act();
      await page.waitForTimeout(60);
      assert.match(mod.url(), /^https:\/\/mod\.test\//, 'the frame stayed');

      return page.evaluate('sent.splice(0)') as Promise<Sent[]>;
    };

    const opens = [{type: 'open-link', url: HREF, modified: false}];
    const system = [{type: 'open-link', url: HREF, modified: true}];

    const click = (
      selector: string,
      options: Parameters<Frame['click']>[1] = {},
    ) => sentBy(() => mod.click(selector, options));

    for (const id of [
      '#plain',
      '#self',
      '#blank',
      '#deep',
      '#mousedown',
      '#stops',
      '#stops-now',
      '#stops-twice',
      '#row-stops',
      '#svg text',
      '#shadow a',
      '#scripted',
    ])
      await t.test(`${id} opens once`, async () => {
        assert.deepEqual(await click(id), opens);
        assert.deepEqual(await click(id), opens, 'and again');
      });

    for (const id of [
      '#prevents',
      '#returns-false',
      '#stops-prevents',
      '#stops-then-prevents',
      '#stops-then-returns-false',
      '#window-prevents',
      '#editable',
      '#anchor',
      '#button',
    ])
      await t.test(`${id} is the mod's own`, async () => {
        assert.deepEqual(await click(id), []);
        assert.deepEqual(await click('#plain'), opens, 'the next link opens');
      });

    await t.test(
      'modifiers, middle click and download ask for the default browser',
      async () => {
        for (const key of ['Meta', 'Shift', 'Alt'] as const)
          assert.deepEqual(
            await click('#plain', {modifiers: [key]}),
            system,
            key,
          );
        // On macOS a Control-click is a right click.
        if (process.platform !== 'darwin')
          assert.deepEqual(
            await click('#plain', {modifiers: ['Control']}),
            system,
          );
        assert.deepEqual(await click('#plain', {button: 'middle'}), system);
        assert.deepEqual(await click('#stops', {button: 'middle'}), system);
        assert.deepEqual(await click('#download'), system);
        assert.deepEqual(await click('#plain', {button: 'right'}), []);
      },
    );

    await t.test('the keyboard follows a focused link', async () => {
      for (const id of ['#plain', '#stops', '#blank']) {
        await mod.focus(id);
        assert.deepEqual(
          await sentBy(() => page.keyboard.press('Enter')),
          opens,
          id,
        );
      }

      await mod.focus('#prevents');
      assert.deepEqual(await sentBy(() => page.keyboard.press('Enter')), []);
    });
  });
}
