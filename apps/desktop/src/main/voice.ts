import {join} from 'node:path';

import type {Handlers} from '@n8n-werk/host';
import type {VoiceMicStatus} from '@n8n-werk/protocol/host-api/ipc';
import {app, globalShortcut, shell, systemPreferences} from 'electron';

import {type ShortcutModifier, shortcutChords} from '../shared/shortcuts';
import {macControl} from './mac-control';
import {createVoiceRecordings} from './voice-recordings';

export const MICROPHONE_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

/**
 * The voice shortcut's keys as the accelerator Electron registers, e.g. `'Command+Shift+Space'` on macOS and
 * `'Control+Shift+Space'` elsewhere.
 */
export function voiceAccelerator(platform: string = process.platform): string {
  const mac = platform === 'darwin';
  const [chord] = shortcutChords('voice-global', {mac});
  const key =
    chord?.codes?.[0]?.replace(/^(Key|Digit)/, '') ??
    chord?.chars?.[0]?.toUpperCase();

  if (!chord || !key) throw new Error('The voice shortcut has no keys');
  const names: Record<ShortcutModifier, string> = {
    meta: mac ? 'Command' : 'Super',
    ctrl: 'Control',
    alt: 'Alt',
    shift: 'Shift',
  };

  return [...chord.mods.map(mod => names[mod]), key].join('+');
}

/** Recordings go after 30 days, also when recording was turned off or the app stays open for weeks. */
const TIDY_EVERY_MS = 6 * 60 * 60 * 1000;

type VoiceMainHandlers = Pick<
  Handlers,
  | 'macControl'
  | 'voiceMicStatus'
  | 'voiceRequestMicPermission'
  | 'voiceRecordingSave'
  | 'voiceRecordings'
>;

function getMicStatus(): VoiceMicStatus {
  if (process.platform !== 'darwin') return 'granted';
  // Tests play recorded speech through Chromium's fake device, which never opens the real microphone.
  if (app.commandLine.hasSwitch('use-fake-device-for-media-stream'))
    return 'granted';
  const status = systemPreferences.getMediaAccessStatus('microphone');
  if (
    status === 'granted' ||
    status === 'denied' ||
    status === 'restricted' ||
    status === 'not-determined'
  )
    return status;

  return 'unknown';
}

export function voiceHandlers(voiceOn: () => boolean): VoiceMainHandlers {
  const recordings = createVoiceRecordings({
    dir: join(app.getPath('userData'), 'voice-recordings'),
    reveal: dir => shell.openPath(dir),
  });

  const tidy = () => {
    recordings.tidy().catch((err: unknown) => {
      console.warn('Old voice recordings could not be removed.', err);
    });
  };

  tidy();
  setInterval(tidy, TIDY_EVERY_MS).unref();

  return {
    voiceRecordingSave: input => recordings.save(input),
    voiceRecordings: input => recordings.manage(input),
    macControl: input => {
      // Turning voice off has to end what it is doing, so these two still get through.
      const ends = input.method === 'stop' || input.method === 'finish';

      if (!ends && !voiceOn()) {
        throw new Error(
          'Voice control is disabled. Turn on the Voice control feature flag in Settings → Feature flags.',
        );
      }

      return macControl(input);
    },
    voiceMicStatus: () => getMicStatus(),
    voiceRequestMicPermission: async () => {
      if (process.platform !== 'darwin') return 'granted';
      const current = getMicStatus();
      if (current === 'granted') return 'granted';

      if (current === 'not-determined') {
        const granted = await systemPreferences.askForMediaAccess('microphone');

        return granted ? 'granted' : getMicStatus();
      }

      await shell.openExternal(MICROPHONE_SETTINGS_URL);

      return getMicStatus();
    },
  };
}

/**
 * Registers the global shortcut that wakes Loop and toggles realtime voice control from anywhere on macOS/desktop.
 * Returns an unregister callback; fails softly if another app already claimed the accelerator.
 */
export function registerVoiceShortcut(onTrigger: () => void): () => void {
  try {
    const accelerator = voiceAccelerator();
    const ok = globalShortcut.register(accelerator, onTrigger);

    if (!ok) {
      console.warn(
        `Voice global shortcut (${accelerator}) could not be registered.`,
      );

      return () => {};
    }

    return () => {
      try {
        globalShortcut.unregister(accelerator);
      } catch {
        // Ignore teardown errors on quit.
      }
    };
  } catch (err) {
    console.warn('Could not register voice global shortcut:', err);

    return () => {};
  }
}
