import {basename, isAbsolute, relative} from 'node:path';

import type {HostClient} from '@n8n-werk/host';
import type {Workspace} from '@n8n-werk/protocol/host-api/types';

/** Whether `dir` is `folder` or inside it. */
function within(folder: string, dir: string): boolean {
  const rel = relative(folder, dir);

  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** The workspace with a folder holding `cwd`, the deepest such folder winning. */
export function workspaceFor(
  workspaces: readonly Workspace[],
  cwd: string,
): Workspace | undefined {
  let found: Workspace | undefined;
  let depth = -1;

  for (const workspace of workspaces)
    for (const source of workspace.sources)
      if (
        source.kind === 'folder' &&
        source.path.length > depth &&
        within(source.path, cwd)
      ) {
        found = workspace;
        depth = source.path.length;
      }

  return found;
}

/** The workspace for `cwd`, added on the folder as the app's Add folder does when there's none. */
export async function ensureWorkspace(
  client: HostClient,
  cwd: string,
  {memoryOff = false}: {memoryOff?: boolean} = {},
): Promise<Workspace> {
  const found = workspaceFor(
    (await client.invoke('getWorkspace')).workspaces,
    cwd,
  );

  if (found) return found;

  await client.invoke('createWorkspace', {
    name: basename(cwd) || 'Workspace',
    ...(memoryOff && {memoryOff}),
    sources: [{kind: 'folder', path: cwd}],
  });

  const added = workspaceFor(
    (await client.invoke('getWorkspace')).workspaces,
    cwd,
  );

  if (!added) throw new Error(`Couldn't add ${cwd} as a workspace.`);

  return added;
}
