import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {join} from 'node:path';

import type {SkillInfo} from '@n8n-werk/protocol';
import {z} from 'zod';

import {parseSkill} from './skills.ts';

export type RunSkill = SkillInfo & {required: boolean};

const nameSchema = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const selection = z.array(
  z.strictObject({name: nameSchema, required: z.boolean().default(false)}),
);

/** Conveyor supplies names, not files. Read only selected folders from the runner's pinned bundle. */
export async function readRunSkills(
  dir: string,
  input?: string,
): Promise<RunSkill[]> {
  const root = await realpath(dir);
  const entries = await readdir(root, {withFileTypes: true});
  const folders = new Map(
    entries
      .filter(
        e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink()),
      )
      .map(e => [e.name, e]),
  );

  let selected;

  if (input?.trim()) {
    try {
      selected = selection.parse(JSON.parse(input));
    } catch {
      throw new Error(
        'Expected skill selection JSON to list valid skill names with optional boolean required.',
      );
    }
  } else {
    selected = [...folders.keys()]
      .sort()
      .map(name => ({name, required: false}));
  }

  // Match cat-bot's parseSelection: the last entry wins for repeated names.
  const byName = new Map(selected.map(s => [s.name, s]));

  return Promise.all(
    [...byName.values()].map(async ({name, required}) => {
      const folder = folders.get(name);
      if (!folder) throw new Error(`Unknown staged skill: ${name}`);
      if (folder.isSymbolicLink())
        throw new Error(`Staged skill folder ${name} is a symlink.`);
      if (!nameSchema.safeParse(name).success)
        throw new Error(`Invalid staged skill folder name: ${name}.`);
      const file = join(root, name, 'SKILL.md');
      const stat = await lstat(file).catch(() => undefined);
      if (!stat?.isFile())
        throw new Error(
          `Invalid staged skill folder ${name}: expected a regular SKILL.md.`,
        );
      const parsed = parseSkill(await readFile(file, 'utf8'), name);
      if ('error' in parsed || parsed.name !== name)
        throw new Error(
          `Invalid SKILL.md for ${name}. Check the name and description.`,
        );

      return {
        ...parsed,
        scope: 'runner' as const,
        file,
        location: 'Runner',
        required,
      };
    }),
  );
}
