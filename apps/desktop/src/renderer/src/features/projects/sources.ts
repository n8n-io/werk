import type {SourceInput} from '@n8n-werk/protocol/host-api/inputs';
import {workspaceName} from '@n8n-werk/protocol/host-api/project-name';
import type {Source, SourceKind} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {local, serverFolders} from '../../lib/host';
import type {WslDistroOption} from './wsl-picker-pure';

export type {WslDistroOption};

interface AddableKind {
  key?: string;
  kind: SourceKind;
  label: string;
  /** Returns nothing when the user cancels. Absent for repos and server folders, which are typed in instead. */
  pick?: () => Promise<SourceInput[]>;
}

let cachedWslDistros: WslDistroOption[] | null = null;

/** Discovers installed WSL 2 distros once on Windows; returns an empty list on macOS/Linux or remote hosts. */
export function useWslDistros(): WslDistroOption[] {
  const [distros, setDistros] = useState<WslDistroOption[]>(
    cachedWslDistros ?? [],
  );

  useEffect(() => {
    if (cachedWslDistros !== null) return;

    if (window.n8nWerk?.platform !== 'win32') {
      cachedWslDistros = [];

      return;
    }

    const api = local();
    if (!api?.wslDistros) return;

    let cancelled = false;
    void api
      .wslDistros()
      .then(list => {
        cachedWslDistros = list;
        if (!cancelled) setDistros(list);
      })
      .catch(() => {
        cachedWslDistros = [];
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return distros;
}

/** A folder source from a path typed for a self-hosted server: absolute, or relative to its folder root. */
export function serverFolderInput(text: string): SourceInput | null {
  const trimmed = text.trim();
  if (!trimmed || /[\0\r\n]/.test(trimmed)) return null;
  const root = serverFolders();
  if (!root) return null;

  const isAbs =
    trimmed.startsWith('/') ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('\\\\');

  if (isAbs) {
    const cleaned = /^[a-zA-Z]:[\\/]+$/.test(trimmed)
      ? trimmed.slice(0, 3)
      : trimmed === '/'
        ? '/'
        : trimmed.replace(/[\\/]+$/, '');

    return {kind: 'folder', path: cleaned};
  }

  const path = trimmed.replace(/[\\/]+$/, '');
  if (!path) return null;
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';

  return {
    kind: 'folder',
    path: `${root.replace(/[\\/]+$/, '')}${sep}${path}`,
  };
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
export function addableKinds(
  wslDistros: readonly WslDistroOption[] = [],
): AddableKind[] {
  const repo: AddableKind = {kind: 'repo', label: 'Git repository…'};
  const api = local();

  if (!api)
    return serverFolders()
      ? [{kind: 'folder', label: 'Folder on the server…'}, repo]
      : [repo];

  return [
    {
      key: 'folder',
      kind: 'folder',
      label: 'Folder…',
      pick: async () =>
        (await api.pickFolders()).map(path => ({kind: 'folder', path})),
    },
    ...wslDistros.map((d): AddableKind => ({
      key: `wsl:${d.name}`,
      kind: 'folder',
      label: `WSL: ${d.name}…`,
      pick: async () =>
        (await api.pickFolders(d.rootPath)).map(path => ({
          kind: 'folder',
          path,
        })),
    })),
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
  return workspaceName(sourceName(a));
}

/** A source's own folder or repository name, as typed: worktree folders are named by it. */
export function sourceName(a: SourceInput): string {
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
