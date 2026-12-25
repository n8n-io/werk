import {
  createWriteStream,
  existsSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';

import type {Case} from './case.ts';
import {docker, dockerOk, removeContainer} from './docker.ts';
import {COREPACK_VOLUME} from './images.ts';
import type {StreamLine} from './metrics.ts';
import type {EvalModel} from './models.ts';

/** Limits for every container; Docker Desktop's VM must be at least this big. */
const MEMORY = process.env.LOOP_EVALS_MEMORY ?? '8g';
const CPUS = process.env.LOOP_EVALS_CPUS ?? '4';
const RELAY_PORT = 8080;

/** Docker container names allow letters, digits, _ . and -. */
export const containerName = (...parts: string[]) =>
  parts.join('-').replace(/[^a-zA-Z0-9_.-]/g, '_');

/** Flags every container gets: no privileges, bounded resources. */
export const LOCKED_DOWN = [
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  // A crashed tool would otherwise leave a memory dump of some GB in the workspace.
  '--ulimit',
  'core=0',
  '--pids-limit',
  '4096',
  '--memory',
  MEMORY,
  '--cpus',
  CPUS,
];

/**
 * The run's network: internal, so attempts reach nothing outside it, plus one gateway container that's also on the
 * default bridge and relays to the forwarder on the host. That relay is the only way out.
 */
export interface Network {
  name: string;
  close(): Promise<void>;
}

export async function openNetwork(
  runId: string,
  cliImage: string,
  forwarderPort: number,
): Promise<Network> {
  const name = containerName('loop-evals', runId);
  const gateway = containerName('loop-evals', runId, 'gateway');
  await dockerOk(['network', 'create', '--internal', name]);
  await dockerOk([
    'run',
    '-d',
    '--name',
    gateway,
    '--add-host',
    'host.docker.internal:host-gateway',
    ...LOCKED_DOWN,
    cliImage,
    'node',
    '/opt/loop/relay.mjs',
    `0.0.0.0:${RELAY_PORT}`,
    `host.docker.internal:${forwarderPort}`,
  ]);

  await dockerOk(['network', 'connect', '--alias', 'bifrost', name, gateway]);

  return {
    name,
    close: async () => {
      await removeContainer(gateway);
      await docker(['network', 'rm', name]);
    },
  };
}

/**
 * Refuses to run the agent unless its container is what we started: on the internal network only, unprivileged, no
 * devices, and only the read-only CLI and corepack volumes and its own workspace mounted. Mirrors the tb41 adapter's check.
 */
async function checkIsolation(
  container: string,
  network: string,
  volume: string,
  work: string,
): Promise<void> {
  const [info] = JSON.parse(
    await dockerOk(['container', 'inspect', container]),
  ) as any[];

  const [net] = JSON.parse(
    await dockerOk(['network', 'inspect', network]),
  ) as any[];

  const host = info.HostConfig;
  const mounts = info.Mounts as any[];
  const problems = [
    info.State.Running !== true && 'not running',
    host.NetworkMode !== network && `network mode ${host.NetworkMode}`,
    Object.keys(info.NetworkSettings.Networks).join() !== network &&
      'attached to other networks',
    net.Internal !== true && 'network is not internal',
    host.Privileged !== false && 'privileged',
    host.CapAdd?.length && 'added capabilities',
    host.Devices?.length && 'devices',
    !expectedMounts(mounts, volume, work) && 'unexpected mounts',
  ].filter(Boolean);

  if (problems.length)
    throw new Error(
      `Container ${container} isn't isolated: ${problems.join(', ')}.`,
    );
}

function expectedMounts(mounts: any[], cli: string, work: string): boolean {
  const at = (dest: string) => mounts.find(m => m.Destination === dest);
  const opt = at('/opt/loop');
  const ws = at('/work');

  return (
    mounts.length === 3 &&
    at('/opt/corepack')?.Name === COREPACK_VOLUME &&
    at('/opt/corepack')?.RW === false &&
    opt?.Type === 'volume' &&
    opt.Name === cli &&
    opt.RW === false &&
    ws?.Type === 'volume' &&
    ws.Name === work
  );
}

export interface LoopRun {
  exitCode: number | null;
  timedOut: boolean;
  /** The CLI's `cli.result` event, when it got that far. */
  result: {
    status?: string;
    text?: string;
    error?: string | null;
    usage?: Record<string, unknown>;
  } | null;
  /** The agent's change against the base commit, as a binary patch, and the paths it touches. */
  patch: string;
  changedFiles: string[];
  /** When Loop was started, ms since the epoch. */
  startedAt: number;
  durationMs: number;
  /** Loop's events, each with when it arrived. */
  lines: StreamLine[];
}

/** Starts a container from the base image with the CLI and the attempt's workspace mounted, on the run's internal network. */
export async function startAttemptContainer(
  name: string,
  image: string,
  network: string,
  volume: string,
  work: string,
): Promise<void> {
  await removeContainer(name);
  await dockerOk([
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    ...LOCKED_DOWN,
    '-v',
    `${volume}:/opt/loop:ro`,
    '-v',
    `${work}:/work`,
    '-v',
    `${COREPACK_VOLUME}:/opt/corepack:ro`,
    image,
    'sleep',
    'infinity',
  ]);
}

/**
 * Runs Loop on the case's prompt in the container, unattended, then collects what it left: the event stream, the usage
 * ledger, the session bundle and the diff.
 */
export async function runLoop(opts: {
  container: string;
  network: string;
  volume: string;
  work: string;
  baseCommit: string;
  c: Case;
  model: EvalModel;
  token: string;
  dir: string;
  /** Each event as it arrives, for live progress. */
  onEvent?: (event: StreamLine['event']) => void;
}): Promise<LoopRun> {
  const {container, c, model, dir} = opts;
  await checkIsolation(container, opts.network, opts.volume, opts.work);

  // Loop only accepts plain HTTP on localhost, so a root-owned relay in the container forwards it to the gateway.
  await dockerOk([
    'exec',
    '-d',
    '-u',
    'root',
    container,
    'node',
    '/opt/loop/relay.mjs',
    `127.0.0.1:${RELAY_PORT}`,
    `bifrost:${RELAY_PORT}`,
  ]);

  await waitForRelay(container);
  await dockerOk(['exec', '-u', 'node', container, 'mkdir', '-p', '/tmp/out']);

  const args = [
    'exec',
    '-i',
    '-u',
    'node',
    '-w',
    '/work',
    '-e',
    `BIFROST_API_KEY=${opts.token}`,
    container,
    '/opt/loop/bin/loop',
    '--ephemeral',
    '--model',
    `bifrost/${model.route}`,
    '--base-url',
    `http://127.0.0.1:${RELAY_PORT}`,
    ...(model.effort ? ['--effort', model.effort] : []),
    '--policy',
    'yolo',
    '--max-steps',
    String(c.maxSteps),
    '--output',
    'stream-json',
    '--usage-file',
    '/tmp/out/calls.jsonl',
    '--export-session',
    '/tmp/out/run.loopthread',
  ];

  const stream = createWriteStream(join(dir, 'stream.jsonl'));
  const lines: StreamLine[] = [];
  let pending = '';
  const started = Date.now();
  const ran = await docker(args, {
    input: c.prompt,
    timeoutMs: c.timeLimitSec * 1000,
    onStdout: chunk => {
      stream.write(chunk);
      const parts = (pending + chunk.toString()).split('\n');
      pending = parts.pop() ?? '';
      const at = Date.now();

      for (const part of parts)
        try {
          const event = JSON.parse(part) as StreamLine['event'];
          lines.push({at, event});
          opts.onEvent?.(event);
        } catch {
          // Not an event line.
        }
    },
    // Ask Loop to stop, so it still writes its result and artifacts, then give it a moment.
    onTimeout: async () => {
      await docker([
        'exec',
        '-u',
        'root',
        container,
        'pkill',
        '-TERM',
        '-f',
        '/opt/loop/bin/loop',
      ]);

      await sleep(20_000);
    },
  });

  const durationMs = Date.now() - started;
  await new Promise(resolve => stream.end(resolve));
  writeFileSync(join(dir, 'stderr.log'), ran.stderr);
  // When each event arrived, on the same clock as the forwarder's call timings, so metrics can be recomputed.
  writeFileSync(
    join(dir, 'timeline.jsonl'),
    lines
      .map(({at, event: e}) =>
        JSON.stringify({
          at,
          type: e.type,
          callId: e.callId,
          tool: e.tool,
          ok: e.ok,
        }),
      )
      .join('\n') + '\n',
  );

  await docker(['cp', `${container}:/tmp/out/.`, dir]);
  const {patch, changedFiles} = await collectDiff(container, opts.baseCommit);

  return {
    exitCode: ran.timedOut ? null : ran.code,
    timedOut: ran.timedOut,
    result: lastResult(join(dir, 'stream.jsonl')),
    patch,
    changedFiles,
    startedAt: started,
    durationMs,
    lines,
  };
}

async function waitForRelay(container: string): Promise<void> {
  const probe = `require('net').connect(${RELAY_PORT},'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))`;

  for (let i = 0; i < 20; i++) {
    if ((await docker(['exec', container, 'node', '-e', probe])).code === 0)
      return;
    await sleep(250);
  }

  throw new Error('The relay in the attempt container never started.');
}

/** Untracked files over 50 MB are leftovers such as dumps, not source, and git can't diff one over 2 GB. */
const UNSTAGE_HUGE =
  'git diff --cached --name-only --diff-filter=A -z | xargs -0 -r sh -c \'for f; do [ -n "$(find "$f" -maxdepth 0 -size +50M 2>/dev/null)" ] && git rm -q --cached -- "$f"; done; true\' sh';

/** Everything the agent changed since the base commit, committed or not, untracked files included. */
async function collectDiff(
  container: string,
  baseCommit: string,
): Promise<{patch: string; changedFiles: string[]}> {
  const diff = (flags: string) =>
    dockerOk([
      'exec',
      '-u',
      'node',
      '-w',
      '/work',
      container,
      'sh',
      '-c',
      `git add -A >/dev/null 2>&1; ${UNSTAGE_HUGE}; git diff --cached ${flags} ${baseCommit}`,
    ]);

  const patch = await diff('--binary');
  const names = await diff('--name-only');

  return {patch, changedFiles: names.split('\n').filter(Boolean)};
}

function lastResult(file: string): LoopRun['result'] {
  if (!existsSync(file)) return null;
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').reverse();

  for (const line of lines) {
    try {
      const event = JSON.parse(line) as {type?: string};
      if (event.type === 'cli.result') return event as LoopRun['result'];
    } catch {
      // A partial last line after a kill.
    }
  }

  return null;
}

/** Cost from Loop's usage ledger: the known total, and how many calls had no price. */
export function usageCost(dir: string): {
  costUsd: number | null;
  unpricedCalls: number;
  calls: number;
} {
  const file = join(dir, 'calls.jsonl');
  if (!existsSync(file)) return {costUsd: null, unpricedCalls: 0, calls: 0};
  let total = 0;
  let unpriced = 0;
  let calls = 0;

  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    calls++;
    const cost = (JSON.parse(line) as {cost?: {total?: unknown} | null}).cost;
    if (cost && typeof cost.total === 'number') total += cost.total;
    else unpriced++;
  }

  return {
    costUsd: calls === unpriced && calls > 0 ? null : total,
    unpricedCalls: unpriced,
    calls,
  };
}
