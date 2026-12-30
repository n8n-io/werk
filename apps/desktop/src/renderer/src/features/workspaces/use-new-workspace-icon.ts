import type {SourceInput} from '@n8n-werk/protocol/host-api/inputs';
import type {WorkspaceIcon} from '@n8n-werk/protocol/host-api/types';
import {randomWorkspaceIcon} from '@n8n-werk/protocol/host-api/workspace-icons';
import {useCallback, useEffect, useRef, useState} from 'react';

import {host} from '@/lib/host';

/** Lets a repository's address be typed before its owner is looked up. */
const TYPING_MS = 250;

interface NewWorkspaceIcon {
  /** Null, the default icon, while nothing is added yet or one is being looked for. */
  icon: WorkspaceIcon | null;
  /** Picks one; null picks the default. */
  setIcon: (icon: WorkspaceIcon | null) => void;
  /** The icon to make the workspace with. `made` is where it starts now: a clone's folder, not its address. */
  iconFor: (made: SourceInput | undefined) => Promise<WorkspaceIcon | null>;
}

/**
 * The icon of a workspace being made, so the form shows the one the sidebar will: what the user picks, else the logo or
 * owner's picture of `source`, the workspace's first folder or repository, else a random one. A null `source` is a
 * folder that doesn't exist yet, with nothing to look in.
 */
export function useNewWorkspaceIcon(
  source: SourceInput | null | undefined,
): NewWorkspaceIcon {
  const [random] = useState(() => randomWorkspaceIcon());
  const [picked, setIcon] = useState<WorkspaceIcon | null>();
  const [found, setFound] = useState<WorkspaceIcon | null>(null);
  const asked = useRef(new Map<string, Promise<WorkspaceIcon>>());

  /** Asks the host once for each source. */
  const find = useCallback(
    (from: SourceInput) => {
      const key = from.kind === 'folder' ? from.path : from.url;
      const icon =
        asked.current.get(key) ??
        host.suggestWorkspaceIcon(from).then(
          image => (image ? {...random, image} : random),
          () => random,
        );

      asked.current.set(key, icon);

      return icon;
    },
    [random],
  );

  const none = source === null;
  const path = source?.kind === 'folder' ? source.path : undefined;
  const url = source?.kind === 'repo' ? source.url : undefined;

  useEffect(() => {
    let stale = false;

    const look = async () => {
      let icon = none ? random : null;
      if (path) icon = await find({kind: 'folder', path});
      else if (url) icon = await find({kind: 'repo', url});
      if (!stale) setFound(icon);
    };

    const timer = setTimeout(() => void look(), url ? TYPING_MS : 0);

    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [find, none, path, random, url]);

  const iconFor = async (made: SourceInput | undefined) => {
    if (picked !== undefined) return picked;

    return none || !made ? random : find(made);
  };

  return {icon: picked === undefined ? found : picked, setIcon, iconFor};
}
