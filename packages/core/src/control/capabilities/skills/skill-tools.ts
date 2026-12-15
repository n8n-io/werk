import type {Dirent} from 'node:fs';
import {readdir, readFile, realpath} from 'node:fs/promises';
import path from 'node:path';

import {
  APP_TOOLS,
  LOAD_SKILL,
  type Sandbox,
  type SkillInfo,
  WRITE_SKILL,
} from '@n8n-loop/protocol';
import {z} from 'zod';

import type {LearnedSkills} from '../../../skills/learned.ts';
import {frontmatter, listSkills, skillRoots} from '../../../skills/skills.ts';
import type {ToolProvider} from '../providers.ts';
import {clip, toolFromDef, fail, ok, type Tool} from '../tools/define-tool.ts';
import {resolveSkill} from './resolve-skill.ts';
import {skillWriteTool} from './skill-write-tool.ts';

const MAX_FILE_CHARS = 100_000;
const MAX_LISTED_FILES = 100;
const MAX_DEPTH = 4;

/** The project's learned skills, for a thread whose project keeps long-term memory. */
export interface LearnedSkillsOptions {
  store: LearnedSkills;
  threadId: string;
}

const LEARNED_BODY = [
  `Skills you learned for this project are listed as (learned): n8n Loop keeps them, not the repository. Use ${WRITE_SKILL} to improve them as you work:`,
  `- note: when following a skill surprised you (a step was wrong, missing, or needed a workaround), one or two sentences. Works on any listed skill.`,
  `- update: when you had to depart from your learned skill and the new way worked; say why in reason.`,
  `- create: when you finished a multi-step procedure for this project that will come up again, especially one with a script that took work to get right. A single fact goes to ${APP_TOOLS.memory} instead; a procedure goes here.`,
  `If a skill's steps fail, finish the task, then fix the skill in the same turn. Every change is kept in its history and can be undone. A skill's scripts may keep what they need between runs in its state folder, which ${LOAD_SKILL} names.`,
].join('\n');

/**
 * The skills shipped with the app (`appDir`), in the home folder's `.agents/skills`, learned for the project
 * (`learned`) and in the project's `.agents/skills`, as a list in the context and a tool that loads one. Each replaces
 * one of the same name earlier in that order. The list is read again at each turn, so a skill saved
 * mid-session shows up in the next reminder; the tool reads the files when called, so edits show up too. The tool and its guidance are there even
 * without skills, so saving the first one changes the context rather than the system prompt and tool list.
 * With `learned`, a `skill` tool writes the project's learned skills and notes on any of them.
 */
type SkillSandbox = Pick<Sandbox, 'mounts' | 'readDir' | 'readFile'>;

export async function skillsForSession(
  projectDirs: readonly string[],
  home?: string,
  appDir?: string,
  learned?: LearnedSkillsOptions,
  sandbox?: SkillSandbox,
  callbacks?: {
    onUsed?: (scope: SkillInfo['scope']) => void;
    onChanged?: (action: 'create' | 'update') => void;
  },
): Promise<ToolProvider> {
  const scan = () =>
    scanSkills(projectDirs, home, appDir, learned?.store.dir, sandbox);

  let byName = await scan();

  const body = [
    `Skills are instructions for specific kinds of tasks, saved by the user or shipped with the app; the context lists them. Before starting a task that matches a skill's description, call ${LOAD_SKILL} with its name and follow what it says.`,
    ...(learned ? [LEARNED_BODY] : []),
  ].join('\n');

  const refreshContext = async () => {
    byName = await scan();

    return renderList(byName);
  };

  const loadSkill = toolFromDef({
    description:
      'Load a skill from the Skills list in the context: its instructions and the other files in its folder. ' +
      'Pass file to read one of those files.',
    readOnly: true,
    concurrent: true,
    schema: z.object({
      name: z.string().describe("The skill's name, as listed"),
      file: z
        .string()
        .optional()
        .describe(
          "A file in the skill's folder, relative to it, e.g. scripts/deploy.sh",
        ),
    }),
    async run({name: asked, file}) {
      // A skill saved after the session started isn't in the map yet: look again before giving up.
      if (!byName.has(asked)) byName = await scan();
      const found = resolveSkill(byName, asked);
      if ('error' in found) return fail(found.error);
      const {skill} = found;
      // As listed, so notes and the state folder are the same whichever way the agent named it.
      const name = skill.name;
      const inSandbox = skill.scope === 'project' && sandbox !== undefined;
      const dir = inSandbox
        ? path.posix.dirname(skill.file)
        : await realpath(path.dirname(skill.file));

      if (file) {
        if (inSandbox) {
          const target = path.posix.resolve(dir, file);
          if (!target.startsWith(dir + '/'))
            return fail(`${file} is outside skill ${name}'s folder.`);
          let text: string;

          try {
            text = await sandbox.readFile(target);
          } catch {
            return fail(`Skill ${name} has no file ${file}.`);
          }

          return ok(
            clip(text, MAX_FILE_CHARS),
            `Read ${file} from skill ${name}`,
          );
        }

        let target: string;

        try {
          target = await realpath(path.resolve(dir, file));
        } catch {
          return fail(`Skill ${name} has no file ${file}.`);
        }

        if (!target.startsWith(dir + path.sep))
          return fail(`${file} is outside skill ${name}'s folder.`);
        const text = await readFile(target, 'utf8');

        return ok(
          clip(text, MAX_FILE_CHARS),
          `Read ${file} from skill ${name}`,
        );
      }

      const text = inSandbox
        ? await sandbox.readFile(skill.file)
        : await readFile(skill.file, 'utf8');

      const instructions = (frontmatter(text)?.body ?? text).trim();
      const files = (
        inSandbox ? await listSandboxFiles(sandbox, dir) : await listFiles(dir)
      ).filter(f => f !== 'SKILL.md');

      const notes = learned
        ? (await learned.store.notes(name).catch(() => '')).trim()
        : '';

      const output = [
        // The name as listed, which may differ from the folder's (`n8n:create-pr` in `create-pr/`): name it so later.
        `Skill: ${name}`,
        `Skill folder: ${dir}`,
        // Only a learned skill has a state folder; other skills may have names no folder can take.
        ...(learned && skill.scope === 'learned'
          ? [
              `State folder (its scripts may read and write here between runs): ${learned.store.stateDir(name)}`,
            ]
          : []),
        clip(instructions, MAX_FILE_CHARS),
        ...(files.length
          ? [
              `Other files, read with ${LOAD_SKILL}'s file:\n${files.map(f => `- ${f}`).join('\n')}`,
            ]
          : []),
        ...(notes
          ? [
              `Notes from earlier uses (newest last; they win where they disagree with the steps):\n${notes}`,
            ]
          : []),
      ].join('\n\n');

      callbacks?.onUsed?.(skill.scope);

      return ok(output, `Loaded skill ${name}`);
    },
  });

  const tools: Record<string, Tool> = {[LOAD_SKILL]: loadSkill};

  if (learned)
    tools[WRITE_SKILL] = skillWriteTool({
      ...learned,
      skills: async () => (byName = await scan()),
      onChanged: callbacks?.onChanged,
    });

  return {
    tools,
    sections: [
      {
        slot: 'skills',
        title: 'Skills',
        body,
        context: renderList(byName),
        refreshContext,
      },
    ],
  };
}

