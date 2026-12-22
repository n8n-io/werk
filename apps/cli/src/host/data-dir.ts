import {existsSync, lstatSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

import {APP_STATE_MARKERS} from '@n8n-werk/protocol/constants';

function hasAppState(dir: string): boolean {
  try {
    if (!lstatSync(dir).isDirectory()) return false;
  } catch {
    return false;
  }

  return APP_STATE_MARKERS.some(m => existsSync(join(dir, m)));
}

function pickDataDir(werk: string, ...fallbacks: string[]): string {
  if (hasAppState(werk)) return werk;

  for (const legacy of fallbacks) {
    if (hasAppState(legacy)) return legacy;
  }

  if (existsSync(werk)) return werk;

  for (const legacy of fallbacks) {
    if (existsSync(legacy)) return legacy;
  }

  return werk;
}

/**
 * The CLI shares the desktop profile. An explicit --data-dir or WERK_DATA_DIR
 * (legacy LOOP_DATA_DIR) overrides the platform's default location.
 */
export function resolveDataDir({
  flag,
  env = process.env,
  cwd = process.cwd(),
  platform = process.platform,
  home = homedir(),
}: {
  flag?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  platform?: NodeJS.Platform;
  home?: string;
} = {}): string {
  const given = flag ?? env.WERK_DATA_DIR ?? env.LOOP_DATA_DIR;
  if (given) return resolve(cwd, given);

  if (platform === 'linux') {
    const base = env.XDG_DATA_HOME || join(home, '.local', 'share');
    const werk = join(base, 'n8n-werk');
    const loop = join(base, 'n8n-loop');

    return pickDataDir(werk, loop);
  }

  if (platform === 'win32') {
    const base = env.APPDATA || join(home, 'AppData', 'Roaming');
    const werk = join(base, 'n8n Werk');
    const loop = join(base, 'n8n Loop');

    return pickDataDir(werk, loop);
  }

  const appData = join(home, 'Library', 'Application Support');
  const werk = join(appData, 'n8n Werk');
  const loop = join(appData, 'n8n Loop');
  const legacy = join(appData, 'Rokura');

  return pickDataDir(werk, loop, legacy);
}

interface Session {
  serverUrl?: string;
  token?: string;
  synced?: boolean;
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

const usable = (s: Session | undefined) =>
  s?.serverUrl && s.token
    ? {serverUrl: s.serverUrl, token: s.token}
    : undefined;

/**
 * The account the data folder is signed in to, if `werk` can read it. The app's `account-session.json` keeps the
 * session encrypted with Electron's `safeStorage` (the OS keychain), which only the app can open; only its `plain`
 * copy (saved where safeStorage isn't available) is read, and only once its first sync is done, as the app does.
 * Otherwise `cli-session.json` (`{serverUrl, token}`), which `werk login` writes.
 */
export function signedInAccount(
  dataDir: string,
): {serverUrl: string; token: string} | undefined {
  const app = readJson<{plain?: Session}>(
    join(dataDir, 'account-session.json'),
  );

  return (
    (app?.plain?.synced === true ? usable(app.plain) : undefined) ??
    usable(readJson<Session>(join(dataDir, 'cli-session.json')))
  );
}
