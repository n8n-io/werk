import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {Source} from '@n8n-werk/protocol/host-api/types';
import type {ReactElement} from 'react';

import {FolderIcon} from '@/components/icons';
import {SidebarNav, SidebarSection} from '@/features/sidebar';
import {local} from '@/lib/host';

/** A folder as the user would type it in a terminal, with the home folder as ~. */
const shortPath = (path: string): string =>
  path.replace(/^(\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)/, '~');

const baseName = (path: string): string =>
  path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/**
 * The right panel's other tab in a bot's conversation: the folders its files and commands reach, its own first, then
 * the ones it was given. A click shows one in Finder.
 */
export function FoldersPanel({
  bot,
  sources,
}: {
  bot: Bot;
  /** Its place's sources: its own folder and the ones it also works in. */
  sources: readonly Source[];
}): ReactElement {
  const folders = [
    ...new Set(
      sources.flatMap(s => (s.kind === 'folder' && s.path ? [s.path] : [])),
    ),
  ];

  const given = new Set(bot.folders ?? []);
  const own = folders.filter(f => !given.has(f));
  const others = folders.filter(f => given.has(f));
  const api = local();

  const row = (path: string, label: string) => (
    <SidebarNav
      key={path}
      title={shortPath(path)}
      disabled={!api}
      onClick={() =>
        void api
          ?.openFile(path, 'reveal')
          .catch((err: Error) => console.error(err.message))
      }
    >
      <FolderIcon size={14} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </SidebarNav>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pb-4">
      <SidebarSection className="mt-0">Its own</SidebarSection>
      <div className="flex flex-col gap-0.5">
        {own.map(f => row(f, bot.name))}
      </div>

      <SidebarSection className="mt-5">Also works in</SidebarSection>
      {others.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          {others.map(f => row(f, baseName(f)))}
        </div>
      ) : (
        <p className="px-2 type-small text-muted-ink">
          Nothing else yet. Ask {bot.name} to work in a folder and it shows
          here.
        </p>
      )}
    </div>
  );
}
