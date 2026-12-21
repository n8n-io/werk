import {listSkills, skillRoots} from '@n8n-werk/core';

import type {AppContext} from '../app-context';
import {type Handlers, ProjectNotFoundError} from '../dispatcher';
import {requireDesktop} from '../env';

type SkillDeps = Pick<
  AppContext,
  'cloud' | 'env' | 'learnedFor' | 'projectAt' | 'settings' | 'skillSources'
>;

/** The skills a project's threads see; in a worktree, its folders' skills come from the worktree's copies. */
async function skillsFor(
  ctx: SkillDeps,
  projectId: string | undefined,
  worktreeId: string | undefined,
) {
  const project = projectId ? ctx.projectAt(projectId, worktreeId) : undefined;
  if (projectId && !project) throw new ProjectNotFoundError();
  let sandbox: Awaited<ReturnType<SkillDeps['cloud']['place']>> | undefined;

  if (
    projectId &&
    project &&
    project.dirs.length === 0 &&
    ctx.cloud.available
  ) {
    try {
      sandbox = await ctx.cloud.place(projectId, worktreeId ?? null);
    } catch {
      sandbox = undefined;
    }
  }

  const extraRoots = await ctx.skillSources.extraRoots();

  const view = await listSkills(
    project?.id ?? null,
    skillRoots(
      project?.dirs ?? [],
      ctx.env.homeDir,
      ctx.env.appSkillsDir,
      projectId ? ctx.learnedFor(projectId)?.dir : undefined,
      sandbox,
      extraRoots,
    ),
  );

  if (ctx.settings.featureFlag('mods')) return view;

  return {
    ...view,
    skills: view.skills.filter(
      s => !(s.scope === 'app' && s.name === 'mod-author'),
    ),
  };
}

export function skillHandlers(
  ctx: SkillDeps,
): Pick<
  Handlers,
  | 'skills'
  | 'openSkill'
  | 'skillSources'
  | 'inspectSkillRepo'
  | 'addSkillSource'
  | 'updateSkillSource'
  | 'removeSkillSource'
  | 'syncSkillSource'
  | 'dismissDetectedSkillSource'
> {
  return {
    async skills({projectId, worktreeId}) {
      return skillsFor(ctx, projectId, worktreeId);
    },
    async openSkill({projectId, worktreeId, file, action}) {
      const view = await skillsFor(ctx, projectId, worktreeId);
      // Only files the listing shows, so the renderer can't open arbitrary paths.
      if (![...view.skills, ...view.problems].some(s => s.file === file))
        throw new Error('Skill not found.');
      const shell = requireDesktop(ctx.env);
      if (action === 'reveal') return shell.showItemInFolder(file);
      const error = await shell.openPath(file);
      if (error) throw new Error(error);
    },
    async skillSources() {
      return ctx.skillSources.view();
    },
    async inspectSkillRepo({url}) {
      return ctx.skillSources.inspectRepo(url);
    },
    async addSkillSource(input) {
      return ctx.skillSources.addSource(input);
    },
    async updateSkillSource(input) {
      return ctx.skillSources.updateSource(input);
    },
    async removeSkillSource(id) {
      return ctx.skillSources.removeSource(id);
    },
    async syncSkillSource(id) {
      return ctx.skillSources.syncSource(id);
    },
    async dismissDetectedSkillSource(id) {
      return ctx.skillSources.dismissDetected(id);
    },
  };
}
