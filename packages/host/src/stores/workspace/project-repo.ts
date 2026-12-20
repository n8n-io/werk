import {randomUUID} from 'node:crypto';

import type {ProjectInput} from '@n8n-werk/protocol/host-api/inputs';
import {randomProjectIcon} from '@n8n-werk/protocol/host-api/project-icons';
import type {
  CreateHookInput,
  CreateScriptInput,
  HookTrigger,
  ProjectHook,
  ProjectScript,
  UpdateHookInput,
  UpdateScriptInput,
} from '@n8n-werk/protocol/host-api/scripts';
import type {
  Project,
  RepoIdentity,
  WorktreeCopy,
} from '@n8n-werk/protocol/host-api/types';

import {
  normalizeSources,
  type StoredWorktree,
  toPublicSource,
  worktreeProblem,
} from '../../sources';
import type {StoredCloud, StoredProject} from './types';
import type {WorkspaceRecords} from './workspace-records';

/** Saves the patterns as typed, minus blanks; adding nothing saves as nothing, so it follows the account-wide setting. */
function copySetting(copy: WorktreeCopy | null): {worktreeCopy?: WorktreeCopy} {
  if (!copy) return {};
  const patterns = copy.patterns.map(p => p.trim()).filter(Boolean);
  if (copy.mode === 'add' && patterns.length === 0) return {};

  return {worktreeCopy: {mode: copy.mode, patterns}};
}

/** The projects in workspace.json: their sources, worktrees and Cloud. */
export class ProjectRepo {
  private indexedArray: readonly StoredProject[] | null = null;
  private indexedLength = -1;
  private byId = new Map<string, StoredProject>();

  constructor(private readonly file: WorkspaceRecords) {}

  private ensureIndex(): void {
    const projects = this.file.data.projects;
    if (
      this.indexedArray === projects &&
      this.indexedLength === projects.length
    )
      return;
    this.byId.clear();

    for (let i = 0; i < projects.length; i++) {
      const p = projects[i]!;
      this.byId.set(p.id, p);
    }

    this.indexedArray = projects;
    this.indexedLength = projects.length;
  }

  get all(): readonly StoredProject[] {
    return this.file.data.projects;
  }

  get(id: string | null): StoredProject | undefined {
    if (!id) return undefined;
    this.ensureIndex();

    return this.byId.get(id);
  }

  worktree(
    projectId: string,
    worktreeId: string | null,
  ): StoredWorktree | undefined {
    return worktreeId
      ? this.get(projectId)?.worktrees?.find(w => w.id === worktreeId)
      : undefined;
  }

  toPublic(p: StoredProject): Project {
    const {cloud, worktreeCopy, ...rest} = p;

    return {
      ...rest,
      // Projects saved a plain list before there was an account-wide setting, and it replaced the default.
      ...(worktreeCopy && {
        worktreeCopy: Array.isArray(worktreeCopy)
          ? {mode: 'replace', patterns: worktreeCopy}
          : worktreeCopy,
      }),
      sources: p.sources.map(toPublicSource),
      worktrees: (p.worktrees ?? []).map(w => ({
        ...w,
        name: w.name ?? w.repos[0]?.branch ?? 'Worktree',
        // A cloud worktree's folders are on the machine; whether they're there is found out when it's used.
        problem: w.placement === 'cloud' ? null : worktreeProblem(w, p.sources),
        placement: w.placement ?? 'local',
      })),
      cloud: cloud
        ? {
            // Self-heal records where a box was created outside `setupCloud` (no setup thread): a live box is ready.
            state:
              cloud.state === 'setting-up' &&
              !cloud.setupThreadId &&
              cloud.boxId
                ? 'ready'
                : cloud.state,
            setupThreadId: cloud.setupThreadId ?? null,
            secretFiles: cloud.secretFiles,
          }
        : null,
    };
  }

