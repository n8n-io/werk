import type {AppState} from './types.ts';

/**
 * The workspace goes to windows as changes rather than whole: a push carries only the projects and threads that
 * changed since the one before, so a phone on a slow link gets a line per change rather than every thread each time.
 *
 * Each push names the position it moves the window to (`cursor`) and the one it starts from (`base`). A window keeps
 * the last it applied; a push that doesn't start there (it missed one, or the host restarted and `epoch` changed) is
 * stale, and the window asks `getAppStateChanges` for the way from where it is.
 */
export interface AppStateCursor {
  /** Names the host's run: a restarted host starts over, and old cursors mean nothing to it. */
  epoch: string;
  seq: number;
}

/** Changes to a list of records with ids: what's new or changed, what's gone, and the order when it moved. */
export interface ListDelta<T> {
  put: T[];
  delete: string[];
  /** Every id in the new order; only when the order changed in a way puts and deletes don't explain. */
  order?: string[];
}

type Rest = Omit<AppState, 'workspaces' | 'threads'>;

export interface AppStateDelta {
  kind: 'delta';
  base: AppStateCursor;
  cursor: AppStateCursor;
  workspaces?: ListDelta<AppState['workspaces'][number]>;
  threads?: ListDelta<AppState['threads'][number]>;
  /** The other fields that changed, whole. */
  set?: Partial<Rest>;
}

export interface AppStateFull {
  kind: 'full';
  cursor: AppStateCursor;
  state: AppState;
}

/** What a push carries: a change, or the whole workspace. */
export type AppStateUpdate = AppStateDelta | AppStateFull;

/** The way from a cursor to now: the changes in order, or the whole workspace when they weren't all kept. */
export type AppStateChanges = AppStateUpdate[];

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;

  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return Number.isNaN(a) && Number.isNaN(b);
  }

  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;

    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }

    return true;
  }

  if (Array.isArray(b)) return false;

  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }

  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  let countA = 0;

  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i]!;
    const va = recA[k];
    if (va === undefined) continue;
    countA++;
    if (!deepEqual(va, recB[k])) return false;
  }

  let countB = 0;

  for (let i = 0; i < keysB.length; i++) {
    if (recB[keysB[i]!] !== undefined) countB++;
  }

  return countA === countB;
}

const same = (a: unknown, b: unknown): boolean => deepEqual(a, b);

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;

  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }

  return true;
}

function diffList<T extends {id: string}>(
  prev: readonly T[],
  next: readonly T[],
): ListDelta<T> | undefined {
  const before = new Map<string, T>();

  for (let i = 0; i < prev.length; i++) {
    const r = prev[i]!;
    before.set(r.id, r);
  }

  const after = new Set<string>();
  const put: T[] = [];
  const ids: string[] = [];

  for (let i = 0; i < next.length; i++) {
    const r = next[i]!;
    after.add(r.id);
    ids.push(r.id);
    if (!same(before.get(r.id), r)) put.push(r);
  }

  // Applying puts and deletes alone keeps old rows in place and adds new ones last; send the order when that's wrong.
  const removed: string[] = [];
  const implied: string[] = [];

  for (let i = 0; i < prev.length; i++) {
    const id = prev[i]!.id;
    if (after.has(id)) implied.push(id);
    else removed.push(id);
  }

  for (let i = 0; i < next.length; i++) {
    const id = next[i]!.id;
    if (!before.has(id)) implied.push(id);
  }

  const order = sameStrings(implied, ids) ? undefined : ids;

  if (!put.length && !removed.length && !order) return undefined;

  return {put, delete: removed, ...(order && {order})};
}

