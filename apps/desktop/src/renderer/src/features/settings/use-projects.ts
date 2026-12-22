import type {Project} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

// Kept across mounts so pages like New bot don't flash an empty workspace list while IPC resolves.
let cachedProjects: Project[] = [];

/** The workspace's projects, kept current. */
export function useProjects(): Project[] {
  const [projects, setProjects] = useState<Project[]>(cachedProjects);

  useEffect(() => {
    const apply = (next: Project[]) => {
      cachedProjects = next;
      setProjects(next);
    };

    void host.getWorkspace().then(w => apply(w.projects));

    return host.onWorkspaceChanged(w => apply(w.projects));
  }, []);

  return projects;
}
