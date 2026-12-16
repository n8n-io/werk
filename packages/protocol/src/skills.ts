import {z} from 'zod';

/** The tool the agent loads a skill with, by the name the model sees. */
export const LOAD_SKILL = 'load_skill';

/** The tool the agent creates, updates and notes on its own learned skills with. */
export const WRITE_SKILL = 'skill';

/**
 * Where a skill was found: shipped with the app, in the user's home (for every project), learned by the agent for this
 * project (kept by n8n Loop, not in the repository), in one of a project's folders, or staged by the runner. A skill of the same name found
 * later in that order replaces it.
 */
export const SkillScope = z.enum([
  'app',
  'global',
  'learned',
  'project',
  'runner',
]);
export type SkillScope = z.infer<typeof SkillScope>;

/** A folder holding a `SKILL.md`, whose frontmatter names the skill and says when to use it. */
export const SkillInfo = z.object({
  name: z.string(),
  description: z.string(),
  /** The start of the instructions after the frontmatter, ending in `…` when cut. */
  preview: z.string(),
  scope: SkillScope,
  /** The skill's `SKILL.md`. */
  file: z.string(),
  /** The skills folder it was found in, for display, e.g. `~/.agents/skills`. */
  location: z.string(),
});
export type SkillInfo = z.infer<typeof SkillInfo>;

/** The skills a client shows for one project, or for no project (global settings). */
export const SkillsView = z.object({
  projectId: z.string().nullable(),
  skills: z.array(SkillInfo),
  /** `SKILL.md` files that couldn't be read as a skill, with the reason. */
  problems: z.array(z.object({file: z.string(), error: z.string()})),
  /** The folders searched, for display. */
  globalFolders: z.array(z.string()),
  projectFolders: z.array(z.string()),
});
export type SkillsView = z.infer<typeof SkillsView>;

/** A project's skills; with `worktreeId`, its folders' skills are read from that worktree's copies. */
export const SkillsQuery = z.object({
  projectId: z.string().optional(),
  worktreeId: z.string().optional(),
});
export type SkillsQuery = z.infer<typeof SkillsQuery>;

/** Opens a skill's `SKILL.md` in its default app, or shows it in the file manager. Only listed skills qualify. */
export const SkillOpen = z.object({
  projectId: z.string().optional(),
  worktreeId: z.string().optional(),
  file: z.string().min(1),
  action: z.enum(['open', 'reveal']),
});
export type SkillOpen = z.infer<typeof SkillOpen>;