  /** A project made without saying anything about its icon gets a random one; a null icon keeps the default. */
  create(input: ProjectInput): StoredProject {
    this.file.refresh();
    const sources = normalizeSources(input.sources, []);
    const icon =
      input.icon === undefined
        ? randomProjectIcon(this.file.data.projects.map(p => p.icon))
        : input.icon;

    const project: StoredProject = {
      id: randomUUID(),
      name: input.name.trim() || sources[0]?.name || 'Untitled',
      sources,
      ...(icon && {icon}),
      ...(input.warnSharedCommits && {warnSharedCommits: true}),
      ...(input.memoryOff && {memoryOff: true}),
      ...(input.worktreeCopy && copySetting(input.worktreeCopy)),
      ...(input.worktreeLocation && {
        worktreeLocation: input.worktreeLocation,
      }),
      ...(input.defaultPlacement && {
        defaultPlacement: input.defaultPlacement,
      }),
      ...(input.machineSize && {machineSize: input.machineSize}),
      createdAt: Date.now(),
    };

    this.file.data.projects.push(project);
    this.file.save();

    return project;
  }

  /** Returns whether the sources changed. */
  update(id: string, input: ProjectInput): boolean {
    this.file.refresh();
    const project = this.get(id);
    if (!project) throw new Error('Project not found');
    const sources = normalizeSources(input.sources, project.sources);
    const changed = JSON.stringify(sources) !== JSON.stringify(project.sources);
    project.name = input.name.trim() || sources[0]?.name || project.name;
    project.sources = sources;
    if (input.icon) project.icon = input.icon;
    else if (input.icon === null) delete project.icon;
    if (input.warnSharedCommits) project.warnSharedCommits = true;
    else if (input.warnSharedCommits === false)
      delete project.warnSharedCommits;
    if (input.memoryOff) project.memoryOff = true;
    else if (input.memoryOff === false) delete project.memoryOff;

    if (input.worktreeCopy !== undefined) {
      delete project.worktreeCopy;
      Object.assign(project, copySetting(input.worktreeCopy));
    }

    if (input.worktreeLocation)
      project.worktreeLocation = input.worktreeLocation;
    else if (input.worktreeLocation === null) delete project.worktreeLocation;

    if (input.defaultPlacement)
      project.defaultPlacement = input.defaultPlacement;
    else if (input.defaultPlacement === null) delete project.defaultPlacement;

    if (input.machineSize) project.machineSize = input.machineSize;
    else if (input.machineSize === null) delete project.machineSize;

    this.file.save();

    return changed;
  }

