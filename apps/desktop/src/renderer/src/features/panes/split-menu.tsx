import {
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PanelTopIcon,
  SquareSplitHorizontalIcon,
} from 'lucide-react';
import type {ReactElement, ReactNode} from 'react';

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';

import type {Edge} from './layout';

const EDGES: readonly {edge: Edge; label: string; icon: ReactNode}[] = [
  {edge: 'right', label: 'Right', icon: <PanelRightIcon />},
  {edge: 'left', label: 'Left', icon: <PanelLeftIcon />},
  {edge: 'bottom', label: 'Down', icon: <PanelBottomIcon />},
  {edge: 'top', label: 'Up', icon: <PanelTopIcon />},
];

/** "Open in split" submenu (Right / Left / Down / Up) for a right-click ContextMenu. */
export function SplitContextSubmenu({
  onSplit,
  label = 'Open in split',
}: {
  onSplit: (edge: Edge) => void;
  label?: string;
}) {
  return (
    <ContextMenuSub>
      <ContextMenuSubTrigger icon={<SquareSplitHorizontalIcon />}>
        {label}
      </ContextMenuSubTrigger>
      <ContextMenuSubContent>
        {EDGES.map(({edge, label: edgeLabel, icon}) => (
          <ContextMenuItem key={edge} icon={icon} onClick={() => onSplit(edge)}>
            {edgeLabel}
          </ContextMenuItem>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
  );
}

/** "Open in split" submenu (Right / Left / Down / Up) for a DropdownMenu. */
export function SplitDropdownSubmenu({
  onSplit,
  label = 'Open in split',
}: {
  onSplit: (edge: Edge) => void;
  label?: string;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger icon={<SquareSplitHorizontalIcon />}>
        {label}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {EDGES.map(({edge, label: edgeLabel, icon}) => (
          <DropdownMenuItem
            key={edge}
            icon={icon}
            onClick={() => onSplit(edge)}
          >
            {edgeLabel}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** Wraps an item that opens an artefact with a right-click menu to open it or open it in a split pane. */
export function WithSplitMenu({
  onOpen,
  onSplit,
  openLabel = 'Open',
  children,
}: {
  onOpen?: () => void;
  onSplit?: (edge: Edge) => void;
  openLabel?: string;
  children: ReactElement;
}) {
  if (!onSplit) return children;

  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent finalFocus={false}>
        {onOpen && (
          <ContextMenuItem onClick={onOpen}>{openLabel}</ContextMenuItem>
        )}
        <SplitContextSubmenu onSplit={onSplit} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
