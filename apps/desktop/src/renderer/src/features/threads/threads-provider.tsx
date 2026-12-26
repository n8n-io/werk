import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import type {ReactNode} from 'react';

import type {NamedProject} from './started-project';
import {
  ProjectsContext,
  ShownThreadContext,
  ThreadsContext,
} from './threads-context';

/** The workspace's threads, its projects and the one shown, for the transcript's cards that follow other threads. */
export function ThreadsProvider({
  threads,
  projects,
  shown,
  children,
}: {
  threads: readonly ThreadSummary[];
  projects: readonly NamedProject[];
  shown: string | null;
  children: ReactNode;
}) {
  return (
    <ThreadsContext.Provider value={threads}>
      <ProjectsContext.Provider value={projects}>
        <ShownThreadContext.Provider value={shown}>
          {children}
        </ShownThreadContext.Provider>
      </ProjectsContext.Provider>
    </ThreadsContext.Provider>
  );
}
