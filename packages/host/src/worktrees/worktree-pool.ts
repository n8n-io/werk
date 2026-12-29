import {randomUUID} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readdir, readFile} from 'node:fs/promises';
import {basename, dirname, join, resolve} from 'node:path';

import {type Git, localRepos} from '../git/git';
import {withGitPriority} from '../git/git-host';
import {GitLocks} from '../git/git-locks';
import {logger} from '../log';
import {osPlatform} from '../platform';
import {parseWslUncPath} from '../wsl/wsl';
import {scheduleTrashRemoval, TRASH_PREFIX} from './worktrees';

const log = logger('worktree-pool');

const WARM_DEBOUNCE_MS = 300;
export const POOL_DIR_NAME = '.pool';

interface WarmSlot {
  slotId: string;
  slotDir: string;
  rootsKey: string;
  paths: Map<string, string>;
}

function rootsKeyFor(roots: readonly string[]): string {
  return [...roots].sort().join('\0');
}

function uniqueRepoName(base: string, used: Set<string>): string {
  let n = base;
  for (let i = 2; used.has(n); i++) n = `${base}-${i}`;
  used.add(n);

  return n;
}

/** Whether `p` is an internal n8n Werk pool or trash folder that should never surface as a user worktree. */
export function isInternalWorktreePath(p: string): boolean {
  const norm = p.replaceAll('\\', '/');

  return (
    norm.includes(`/${POOL_DIR_NAME}/`) ||
    norm.endsWith(`/${POOL_DIR_NAME}`) ||
    norm.includes('/.trash/') ||
    norm.includes(`/${TRASH_PREFIX}`)
  );
}

/**
 * Lazy 1-slot pre-warmed detached worktree pool per active local workspace.
 *
 * Pool slots live under `<dataDir>/worktrees/<workspaceId>/.pool/<slotId>/` (same filesystem as default worktrees,
 * so claiming a slot via `git worktree move` is an atomic O(1) rename followed by `git checkout -b`).
 * Slots are detached HEAD so `listOutsideWorktrees` ignores them automatically.
 */
export class WorktreePool {
  private readonly ready = new Map<string, WarmSlot>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly warming = new Map<string, Promise<void>>();
  private readonly dropped = new Set<string>();
  private disposed = false;

  constructor(
    private readonly dataDir: string,
    private readonly locks: GitLocks,
    private readonly g: Git = localRepos,
  ) {}

  /** Whether this workspace + roots combination is eligible for pooling. */
  eligible(
    workspaceHasCustomLocation: boolean,
    roots: readonly string[],
  ): boolean {
    if (this.disposed || workspaceHasCustomLocation || roots.length === 0)
      return false;

    return !roots.some(r => Boolean(parseWslUncPath(r)));
  }

  /**
   * Claims the ready warm slot for `workspaceId` if it matches `roots` and still exists on disk.
   * Returns a `repoRoot -> warmCheckoutPath` map, or `undefined` if no usable slot is ready.
   */
  claim(
    workspaceId: string,
    roots: readonly string[],
  ): Map<string, string> | undefined {
    const slot = this.ready.get(workspaceId);
    if (!slot) return undefined;
    this.ready.delete(workspaceId);

    if (slot.rootsKey !== rootsKeyFor(roots)) {
      void this.discardSlot(slot);

      return undefined;
    }

    for (const path of slot.paths.values()) {
      if (!existsSync(path)) {
        void this.discardSlot(slot);

        return undefined;
      }
    }

    return slot.paths;
  }

