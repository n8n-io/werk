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
    const quote = (s: string) => JSON.stringify(s.slice(0, 200));

    execFile(
      'osascript',
      ['-e', `display notification ${quote(body)} with title ${quote(title)}`],
      () => {},
    );
  };
}
