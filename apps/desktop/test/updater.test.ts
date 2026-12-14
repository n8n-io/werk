import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {after, beforeEach, mock, test} from 'node:test';

import type {UpdateState} from '@n8n-loop/protocol/host-api/ipc';

class FakeAutoUpdater extends EventEmitter {
  autoDownload = true;
  autoInstallOnAppQuit = true;
  checkCalls = 0;
  downloadCalls = 0;
  quitCalls = 0;
  onCheck?: () => Promise<void> | void;
  onDownload?: () => Promise<void> | void;

  setFeedURL() {}

  async checkForUpdates() {
    this.checkCalls += 1;
    await this.onCheck?.();
  }

  async downloadUpdate() {
    this.downloadCalls += 1;
    await this.onDownload?.();
  }

  quitAndInstall() {
    this.quitCalls += 1;
  }
}

const fakeUpdater = new FakeAutoUpdater();
const originalFeed = process.env.LOOP_UPDATE_FEED;
process.env.LOOP_UPDATE_FEED = 'http://127.0.0.1:0';
process.env.LOOP_UPDATE_FIRST_CHECK_MS = '600000';

const fakeNativeUpdater = new EventEmitter();
let inApplicationsFolder = true;

mock.module('electron', {
  namedExports: {
    app: {
      getVersion: () => '0.1.35',
      isPackaged: true,
      isInApplicationsFolder: () => inApplicationsFolder,
      exit: () => {},
    },
    autoUpdater: fakeNativeUpdater,
    BrowserWindow: {
      getAllWindows: () => [],
    },
  },
});

mock.module('electron-updater', {
  namedExports: {
    autoUpdater: fakeUpdater,
  },
});

// Loaded after the mocks, so Updater gets the faked electron and electron-updater modules.
const load = () => import('../src/main/updater.ts');

beforeEach(() => {
  inApplicationsFolder = true;
  process.env.LOOP_UPDATE_FEED = 'http://127.0.0.1:0';
  fakeUpdater.removeAllListeners();
  fakeNativeUpdater.removeAllListeners();
  fakeUpdater.checkCalls = 0;
  fakeUpdater.downloadCalls = 0;
  fakeUpdater.quitCalls = 0;
  fakeUpdater.onCheck = undefined;
  fakeUpdater.onDownload = undefined;
});

test('checks again while ready and replaces a staged update when a newer release ships', async () => {
  const {Updater} = await load();
  const states: UpdateState[] = [];
  const updater = new Updater(
    s => states.push(s),
    async () => {},
  );

  updater.start();
  assert.equal(fakeUpdater.listenerCount('update-available'), 0);

  // First check: 0.1.36 is available and downloads.
  fakeUpdater.onCheck = () => {
    assert.equal(fakeUpdater.autoDownload, false);
    assert.equal(fakeUpdater.autoInstallOnAppQuit, false);
    assert.equal(fakeUpdater.listenerCount('update-available'), 1);
    fakeUpdater.emit('checking-for-update');
    fakeUpdater.emit('update-available', {version: '0.1.36'});
  };

  fakeUpdater.onDownload = () => {
    fakeUpdater.emit('download-progress', {percent: 50});
    fakeUpdater.emit('update-downloaded', {version: '0.1.36'});
  };

  await updater.handlers().updateCheck();
  assert.equal(fakeUpdater.checkCalls, 1);
  assert.equal(fakeUpdater.downloadCalls, 1);
  assert.deepEqual(await updater.handlers().updateState(), {
    version: '0.1.35',
    status: 'ready',
    next: '0.1.36',
    percent: 100,
  });

  // Second check: 0.1.36 is still latest — should not flicker state or re-download.
  const countBeforeSame = states.length;
  await updater.handlers().updateCheck();
  assert.equal(fakeUpdater.checkCalls, 2);
  assert.equal(fakeUpdater.downloadCalls, 1);
  assert.equal(states.length, countBeforeSame);
  const afterSame = await updater.handlers().updateState();
  assert.equal(afterSame.status, 'ready');
  assert.equal(afterSame.next, '0.1.36');

  // Third check: 0.1.38 shipped — downloads and replaces the staged 0.1.36.
  fakeUpdater.onCheck = () => {
    fakeUpdater.emit('checking-for-update');
    fakeUpdater.emit('update-available', {version: '0.1.38'});
  };

  fakeUpdater.onDownload = () => {
    fakeUpdater.emit('download-progress', {percent: 60});
    fakeUpdater.emit('update-downloaded', {version: '0.1.38'});
  };

  await updater.handlers().updateCheck();
  assert.equal(fakeUpdater.checkCalls, 3);
  assert.equal(fakeUpdater.downloadCalls, 2);
  assert.deepEqual(await updater.handlers().updateState(), {
    version: '0.1.35',
    status: 'ready',
    next: '0.1.38',
    percent: 100,
  });
});

