import {randomBytes} from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {connect, createServer} from 'node:net';
import {join} from 'node:path';

import {osPlatform} from '../platform';

const PROBE_MS = 1_000;

/**
 * Proof that a process on this computer still runs: a socket in the data folder that nobody talks to. The system closes
 * it however the process ends, so once connecting is refused, what that process was running can be taken over at once.
 */
export class ProcessSocket {
  private constructor(
    readonly id: string,
    private readonly dir: string,
    readonly close: () => Promise<void>,
  ) {}

  static async open(dataDir: string): Promise<ProcessSocket> {
    const id = randomBytes(6).toString('hex');
    const dir = join(dataDir, 'procs');
    const {path, marker} = osPlatform.ipc.process(dir, id);
    const server = createServer(socket => socket.destroy());

    try {
      mkdirSync(dir, {recursive: true, mode: 0o700});
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(path, resolve);
      });

      server.unref();
      if (marker !== path) writeFileSync(marker, path);
    } catch (err) {
      // Its threads are then taken over once their time runs out.
      console.error("Couldn't show that this process runs:", err);

      return new ProcessSocket(id, dir, async () => {});
    }

    return new ProcessSocket(
      id,
      dir,
      () =>
        new Promise(resolve => {
          server.close(() => {
            rmSync(marker, {force: true});
            resolve();
          });
        }),
    );
  }

  /** Whether the process with that id still runs; true too when it can't be told. */
  async alive(id: string): Promise<boolean> {
    return id === this.id || !(await isDead(this.find(id).path));
  }

  /** Where a process listens, and what marks it in the data folder. */
  private find(id: string): {path: string; marker: string} {
    const {path, marker} = osPlatform.ipc.process(this.dir, id);

    if (marker !== path) {
      try {
        const saved = readFileSync(marker, 'utf8').trim();
        if (saved) return {path: saved, marker};
      } catch {
        // Fall back to the computed socket path if the marker cannot be read.
      }
    }

    return {path, marker};
  }

  /** Hands over the processes that ended without closing, each until `release` is done with it. */
  async releaseDead(release: (id: string) => Promise<void>): Promise<void> {
    let names: string[];

    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }

    for (const name of names) {
      const id = /^([0-9a-f]{12})\.sock$/.exec(name)?.[1];
      if (!id || id === this.id) continue;
      const {path, marker} = this.find(id);
      if (!(await isDead(path))) continue;
      await release(id);
      if (path !== marker && process.platform !== 'win32')
        rmSync(path, {force: true});
      rmSync(marker, {force: true});
    }
  }
}

function isDead(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = connect(path);

    const done = (dead: boolean) => {
      socket.destroy();
      resolve(dead);
    };

    socket.setTimeout(PROBE_MS, () => done(false));
    socket.once('connect', () => done(false));
    socket.once('error', (err: NodeJS.ErrnoException) =>
      done(
        err.code === 'ECONNREFUSED' ||
          // The marker exists in `procs/`, and `open` listens before writing it: a missing socket or pipe means the
          // process is gone (including after a reboot wiped `/tmp` on long paths, or a Windows pipe vanished).
          err.code === 'ENOENT',
      ),
    );
  });
}
