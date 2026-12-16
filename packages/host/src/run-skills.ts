import {lstat, readdir, readFile, realpath} from 'node:fs/promises';
import {join} from 'node:path';

import {parseSkill} from '@n8n-loop/core';
import type {SkillInfo} from '@n8n-loop/protocol';
import {z} from 'zod';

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
): Promise<(SkillInfo & {required: boolean})[]> {
  const root = await realpath(dir);
  const entries = await readdir(root, {withFileTypes: true});
  const folders = new Set(
    entries
      .filter(e => e.isDirectory() && !e.name.startsWith('.'))
      .map(e => e.name),
  );

  let selected;

  try {
    selected = selection.parse(
      input?.trim()
        ? JSON.parse(input)
        : [...folders].sort().map(name => ({name})),
    );
  } catch {
    throw new Error(
      'Expected --skills to select valid skill names with optional boolean required.',
    );
  }

  const seen = new Set<string>();

  return Promise.all(
    selected.map(async ({name, required}) => {
      if (seen.has(name)) throw new Error(`Duplicate skill: ${name}`);
      seen.add(name);
      if (!folders.has(name)) throw new Error(`Unknown staged skill: ${name}`);
      const file = join(root, name, 'SKILL.md');
      const stat = await lstat(file);
      if (!stat.isFile())
        throw new Error(`Expected a regular SKILL.md for ${name}.`);
      const parsed = parseSkill(await readFile(file, 'utf8'), name);
      if ('error' in parsed || parsed.name !== name)
        throw new Error(
          `Invalid SKILL.md for ${name}. Check the name and description.`,
        );

      return {
        ...parsed,
        scope: 'app' as const,
        file,
        location: 'Runner',
        required,
      };
    }),
  );
}
