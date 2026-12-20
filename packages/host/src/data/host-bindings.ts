import {resolveStoredDataPath} from '../stores/portable-paths';
import type {Batch, CollectionWrite, DataBackend} from './backend';

/** Where one project's folders are on one host: the paths its account record leaves out. */
export interface HostBinding {
  /** `${hostId}:${projectId}`. */
  id: string;
  hostId: string;
  projectId: string;
  /** Folder sources' paths, by source id. */
  sources: Record<string, string>;
  /** Local worktrees' checkouts, by worktree id, one per repository in the worktree's order. */
  worktrees: Record<string, {repoRoot: string; path: string}[]>;
}

export const BINDINGS = 'hostBindings';

/** A project as far as its paths go; account records have the same shape with the paths left out. */
interface PathedProject {
  id: string;
  sources: {id: string; kind: string; path?: string; repo?: unknown}[];
  worktrees?: {
    id: string;
    placement?: string;
    repos: {repoRoot?: string; path?: string}[];
  }[];
  cloud?: unknown;
}

/**
 * Copies non-empty local folder and worktree paths from `existing` onto `incoming` when `incoming` came from another
 * host (such as the cloud server, where local paths are empty). Prevents sign-out copy-down from wiping a Mac's
 * host bindings.
 */
export function preserveProjectPaths<T extends PathedProject>(
  incoming: T,
  existing?: T,
): T {
  if (!existing) return incoming;
  const existingSources = new Map(existing.sources.map(s => [s.id, s]));
  const existingWorktrees = new Map(
    (existing.worktrees ?? []).map(w => [w.id, w]),
  );

  let changed = false;

  const sources = incoming.sources.map(s => {
    if (s.kind !== 'folder' || s.path) return s;
    const prev = existingSources.get(s.id);
    if (!prev?.path) return s;
    changed = true;

    return {...s, path: prev.path};
  });

  const worktrees = incoming.worktrees?.map(w => {
    if (w.placement === 'cloud') return w;
    const prev = existingWorktrees.get(w.id);
    if (!prev) return w;
    let wtChanged = false;

    const repos = w.repos.map((r, i) => {
      const pr = prev.repos[i];
      if (!pr) return r;
      const repoRoot = r.repoRoot || pr.repoRoot;
      const path = r.path || pr.path;
      if (repoRoot === r.repoRoot && path === r.path) return r;
      wtChanged = true;

      return {
        ...r,
        ...(repoRoot !== undefined && {repoRoot}),
        ...(path !== undefined && {path}),
      };
    });

    if (!wtChanged) return w;
    changed = true;

    return {...w, repos};
  });

  if (!changed) return incoming;

  return {...incoming, sources, ...(worktrees && {worktrees})};
}

/**
 * Merges additive project metadata (repo identity on sources, new sources/worktrees, cloud config, and non-empty
 * local paths when the target host has no binding yet) from `incoming` into `existing` when projects lack `updatedAt`.
 * Returns null when nothing needs updating.
 */
