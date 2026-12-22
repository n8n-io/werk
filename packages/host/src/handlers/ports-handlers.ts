import {execFile} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {promisify} from 'node:util';

import type {Place} from '@n8n-werk/protocol/host-api/inputs';
import type {
  ListeningPort,
  StopPortInput,
} from '@n8n-werk/protocol/host-api/ports';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

const execFileAsync = promisify(execFile);

/** One row from `lsof -iTCP -sTCP:LISTEN -nP -F pcn`: a listening TCP port and its process. */
interface RawListener {
  pid: number;
  processName: string | null;
  port: number;
  /** The interface it's bound to (e.g. "127.0.0.1", "*" for all interfaces), from the same `n` line as the port. */
  address: string;
}

/**
 * Parses `lsof`'s `-F pcn` output for listening TCP sockets: a `p`id line starts each process, carrying its `c`ommand
 * name and one `n`ame (address) line per socket. Other field tags (e.g. `f`, the file descriptor) are ignored.
 */
export function parseLsofListeners(output: string): RawListener[] {
  const result: RawListener[] = [];
  let pid: number | undefined;
  let processName: string | null = null;

  for (const line of output.split('\n')) {
    const tag = line[0];
    const value = line.slice(1);

    if (tag === 'p') {
      pid = Number.parseInt(value, 10);
      processName = null;
    } else if (tag === 'c') {
      processName = value;
    } else if (tag === 'n' && pid !== undefined) {
      const parsed = parseListenAddress(value);
      if (parsed)
        result.push({
          pid,
          processName,
          port: parsed.port,
          address: parsed.address,
        });
    }
  }

  return dedupeByPidAndPort(result);
}

/** Splits an `lsof -F n` address line ("*:3000", "127.0.0.1:8000 (LISTEN)", "[::1]:3000") into its address and port. */
function parseListenAddress(
  value: string,
): {address: string; port: number} | null {
  const trimmed = value.trim().replace(/\s+\(LISTEN\)$/i, '');
  const at = trimmed.lastIndexOf(':');
  if (at < 0) return null;

  const port = Number.parseInt(trimmed.slice(at + 1), 10);

  return port >= 1 && port <= 65535
    ? {address: trimmed.slice(0, at) || '*', port}
    : null;
}

/** A process can bind the same port on both IPv4 and IPv6; keep one row per pid/port. */
function dedupeByPidAndPort(listeners: RawListener[]): RawListener[] {
  const seen = new Set<string>();

  return listeners.filter(l => {
    const key = `${l.pid}:${l.port}`;
    if (seen.has(key)) return false;
    seen.add(key);

    return true;
  });
}

/** Parses `lsof -a -p <pids> -d cwd -Fn`'s `p`id/`n`ame pairs into each pid's working directory. */
function parseLsofCwd(output: string): Map<number, string> {
  const result = new Map<number, string>();
  let pid: number | undefined;

  for (const line of output.split('\n')) {
    const tag = line[0];
    const value = line.slice(1);
    if (tag === 'p') pid = Number.parseInt(value, 10);
    else if (tag === 'n' && pid !== undefined) result.set(pid, value);
  }

  return result;
}

/** Parses `ps -p <pids> -o pid=,command=` into each pid's full command line. */
function parsePsCommands(output: string): Map<number, string> {
  const result = new Map<number, string>();

  for (const line of output.split('\n')) {
    const [, pid, command] = line.match(/^\s*(\d+)\s+(.+)$/) ?? [];
    if (pid && command) result.set(Number.parseInt(pid, 10), command.trim());
  }

  return result;
}

/** Whether a process's working directory is one of the checkout's folders, or sits inside one of them. */
export function isOwnedByPlace(
  cwd: string | null,
  folders: readonly string[],
): boolean {
  if (!cwd) return false;
  const dir = cwd.replace(/\/+$/, '');

  return folders.some(folder => {
    const root = folder.replace(/\/+$/, '');

    return dir === root || dir.startsWith(`${root}/`);
  });
}

/** Whether `pid`/`port` is still in `ports` and owned by the place: the only processes Stop may signal. */
export function authorizedToStop(
  ports: readonly ListeningPort[],
  pid: number,
  port: number,
): boolean {
  return ports.some(p => p.pid === pid && p.port === port && p.ownedByPlace);
}

async function run(cmd: string, args: string[]): Promise<string> {
  try {
    return (await execFileAsync(cmd, args, {timeout: 5000})).stdout;
  } catch (error) {
    // lsof/ps exit non-zero when nothing matches their filter; that's an empty list, not a failure.
    if (error && typeof error === 'object' && 'stdout' in error)
      return String((error as {stdout?: string}).stdout ?? '');
    throw error;
  }
}

type PortsHandlers = Pick<Handlers, 'listPorts' | 'stopPort'>;

export function portsHandlers(ctx: AppContext): PortsHandlers {
  const {store} = ctx;

  const folders = (place: Place) =>
    store.checkoutMounts(place).map(m => m.path);

  async function scan(place: Place): Promise<ListeningPort[]> {
    if (process.platform === 'win32')
      throw new Error('Port scanning is not supported on Windows yet.');

    // lsof reports a process's resolved working directory, so a checkout reached through a symlink must be resolved too.
    const roots = await Promise.all(
      folders(place).map(f => realpath(f).catch(() => f)),
    );

    const listeners = parseLsofListeners(
      await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-F', 'pcn']),
    );

    const pids = [...new Set(listeners.map(l => l.pid))];
    // shortcut: no caching across polls; fine at a few-second interval with a handful of listeners.
    const [cwdByPid, commandByPid] = pids.length
      ? await Promise.all([
          parseLsofCwd(
            await run('lsof', ['-a', '-p', pids.join(','), '-d', 'cwd', '-Fn']),
          ),
          parsePsCommands(
            await run('ps', ['-p', pids.join(','), '-o', 'pid=,command=']),
          ),
        ])
      : [new Map<number, string>(), new Map<number, string>()];

    return listeners.map(l => ({
      port: l.port,
      pid: l.pid,
      processName: l.processName,
      command: commandByPid.get(l.pid) ?? null,
      ownedByPlace: isOwnedByPlace(cwdByPid.get(l.pid) ?? null, roots),
      bindAddress: l.address,
      protocol: 'TCP' as const,
    }));
  }

  return {
    async listPorts(place) {
      return scan(place);
    },

    async stopPort(place, {pid, port}: StopPortInput) {
      if (pid === process.pid) return false;
      const ports = await scan(place);
      if (!authorizedToStop(ports, pid, port)) return false;

      try {
        process.kill(pid, 'SIGTERM');
      } catch (error) {
        // Already gone: Stop succeeded.
        if ((error as NodeJS.ErrnoException)?.code !== 'ESRCH') throw error;
      }

      return true;
    },
  };
}
