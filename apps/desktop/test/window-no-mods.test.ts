import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

mock.module('electron', {
  namedExports: {
    app: {},
    screen: {},
    BrowserWindow: class {},
    clipboard: {},
    shell: {},
    nativeTheme: {shouldUseDarkColors: false, on: () => {}, off: () => {}},
  },
});

test('the page is told in its address to start no mods', async () => {
  const {MainWindow} = await import('../src/main/window.ts');
  const {NO_WINDOW_MODS} = await import('../src/shared/window-mods.ts');
  const loaded: unknown[] = [];

  const contents = {
    loadURL: async (url: string) => void loaded.push(url),
    loadFile: async (_path: string, options: unknown) =>
      void loaded.push(options),
  } as never;

  const window = new MainWindow();
  const prev = process.env.ELECTRON_RENDERER_URL;

  try {
    process.env.ELECTRON_RENDERER_URL = 'http://localhost:5173';
    window.loadPage(contents);
    window.noWindowMods = true;
    window.loadPage(contents);
    delete process.env.ELECTRON_RENDERER_URL;
    window.loadPage(contents);
  } finally {
    if (prev === undefined) delete process.env.ELECTRON_RENDERER_URL;
    else process.env.ELECTRON_RENDERER_URL = prev;
  }

  assert.deepEqual(loaded, [
    'http://localhost:5173/',
    `http://localhost:5173/?${NO_WINDOW_MODS}=1`,
    {query: {[NO_WINDOW_MODS]: '1'}},
  ]);
});