export function mergeProjectRecord<T extends PathedProject>(
  incoming: T,
  existing: T,
): T | null {
  const incomingSources = new Map(incoming.sources.map(s => [s.id, s]));
  const existingSourceIds = new Set(existing.sources.map(s => s.id));
  let changed = false;

  const sources = existing.sources.map(s => {
    const inc = incomingSources.get(s.id);
    if (!inc) return s;

    let next = s;

    if (!next.repo && inc.repo) {
      next = {...next, repo: inc.repo};
      changed = true;
    }

    if (next.kind === 'folder' && !next.path && inc.path) {
      next = {...next, path: inc.path};
      changed = true;
    }

    return next;
  });

  for (const s of incoming.sources) {
    if (!existingSourceIds.has(s.id)) {
      sources.push(s);
      changed = true;
    }
  }

  const existingWorktrees = existing.worktrees ?? [];
  const incomingWorktrees = new Map(
    (incoming.worktrees ?? []).map(w => [w.id, w]),
  );

  const existingWtIds = new Set(existingWorktrees.map(w => w.id));

  const worktrees = existingWorktrees.map(w => {
    if (w.placement === 'cloud') return w;
    const inc = incomingWorktrees.get(w.id);
    if (!inc) return w;

    let wtChanged = false;

    const repos = w.repos.map((r, i) => {
      const incR = inc.repos[i];
      if (!incR) return r;
      const repoRoot = r.repoRoot || incR.repoRoot;
      const path = r.path || incR.path;
      if (repoRoot === r.repoRoot && path === r.path) return r;
      wtChanged = true;

      return {
        ...r,
        ...(repoRoot !== undefined && {repoRoot}),
        ...(path !== undefined && {path}),
      };
    });

    if (!wtChanged) return w;
    changed = true;

    return {...w, repos};
  });

  for (const w of incoming.worktrees ?? []) {
    if (!existingWtIds.has(w.id)) {
      worktrees.push(w);
      changed = true;
    }
  }

  const cloud = existing.cloud ?? incoming.cloud;
  if (!existing.cloud && incoming.cloud) changed = true;

  if (!changed) return null;

  return preserveProjectPaths(
    {
      ...existing,
      sources,
      ...(worktrees.length > 0 && {worktrees}),
      ...(cloud !== undefined && {cloud}),
    },
    existing,
  );
}

/** The project without this host's paths, and the binding that holds them. */
export function splitProject(
  project: PathedProject,
  hostId: string,
): {project: PathedProject; binding: HostBinding} {
  const binding: HostBinding = {
    id: `${hostId}:${project.id}`,
    hostId,
    projectId: project.id,
    sources: {},
    worktrees: {},
  };

  const sources = project.sources.map(s => {
    if (s.kind !== 'folder' || s.path === undefined) return s;
    binding.sources[s.id] = s.path;
    const {path: _, ...rest} = s;

    return rest;
  });

  const worktrees = project.worktrees?.map(w => {
    // A cloud worktree's paths are inside its machine, the same for every host.
    if (w.placement === 'cloud') return w;
    binding.worktrees[w.id] = w.repos.map(r => ({
      repoRoot: r.repoRoot ?? '',
      path: r.path ?? '',
    }));

    return {
      ...w,
      repos: w.repos.map(({repoRoot: _r, path: _p, ...rest}) => rest),
    };
  });

  return {
    project: {...project, sources, ...(worktrees && {worktrees})},
    binding,
  };
}

/** The project with this host's paths put back; folders this host has no binding for get an empty path. */
function joinProject(
  project: PathedProject,
  binding: HostBinding | undefined,
): PathedProject {
  const sources = project.sources.map(s =>
    s.kind === 'folder' ? {...s, path: binding?.sources[s.id] ?? ''} : s,
  );

  const worktrees = project.worktrees?.map(w => {
    if (w.placement === 'cloud') return w;
    const paths = binding?.worktrees[w.id] ?? [];

    return {
      ...w,
      repos: w.repos.map((r, i) => ({
        ...r,
        repoRoot: paths[i]?.repoRoot ?? '',
        path: paths[i]?.path ?? '',
      })),
    };
  });

  return {...project, sources, ...(worktrees && {worktrees})};
}

/** Normalizes any legacy `n8n Loop` / `Rokura` or `$data/` managed paths inside a host binding. */
function normalizeBinding(
  binding: HostBinding,
  dataDir: string,
): {binding: HostBinding; changed: boolean} {
  let changed = false;

  const sources: Record<string, string> = {};

  for (const [id, rawPath] of Object.entries(binding.sources)) {
    const next = resolveStoredDataPath(rawPath, dataDir);
    if (next !== rawPath) changed = true;
    sources[id] = next;
  }

  const worktrees: Record<string, {repoRoot: string; path: string}[]> = {};

  for (const [wtId, repos] of Object.entries(binding.worktrees)) {
    worktrees[wtId] = repos.map(r => {
      const repoRoot = resolveStoredDataPath(r.repoRoot, dataDir);
      const path = resolveStoredDataPath(r.path, dataDir);
      if (repoRoot !== r.repoRoot || path !== r.path) changed = true;

      return {repoRoot, path};
    });
  }

  if (!changed) return {binding, changed: false};

  return {binding: {...binding, sources, worktrees}, changed: true};
}

