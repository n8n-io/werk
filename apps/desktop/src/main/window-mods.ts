import {execFile} from 'node:child_process';

import {app, ipcMain} from 'electron';

import {
  NO_WINDOW_MODS_SWITCH,
  WINDOW_MODS_OFF_CHANNEL,
  type WindowModsOff,
} from '../shared/window-mods';

/** Long enough for PowerShell's first start; the scripts wait for the answer, nothing else does. */
const ASK_TIMEOUT_MS = 4_000;

/** Electron can't say which keys are down, so the system's own scripting is asked. Null where there is none. */
export function shiftQuery(
  platform: NodeJS.Platform,
): {file: string; args: string[]} | null {
  if (platform === 'darwin')
    return {
      file: '/usr/bin/osascript',
      args: [
        '-l',
        'JavaScript',
        '-e',
        "ObjC.import('AppKit'); ($.NSEvent.modifierFlags & $.NSEventModifierFlagShift) !== 0",
      ],
    };
  if (platform === 'win32')
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$k = Add-Type -PassThru -Name Keys -Namespace Werk -MemberDefinition '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);'; ($k::GetAsyncKeyState(16) -lt 0).ToString().ToLower()`,
      ],
    };

  return null;
}

const shiftDown = (): Promise<boolean> =>
  new Promise(resolve => {
    const query = shiftQuery(process.platform);
    if (!query) return resolve(false);

    execFile(
      query.file,
      query.args,
      {timeout: ASK_TIMEOUT_MS, windowsHide: true},
      (err, stdout) => resolve(!err && stdout.trim() === 'true'),
    );
  });

/**
 * A way in without mods' window scripts, for when one makes the app unusable: started with `--no-window-mods`, or with
 * Shift held. Worked out once, when the first script would start, and it holds until the app closes.
 */
export function registerWindowMods(): void {
  let decided: Promise<WindowModsOff | null> | undefined;

  const decide = async (
    shiftInPage: boolean,
  ): Promise<WindowModsOff | null> => {
    if (app.commandLine.hasSwitch(NO_WINDOW_MODS_SWITCH)) return 'switch';

    return shiftInPage || (await shiftDown()) ? 'shift' : null;
  };

  ipcMain.handle(
    WINDOW_MODS_OFF_CHANNEL,
    (_e, shiftInPage: unknown) => (decided ??= decide(shiftInPage === true)),
  );
}
