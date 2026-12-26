import type {SkillsView} from '@n8n-werk/protocol';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

const SKILLS_CHANGED_EVENT = 'n8n-werk:skills-changed';

/** Notify mounted useSkills hooks (e.g. composer picker) that skill sources changed. */
export function notifySkillsChanged(): void {
  window.dispatchEvent(new Event(SKILLS_CHANGED_EVENT));
}

/**
 * The skills for a project (or the global settings when null), read again whenever the window regains focus or
 * skill sources change in Settings. With a
 * worktree, the project's own skills are that worktree's, as its threads see them.
 */
export function useSkills(
  projectId: string | null,
  worktreeId?: string | null,
  threadId?: string | null,
) {
  const [view, setView] = useState<SkillsView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;

    const refresh = async () => {
      try {
        const next = await host.skills({
          ...(projectId ? {workspaceId: projectId} : {}),
          ...(projectId && worktreeId ? {worktreeId} : {}),
          ...(threadId ? {threadId} : {}),
        });

        if (!live) return;
        setView(next);
        setError(null);
      } catch (err) {
        if (live) setError(ipcErrorMessage(err));
      }
    };

    void refresh();
    const offMcp = host.onMcpChanged(() => void refresh());
    window.addEventListener('focus', refresh);
    window.addEventListener(SKILLS_CHANGED_EVENT, refresh);

    return () => {
      live = false;
      offMcp();
      window.removeEventListener('focus', refresh);
      window.removeEventListener(SKILLS_CHANGED_EVENT, refresh);
    };
  }, [projectId, worktreeId, threadId]);

  return {view, error};
}