  /** Schedules lazy background replenishment of the 1-slot pool for `workspaceId`. */
  scheduleWarm(
    workspaceId: string,
    roots: readonly string[],
    delayMs = WARM_DEBOUNCE_MS,
  ): void {
    if (this.disposed || roots.length === 0) return;
    if (roots.some(r => Boolean(parseWslUncPath(r)))) return;
    this.dropped.delete(workspaceId);

    const key = rootsKeyFor(roots);
    const existing = this.ready.get(workspaceId);
    if (existing && existing.rootsKey === key) return;
    if (this.warming.has(workspaceId)) return;

    const prevTimer = this.timers.get(workspaceId);
    if (prevTimer) clearTimeout(prevTimer);

    const run = () => {
      this.timers.delete(workspaceId);
      if (this.disposed || this.dropped.has(workspaceId)) return;
      if (this.warming.has(workspaceId)) return;

      const task = this.warmNow(workspaceId, [...roots]).finally(() => {
        if (this.warming.get(workspaceId) === task) {
          this.warming.delete(workspaceId);
        }
      });

      this.warming.set(workspaceId, task);
    };

    if (delayMs <= 0) {
      run();
    } else {
      const timer = setTimeout(run, delayMs);
      timer.unref?.();
      this.timers.set(workspaceId, timer);
    }
  }

  /** Waits for any in-flight warm-up on `workspaceId` (useful in tests). */
  async waitForWarm(workspaceId: string): Promise<void> {
    await this.warming.get(workspaceId);
  }

  /** Drops and cleans up any warm slot for a deleted workspace. */
  async dropWorkspace(workspaceId: string): Promise<void> {
    this.dropped.add(workspaceId);
    const timer = this.timers.get(workspaceId);

    if (timer) {
      clearTimeout(timer);
      this.timers.delete(workspaceId);
    }

    const slot = this.ready.get(workspaceId);

    if (slot) {
      this.ready.delete(workspaceId);
      await this.discardSlot(slot);
    }

    const inFlight = this.warming.get(workspaceId);
    if (inFlight) await inFlight.catch(() => {});

    await osPlatform
      .rm(join(this.dataDir, 'worktrees', workspaceId, POOL_DIR_NAME), {
        recursive: true,
        force: true,
      })
      .catch(() => {});
  }

  /** Cancels timers, waits briefly for in-flight warm-ups, and discards ready slots on host shutdown. */
  async dispose(): Promise<void> {
    this.disposed = true;

    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();

    if (this.warming.size > 0) {
      await Promise.race([
        Promise.allSettled(this.warming.values()),
        new Promise<void>(r => setTimeout(r, 2_000)),
      ]);
    }

    const slots = [...this.ready.values()];
    this.ready.clear();

    await Promise.all(slots.map(s => this.discardSlot(s)));
  }

  private async warmNow(workspaceId: string, roots: string[]): Promise<void> {
    const metaKeys = roots.map(r => GitLocks.meta(r));
    if (this.locks.anyBusyKeys(metaKeys)) return;

    await withGitPriority('normal', async () => {
      try {
        await this.locks.acquire(
          metaKeys,
          async () => {
            if (this.disposed || this.dropped.has(workspaceId)) return;
            const key = rootsKeyFor(roots);
            if (this.ready.get(workspaceId)?.rootsKey === key) return;

            const slotId = randomUUID();
            const slotDir = join(
              this.dataDir,
              'worktrees',
              workspaceId,
              POOL_DIR_NAME,
              slotId,
            );

            await this.g.host.mkdir(slotDir);
            const paths = new Map<string, string>();
            const used = new Set<string>();

            try {
              for (const root of roots) {
                const start = await this.warmStartRef(root);
                if (!start) throw new Error(`No commits in ${root}`);
                const checkoutPath = join(
                  slotDir,
                  uniqueRepoName(basename(root), used),
                );

                await this.g.git(root, [
                  'worktree',
                  'add',
                  '--detach',
                  checkoutPath,
                  start,
                ]);

                paths.set(root, checkoutPath);
              }
            } catch (err) {
              for (const [root, checkoutPath] of paths) {
                await this.g.removeWorktree(root, checkoutPath).catch(() => {});
              }

              await osPlatform
                .rm(slotDir, {recursive: true, force: true})
                .catch(() => {});

              throw err;
            }

            const slot: WarmSlot = {
              slotId,
              slotDir,
              rootsKey: key,
              paths,
            };

            if (this.disposed || this.dropped.has(workspaceId)) {
              await this.discardSlot(slot);

              return;
            }

            const previous = this.ready.get(workspaceId);
            this.ready.set(workspaceId, slot);
            if (previous) void this.discardSlot(previous);
          },
          {wait: true, background: true, label: 'Pre-warming worktree'},
        );
      } catch (err) {
        log.warn(`Pre-warming worktree slot for ${workspaceId} failed`, err);
      }
    });
  }

