import assert from 'node:assert/strict';
import {beforeEach, mock, test} from 'node:test';

import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

import {SETTINGS_INDEX} from '../src/renderer/src/features/settings/settings-search-index.ts';
import {OPENED_BY_VOICE} from '../src/renderer/src/features/voice/opened-settings.ts';
import {createConsent} from '../src/renderer/src/features/voice/voice-consent.ts';

const storage = new Map<string, string>();
let awake = 'off';

Object.assign(globalThis, {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  },
});

mock.module('../src/renderer/src/lib/host.ts', {
  exports: {
    host: {},
    local: () => ({
      keepAwake: async () => ({mode: awake}),
      setKeepAwake: async (mode: string) => {
        awake = mode;
      },
    }),
  },
});

/** After the mock, so the settings see the stand-in for the desktop. */
const load = () =>
  import('../src/renderer/src/features/voice/voice-settings.ts');

const first = {turn: 1, confirmed: false};

async function setup() {
  const {createVoiceSettings} = await load();

  const settings = {
    policy: 'ask',
    sandbox: true,
    maxSteps: 200,
    archiveRetentionDays: 3,
    commitAttribution: true,
    observerModelId: null,
    models: [
      {id: 'openai/gpt-6-luna-healthcare', name: 'GPT-6 Luna Healthcare'},
      {id: 'openai/gpt-6-luna', name: 'GPT-6 Luna'},
    ],
  } as unknown as AppSettings;

  const saves: unknown[] = [];

  const voice = createVoiceSettings({
    host: {getSettings: async () => ({...settings})},
    save: async patch => {
      saves.push(patch);
      Object.assign(settings, patch);
    },
    consent: createConsent(),
  });

  return {voice, saves, settings};
}

beforeEach(() => {
  storage.clear();
  awake = 'off';
});

test('every setting in the Settings search can be set by voice, or is listed as one it opens', async () => {
  const {settingEntries} = await load();
  const direct = new Set(settingEntries());
  const ids = SETTINGS_INDEX.map(e => e.id);

  assert.deepEqual(
    ids.filter(id => !direct.has(id) && !OPENED_BY_VOICE.has(id)),
    [],
  );

  const known = new Set(ids);

  assert.deepEqual(
    [...direct, ...OPENED_BY_VOICE].filter(id => !known.has(id)),
    [],
  );
});

test('secrets are never offered', async () => {
  const {voice} = await setup();
  assert.doesNotMatch(voice.guide(), /key\b(?! as Meta)|token|secret/i);
});

test('several settings are saved at once, wherever each is kept', async () => {
  const {voice, saves} = await setup();

  const done = await voice.set(
    {
      'vim-style navigation': 'on',
      'Steps per turn': '1,000',
      'Keep this computer awake': 'agents',
      'Terminal font size': 16,
    },
    first,
  );

  assert.equal(done.ok, true, done.summary);
  assert.deepEqual(saves, [{maxSteps: 1000}]);
  assert.equal(awake, 'agents');
  assert.equal(storage.get('rokura:vim-mode'), '1');
  assert.match(done.summary, /Terminal font size: 16/);
  assert.match(done.summary, /While agents work/);
});

test('one wrong part changes nothing', async () => {
  const {voice, saves} = await setup();

  const done = await voice.set(
    {'Commit attribution': false, 'Steps per turn': 5},
    first,
  );

  assert.equal(done.ok, false);
  assert.match(done.summary, /10 to 10000/);
  assert.deepEqual(saves, []);
  assert.equal((await voice.set({'Warp speed': true}, first)).ok, false);
});

test('a model is the one people mean by its short name', async () => {
  const {voice, settings} = await setup();
  await voice.set({'Memory model': 'Luna'}, first);
  assert.equal(settings.observerModelId, 'openai/gpt-6-luna');
  await voice.set({'Memory model': 'automatic'}, first);
  assert.equal(settings.observerModelId, null);
});

test('letting agents do more without asking waits for a yes', async () => {
  const {voice, settings} = await setup();
  const values = {'Approval policy': 'yolo'};
  const asked = await voice.set(values, {turn: 1, confirmed: true});
  assert.match(asked.summary, /needs a yes/);
  assert.equal(settings.policy, 'ask');

  assert.equal((await voice.set({'Sandbox commands': false}, first)).ok, false);

  assert.equal(settings.sandbox, true);
  assert.equal((await voice.set({'Approval policy': 'auto'}, first)).ok, true);
});

test('it says when a value was not saved', async () => {
  const {createVoiceSettings} = await load();
  const settings = {maxSteps: 200, models: []} as unknown as AppSettings;

  const voice = createVoiceSettings({
    host: {getSettings: async () => settings},
    save: async () => {},
    consent: createConsent(),
  });

  const done = await voice.set({'Steps per turn': 300}, first);
  assert.equal(done.ok, false);
  assert.match(done.summary, /Not saved.*200/);
});
