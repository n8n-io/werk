import {listSkills, skillRoots} from '@n8n-werk/core';

import type {AppContext} from '../app-context';
import {type Handlers, ProjectNotFoundError} from '../dispatcher';
import {requireDesktop} from '../env';

type SkillDeps = Pick<
  AppContext,
  | 'cloud'
  | 'env'
  | 'learnedFor'
  | 'mcp'
  | 'projectAt'
  | 'settings'
  | 'skillSources'
  | 'store'
>;

/** The skills a project's threads see; in a worktree, its folders' skills come from the worktree's copies. */
async function skillsFor(
  ctx: SkillDeps,
  workspaceId: string | undefined,
  worktreeId: string | undefined,
  threadId?: string,
) {
  const project = workspaceId
    ? ctx.projectAt(workspaceId, worktreeId)
    : undefined;

  if (workspaceId && !project) throw new ProjectNotFoundError();
  let sandbox: Awaited<ReturnType<SkillDeps['cloud']['place']>> | undefined;

  if (
    workspaceId &&
    project &&
    project.dirs.length === 0 &&
    ctx.cloud.available
  ) {
    try {
      sandbox = await ctx.cloud.place(workspaceId, worktreeId ?? null);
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
      workspaceId ? ctx.learnedFor(workspaceId)?.dir : undefined,
      sandbox,
      extraRoots,
    ),
  );

  const skills = ctx.settings.featureFlag('mods')
    ? [...view.skills]
    : view.skills.filter(s => !(s.scope === 'app' && s.name === 'mod-author'));

  const only = threadId ? ctx.store.thread(threadId)?.mcpServers : undefined;
  const remote = ctx.mcp.skillsForSession(only);

  if (remote) {
    const remoteSkills = remote.listCached
      ? remote.listCached()
      : await remote.list().catch(() => []);

    const seen = new Set(skills.map(s => s.name));

    for (const r of remoteSkills) {
      if (seen.has(r.name)) continue;
      seen.add(r.name);
      skills.push({
        name: r.name,
        description: r.description,
        preview: '',
        scope: 'mcp',
        file: r.uri,
        location: `MCP · ${r.server}`,
      });
    }
  }

  return {...view, skills};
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
    async skills({workspaceId, worktreeId, threadId}) {
      return skillsFor(ctx, workspaceId, worktreeId, threadId);
    },
    async openSkill({workspaceId, worktreeId, file, action}) {
      const view = await skillsFor(ctx, workspaceId, worktreeId);
      // Only files the listing shows, so the renderer can't open arbitrary paths.
      const match = [...view.skills, ...view.problems].find(
        s => s.file === file,
      );

      if (!match) throw new Error('Skill not found.');
      if ('scope' in match && match.scope === 'mcp')
        throw new Error('MCP skills do not have a local file.');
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
