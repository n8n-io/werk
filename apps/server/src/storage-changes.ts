import type {InboxItem, RunStep, ThreadLog, ThreadRuns} from '@n8n-werk/host';

export type StorageChange =
  | {scope: 'all' | 'workspace' | 'documents'}
  | {scope: 'thread'; threadId: string};

/** What a storage call changed that the account's other devices should hear of now, if anything. */
export function changedBy(
  op: string,
  args: readonly unknown[],
  result: unknown,
): StorageChange | null {
  const threadId = typeof args[0] === 'string' ? args[0] : undefined;
  const thread: StorageChange = threadId
    ? {scope: 'thread', threadId}
    : {scope: 'all'};

  switch (op) {
    case 'workspace.write':
      return {scope: 'workspace'};
    case 'documents.write':
    case 'documents.setAside':
      return {scope: 'documents'};
    case 'durable.put':
      return result === true && !(args[1] as InboxItem).held ? thread : null;
    case 'durable.take':
      return result !== null ? thread : null;
    case 'durable.append':
      return result === 'saved' && (args[3] as RunStep).release ? thread : null;
    case 'durable.idleAppend':
      return result === true ? thread : null;
    case 'durable.release':
      return args[2] !== 'user' ? thread : null;
    case 'threadLog.writePatch':
      return (result as {applied?: boolean} | null)?.applied ? thread : null;
    case 'threadLog.recover':
      return (result as {recovered?: boolean} | null)?.recovered
        ? thread
        : null;
    case 'threadLog.write':
    case 'threadLog.remove':
      return thread;
    case 'threadLog.writeBatch':
      return {scope: 'all'};
    default:
      return null;
  }
}

/** `log` for a host in this process, telling the account's other devices what its runs change. */
export function announced(
  log: ThreadLog,
  tell: (change: StorageChange) => void,
): ThreadLog {
  const {runs} = log;

  const told = <T>(op: string, args: readonly unknown[], result: T): T => {
    const change = changedBy(op, args, result);
    if (change) tell(change);

    return result;
  };

  const telling: Pick<
    ThreadRuns,
    'put' | 'take' | 'append' | 'appendIdle' | 'quit'
  > = {
    put: async (...args) => told('durable.put', args, await runs.put(...args)),
    take: async (...args) =>
      told('durable.take', args, await runs.take(...args)),
    append: async (...args) =>
      told('durable.append', args, await runs.append(...args)),
    appendIdle: async (...args) =>
      told('durable.idleAppend', args, await runs.appendIdle(...args)),
    quit: async (...args) => {
      await runs.quit(...args);
      told('durable.release', args, undefined);
    },
  };

  const over = <T extends object>(base: T, changes: Partial<T>): T =>
    Object.assign(Object.create(base) as T, changes);

  return over(log, {runs: over(runs, telling)});
}
