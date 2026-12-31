import type {ModNotShown} from '@n8n-werk/protocol/host-api/mods';

import {notShownWords} from './mod-permissions';

/** Names what is in a mod besides the files that can be read here. */
export function NotShown({
  items,
  onOpenFolder,
}: {
  items: readonly ModNotShown[] | undefined;
  onOpenFolder?: () => Promise<void>;
}) {
  if (!items?.length) return null;

  return (
    <div className="mt-2 type-caption text-pretty text-muted-ink">
      <p>
        Also in it, but not shown here
        {onOpenFolder && (
          <>
            {' ('}
            <button
              type="button"
              onClick={() => void onOpenFolder()}
              className="cursor-pointer rounded-(--radius-xs) underline hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              open the folder
            </button>
            )
          </>
        )}
        :
      </p>
      <ul
        aria-label="Files that aren't shown"
        className="mt-1 max-h-32 overflow-y-auto rounded-(--radius-xs) font-mono text-[11px] leading-relaxed break-words text-ink focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        {items.map(item => (
          <li key={item.path}>{notShownWords(item)}</li>
        ))}
      </ul>
    </div>
  );
}
