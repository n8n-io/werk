import {existsSync, readFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join, resolve} from 'node:path';

/**
 * The data folder `loop` uses: `--data-dir` (relative to `cwd`), else `LOOP_DATA_DIR`, else the desktop app's, so both
 * share threads, settings and accounts. The app's is Electron's userData: `~/Library/Application Support/n8n Loop` on
 * macOS (`Rokura` when that older folder couldn't be moved), `%APPDATA%\\n8n Loop` on Windows; on Linux
 * `$XDG_DATA_HOME/n8n-loop`. The dev build's `n8n Loop Dev` only by flag or env.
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

  if (platform === 'linux')
    return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'n8n-loop');

  if (platform === 'win32')
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'n8n Loop');

  const appData = join(home, 'Library', 'Application Support');
  const dir = join(appData, 'n8n Loop');
  const legacy = join(appData, 'Rokura');

  return !existsSync(dir) && existsSync(legacy) ? legacy : dir;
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
 * The account the data folder is signed in to, if `loop` can read it. The app's `account-session.json` keeps the
 * session encrypted with Electron's `safeStorage` (the OS keychain), which only the app can open; only its `plain`
 * copy (saved where safeStorage isn't available) is read, and only once its first sync is done, as the app does.
 * Otherwise `cli-session.json` (`{serverUrl, token}`), which `loop login` writes.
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
