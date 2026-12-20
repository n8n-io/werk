import type {Dispatcher} from '@n8n-werk/host';
import {
  encodeHostError,
  hostErrorInfo,
} from '@n8n-werk/protocol/host-api/errors';
import {invokes, type InvokeName} from '@n8n-werk/protocol/host-api/ipc';
import {invokeChannels} from '@n8n-werk/protocol/host-api/ipc-channels';
import {type IpcMainInvokeEvent, ipcMain} from 'electron';

/**
 * Electron IPC as one transport for the host: every call in the contract gets a channel, calls the sender may not make
 * (anything but the app's own pages, or a call outside what that page is for) are rejected, and the dispatcher parses
 * the arguments and runs the handler.
 */
export function ipcAdapter(
  dispatcher: Dispatcher,
  trusted: (e: IpcMainInvokeEvent, name: InvokeName) => boolean,
): void {
  for (const name of Object.keys(invokes) as InvokeName[]) {
    ipcMain.handle(invokeChannels[name], async (e, ...raw: unknown[]) => {
      if (!trusted(e, name))
        throw new Error('Blocked IPC from an untrusted sender.');

      try {
        return await dispatcher.callSync(name, raw);
      } catch (err) {
        // Electron passes on only the message, so an error's code rides along on it (see host-api/errors.ts).
        const info = hostErrorInfo(err);
        if (!info) throw err;
        throw new Error(encodeHostError((err as Error).message, info));
      }
    });
  }
}
