import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

mock.module('electron', {
  exports: {globalShortcut: {}, shell: {}, systemPreferences: {}},
});

const load = () => import('../src/main/voice.ts');

test('the voice shortcut registers with Electron as the shortcut table defines it', async () => {
  const {voiceAccelerator} = await load();
  assert.equal(voiceAccelerator('darwin'), 'Command+Shift+Space');
  assert.equal(voiceAccelerator('win32'), 'Control+Shift+Space');
  assert.equal(voiceAccelerator('linux'), 'Control+Shift+Space');
});
