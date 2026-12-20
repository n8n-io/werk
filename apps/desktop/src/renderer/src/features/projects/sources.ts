import type {SourceInput} from '@n8n-werk/protocol/host-api/inputs';
import type {Source, SourceKind} from '@n8n-werk/protocol/host-api/types';

import {local} from '@/lib/host';

interface AddableKind {
  kind: SourceKind;
  label: string;
  /** Returns nothing when the user cancels. Absent for repos, which are typed in as a URL instead. */
  pick?: () => Promise<SourceInput[]>;
}

/** A repo source from a typed URL (https or ssh), or null when it doesn't look like one. */
export function repoInput(text: string): SourceInput | null {
  const url = text.trim();
  if (!/^(https?:\/\/|ssh:\/\/|git@)[^\s]+$/.test(url)) return null;

  return {kind: 'repo', url};
}

/**
 * What the "Add" menu offers, one entry per kind. Folders are picked with the host machine's own dialog, so a remote
 * host offers only repos, which are cloned into cloud sandboxes; a local host offers only folders.
 */
export function addableKinds(): AddableKind[] {
  const repo: AddableKind = {kind: 'repo', label: 'Git repository…'};
  const api = local();
  if (!api) return [repo];

  return [
    {
      kind: 'folder',
      label: 'Folder…',
      pick: async () =>
        (await api.pickFolders()).map(path => ({kind: 'folder', path})),
    },
  ];
}

type SourceRef =
  | {kind: 'folder'; path: string}
  | {kind: 'repo'; url: string; branch?: string | null};

/** A secondary line identifying the source: a folder's path or a repo's URL. */
export function sourceDetail(a: SourceRef): string {
  switch (a.kind) {
    case 'folder':
      return a.path;
    case 'repo':
      return a.branch ? `${a.url} (${a.branch})` : a.url;
  }
}

/** Identifies a source for de-duplication. */
export function sourceKey(a: SourceRef): string {
  return a.kind === 'folder' ? `folder:${a.path}` : `repo:${a.url}`;
}

/** The input that would recreate a saved source. */
export function sourceInput(a: Source): SourceInput {
  return a.kind === 'folder'
    ? {id: a.id, kind: 'folder', path: a.path}
    : {id: a.id, kind: 'repo', url: a.url, branch: a.branch ?? null};
}

/** The name an source will likely get before the project is saved. */
export function draftName(a: SourceInput): string {
  switch (a.kind) {
    case 'folder':
      return a.path.split(/[\\/]/).filter(Boolean).at(-1) ?? a.path;
    case 'repo':
      return (
        a.url
          .replace(/\.git$/, '')
          .split(/[/:]/)
          .filter(Boolean)
          .at(-1) ?? a.url
      );
  }
}
