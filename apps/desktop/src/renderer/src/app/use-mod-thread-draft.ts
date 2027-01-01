import {useEffect} from 'react';

import {fillDraft} from '@/features/composer/kept-drafts';
import {host} from '@/lib/host';
import {showNotice} from '@/lib/notify';
import {newThreadKey} from '@/lib/places';

/** A mod asked for a new thread: opens that place's new-thread page with its text in the box, for the user to send. */
export function useModThreadDraft() {
  useEffect(
    () =>
      host.onModThreadDraft(
        ({
          modName,
          workspaceId,
          worktreeId,
          placement,
          threadId,
          prompt,
          references,
        }) => {
          const open = async () => {
            if (threadId) {
              await host.openThread(threadId);
              fillDraft(threadId, prompt, references);
            } else {
              await host.newThread(
                workspaceId,
                worktreeId ?? undefined,
                placement,
              );

              fillDraft(
                newThreadKey(workspaceId, worktreeId, placement),
                prompt,
                references,
              );
            }

            showNotice({
              id: 'mod-thread-draft',
              tone: 'info',
              title: `Filled in by the mod “${modName}”`,
              lines: ['Read it, then send it yourself.'],
            });
          };

          void open().catch((err: unknown) =>
            showNotice({
              id: 'mod-thread-draft',
              tone: 'error',
              title: threadId
                ? `The mod “${modName}” couldn’t open that thread`
                : `The mod “${modName}” couldn’t open a new thread`,
              lines: [err instanceof Error ? err.message : String(err)],
            }),
          );
        },
      ),
    [],
  );
}
