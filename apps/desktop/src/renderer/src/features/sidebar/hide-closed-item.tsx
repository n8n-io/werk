import {EyeIcon, EyeOffIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {DropdownMenuItem} from '@/components/ui/dropdown-menu';
import {
  setHideClosedThreads,
  useHideClosedThreads,
} from '@/lib/hide-closed-threads';

/** Moves a workspace's closed threads into the Closed section, or back inline. */
export function HideClosedItem({
  workspaceId,
}: {
  workspaceId: string;
}): ReactNode {
  const hidden = useHideClosedThreads(workspaceId);
  const Icon = hidden ? EyeIcon : EyeOffIcon;

  return (
    <DropdownMenuItem
      icon={<Icon size={13} />}
      onClick={() => setHideClosedThreads(workspaceId, !hidden)}
    >
      {hidden ? 'Show closed threads inline' : 'Hide closed threads'}
    </DropdownMenuItem>
  );
}
