import {
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import path from 'node:path';

import type {ProjectInput} from '@n8n-werk/protocol/host-api/inputs';

import type {AppContext} from '../app-context';
import {CloudSetupError} from '../cloud/cloud';
import {deleteThreadBlobs} from '../data/blob-sync';
import type {Handlers} from '../dispatcher';
import {refreshRepoIdentities, repoIdentity} from '../git/repo-identity';
import type {WorkspaceStore} from '../stores/workspace-store';
import {pruneThreadDrafts} from '../threads/archive-purge';
import {listProjectThreadsView} from '../views/workspace';

type ProjectHandlers = Pick<
  Handlers,
  | 'getWorkspace'
  | 'getWorkspaceChanges'
  | 'listProjectThreads'
  | 'pickFolders'
  | 'createProject'
  | 'createPersonalProject'
  | 'updateProject'
  | 'deleteProject'
  | 'moveProject'
>;

/**
 * Where the Personal project lives: `~/n8n Werk/Personal`. An existing `~/n8n Loop/Personal` moves there once and
 * leaves a backward symlink `~/n8n Loop/Personal -> ~/n8n Werk/Personal`; on rename failure it stays in place.
 */
const personalFolder = (homeDir: string) => {
  const werk = path.join(homeDir, 'n8n Werk', 'Personal');
  if (existsSync(werk)) return werk;
  const legacy = path.join(homeDir, 'n8n Loop', 'Personal');

  try {
    const stat = lstatSync(legacy);

    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      mkdirSync(path.dirname(werk), {recursive: true});
      renameSync(legacy, werk);

      try {
        symlinkSync(
          werk,
          legacy,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch {
        // Best-effort backward symlink.
      }

      return werk;
    }
  } catch {
    if (existsSync(legacy)) return legacy;
  }

  return werk;
};

/**
 * Projects need a folder or a repository: it is where shell commands run. A cloud-only host has no folders of its own
 * to offer, so its projects are repositories.
 */
function requireFolder(input: ProjectInput, cloudOnly = false): ProjectInput {
  if (input.sources.length === 0)
    throw new Error(
      cloudOnly
        ? 'Add at least one repository.'
        : 'Add at least one folder or repository.',
    );
  if (cloudOnly && input.sources.some(s => s.kind === 'folder'))
    throw new Error(
      'This host runs every thread in the cloud, so projects are git repositories, not folders.',
    );

  return input;
}

/**
 * A project is known by its repository, not by where it is on disk: one folder that's a checkout of a repository the
 * account already has a project for, with no folder on this host yet, joins that project. Returns its id.
 */
async function bindExisting(
  store: WorkspaceStore,
  input: ProjectInput,
): Promise<string | undefined> {
  const [only, ...rest] = input.sources;
  if (rest.length > 0 || only?.kind !== 'folder') return;
  const remote = (await repoIdentity(only.path).catch(() => undefined))?.remote;
  const unbound = remote ? store.unboundFolder(remote) : undefined;
  if (!unbound) return;
  store.bindFolder(unbound.projectId, unbound.sourceId, only.path);

  return unbound.projectId;
}

export function projectHandlers(ctx: AppContext): ProjectHandlers {
  const {store} = ctx;

  return {
    getWorkspace() {
      void ctx
        .syncFromDisk()
        .catch(err => console.error('Sync from disk failed:', err));

      return ctx.workspace();
    },

    getWorkspaceChanges(cursor) {
      void ctx
        .syncFromDisk()
        .catch(err => console.error('Sync from disk failed:', err));

      return ctx.workspaceFeed.since(cursor);
    },

    listProjectThreads(projectId, opts) {
      return listProjectThreadsView(ctx, projectId, opts);
    },

    async pickFolders() {
      return (await ctx.env.desktop?.pickFolders(ctx.env.homeDir)) ?? [];
    },

    async createProject(input) {
      const checked = requireFolder(input, ctx.env.cloudOnly);
      // Every project on a cloud-only host is a repository cloned onto a Daytona machine, so it needs both set up.
      const problem = ctx.env.cloudOnly ? ctx.cloud.setupProblem() : null;
      if (problem) throw new CloudSetupError(problem);
      // A private one-turn host has no saved projects to bind or sync across machines.
      const bound = ctx.env.ephemeral
        ? undefined
        : await bindExisting(store, checked);

      if (bound) {
        ctx.activate(bound, null);
        ctx.threads.invalidateAll(bound);

        return;
      }

      const project = store.createProject(checked);
      ctx.telemetry.track('project_created', {
        source: 'user',
        has_git_repo: checked.sources.some(s => s.kind === 'repo'),
        placement: ctx.env.cloudOnly ? 'cloud' : 'local',
      });

      ctx.activate(project.id, null);
      if (ctx.env.ephemeral) return;
      void refreshRepoIdentities(store, project.id).catch(err =>
        console.error('Repo identity refresh failed:', err),
      );
    },

    // Opens the project on the Personal folder, making both when they don't exist yet.
    createPersonalProject() {
      if (ctx.env.cloudOnly)
        throw new Error(
          'This host runs every thread in the cloud; add a project from a git repository instead.',
        );
      const folder = personalFolder(ctx.env.homeDir);
      mkdirSync(folder, {recursive: true});
      const legacyFolder = path.join(ctx.env.homeDir, 'n8n Loop', 'Personal');
      const existing = store.projects.find(p =>
        p.sources.some(
          a =>
            a.kind === 'folder' &&
            (a.path === folder || a.path === legacyFolder),
        ),
      );

      if (
        existing &&
        folder !== legacyFolder &&
        existing.sources.some(
          a => a.kind === 'folder' && a.path === legacyFolder,
        )
      ) {
        store.updateProject(existing.id, {
          name: existing.name,
          sources: existing.sources.map(a =>
            a.kind === 'folder' && a.path === legacyFolder
              ? {...a, path: folder}
              : a,
          ),
        });
      }

      const project =
        existing ??
        store.createProject({
          name: 'Personal',
          sources: [{kind: 'folder', path: folder}],
          icon: {glyph: 'stack', color: 'blush'},
        });

      // A new one goes first, above the projects an import just brought in; one already there stays where it was put.
      if (!existing) {
        store.moveProject(project.id, 0);
        ctx.telemetry.track('project_created', {
          source: 'onboarding',
          has_git_repo: false,
          placement: 'local',
        });
      }

      ctx.activate(project.id, null);
    },

    updateProject(id, input) {
      const memoryWas = Boolean(
        store.projects.find(p => p.id === id)?.memoryOff,
      );

      if (store.updateProject(id, requireFolder(input, ctx.env.cloudOnly))) {
        ctx.threads.invalidateAll(id);

        if (!ctx.env.ephemeral) {
          void refreshRepoIdentities(store, id).catch(err =>
            console.error('Repo identity refresh failed:', err),
          );
        }
      } else if (
        Boolean(store.projects.find(p => p.id === id)?.memoryOff) !== memoryWas
      ) {
        // Memory is part of every thread's tools and context.
        ctx.threads.invalidateAll(id);
      }

      ctx.broadcastWorkspace();
      // The project's options don't change what the open thread did, so its events stay out of the push.
      if (store.activeProjectId === id) ctx.broadcastSession(false);
    },

    moveProject(id, index) {
      store.moveProject(id, index);
      ctx.broadcastWorkspace();
    },

    deleteProject(id) {
      const wasActive = store.activeProjectId === id;
      const project = store.project(id);
      const threadsBefore = store.threads.filter(t => t.projectId === id);

      for (const thread of threadsBefore) {
        ctx.agentReviews.removeReviewers(thread.id);
        ctx.queue.clear(thread.id);
      }

      ctx.scripts.stopProject(id);

      const deletedIds = store.deleteProject(id);

      for (const threadId of deletedIds) {
        ctx.threads.discard(threadId);
      }

      // Clean up cloud blobs, cloud boxes, view-state drafts, and local worktree dirs in the background.
      if (ctx.storage.blobs && deletedIds.length > 0) {
        const blobs = ctx.storage.blobs;

        for (const threadId of deletedIds) {
          void deleteThreadBlobs(blobs, threadId).catch(err => {
            console.warn(
              `Couldn't delete cloud blobs for thread ${threadId}:`,
              err,
            );
          });
        }
      }

      if (project?.cloud?.boxId) {
        void ctx.cloud.destroyMachine(id, project.cloud.boxId).catch(err => {
          console.warn(
            `Couldn't destroy cloud machine for project ${id}:`,
            err,
          );
        });
      }

      for (const thread of threadsBefore) {
        if (thread.placement === 'cloud') {
          void ctx.cloud.destroy(thread.id, thread.cloudBoxId).catch(err => {
            console.warn(
              `Couldn't destroy cloud box for thread ${thread.id}:`,
              err,
            );
          });
        }
      }

      if (deletedIds.length > 0) {
        void pruneThreadDrafts(ctx.storage.documents, deletedIds).catch(err => {
          console.warn(`Couldn't prune drafts for deleted project ${id}:`, err);
        });
      }

      if (project?.worktrees?.length) {
        const resolveReal = (p: string) => {
          try {
            return realpathSync(p);
          } catch {
            return path.resolve(p);
          }
        };

        const worktreesRoot = resolveReal(
          path.join(ctx.env.dataDir, 'worktrees'),
        );

        for (const wt of project.worktrees) {
          if ((wt.placement ?? 'local') !== 'local') continue;

          for (const repo of wt.repos) {
            const target = resolveReal(repo.path);

            if (target.startsWith(worktreesRoot + path.sep)) {
              void rm(target, {recursive: true, force: true}).catch(() => {});
            }
          }
        }
      }

      ctx.places?.closeProject(id);
      ctx.terminals.closeProject(id);
      if (wasActive) ctx.activate(store.activeProjectId, null);
      else ctx.broadcastWorkspace();
    },
  };
}
