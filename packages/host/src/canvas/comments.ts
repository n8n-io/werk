import {randomUUID} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

import {
  type CommentMessage,
  type CommentOp,
  type CommentThread,
  isUnsent,
  MAX_COMMENT_THREADS,
} from '@n8n-werk/protocol/host-api/comments';

/** A thread's comment threads, kept next to its saved pages in its attachments folder. */
const FILE = 'comments.json';

export function readComments(threadDir: string): CommentThread[] {
  const file = join(threadDir, FILE);
  if (!existsSync(file)) return [];

  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;

    return Array.isArray(parsed) ? (parsed as CommentThread[]) : [];
  } catch {
    // A file cut short by a crash holds nothing worth keeping; the next write replaces it.
    return [];
  }
}

function writeComments(threadDir: string, threads: CommentThread[]): void {
  mkdirSync(threadDir, {recursive: true});
  const file = join(threadDir, FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(threads, null, 2)}\n`);
  renameSync(tmp, file);
}

/** Drops the oldest resolved threads, then the oldest of all, past the limit. */
function prune(threads: CommentThread[]): CommentThread[] {
  if (threads.length <= MAX_COMMENT_THREADS) return threads;
  const over = threads.length - MAX_COMMENT_THREADS;
  const resolved = threads.filter(t => t.status === 'resolved').slice(0, over);
  const keep = threads.filter(t => !resolved.includes(t));

  return keep.slice(Math.max(0, keep.length - MAX_COMMENT_THREADS));
}

const message = (
  author: CommentMessage['author'],
  text: string,
  state: CommentMessage['state'],
  at: number,
): CommentMessage => ({id: randomUUID(), author, text, state, at});

/** Applies what the app asked, saves, and returns every thread. */
export function editComments(
  threadDir: string,
  op: CommentOp,
  now = Date.now(),
): CommentThread[] {
  let threads = readComments(threadDir);

  const find = (id: string) => {
    const t = threads.find(x => x.id === id);
    if (!t) throw new Error('That comment is gone.');

    return t;
  };

  switch (op.op) {
    case 'add': {
      const n = threads.reduce((max, t) => Math.max(max, t.n), 0) + 1;
      threads.push({
        id: randomUUID(),
        n,
        group: op.group,
        page: op.page,
        version: op.version,
        anchor: op.anchor,
        status: 'open',
        messages: [message('user', op.text, 'unsent', now)],
        createdAt: now,
      });

      threads = prune(threads);
      break;
    }

    case 'reply': {
      const t = find(op.id);
      t.messages.push(message('user', op.text, 'unsent', now));

      // Writing in a resolved thread opens it again.
      t.status = 'open';
      break;
    }

    case 'status':
      find(op.id).status = op.status;
      break;

    case 'sent':
      for (const t of threads)
        if (op.ids.includes(t.id))
          for (const m of t.messages)
            if (m.state === 'unsent') m.state = 'sent';
      break;

    case 'delete':
      threads = threads.filter(t => t.id !== op.id);
      break;
  }

  writeComments(threadDir, threads);

  return threads;
}

/**
 * The agent's answer on thread #n; resolves it too when asked, unless the user has written more there that the
 * agent has not seen yet, which would then drop out of the threads to send.
 */
export function replyAsAgent(
  threadDir: string,
  n: number,
  text: string,
  resolve: boolean,
  now = Date.now(),
): CommentThread {
  const threads = readComments(threadDir);
  const t = threads.find(x => x.n === n);
  if (!t) throw new Error(`There is no comment #${n} in this thread.`);
  t.messages.push(message('agent', text, 'sent', now));
  if (resolve && !isUnsent(t)) t.status = 'resolved';
  writeComments(threadDir, threads);

  return t;
}