  private async warmStartRef(root: string): Promise<string | null> {
    const def = await this.g.defaultBranch(root).catch(() => null);
    const remoteDef = def ? `origin/${def}` : null;

    if (remoteDef && (await this.g.remoteBranchExists(root, remoteDef))) {
      return remoteDef;
    }

    return (
      def ??
      (await this.g.currentBranch(root).catch(() => null)) ??
      (await this.g.git(root, ['rev-parse', '--verify', 'HEAD']).then(
        () => 'HEAD',
        () => null,
      ))
    );
  }

  private async discardSlot(slot: WarmSlot): Promise<void> {
    const trashed: string[] = [];

    for (const [root, checkoutPath] of slot.paths) {
      if (this.g.host.rename && (await this.g.exists(checkoutPath))) {
        const trash = join(
          this.dataDir,
          'worktrees',
          '.trash',
          `${TRASH_PREFIX}${randomUUID()}`,
        );

        try {
          await this.g.host.rename(checkoutPath, trash);
          await this.g.git(root, ['worktree', 'prune']).catch(() => {});
          trashed.push(trash);
          continue;
        } catch {}
      }

      await this.g.removeWorktree(root, checkoutPath).catch(() => {});
    }

    if (trashed.length > 0) scheduleTrashRemoval(this.g, trashed);
    await osPlatform
      .rm(slot.slotDir, {recursive: true, force: true})
      .catch(() => {});
  }
}

/** Resolves the owning repository root from a linked worktree's `.git` file (`gitdir: <repo>/.git/worktrees/<name>`). */
async function repoRootFromPoolCheckout(
  checkoutDir: string,
): Promise<string | null> {
  try {
    const raw = await readFile(join(checkoutDir, '.git'), 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    if (!match?.[1]) return null;
    const gitDir = resolve(checkoutDir, match[1].trim());
    // <repo>/.git/worktrees/<name> -> <repo>
    const worktreesDir = dirname(gitDir);
    if (basename(worktreesDir) !== 'worktrees') return null;
    const commonGitDir = dirname(worktreesDir);

    return basename(commonGitDir) === '.git'
      ? dirname(commonGitDir)
      : commonGitDir;
  } catch {
    return null;
  }
}

/**
 * Best-effort startup sweep of leftover `.pool` folders under `<dataDir>/worktrees`.
 * Prunes Git worktree registrations on each owning repository so crashed pool slots never leave stale entries.
 */
export async function sweepStalePools(
  worktreesRoot: string,
  g: Git = localRepos,
): Promise<void> {
  try {
    const workspaces = await readdir(worktreesRoot);
    const repoRootsToPrune = new Set<string>();

    await Promise.all(
      workspaces.map(async ws => {
        if (ws === '.trash' || ws.startsWith(TRASH_PREFIX)) return;
        const poolDir = join(worktreesRoot, ws, POOL_DIR_NAME);
        if (!existsSync(poolDir)) return;

        try {
          const slots = await readdir(poolDir);

          for (const slot of slots) {
            const slotPath = join(poolDir, slot);
            const checkouts = await readdir(slotPath).catch(() => []);

            for (const checkout of checkouts) {
              const owner = await repoRootFromPoolCheckout(
                join(slotPath, checkout),
              );

              if (owner) repoRootsToPrune.add(owner);
            }
          }
        } catch {}

        await osPlatform
          .rm(poolDir, {recursive: true, force: true})
          .catch(() => {});
      }),
    );

    await Promise.all(
      [...repoRootsToPrune].map(root =>
        g.git(root, ['worktree', 'prune']).catch(() => {}),
      ),
    );
  } catch {
    // No worktrees folder yet.
  }
}
