import {
  CopyIcon,
  ExternalLinkIcon,
  FileTextIcon,
  GlobeIcon,
  MessageSquareIcon,
} from 'lucide-react';
import type {ReactElement} from 'react';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {useArtifacts} from '@/features/artifacts/context';
import {SplitContextSubmenu} from '@/features/panes';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

import {linkTarget} from './link-target';

/**
 * Right-clicking `children` (a link) opens a menu to open it or copy its address. Without it, macOS selects the
 * link's text on right-click and the only Copy on offer (the selection's) copies that text, not where it goes. A web
 * page can open in a browser tab of the thread, in a split beside it, or in the default browser, as FileLink's menu does.
 */
export function LinkMenu({
  href,
  children,
}: {
  href: string | undefined;
  children: ReactElement;
}): ReactElement {
  const {openUrl, openScratchpad, canSplit} = useArtifacts();
  const target = linkTarget(href);
  if (!target) return children;
  const {open} = target;

  const copy = () =>
    void navigator.clipboard.writeText(target.copy).then(
      () =>
        notify(
          target.copyLabel === 'Copy email address'
            ? 'Copied email address'
            : 'Copied link',
        ),
      (err: unknown) =>
        notify(`Couldn't copy the link: ${ipcErrorMessage(err)}`, 'error'),
    );

  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent className="w-auto max-w-96 min-w-52">
        <ContextMenuGroup>
          <ContextMenuLabel className="truncate font-mono">
            {target.copy}
          </ContextMenuLabel>
          {open?.kind === 'web' && openUrl && (
            <>
              <ContextMenuItem
                icon={<GlobeIcon />}
                onClick={() => openUrl(open.url)}
              >
                Open in browser
              </ContextMenuItem>
              {canSplit && (
                <SplitContextSubmenu
                  onSplit={edge => openUrl(open.url, edge)}
                />
              )}
            </>
          )}
          {open?.kind === 'web' && (
            // The main process hands a new window to the system browser.
            <ContextMenuItem
              icon={<ExternalLinkIcon />}
              onClick={() => void window.open(open.url, '_blank', 'noreferrer')}
            >
              {openUrl ? 'Open in default browser' : 'Open link'}
            </ContextMenuItem>
          )}
          {open?.kind === 'thread' && (
            <ContextMenuItem
              icon={<MessageSquareIcon />}
              onClick={() => void host.openThread(open.id)}
            >
              Open thread
            </ContextMenuItem>
          )}
          {open?.kind === 'scratchpad' && openScratchpad && (
            <ContextMenuItem
              icon={<FileTextIcon />}
              onClick={() => openScratchpad({padId: open.padId, key: open.key})}
            >
              Open in Scratchpad
            </ContextMenuItem>
          )}
        </ContextMenuGroup>
        {open && <ContextMenuSeparator />}
        <ContextMenuItem icon={<CopyIcon />} onClick={copy}>
          {target.copyLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
