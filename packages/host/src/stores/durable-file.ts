import {closeSync, fsyncSync, openSync, readFileSync, writeSync} from 'node:fs';

// Lives in core so @n8n-loop/mcp, which can't import host, writes its files the same way.
export {writeFileAtomic} from '@n8n-loop/core/durable-file';

/** Adds a line to a log file and flushes it to disk before returning. */
export function appendLineDurable(path: string, line: string): void {
  appendLinesDurable(path, [line]);
}

/**
 * Adds lines to a log file in one write and flushes it to disk once. Each flush waits on the disk, so adding many lines
 * one at a time can take seconds.
 */
export function appendLinesDurable(path: string, lines: string[]): void {
  if (!lines.length) return;
  const fd = openSync(path, 'a', 0o600);

  try {
    writeSync(fd, lines.map(l => `${l}\n`).join(''));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The parsed lines of a log written with `appendLineDurable`. A crash can cut the last line short; it and anything after
 * it are dropped, since nothing written later can be trusted to follow on from what was lost.
 */
export function readLines<T>(path: string): T[] {
  let text: string;

  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }

  const out: T[] = [];

  for (const line of text.split('\n')) {
    if (!line) continue;

    try {
      out.push(JSON.parse(line) as T);
    } catch {
      break;
    }
  }

  return out;
}
