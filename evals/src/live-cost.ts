import {closeSync, fstatSync, openSync, readSync} from 'node:fs';

interface Seen {
  offset: number;
  /** Bytes of a line still being written. */
  rest: Buffer;
  costUsd: number;
}

const CHUNK = 1 << 20;
const seen = new Map<string, Seen>();

/**
 * What an attempt has spent so far, from Loop's event stream: each model call's cost, subagents' and memory's
 * included, lands there as the call finishes. The usage ledger holds the same figures but is only written at the end.
 * Reads just what was added since the last look. Undefined when there's no stream.
 */
export function streamedCost(file: string): number | undefined {
  let fd: number;

  try {
    fd = openSync(file, 'r');
  } catch {
    return undefined;
  }

  try {
    const {size} = fstatSync(fd);
    let s = seen.get(file);

    // New, or started over by a run reusing the label.
    if (!s || size < s.offset) {
      s = {offset: 0, rest: Buffer.alloc(0), costUsd: 0};
      seen.set(file, s);
    }

    while (s.offset < size) {
      const chunk = Buffer.alloc(Math.min(CHUNK, size - s.offset));
      const read = readSync(fd, chunk, 0, chunk.length, s.offset);
      if (read === 0) break;
      s.offset += read;
      const data = Buffer.concat([s.rest, chunk.subarray(0, read)]);
      const end = data.lastIndexOf(10) + 1;
      s.rest = data.subarray(end);
      for (const line of data.subarray(0, end).toString('utf8').split('\n'))
        s.costUsd += lineCost(line);
    }

    return s.costUsd;
  } finally {
    closeSync(fd);
  }
}

function lineCost(line: string): number {
  if (!line.includes('"cost"')) return 0;

  try {
    const cost = (JSON.parse(line) as {step?: {cost?: unknown}}).step?.cost;

    return typeof cost === 'number' ? cost : 0;
  } catch {
    return 0;
  }
}
