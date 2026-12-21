import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, mock, test} from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'werk-window-'));
after(() => rmSync(dir, {recursive: true, force: true}));
const primary = {x: 0, y: 25, width: 1440, height: 875};
let workArea = primary;

class TestWindow extends EventEmitter {
  constructor(readonly options: Electron.BrowserWindowConstructorOptions) {
    super();
  }
  webContents = Object.assign(new EventEmitter(), {
    session: {setPermissionRequestHandler() {}},
    setWindowOpenHandler() {},
    loadFile() {},
    loadURL() {},
  });
  loadURL() {}
  getNormalBounds() {
    return {x: -1530, y: 90, width: 1170, height: 750};
  }
  isDestroyed() {
    return false;
  }
  maximized = false;
  maximize() {
    this.maximized = true;
  }
  isMaximized() {
    return this.maximized;
  }
  show() {}
  showInactive() {}
}

mock.module('electron', {
  namedExports: {
    app: {getPath: () => dir},
    screen: {getDisplayMatching: () => ({workArea})},
    BrowserWindow: TestWindow,
    shell: {},
  },
});

test('restores the last window on its display and keeps it reachable after unplugging it', async () => {
  const {MainWindow} = await import('../src/main/window.ts');

  function open() {
    const main = new MainWindow();
    main.open();

    return main.browserWindow as unknown as TestWindow;
  }

  const first = open();
  assert.equal(first.options.width, 1280);
  assert.equal(first.options.x, undefined);
  first.emit('move');
  first.emit('resize');
  first.maximize();
  first.emit('close');
  first.emit('closed');

  workArea = {...primary, x: -1680, width: 1680};
  const second = open();
  second.emit('ready-to-show');
  assert.equal(second.isMaximized(), true);
  const {x, y, width, height} = second.options;
  assert.deepEqual({x, y, width, height}, first.getNormalBounds());

  workArea = {...primary, width: 1024, height: 650};
  const restored = open().options;
  assert.equal(restored.x, 0);
  assert.equal(restored.y, 25);
  assert.equal(restored.width, 1024);
  assert.equal(restored.height, 650);
});
