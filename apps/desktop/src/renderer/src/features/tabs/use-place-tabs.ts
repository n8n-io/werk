import type {Placement, ToolTab} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {terminals} from '@/lib/host';

const NONE: ToolTab[] = [];

/**
 * The tabs of a checkout, kept up to date as they open, close, rename or end anywhere in the app. A project's Local and
 * its cloud machine are separate checkouts with separate tabs, even with the same worktree id (null).
 *
 * `loaded` once the checkout's tabs are known: until then a tab that isn't among them may only be on its way.
 */
export function usePlaceTabs(
  workspaceId: string | null,
  worktreeId: string | null,
  placement: Placement = 'local',
): {tabs: ToolTab[]; loaded: boolean} {
  const at = `${workspaceId}\n${worktreeId}\n${placement}`;

  // Kept with the checkout they're of, so the last checkout's tabs are never taken for this one's while its own load.
  // `stale` once nothing keeps them up to date: shown on coming back to the checkout, but not taken for all there is.
  const [known, setKnown] = useState<{
    at: string;
    tabs: ToolTab[];
    stale?: boolean;
  } | null>(null);

  useEffect(() => {
    const api = terminals(placement);
    // Where no terminal can open (this computer, from the web app) there are no tabs.
    if (!workspaceId || !api) return;
    let live = true;
    // A push is newer than whatever the first fetch returns, so once one arrives the fetch is ignored.
    let pushed = false;
    const off = api.onTabsChanged(p => {
      if (p.workspaceId !== workspaceId || p.worktreeId !== worktreeId) return;
      if ((p.placement ?? 'local') !== placement) return;
      pushed = true;
      setKnown({at, tabs: p.tabs});
    });

    api
      .getTabs({workspaceId, worktreeId, placement})
      .then(list => live && !pushed && setKnown({at, tabs: list}))
      .catch(() => undefined);

    return () => {
      live = false;
      off();
      setKnown(prev => (prev && !prev.stale ? {...prev, stale: true} : prev));
    };
  }, [workspaceId, worktreeId, placement, at]);

  const own = known?.at === at ? known : null;

  return {
    tabs: own?.tabs ?? NONE,
    loaded:
      (own !== null && !own.stale) || !workspaceId || !terminals(placement),
  };
}
