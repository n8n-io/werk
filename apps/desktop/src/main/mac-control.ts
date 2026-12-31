import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';

import type {
  MacControlInput,
  MacControlReply,
} from '@n8n-werk/protocol/host-api/ipc';
import {app, BrowserWindow} from 'electron';

import {createMacHelper} from './mac-helper';

/** What the helper is built for (`Package.swift`). n8n Werk itself runs on older versions too. */
const MIN_MACOS = 14;

function helperPath(): string {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'mac-control')
    : join(app.getAppPath(), 'native', 'mac-control', 'dist');

  return join(root, 'n8n Werk Control.app', 'Contents', 'MacOS', 'MacControl');
}

const helper = createMacHelper({
  start: () => {
    const path = helperPath();

    if (!existsSync(path)) {
      throw new Error(
        app.isPackaged
          ? 'n8n Werk Control is missing from this copy of the app. Reinstall n8n Werk.'
          : 'n8n Werk Control is not built. Run pnpm --filter @n8n-werk/desktop build:mac-control.',
      );
    }

    return spawn(path, [], {stdio: 'pipe'});
  },
});

const unavailable = (note: string): MacControlReply => ({
  ok: false,
  note,
  changed: false,
  stopped: false,
});

/** Behind another app the window's timers would run once a second, and the work with them. */
function keepAwake(on: boolean): void {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.setBackgroundThrottling(!on);
  }
}

/** Ends whatever is under way in another app: voice was turned off. */
export function stopMacControl(): void {
  if (process.platform !== 'darwin') return;
  keepAwake(false);
  // A helper that is gone already has nothing left to stop.
  helper({method: 'stop'}).catch(() => {});
}

/** Sends one call to the helper that uses other apps, starting it when needed. */
export async function macControl(
  input: MacControlInput,
): Promise<MacControlReply> {
  if (process.platform !== 'darwin') {
    return unavailable('Working in other apps needs n8n Werk on a Mac.');
  }

  if (Number.parseInt(process.getSystemVersion(), 10) < MIN_MACOS) {
    return unavailable(
      `Working in other apps needs macOS ${MIN_MACOS} or later. Everything in n8n Werk itself works.`,
    );
  }

  if (input.method === 'start') keepAwake(true);
  if (input.method === 'finish') keepAwake(false);

  return helper(input);
}