  /** Records which repository each of a project's folders is; saves only when something changed. */
  setRepoIdentities(
    projectId: string,
    identities: ReadonlyMap<string, RepoIdentity | undefined>,
  ): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) return;
    let changed = false;

    project.sources = project.sources.map(source => {
      if (!identities.has(source.id)) return source;
      const repo = identities.get(source.id);
      if (JSON.stringify(repo) === JSON.stringify(source.repo)) return source;
      changed = true;
      const {repo: _, ...rest} = source;

      return repo ? {...rest, repo} : rest;
    });

    if (changed) this.file.save();
  }

  /**
   * The folder of an account project that's a checkout of `remote` and has no folder on this host yet: what another
   * computer (or the cloud) added, which this one can take on instead of making a second project.
   */
  unboundFolder(
    remote: string,
  ): {projectId: string; sourceId: string} | undefined {
    this.file.refresh();

    for (const project of this.file.data.projects)
      for (const source of project.sources)
        if (
          source.kind === 'folder' &&
          !source.path &&
          source.repo?.remote === remote
        )
          return {projectId: project.id, sourceId: source.id};
  }

  /** Gives an account project's folder its place on this host. */
  bindFolder(projectId: string, sourceId: string, path: string): void {
    this.file.refresh();
    const source = this.get(projectId)?.sources.find(s => s.id === sourceId);
    if (source?.kind !== 'folder') throw new Error('Folder not found');
    source.path = path;
    this.file.save();
  }

  /** Moves the project to `index` in the list, clamped to its ends. */
  move(id: string, index: number): void {
    this.file.refresh();
    const {projects} = this.file.data;
    const from = projects.findIndex(p => p.id === id);
    if (from === -1) throw new Error('Project not found');
    const [project] = projects.splice(from, 1);
    const to = Math.max(0, Math.min(projects.length, index));
    projects.splice(to, 0, project!);
    this.file.save();
  }

  /** Drops the project from the list; the caller removes its threads first and saves. */
  forget(id: string): void {
    this.file.data.projects = this.file.data.projects.filter(p => p.id !== id);
  }

  /** Changes the project's Cloud record; `null` forgets it. */
  updateCloud(
    projectId: string,
    patch: Partial<StoredCloud> | null,
  ): StoredCloud | undefined {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');

    if (patch === null) {
      delete project.cloud;
      project.worktrees = (project.worktrees ?? []).filter(
        w => w.placement !== 'cloud',
      );
    } else
      project.cloud = {
        state: 'setting-up',
        secretFiles: [],
        ...project.cloud,
        ...patch,
      };

    this.file.save();

    return project.cloud;
  }

  addWorktree(projectId: string, worktree: StoredWorktree): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    project.worktrees = [...(project.worktrees ?? []), worktree];
    this.file.save();
  }

  /** Saves which branches a worktree's repositories now hold, e.g. after a checkout made outside the app. */
  updateWorktreeRepos(
    projectId: string,
    worktreeId: string,
    repos: StoredWorktree['repos'],
  ): void {
    this.file.refresh();
    const worktree = this.worktree(projectId, worktreeId);
    if (!worktree) return;
    worktree.repos = repos;
    this.file.save();
  }

  /** A blank name goes back to the worktree's branch. */
  renameWorktree(projectId: string, worktreeId: string, name: string): void {
    this.file.refresh();
    const worktree = this.worktree(projectId, worktreeId);
    if (!worktree) throw new Error('Worktree not found.');
    const trimmed = name.trim();
    if (trimmed) worktree.name = trimmed;
    else delete worktree.name;
    this.file.save();
  }

  /** Reorders the given worktrees in place, keeping any unlisted ones in their existing slots. */
  reorderWorktrees(projectId: string, worktreeIds: readonly string[]): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const list = project.worktrees ?? [];
    const byId = new Map(list.map(w => [w.id, w]));
    const seen = new Set<string>();
    const ordered: StoredWorktree[] = [];

    for (const id of worktreeIds) {
      if (seen.has(id)) continue;
      const w = byId.get(id);
      if (!w) continue;
      seen.add(id);
      ordered.push(w);
    }

    if (ordered.length < 2) return;
    let cursor = 0;
    project.worktrees = list.map(w =>
      seen.has(w.id) ? (ordered[cursor++] ?? w) : w,
    );

    this.file.save();
  }

  /** Marks a worktree as created for or attached to the project's board. */
  markWorktreeBoardManaged(projectId: string, worktreeId: string): void {
    this.file.refresh();
    const worktree = this.worktree(projectId, worktreeId);
    if (!worktree || worktree.boardManaged) return;
    worktree.boardManaged = true;
    this.file.save();
  }

  /** Saves or clears the project's custom board configuration. */
  updateBoard(projectId: string, board: StoredProject['board']): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    if (board) project.board = board;
    else delete project.board;
    this.file.save();
  }

  /** Drops the worktree from the project, unsaved; the caller moves its threads and saves. Returns whether it found the project. */
  forgetWorktree(projectId: string, worktreeId: string): boolean {
    const project = this.get(projectId);
    if (!project) return false;
    project.worktrees = (project.worktrees ?? []).filter(
      w => w.id !== worktreeId,
    );

    return true;
  }

  addScript(projectId: string, input: CreateScriptInput): ProjectScript {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const script: ProjectScript = {
      id: randomUUID(),
      name: input.name.trim(),
      command: input.command.trim(),
    };

    project.scripts = [...(project.scripts ?? []), script];
    this.file.save();

    return script;
  }

  updateScript(projectId: string, input: UpdateScriptInput): ProjectScript {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const script = project.scripts?.find(s => s.id === input.id);
    if (!script) throw new Error('Script not found');
    if (input.name !== undefined) script.name = input.name.trim();
    if (input.command !== undefined) script.command = input.command.trim();
    this.file.save();

    return script;
  }

  removeScript(projectId: string, scriptId: string): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const next = (project.scripts ?? []).filter(s => s.id !== scriptId);
    if (next.length > 0) project.scripts = next;
    else delete project.scripts;
    this.file.save();
  }

  addHook(projectId: string, input: CreateHookInput): ProjectHook {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const hook: ProjectHook = {
      id: randomUUID(),
      trigger: input.trigger,
      command: input.command.trim(),
      enabled: input.enabled ?? true,
    };

    project.hooks = [...(project.hooks ?? []), hook];
    this.file.save();

    return hook;
  }

  updateHook(projectId: string, input: UpdateHookInput): ProjectHook {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const hook = project.hooks?.find(h => h.id === input.id);
    if (!hook) throw new Error('Hook not found');
    if (input.trigger !== undefined) hook.trigger = input.trigger;
    if (input.command !== undefined) hook.command = input.command.trim();
    if (input.enabled !== undefined) hook.enabled = input.enabled;
    this.file.save();

    return hook;
  }

  removeHook(projectId: string, hookId: string): void {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const next = (project.hooks ?? []).filter(h => h.id !== hookId);
    if (next.length > 0) project.hooks = next;
    else delete project.hooks;
    this.file.save();
  }

  /** Replaces a project's saved scripts, preserving ids of kept scripts and returning removed ids. */
  setScripts(
    projectId: string,
    items: readonly {id?: string; name: string; command: string}[],
  ): {scripts: ProjectScript[]; removedIds: string[]} {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const existingIds = new Set((project.scripts ?? []).map(s => s.id));
    const keptIds = new Set<string>();
    const next: ProjectScript[] = items.map(item => {
      const id =
        item.id && existingIds.has(item.id) && !keptIds.has(item.id)
          ? item.id
          : randomUUID();

      keptIds.add(id);

      return {
        id,
        name: item.name.trim(),
        command: item.command.trim(),
      };
    });

    const removedIds = (project.scripts ?? [])
      .filter(s => !keptIds.has(s.id))
      .map(s => s.id);

    if (next.length > 0) project.scripts = next;
    else delete project.scripts;
    this.file.save();

    return {scripts: next, removedIds};
  }

  /** Replaces a project's lifecycle hooks, preserving ids of kept hooks and returning removed ids. */
  setHooks(
    projectId: string,
    items: readonly {
      id?: string;
      trigger: HookTrigger;
      command: string;
      enabled: boolean;
    }[],
  ): {hooks: ProjectHook[]; removedIds: string[]} {
    this.file.refresh();
    const project = this.get(projectId);
    if (!project) throw new Error('Project not found');
    const existingIds = new Set((project.hooks ?? []).map(h => h.id));
    const keptIds = new Set<string>();
    const next: ProjectHook[] = items.map(item => {
      const id =
        item.id && existingIds.has(item.id) && !keptIds.has(item.id)
          ? item.id
          : randomUUID();

      keptIds.add(id);

      return {
        id,
        trigger: item.trigger,
        command: item.command.trim(),
        enabled: item.enabled,
      };
    });

    const removedIds = (project.hooks ?? [])
      .filter(h => !keptIds.has(h.id))
      .map(h => h.id);

    if (next.length > 0) project.hooks = next;
    else delete project.hooks;
    this.file.save();

    return {hooks: next, removedIds};
  }
}
