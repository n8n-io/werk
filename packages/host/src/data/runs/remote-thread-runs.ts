import type {ThreadData} from '../../stores/workspace/types';
import type {JournalEntry} from '../../threads/thread-recovery';
import {type LocalRun, LocalThreadRuns} from './local-thread-runs';
import {foldForSave, type LogEntry} from './log-entry';
import {hostOf, OWNER_MS} from './run-rules';
import type {ThreadRuns} from './thread-runs';

type Call = <T>(op: string, ...args: unknown[]) => Promise<T>;

/** Runs kept by the account server. */
export function remoteRuns(
  call: Call,
  changed: (id: string) => void,
): ThreadRuns {
  let older: ThreadRuns | undefined;

  /** Asks the server, or from the first time it turns out not to know runs, does without. */
  const ask = async <T>(
    op: string,
    args: unknown[],
    without: (runs: ThreadRuns) => Promise<T>,
  ): Promise<T> => {
    if (older) return without(older);

    try {
      return await call<T>(`durable.${op}`, ...args);
    } catch (err) {
      const unknown =
        err instanceof Error &&
        err.message.includes(`Unknown storage RPC operation: durable.${op}`);

      if (!unknown) throw err;
      older ??= olderServerRuns(call);

      return without(older);
    }
  };

  return {
    put: (id, item, place) =>
      ask('put', [id, item, place], r => r.put(id, item, place)),
    take: (id, owner, place) =>
      ask('take', [id, owner, place], r => r.take(id, owner, place)),
    renew: async (id, owner) => {
      const res = await ask('renew', [id, owner], r => r.renew(id, owner));
      if (!res) changed(id);

      return res;
    },
    append: async (id, owner, seq, step) => {
      changed(id);

      return ask('append', [id, owner, seq, step], r =>
        r.append(id, owner, seq, step),
      );
    },
    appendIdle: async (id, version, entry) => {
      changed(id);

      return ask('idleAppend', [id, version, entry], r =>
        r.appendIdle(id, version, entry),
      );
    },
    entries: id => ask('read', [id], r => r.entries(id)),
    quit: async (id, owner, leftFor) => {
      await ask('release', [id, owner, leftFor], r =>
        r.quit(id, owner, leftFor),
      );
    },
    inbox: id => ask('inbox', [id], r => r.inbox(id)),
    withdraw: (id, messageId, owner) =>
      ask('withdraw', [id, messageId, owner], r =>
        r.withdraw(id, messageId, owner),
      ),
    run: id => ask('run', [id], r => r.run(id)),
    work: (place, maxAgeMs) =>
      ask('work', [place, maxAgeMs], r => r.work(place, maxAgeMs)),
    open: () => ask('open', [], r => r.open()),
    heldIds: place => ask('heldIds', [place], r => r.heldIds(place)),
    disown: async process => {
      await ask('disown', [process], r => r.disown(process));
    },
  };
}

/**
 * For a server from before runs: who runs what is kept here, and shared with other devices only as the lease that
 * server knows. Steps go where that server keeps them, so its other clients see what they always did.
 */
function olderServerRuns(call: Call): ThreadRuns {
  const kept = new Map<string, LocalRun>();
  const logs = new Map<string, LogEntry[]>();
  const read = (id: string) => call<ThreadData>('threadLog.read', id);

  const runs = new LocalThreadRuns({
    load: async id => kept.get(id),
    save: async (id, run, step) => {
      const entries = [...(logs.get(id) ?? []), ...(step?.entries ?? [])];

      if (step?.fold) {
        const {history, events} = foldForSave(await read(id), entries);
        await call<null>('threadLog.write', id, {history, events});
      } else if (!step?.seed)
        for (const {checkpoint, events = []} of step?.entries ?? [])
          if (checkpoint || events.length > 0)
            await call<null>('threadLog.appendJournal', id, {
              ...(checkpoint && {checkpoint}),
              events,
            } satisfies JournalEntry);

      logs.set(id, step?.fold ? [] : entries);
      kept.set(id, run);
    },
    entries: async id => logs.get(id) ?? [],
    version: id => call<number>('threadLog.version', id),
    legacy: async id => ({
      saved: await read(id),
      journal: await call<JournalEntry[]>('threadLog.journal', id),
    }),
    seeded: async () => {},
    ids: async () => [...kept.keys()],
    remove: async id => {
      kept.delete(id);
      logs.delete(id);
    },
  });

  const lease = (id: string, owner: string) =>
    // The time is sent along because that server reads a missing one as 1970.
    call<boolean>(
      'threadLog.acquireLease',
      id,
      hostOf(owner),
      OWNER_MS,
      Date.now(),
    );

  const letGo = (id: string, owner: string) =>
    call<null>('threadLog.releaseLease', id, hostOf(owner));

  return {
    put: (id, item, place) => runs.put(id, item, place),
    take: async (id, owner, place) =>
      (await lease(id, owner)) ? runs.take(id, owner, place) : null,
    renew: async (id, owner) =>
      (await lease(id, owner)) ? runs.renew(id, owner) : null,
    append: async (id, owner, seq, step) => {
      const result = await runs.append(id, owner, seq, step);
      if (result === 'saved' && step.release) await letGo(id, owner);

      return result;
    },
    appendIdle: (id, version, entry) => runs.appendIdle(id, version, entry),
    entries: id => runs.entries(id),
    quit: async (id, owner, leftFor) => {
      await runs.quit(id, owner, leftFor);
      await letGo(id, owner);
    },
    inbox: id => runs.inbox(id),
    withdraw: (id, messageId, owner) => runs.withdraw(id, messageId, owner),
    run: id => runs.run(id),
    work: async () => [],
    open: async () => [],
    heldIds: async () => [],
    disown: async () => {},
  };
}
