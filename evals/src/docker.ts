import {spawn} from 'node:child_process';

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface RunOptions {
  input?: string | Buffer;
  timeoutMs?: number;
  cwd?: string;
  /** Called with each chunk of stdout as it arrives (the agent's event stream). */
  onStdout?: (chunk: Buffer) => void;
  /** Called on timeout before the process is killed, e.g. to stop work inside a container. */
  onTimeout?: () => Promise<void>;
}

/** Runs a command without a shell and collects its output. Never throws for a nonzero exit. */
export function run(
  command: string,
  args: string[],
  opts: RunOptions = {},
): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    child.stdout.on('data', (chunk: Buffer) => {
      out.push(chunk);
      opts.onStdout?.(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', reject);

    const timer =
      opts.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            void (opts.onTimeout?.() ?? Promise.resolve())
              .catch(() => {})
              .finally(() => child.kill('SIGKILL'));
          }, opts.timeoutMs);

    child.on('close', code => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
        timedOut,
      });
    });

    child.stdin.end(opts.input);
  });
}

export function docker(args: string[], opts?: RunOptions): Promise<Ran> {
  return run('docker', args, opts);
}

/** Like docker(), but throws with its output when the command fails. */
export async function dockerOk(
  args: string[],
  opts?: RunOptions,
): Promise<string> {
  const r = await docker(args, opts);
  if (r.code !== 0)
    throw new Error(
      `docker ${args.slice(0, 3).join(' ')} failed (${r.code}): ${(r.stderr || r.stdout).trim().slice(-2000)}`,
    );

  return r.stdout;
}

export async function exists(
  kind: 'image' | 'volume' | 'network',
  name: string,
): Promise<boolean> {
  return (await docker([kind, 'inspect', name])).code === 0;
}

/** Removes every container, volume and network whose name starts with one of `prefixes`. */
export async function removeAll(prefixes: string[]): Promise<void> {
  if (!prefixes.length) return;
  const named = async (args: string[]) =>
    (await docker(args)).stdout
      .split('\n')
      .filter(n => prefixes.some(p => n.startsWith(p)));

  // Twice: an attempt between two steps can start one more container while the first pass runs.
  for (let pass = 0; pass < 2; pass++) {
    const containers = await named(['ps', '-a', '--format', '{{.Names}}']);
    if (containers.length) await docker(['rm', '-f', '-v', ...containers]);
    const volumes = await named(['volume', 'ls', '--format', '{{.Name}}']);
    if (volumes.length) await docker(['volume', 'rm', '-f', ...volumes]);
    const networks = await named(['network', 'ls', '--format', '{{.Name}}']);
    if (networks.length) await docker(['network', 'rm', ...networks]);
  }
}

/** Removes a container if it exists. */
export async function removeContainer(name: string): Promise<void> {
  await docker(['rm', '-f', '-v', name]);
}
