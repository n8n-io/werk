import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mock, test} from 'node:test';

import type {MainWindow} from '../src/main/window.ts';

class FakeWebContents extends EventEmitter {
  focused = false;
  destroyed = false;
  url = '';
  loading = false;
  onLoadUrl?: (url: string) => Promise<void>;

  setWindowOpenHandler() {}
  isDestroyed() {
    return this.destroyed;
  }
  isFocused() {
    return this.focused;
  }
  focus() {
    this.focused = true;
    this.emit('focus');
  }
  getURL() {
    return this.url;
  }
  getTitle() {
    return '';
  }
  isLoading() {
    return this.loading;
  }
  close() {
    this.destroyed = true;
    this.emit('destroyed');
  }
  navigationHistory = {canGoBack: () => false, canGoForward: () => false};
  loadURL(url: string) {
    this.url = url;
    if (this.onLoadUrl) return this.onLoadUrl(url);

    return Promise.resolve();
  }
}

const createdViews: Array<{webContents: FakeWebContents; visible: boolean}> =
  [];

mock.module('electron', {
  namedExports: {
    session: {
      fromPartition: () => ({
        setPermissionRequestHandler() {},
        getCacheSize: async () => 0,
      }),
    },
    shell: {},
    WebContentsView: class {
      webContents = new FakeWebContents();
      visible = false;
      bounds = {x: 0, y: 0, width: 1280, height: 800};
      constructor() {
        createdViews.push(this);
      }
      getBounds() {
        return this.bounds;
      }
      setBounds(b: {x: number; y: number; width: number; height: number}) {
        this.bounds = b;
      }
      setBackgroundColor() {}
      setVisible(v: boolean) {
        this.visible = v;
      }
    },
  },
});

function makeMainWindow(
  opts: {windowFocused?: boolean; pageFocused?: boolean} = {},
) {
  let windowFocused = opts.windowFocused ?? true;
  let pageFocused = opts.pageFocused ?? true;
  let focusPageCalls = 0;

  const fakeWin = {
    isDestroyed: () => false,
    isFocused: () => windowFocused,
    contentView: {
      addChildView() {},
      removeChildView() {},
    },
    webContents: {
      isDestroyed: () => false,
      getZoomFactor: () => 1,
    },
  };

  const mainWindow = {
    browserWindow: fakeWin,
    push() {},
    isWindowFocused: () => windowFocused,
    isPageFocused: () => pageFocused,
    focusPage() {
      focusPageCalls++;
      pageFocused = true;
      for (const v of createdViews) v.webContents.focused = false;
    },
    takeWindowKeys: () => false,
  } as unknown as MainWindow;

  return {
    mainWindow,
    get focusPageCalls() {
      return focusPageCalls;
    },
    setWindowFocused(v: boolean) {
      windowFocused = v;
    },
    setPageFocused(v: boolean) {
      pageFocused = v;
    },
  };
}

test('hidden view stealing focus bounces back to main renderer when window is active', async () => {
  createdViews.length = 0;
  const {AppBrowser} = await import('../src/main/browser.ts');
  const host = makeMainWindow({windowFocused: true, pageFocused: true});
  const browser = new AppBrowser(host.mainWindow);
  const {id} = browser.open('t1');

  // Trigger view creation via hidden setBounds(null) -> place() won't create, so call navigate
  const navPromise = browser.navigate(id, 'https://example.com');
  const view = createdViews[0]!;
  assert.ok(view, 'expected browser view to be created');

  // Simulate Electron stealing focus to the hidden view on loadURL
  view.webContents.focus();
  assert.equal(host.focusPageCalls, 1, 'focus should bounce back to main page');

  // Finish the load
  view.webContents.emit('dom-ready');
  await navPromise;

  // Even after load completes, a hidden view must never hold focus
  view.webContents.focus();
  assert.equal(host.focusPageCalls, 2);

  browser.close(id);
});

test('visible unlocked view allows user focus, but agent-driven view bounces focus back', async () => {
  createdViews.length = 0;
  const {AppBrowser} = await import('../src/main/browser.ts');
  const host = makeMainWindow({windowFocused: true, pageFocused: true});
  const browser = new AppBrowser(host.mainWindow);
  const {id} = browser.open('t2');

  // Make the view visible and idle
  browser.setBounds(id, {x: 400, y: 0, width: 600, height: 600});
  const view = createdViews[0]!;
  assert.ok(view);

  // User clicks into visible unlocked view -> must NOT bounce focus back
  view.webContents.focus();
  assert.equal(host.focusPageCalls, 0);
  assert.equal(view.webContents.isFocused(), true);

  // Hiding the view (e.g. a modal dialog opens over it) returns focus to main renderer
  browser.setBounds(id, null);
  assert.equal(host.focusPageCalls, 1);

  browser.close(id);
});

test('never steals OS focus when the Electron window itself is not focused', async () => {
  createdViews.length = 0;
  const {AppBrowser} = await import('../src/main/browser.ts');
  const host = makeMainWindow({windowFocused: false, pageFocused: false});
  const browser = new AppBrowser(host.mainWindow);
  const {id} = browser.open('t3');

  const navPromise = browser.navigate(id, 'https://example.com');
  const view = createdViews[0]!;
  view.webContents.focus();
  assert.equal(
    host.focusPageCalls,
    0,
    'must not call focusPage when OS window is unfocused',
  );

  view.webContents.emit('dom-ready');
  await navPromise;
  browser.close(id);
});