/**
 * Saves projects as account records without paths, and the paths as this host's bindings, the way the database keeps
 * them; loads them joined again. Host kinds (what's open) are kept per host the same way: each host sees only its own.
 * The file backend doesn't need it: workspace.json is this host's own file.
 */
export class BindingBackend implements DataBackend {
  private migratedLegacyBindings = false;

  constructor(
    private readonly inner: DataBackend,
    private readonly hostId: string,
    private readonly projectsKind = 'projects',
    private readonly hostKinds: readonly string[] = ['selection'],
    private readonly dataDir?: string,
  ) {}

  async load(kind: string): Promise<unknown[]> {
    const rows = await this.inner.load(kind);

    if (this.hostKinds.includes(kind)) {
      const prefix = `${this.hostId}:`;

      return (rows as {id: string}[])
        .filter(r => r.id.startsWith(prefix))
        .map(r => ({...r, id: r.id.slice(prefix.length)}));
    }

    if (kind !== this.projectsKind) return rows;

    const ownBindings = (
      (await this.inner.load(BINDINGS)) as HostBinding[]
    ).filter(b => b.hostId === this.hostId);

    const rewritten: HostBinding[] = [];
    const bindings = new Map<string, HostBinding>();

    for (const raw of ownBindings) {
      if (this.dataDir) {
        const {binding, changed} = normalizeBinding(raw, this.dataDir);
        bindings.set(binding.projectId, binding);
        if (changed) rewritten.push(binding);
      } else {
        bindings.set(raw.projectId, raw);
      }
    }

    if (rewritten.length > 0 && !this.migratedLegacyBindings) {
      try {
        await this.inner.write({[BINDINGS]: {put: rewritten, delete: []}});
        this.migratedLegacyBindings = true;
      } catch {
        // Retry persisting on a later load; in-memory bindings are already normalized.
      }
    }

    return (rows as PathedProject[]).map(p =>
      joinProject(p, bindings.get(p.id)),
    );
  }

  async write(given: Batch): Promise<void> {
    const batch: Record<string, CollectionWrite> = {...given};
    for (const kind of this.hostKinds)
      if (batch[kind]) batch[kind] = this.ownRows(batch[kind]);
    const projects = batch[this.projectsKind];
    if (!projects) return this.inner.write(batch);
    const split = (projects.put as PathedProject[]).map(p =>
      splitProject(p, this.hostId),
    );

    const bindings: CollectionWrite = {
      put: split.map(s => s.binding),
      delete: projects.delete.map(id => `${this.hostId}:${id}`),
    };

    await this.inner.write({
      ...batch,
      [this.projectsKind]: {...projects, put: split.map(s => s.project)},
      [BINDINGS]: bindings,
    });
  }

  flush(): Promise<void> {
    return this.inner.flush();
  }

  collectionVersion(kind: string): Promise<number> {
    return this.inner.collectionVersion
      ? this.inner.collectionVersion(kind)
      : Promise.resolve(0);
  }

  nextEpoch(): Promise<string> {
    return this.inner.nextEpoch
      ? this.inner.nextEpoch()
      : Promise.resolve(String(Date.now()));
  }

  /** A host kind's write with its ids made this host's own. */
  private ownRows(write: CollectionWrite): CollectionWrite {
    const own = (id: string) => `${this.hostId}:${id}`;
    const expectedRev = write.expectedRev
      ? Object.fromEntries(
          Object.entries(write.expectedRev).map(([id, rev]) => [own(id), rev]),
        )
      : undefined;

    return {
      put: (write.put as {id: string}[]).map(r => ({...r, id: own(r.id)})),
      delete: write.delete.map(own),
      ...(expectedRev && {expectedRev}),
      ...(write.order && {order: write.order.map(own)}),
    };
  }

  close(): Promise<void> {
    return this.inner.close?.() ?? this.inner.flush();
  }
}
