import type {Workspace} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

// Kept across mounts so pages like New bot don't flash an empty workspace list while IPC resolves.
let cachedProjects: Workspace[] = [];

/** The workspace's projects, kept current. */
export function useProjects(): Workspace[] {
  const [projects, setProjects] = useState<Workspace[]>(cachedProjects);

  useEffect(() => {
    const apply = (next: Workspace[]) => {
      cachedProjects = next;
      setProjects(next);
    };

    void host.getAppState().then(w => apply(w.workspaces));

    return host.onAppStateChanged(w => apply(w.workspaces));
  }, []);

  return projects;
}