/** The changes from one workspace to the next; undefined when nothing changed. */
export function diffAppState(
  prev: AppState,
  next: AppState,
): Omit<AppStateDelta, 'kind' | 'base' | 'cursor'> | undefined {
  const workspaces = diffList(prev.workspaces, next.workspaces);
  const threads = diffList(prev.threads, next.threads);
  const set: Partial<Rest> = {};

  const restKeys = new Set([
    ...(Object.keys(prev) as (keyof AppState)[]),
    ...(Object.keys(next) as (keyof AppState)[]),
  ]);

  for (const key of restKeys) {
    if (key === 'workspaces' || key === 'threads') continue;
    if (!same(prev[key], next[key])) Object.assign(set, {[key]: next[key]});
  }

  const anySet = Object.keys(set).length > 0;
  if (!workspaces && !threads && !anySet) return undefined;

  return {
    ...(workspaces && {workspaces}),
    ...(threads && {threads}),
    ...(anySet && {set}),
  };
}

function applyList<T extends {id: string}>(
  rows: readonly T[],
  delta: ListDelta<T> | undefined,
): T[] {
  if (!delta) return rows as T[];
  const deleted = new Set(delta.delete);
  const byId = new Map(
    rows.filter(r => !deleted.has(r.id)).map(r => [r.id, r]),
  );

  for (const row of delta.put) byId.set(row.id, row);
  if (!delta.order) return [...byId.values()];

  return delta.order.flatMap(id => {
    const row = byId.get(id);

    return row ? [row] : [];
  });
}

/** The workspace after a change. Rows the change didn't touch keep their objects. */
export function applyAppStateDelta(
  ws: AppState,
  delta: Omit<AppStateDelta, 'kind' | 'base' | 'cursor'>,
): AppState {
  return {
    ...ws,
    ...delta.set,
    workspaces: applyList(ws.workspaces, delta.workspaces),
    threads: applyList(ws.threads, delta.threads),
  };
}

const sameCursor = (a: AppStateCursor | null, b: AppStateCursor) =>
  !!a && a.epoch === b.epoch && a.seq === b.seq;

/**
 * A window's copy of the workspace, kept up to date from updates. Receiving the same update twice is harmless, so one
 * copy can serve every listener of a push.
 */
export class AppStateMirror {
  private ws: AppState | null = null;
  private at: AppStateCursor | null = null;

  get cursor(): AppStateCursor | null {
    return this.at;
  }

  get state(): AppState | null {
    return this.ws;
  }

  /** Applies updates in order: the workspace after them, or 'stale' when they don't start where this copy is. */
  receive(updates: AppStateUpdate | AppStateChanges): AppState | 'stale' {
    for (const update of Array.isArray(updates) ? updates : [updates]) {
      if (update.kind === 'full') {
        this.ws = update.state;
        this.at = update.cursor;
        continue;
      }

      if (sameCursor(this.at, update.cursor)) continue;
      if (!this.ws || !sameCursor(this.at, update.base)) return 'stale';
      this.ws = applyAppStateDelta(this.ws, update);
      this.at = update.cursor;
    }

    return this.ws ?? 'stale';
  }
}

/**
 * What a transport needs to hand views whole workspaces: `get` answers `getAppState` from the changes since the copy
 * it holds, and `received` turns a push into the workspace after it, asking for the way there when it missed one.
 */
export interface AppStateClient {
  get(): Promise<AppState>;
  received(update: AppStateUpdate): Promise<AppState>;
}

export function appStateClient(
  changes: (cursor: AppStateCursor | null) => Promise<AppStateChanges>,
): AppStateClient {
  const mirror = new AppStateMirror();
  // One fetch at a time: every listener of a stale push, and pushes arriving meanwhile, wait for the same one.
  let fetching: Promise<AppState> | null = null;

  const get = (): Promise<AppState> =>
    (fetching ??= (async () => {
      try {
        const got = mirror.receive(await changes(mirror.cursor));
        if (got !== 'stale') return got;
        // The host doesn't know where this copy is (it restarted between the two calls): start over.
        const full = mirror.receive(await changes(null));
        if (full === 'stale') throw new Error('The host sent no app state.');

        return full;
      } finally {
        fetching = null;
      }
    })());

  return {
    get,
    received(update) {
      const got = mirror.receive(update);

      return got === 'stale' ? get() : Promise.resolve(got);
    },
  };
}
