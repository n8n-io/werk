import {closeSync, openSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import type {Handlers} from '@n8n-werk/host';
import {shell} from 'electron';

const FULL_DISK_ACCESS_URL =
  'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';

type FullDiskAccessHandlers = Pick<
  Handlers,
  'fullDiskAccessStatus' | 'openFullDiskAccessSettings'
>;

/**
 * Checks macOS Full Disk Access by opening the user's TCC database for reading.
 * macOS denies this silently with EPERM when Full Disk Access is not granted, without showing a prompt.
 */
function hasFullDiskAccess(
  platform: NodeJS.Platform = process.platform,
  tccDbPath: string = join(
    homedir(),
    'Library/Application Support/com.apple.TCC/TCC.db',
  ),
): boolean {
  if (platform !== 'darwin') return false;

  let fd: number | undefined;

  try {
    fd = openSync(tccDbPath, 'r');

    return true;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors after a successful probe.
      }
    }
  }
}

export function fullDiskAccessHandlers(): FullDiskAccessHandlers {
  return {
    fullDiskAccessStatus: () => hasFullDiskAccess(),
    openFullDiskAccessSettings: async () => {
      if (process.platform !== 'darwin') return;
      await shell.openExternal(FULL_DISK_ACCESS_URL);
    },
  };
}
