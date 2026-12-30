import {realpathSync} from 'node:fs';

function canonicalPath(p: string): string {
  let resolved: string;

  try {
    resolved = realpathSync(p);
  } catch {
    resolved = p;
  }

  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export interface LockAcquireOptions {
  /** Queue behind current holders instead of failing fast. Defaults to false. */
  wait?: boolean;
  /** Short human-readable description of this operation, shown when another op is blocked on it. */
  label?: string;
  /** Background housekeeping work (e.g. pool pre-warming) that never causes foreground `wait: false` ops to fail fast. */
  background?: boolean;
}

/**
 * The host's lock over git work, split by scope so worktree metadata mutations (create, prune, branch delete) never
 * block commits or git operations in unrelated checkouts:
 * - `meta:<repoRoot>` / `cloud-meta:<workspaceId>:<repoRoot>`: shared `.git/worktrees` and ref metadata.
 * - `repo:<checkoutPath>` / `cloud:<workspaceId>:<checkoutPath>`: one checkout's working tree, index, and HEAD.
 *
 * Work holds all its keys atomically: all keys are enqueued synchronously before anything is awaited, so multi-repo
 * and multi-key operations are deadlock-free. Git commands agents run themselves aren't covered.
 */
export class GitLocks {
  /** Each key's last holder: settles when it lets go. */
  private readonly tails = new Map<string, Promise<void>>();
  /** How many holders and waiters each key has. */
  private readonly users = new Map<string, number>();
  /** Active/waiting holders per key in FIFO order, keyed by unique token so identical labels never collide. */
  private readonly holders = new Map<
    string,
    Array<{id: symbol; label?: string; background?: boolean}>
  >();
  private changes = 0;

  /**
   * Goes up whenever locked git work starts or finishes, so a read can tell whether a change the host made could have
   * happened since it began.
   */
  get version(): number {
    return this.changes;
  }

  /** Whether any git work holds or waits for a lock. */
  anyBusy(): boolean {
    return this.users.size > 0;
  }

  /** The key a project's legacy project-wide operations on a machine hold. */
  static project(workspaceId: string, placement: 'local' | 'cloud'): string {
    return placement === 'local' ? workspaceId : `${workspaceId}:cloud`;
  }

  /** The key for a checkout folder: its canonical real path, so two spellings of one folder share a lock. */
  static repo(root: string): string {
    return `repo:${canonicalPath(root)}`;
  }

  /** The key for a repository's shared git metadata (`.git/worktrees`, branches, packed-refs). */
  static meta(repoRoot: string): string {
    return `meta:${canonicalPath(repoRoot)}`;
  }

  /** The key for a checkout folder on a project's cloud machine: paths there aren't this computer's. */
  static cloudRepo(workspaceId: string, root: string): string {
    return `cloud:${workspaceId}:${root}`;
  }

  /** The key for a repository's shared git metadata on a project's cloud machine. */
  static cloudMeta(workspaceId: string, repoRoot: string): string {
    return `cloud-meta:${workspaceId}:${repoRoot}`;
  }

  /** Whether work holds or waits for the key. */
  busy(key: string): boolean {
    return (this.users.get(key) ?? 0) > 0;
  }

  /** Whether work holds or waits for any of the given keys. */
  anyBusyKeys(keys: readonly string[]): boolean {
    return keys.some(k => this.busy(k));
  }

  /** Whether any foreground (non-background) work holds or waits for any of `keys`. */
  private anyForegroundBusy(keys: readonly string[]): boolean {
    return keys.some(key =>
      (this.holders.get(key) ?? []).some(entry => !entry.background),
    );
  }

  /** The label of the current holder blocking any of `keys`, if one was provided. */
  holderOf(keys: readonly string[]): string | undefined {
    for (const key of keys) {
      const list = this.holders.get(key);
      const found =
        list?.find(entry => !entry.background && entry.label)?.label ??
        list?.find(entry => entry.label)?.label;

      if (found) return found;
    }

    return undefined;
  }

  /** Runs the work once every key is free, holding them all until it settles. */
  run<T>(
    keys: readonly string[],
    work: () => Promise<T>,
    label?: string,
    background = false,
  ): Promise<T> {
    const unique = [...new Set(keys)];
    const before = unique.map(k => this.tails.get(k) ?? Promise.resolve());
    let release!: () => void;
    const done = new Promise<void>(r => (release = r));
    const token = Symbol();

    // Taken all at once, before anything is awaited: no other work can slip in between two of the keys.
    for (const key of unique) {
      this.tails.set(key, done);
      this.users.set(key, (this.users.get(key) ?? 0) + 1);
      const list = this.holders.get(key);
      const entry = {id: token, label, background};
      if (list) list.push(entry);
      else this.holders.set(key, [entry]);
    }

    return Promise.all(before).then(async () => {
      this.changes++;

      try {
        return await work();
      } finally {
        for (const key of unique) {
          const left = (this.users.get(key) ?? 1) - 1;
          if (left > 0) this.users.set(key, left);
          else this.users.delete(key);
          if (this.tails.get(key) === done) this.tails.delete(key);

          const list = this.holders.get(key);

          if (list) {
            const idx = list.findIndex(entry => entry.id === token);
            if (idx >= 0) list.splice(idx, 1);
            if (list.length === 0) this.holders.delete(key);
          }
        }

        this.changes++;
        release();
      }
    });
  }

  /**
   * Acquires all `keys` atomically, either queuing (`wait: true`) or failing fast with the current holder's label.
   */
  async acquire<T>(
    keys: readonly string[],
    work: () => Promise<T>,
    options: LockAcquireOptions = {},
  ): Promise<T> {
    const {wait = false, label, background = false} = options;
    const unique = [...new Set(keys)];

    // Only fail fast against foreground holders; background housekeeping (e.g. pool pre-warming) is waited on
    // transparently so it never breaks user-initiated merge/swap/checkout operations.
    if (!wait && this.anyForegroundBusy(unique)) {
      const holder = this.holderOf(unique);
      throw new Error(
        holder
          ? `Another worktree operation is still running (${holder}).`
          : 'Another worktree operation on this project is still running.',
      );
    }

    return this.run(unique, work, label, background);
  }

  /** Git work on one repository folder, after any other on it. */
  repo<T>(root: string, work: () => Promise<T>, label?: string): Promise<T> {
    return this.run([GitLocks.repo(root)], work, label);
  }

  /**
   * Legacy project-scoped worktree lock: refused while another runs on the same project and machine (or, with `wait`,
   * run after it), then held over the project and the keys returned by `repos`.
   */
  async exclusive<T>(
    projectKey: string,
    repos: () => Promise<readonly string[]>,
    work: () => Promise<T>,
    wait = false,
    label?: string,
  ): Promise<T> {
    if (!wait && this.busy(projectKey)) {
      const holder = this.holderOf([projectKey]);
      throw new Error(
        holder
          ? `Another worktree operation is still running (${holder}).`
          : 'Another worktree operation on this project is still running.',
      );
    }

    return this.run(
      [projectKey],
      async () => this.run(await repos(), work, label),
      label,
    );
  }
}
