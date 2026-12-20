import type {BrowserTab} from '@n8n-werk/protocol/host-api/ipc';
import {GlobeIcon, Maximize2Icon, Minimize2Icon, XIcon} from 'lucide-react';
import {useEffect, useState} from 'react';

import {local as localApi} from '@/lib/host';

import {browserTitle} from './browser-tabs';

/** How often the picture of the page refreshes while the peek shows. */
const REFRESH_MS = 1500;

/**
 * A live picture of the agent's browser page over the bottom-right of the chat while the agent works there. Clicking
 * the title bar minimizes it to a bar and maximizes it back; the header shows whichever of the two applies, never
 * both. Clicking the page preview opens that browser tab. Closing it only hides the peek; the page stays open in its
 * tab.
 */
export function BrowserPeek({
  tab,
  onOpen,
  onClose,
}: {
  tab: BrowserTab;
  onOpen: () => void;
  onClose: () => void;
}): React.JSX.Element {
  const title = browserTitle(tab);
  const [minimized, setMinimized] = useState(false);
  const shot = usePageShot(tab.id, !minimized);
  const ToggleIcon = minimized ? Maximize2Icon : Minimize2Icon;
  const toggleMinimized = () => setMinimized(m => !m);

  return (
    <div
      className={`pointer-events-auto flex max-w-[calc(100vw-2rem)] animate-in flex-col overflow-hidden rounded-[12px] bg-surface text-left shadow-(--shadow-md) ring-1 ring-hairline-soft duration-200 fade-in-0 zoom-in-95 hover:ring-hairline-strong ${minimized ? 'w-56' : 'w-80'}`}
    >
      <div className="flex items-center gap-2 py-1 pr-1 pl-3">
        <button
          type="button"
          onClick={toggleMinimized}
          aria-expanded={!minimized}
          aria-label={minimized ? `Maximize ${title}` : `Minimize ${title}`}
          title={minimized ? 'Maximize' : 'Minimize'}
          className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
        >
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-attention" />
          <span className="min-w-0 flex-1 truncate py-1 type-caption text-muted-ink">
            {title}
          </span>
          <span className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-soft group-hover:bg-floor-hover group-hover:text-ink">
            <ToggleIcon size={13} />
          </span>
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close (stays open in its tab)"
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-soft hover:bg-floor-hover hover:text-ink"
        >
          <XIcon size={13} />
        </button>
      </div>
      {!minimized && (
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open the browser: ${title}`}
          title={`Open ${title}`}
          className="flex aspect-[16/10] w-full cursor-pointer items-center justify-center overflow-hidden border-t border-hairline-soft bg-white"
        >
          {shot ? (
            <img
              src={shot}
              alt=""
              draggable={false}
              className="size-full object-cover object-top"
            />
          ) : (
            <GlobeIcon size={20} className="text-muted-soft" />
          )}
        </button>
      )}
    </div>
  );
}

/** A picture of the tab's page, refreshed every so often. */
function usePageShot(id: string, on: boolean): string | null {
  const [shot, setShot] = useState<string | null>(null);

  useEffect(() => {
    const local = localApi();
    if (!local || !on) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const take = () => {
      local
        .browserThumb(id)
        .then(url => {
          if (live && url) setShot(url);
        })
        .catch(() => undefined)
        .finally(() => {
          if (live) timer = setTimeout(take, REFRESH_MS);
        });
    };

    take();

    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, on]);

  return shot;
}
