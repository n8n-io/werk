import type {ModsView, ModStatus} from '@n8n-werk/protocol/host-api/mods';
import {useEffect} from 'react';

import {useLatest} from '@/lib/hooks';
import {host} from '@/lib/host';
import {dismissNotice, showNotice} from '@/lib/notify';

import {modNotice, modNoticeId} from './mod-notice';

/** Says so when a mod stops, or waits for the user, since its panels and badges just vanish or never show. */
export function useModNotices(
  enabled: boolean,
  onReview: (modId: string) => void,
): void {
  const review = useLatest(onReview);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    let seen: Map<string, ModStatus> | null = null;

    const check = (view: ModsView) => {
      if (!live) return;

      for (const mod of view.mods) {
        const id = modNoticeId(mod.id);
        const before = seen?.get(mod.id);
        const notice = modNotice(mod, before, seen === null);

        if (notice) {
          showNotice({
            id,
            sticky: true,
            tone: 'warning',
            title: notice.title,
            lines: [notice.line],
            actions: [
              {
                label: 'Review',
                primary: true,
                onClick: () => {
                  dismissNotice(id);
                  review.current(mod.id);
                },
              },
            ],
          });
        } else if (before && before !== mod.status) {
          dismissNotice(id);
        }
      }

      const now = new Map(view.mods.map(mod => [mod.id, mod.status]));
      for (const id of seen?.keys() ?? [])
        if (!now.has(id)) dismissNotice(modNoticeId(id));
      seen = now;
    };

    const sync = () =>
      void host
        .modsList()
        .then(check)
        .catch(() => {
          // Host may not be ready yet; the next change will sync.
        });

    sync();
    const off = host.onModsChanged(sync);

    return () => {
      live = false;
      off();
    };
  }, [enabled, review]);
}
