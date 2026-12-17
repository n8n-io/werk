import {CopyIcon, ExternalLinkIcon, MessageSquareIcon} from 'lucide-react';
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
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

import {linkTarget} from './link-target';

/**
 * Right-clicking `children` (a link) opens a menu to open it or copy its address. Without it, macOS selects the
 * link's text on right-click and the only Copy on offer (the selection's) copies that text, not where it goes.
 */
export function LinkMenu({
  href,
  children,
}: {
  href: string | undefined;
  children: ReactElement;
}): ReactElement {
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
          {open?.kind === 'web' && (
            // Opened as a click on the link is: the main process hands it to the system browser.
            <ContextMenuItem
              onClick={() => void window.open(open.url, '_blank', 'noreferrer')}
            >
              <ExternalLinkIcon />
              Open link
            </ContextMenuItem>
          )}
          {open?.kind === 'thread' && (
            <ContextMenuItem onClick={() => void host.openThread(open.id)}>
              <MessageSquareIcon />
              Open thread
            </ContextMenuItem>
          )}
        </ContextMenuGroup>
        {open && <ContextMenuSeparator />}
        <ContextMenuItem onClick={copy}>
          <CopyIcon />
          {target.copyLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
