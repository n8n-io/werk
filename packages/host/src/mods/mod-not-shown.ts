import type {ModFile, ModNotShown} from '@n8n-werk/protocol/host-api/mods';

/** A folder with more than this many files that aren't shown is one line. */
const MAX_IN_FOLDER = 5;
const MAX_LINES = 40;

/**
 * Names what is in a mod besides the files a person is shown, so nobody approves something they don't know is there.
 * `paths` is all of it, from the mod's folder, with where a link leads.
 */
export function notShown(
  paths: ReadonlyMap<string, string | undefined>,
  shown: readonly Pick<ModFile, 'name'>[],
): ModNotShown[] {
  const names = new Set(shown.map(file => file.name));
  const byFolder = new Map<string, string[]>();

  for (const path of [...paths.keys()].sort()) {
    if (names.has(path)) continue;
    const slash = path.indexOf('/');
    const folder = slash < 0 ? '' : path.slice(0, slash + 1);
    byFolder.set(folder, [...(byFolder.get(folder) ?? []), path]);
  }

  const lines = [...byFolder].flatMap(([folder, inside]): ModNotShown[] =>
    folder && inside.length > MAX_IN_FOLDER
      ? [{path: folder, files: inside.length}]
      : inside.map(path => {
          const leadsTo = paths.get(path);

          return {path, files: 1, ...(leadsTo ? {leadsTo} : {})};
        }),
  );

  if (lines.length <= MAX_LINES) return lines;
  const rest = lines.slice(MAX_LINES);

  return [
    ...lines.slice(0, MAX_LINES),
    {path: '', files: rest.reduce((sum, line) => sum + line.files, 0)},
  ];
}
