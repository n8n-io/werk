import {useEffect, useState, useSyncExternalStore} from 'react';

/** The mic that dictation and voice control record from. Kept per device: input ids differ between Macs. */
const MIC_KEY = 'n8n-werk:mic';
const listeners = new Set<() => void>();

/** The saved mic id, or null for the system default. */
export function getMicId(): string | null {
  try {
    return localStorage.getItem(MIC_KEY);
  } catch {
    return null;
  }
}

export function setMicId(id: string | null): void {
  try {
    if (id) localStorage.setItem(MIC_KEY, id);
    else localStorage.removeItem(MIC_KEY);
  } catch {
    // Storage unavailable: the system default stays in use.
  }

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // Another window changing it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === MIC_KEY || !event.key) listener();
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useMicId(): string | null {
  return useSyncExternalStore(subscribe, getMicId);
}

/** The audio inputs, kept current as devices come and go. Labels are empty until the app has mic permission. */
export function useMics(): MediaDeviceInfo[] {
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);

  useEffect(() => {
    const read = () =>
      void navigator.mediaDevices
        .enumerateDevices()
        .then(all =>
          setMics(
            all.filter(
              d =>
                d.kind === 'audioinput' &&
                d.deviceId &&
                d.deviceId !== 'default',
            ),
          ),
        );

    read();
    navigator.mediaDevices.addEventListener('devicechange', read);

    return () =>
      navigator.mediaDevices.removeEventListener('devicechange', read);
  }, []);

  return mics;
}

const VOICE_AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

/**
 * Opens the saved mic, or the system default when none is saved or it's no longer connected. The saved one is required
 * (`exact`): as a mere preference, Chromium can open the default instead.
 */
export async function openMic(): Promise<MediaStream> {
  const id = getMicId();

  if (id) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {...VOICE_AUDIO, deviceId: {exact: id}},
      });
    } catch (err) {
      const gone =
        err instanceof DOMException &&
        (err.name === 'OverconstrainedError' || err.name === 'NotFoundError');

      if (!gone) throw err;
    }
  }

  return navigator.mediaDevices.getUserMedia({audio: VOICE_AUDIO});
}
