import {execFile} from 'node:child_process';

import {isRemote} from '@n8n-werk/host/node';

export interface Note {
  title: string;
  body: string;
}

/**
 * Tells the user at an interactive `loop` something needs them or finished, as the app's notifications do: the
 * terminal's bell, and on a Mac they sit at, a notification from Notification Center.
 */
export function terminalNotifier(
  out: NodeJS.WritableStream,
  env: NodeJS.ProcessEnv = process.env,
): (note: Note) => void {
  const banner = process.platform === 'darwin' && !isRemote(env);

  return ({title, body}) => {
    out.write('\x07');
    if (!banner) return;

    // Strip ASCII control chars so JSON.stringify never emits \u00XX escapes that AppleScript rejects.
    const quote = (s: string) => {
      let clean = '';

      for (const ch of s.replace(/[\r\n]+/g, ' ')) {
        const code = ch.charCodeAt(0);
        if (code >= 0x20 && code !== 0x7f) clean += ch;
      }

      return JSON.stringify(clean.slice(0, 200));
    };

    execFile(
      'osascript',
      ['-e', `display notification ${quote(body)} with title ${quote(title)}`],
      () => {},
    );
  };
}