test('keeps the previously staged update installable if a newer download fails', async () => {
  const {Updater} = await load();
  const updater = new Updater(
    () => {},
    async () => {},
  );

  updater.start();

  fakeUpdater.onCheck = () => {
    fakeUpdater.emit('update-available', {version: '0.1.36'});
  };

  fakeUpdater.onDownload = () => {
    fakeUpdater.emit('update-downloaded', {version: '0.1.36'});
  };

  await updater.handlers().updateCheck();
  assert.equal((await updater.handlers().updateState()).next, '0.1.36');

  // 0.1.38 starts downloading but fails mid-way.
  fakeUpdater.onCheck = () => {
    fakeUpdater.emit('update-available', {version: '0.1.38'});
  };

  fakeUpdater.onDownload = () => {
    const err = new Error('network down');
    fakeUpdater.emit('error', err);

    return Promise.reject(err);
  };

  await updater.handlers().updateCheck();
  assert.deepEqual(await updater.handlers().updateState(), {
    version: '0.1.35',
    status: 'ready',
    next: '0.1.36',
    percent: 100,
  });
});

test('installs the staged update even if beforeInstall rejects', async () => {
  const {Updater} = await load();
  const states: UpdateState[] = [];
  const updater = new Updater(
    s => states.push(s),
    async () => {
      throw new Error('dispose failed');
    },
  );

  updater.start();

  fakeUpdater.onCheck = () => {
    fakeUpdater.emit('update-available', {version: '0.1.40'});
  };

  fakeUpdater.onDownload = () => {
    fakeUpdater.emit('update-downloaded', {version: '0.1.40'});
  };

  await updater.handlers().updateCheck();
  await updater.handlers().updateInstall();

  assert.equal(fakeUpdater.quitCalls, 1);
  assert.equal(states.at(-1)?.status, 'installing');
});

test('disables updates when launched outside Applications on macOS without a custom feed', async t => {
  if (process.platform !== 'darwin') {
    t.skip('macOS-only Applications folder check');

    return;
  }

  inApplicationsFolder = false;
  delete process.env.LOOP_UPDATE_FEED;

  const {Updater} = await load();
  const updater = new Updater(
    () => {},
    async () => {},
  );

  updater.start();
  const state = await updater.handlers().updateState();
  assert.equal(state.status, 'disabled');
  assert.equal(state.disabledReason, 'not-in-applications');

  await updater.handlers().updateCheck();
  assert.equal(fakeUpdater.checkCalls, 0);
});

test('allows updates outside Applications when LOOP_UPDATE_FEED is set for E2E tests', async () => {
  inApplicationsFolder = false;
  process.env.LOOP_UPDATE_FEED = 'http://127.0.0.1:0';

  const {Updater} = await load();
  const updater = new Updater(
    () => {},
    async () => {},
  );

  updater.start();
  assert.equal((await updater.handlers().updateState()).status, 'idle');

  await updater.handlers().updateCheck();
  assert.equal(fakeUpdater.checkCalls, 1);
});

after(() => {
  if (originalFeed === undefined) delete process.env.LOOP_UPDATE_FEED;
  else process.env.LOOP_UPDATE_FEED = originalFeed;
});
