import type {ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';

import type {
  MacControlInput,
  MacControlReply,
} from '@n8n-werk/protocol/host-api/ipc';

const ANSWER_MS = 45_000;
/** The helper goes away when voice hasn't needed it for a while. */
const IDLE_MS = 5 * 60_000;
/** How long it gets to go by itself. */
const LEAVE_MS = 2000;

interface Waiting {
  resolve: (reply: MacControlReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

interface Running {
  child: ChildProcessWithoutNullStreams;
  waiting: Map<number, Waiting>;
  gone: Promise<void>;
}

const nothing: MacControlReply = {
  ok: true,
  note: '',
  changed: false,
  stopped: false,
};

/**
 * Talks to the helper that uses other apps, one line of JSON each way, and starts it when needed. There is never more
 * than one: after one is told to go, the next call waits until it has, so two can't work in the same app at once.
 */
export function createMacHelper({
  start,
  answerMs = ANSWER_MS,
  idleMs = IDLE_MS,
}: {
  start: () => ChildProcessWithoutNullStreams;
  answerMs?: number;
  idleMs?: number;
}): (input: MacControlInput) => Promise<MacControlReply> {
  let running: Running | null = null;
  let leaving = Promise.resolve();
  let idle: NodeJS.Timeout | undefined;
  let nextId = 1;

  const launch = (): Running => {
    const child = start();
    const waiting = new Map<number, Waiting>();
    let problem = '';

    child.stderr.on('data', (chunk: Buffer) => {
      problem = `${problem}${chunk.toString()}`.slice(-500);
    });

    createInterface({input: child.stdout}).on('line', line => {
      const reply = JSON.parse(line) as MacControlReply & {id: number};
      const entry = waiting.get(reply.id);
      if (!entry) return;
      waiting.delete(reply.id);
      clearTimeout(entry.timer);
      entry.resolve(reply);
    });

    const gone = new Promise<void>(resolve => {
      const over = (why: string): void => {
        if (running === mine) running = null;

        for (const entry of waiting.values()) {
          clearTimeout(entry.timer);
          entry.reject(new Error(`n8n Werk Control stopped. ${why}`.trim()));
        }

        waiting.clear();
        resolve();
      };

      child.on('error', err => over(err.message));
      child.on('exit', () => over(problem.trim()));
    });

    child.stdin.on('error', () => {});
    const mine: Running = {child, waiting, gone};

    return mine;
  };

  const end = (mine: Running): void => {
    if (running === mine) running = null;
    leaving = mine.gone;
    // Without its input it ends even in the middle of a step, should the signal not reach it.
    mine.child.stdin.end();
    mine.child.kill();
    const force = setTimeout(() => mine.child.kill('SIGKILL'), LEAVE_MS);
    void mine.gone.then(() => clearTimeout(force));
  };

  return async input => {
    if (!running) {
      // Nothing to stop or tidy up, so it isn't started only for that.
      if (input.method === 'stop' || input.method === 'finish') return nothing;
      await leaving;
    }

    running ??= launch();
    const mine = running;
    const id = nextId++;
    clearTimeout(idle);
    idle = setTimeout(() => end(mine), idleMs);
    idle.unref();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        mine.waiting.delete(id);
        reject(new Error('The other app did not answer in time.'));
        end(mine);
      }, answerMs);

      mine.waiting.set(id, {resolve, reject, timer});
      mine.child.stdin.write(`${JSON.stringify({id, ...input})}\n`);
    });
  };
}
