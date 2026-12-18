import type {Handlers} from '@n8n-loop/host';
import type {VoiceMicStatus} from '@n8n-loop/protocol/host-api/ipc';
import {globalShortcut, shell, systemPreferences} from 'electron';

import {shortcutAccelerator} from '../shared/shortcuts';

export const MICROPHONE_SETTINGS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';

export const VOICE_GLOBAL_SHORTCUT = shortcutAccelerator('voice-global');

type VoiceMainHandlers = Pick<
  Handlers,
  'voiceMicStatus' | 'voiceRequestMicPermission'
>;

function getMicStatus(): VoiceMicStatus {
  if (process.platform !== 'darwin') return 'granted';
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

export function voiceHandlers(): VoiceMainHandlers {
  return {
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
    const ok = globalShortcut.register(VOICE_GLOBAL_SHORTCUT, onTrigger);

    if (!ok) {
      console.warn(
        `Voice global shortcut (${VOICE_GLOBAL_SHORTCUT}) could not be registered.`,
      );

      return () => {};
    }

    return () => {
      try {
        globalShortcut.unregister(VOICE_GLOBAL_SHORTCUT);
      } catch {
        // Ignore teardown errors on quit.
      }
    };
  } catch (err) {
    console.warn('Could not register voice global shortcut:', err);

    return () => {};
  }
}