function renderList(byName: Map<string, SkillInfo>): string {
  const listed = [...byName.values()].sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return listed.length
    ? listed
        .map(s => `- ${s.name}: ${s.description}${SCOPE_LABEL[s.scope]}`)
        .join('\n')
    : 'No skills saved.';
}

const SCOPE_LABEL: Record<SkillInfo['scope'], string> = {
  app: ' (built in)',
  global: '',
  learned: ' (learned)',
  project: ' (this project)',
};

const PRECEDENCE: Record<SkillInfo['scope'], number> = {
  app: 0,
  global: 1,
  learned: 2,
  project: 3,
};

/**
 * The skills by name; each replaces one of the same name earlier in the order app, global, learned, project. A skill
 * the team checked into the repository wins over what the agent learned on its own.
 */
export async function scanSkills(
  projectDirs: readonly string[],
  home?: string,
  appDir?: string,
  learnedDir?: string,
  sandbox?: SkillSandbox,
): Promise<Map<string, SkillInfo>> {
  const {skills} = await listSkills(
    null,
    skillRoots(projectDirs, home, appDir, learnedDir, sandbox),
  );

  const byName = new Map<string, SkillInfo>();

  for (const s of skills) {
    const prev = byName.get(s.name);
    if (!prev || PRECEDENCE[s.scope] > PRECEDENCE[prev.scope])
      byName.set(s.name, s);
  }

  return byName;
}

/** Files under `dir` inside a sandbox, relative to it, skipping hidden ones. */
async function listSandboxFiles(
  sandbox: SkillSandbox,
  dir: string,
  rel = '',
  depth = 0,
  out: string[] = [],
): Promise<string[]> {
  if (depth > MAX_DEPTH || out.length >= MAX_LISTED_FILES) return out;
  let entries: {name: string; dir: boolean}[];

  try {
    entries = await sandbox.readDir(rel ? path.posix.join(dir, rel) : dir);
  } catch {
    return out;
  }

  for (const e of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || out.length >= MAX_LISTED_FILES) continue;
    const p = rel ? path.posix.join(rel, e.name) : e.name;
    if (e.dir) await listSandboxFiles(sandbox, dir, p, depth + 1, out);
    else out.push(p);
  }

  return out;
}

/** Files under `dir`, relative to it, skipping hidden ones. */
async function listFiles(
  dir: string,
  rel = '',
  depth = 0,
  out: string[] = [],
): Promise<string[]> {
  if (depth > MAX_DEPTH || out.length >= MAX_LISTED_FILES) return out;
  let entries: Dirent[];

  try {
    entries = await readdir(path.join(dir, rel), {withFileTypes: true});
  } catch {
    return out;
  }

  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.') || out.length >= MAX_LISTED_FILES) continue;
    const p = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) await listFiles(dir, p, depth + 1, out);
    else out.push(p);
  }

  return out;
}
