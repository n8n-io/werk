import {
  ARTIFACT_KIND_LABEL,
  type ArtifactKind,
} from '@n8n-werk/protocol/host-api/artifacts';
import {
  LayersIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PanelTopIcon,
  SquareSplitHorizontalIcon,
} from 'lucide-react';
import {Fragment, type ReactNode} from 'react';

import {ComposeIcon, PlusIcon, TerminalIcon} from '@/components/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {menuMetaClass} from '@/components/ui/menu-styles';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {ArtifactIcon} from '@/features/artifacts';
import type {Edge} from '@/features/panes';
import {shortcutHint} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import type {
  ArtifactChoice,
  ModPanelChoice,
  OpenTabChoice,
} from './new-artifact-page';

const NEW_TAB_KEY = shortcutHint('new-tab');
const NEW_THREAD_KEY = shortcutHint('new-thread');
const TERMINAL_KEY = shortcutHint('toggle-terminal');
const BROWSER_KEY = shortcutHint('new-browser');
const EXPLORER_KEY = shortcutHint('panel-files');
const SPLIT_RIGHT_KEY = shortcutHint('split-right');
const SPLIT_DOWN_KEY = shortcutHint('split-down');

export interface NewTabMenuProps {
  /** Starts a new thread beside this one. Absent outside a project. */
  onNewThread?: () => void;
  folders: string[];
  /** Absent when the host can't run terminals. */
  onNewTerminal?: (folderIndex: number) => void;
  /** Absent when the host has no built-in browser, or the thread isn't saved yet. */
  onNewBrowser?: () => void;
  /** Absent where the project's files aren't at hand, as in the cloud. */
  onOpenExplorer?: () => void;
  /** Opens the full New artefact picker page in this pane. */
  onOpenNewArtifact?: () => void;
  /** Splits this pane on an edge with a new tab. Absent on mobile. */
  onSplit?: (edge: Edge) => void;
  openTabs: OpenTabChoice[];
  onOpenTab: (id: string) => void;
  artifacts: ArtifactChoice[];
  onOpenArtifact: (group: string) => void;
  modArtifacts?: ModPanelChoice[];
  onOpenModArtifact?: (id: string) => void;
  modPanels?: ModPanelChoice[];
  onOpenModPanel?: (id: string) => void;
}

/**
 * The + button's dropdown in a pane's tab strip: opens a new tab (thread, terminal, browser, file explorer, or the
 * New artefact picker page), splits the pane, or jumps to an open tab, artefact, or mod view in this thread.
 */
export function NewTabMenu({
  onNewThread,
  folders,
  onNewTerminal,
  onNewBrowser,
  onOpenExplorer,
  onOpenNewArtifact,
  onSplit,
  openTabs,
  onOpenTab,
  artifacts,
  onOpenArtifact,
  modArtifacts = [],
  onOpenModArtifact,
  modPanels = [],
  onOpenModPanel,
  triggerClassName,
}: NewTabMenuProps & {triggerClassName?: string}) {
  const createItems: ReactNode[] = [];

  if (onNewThread) {
    createItems.push(
      <DropdownMenuItem key="thread" onClick={onNewThread}>
        <ComposeIcon />
        <span>New thread</span>
        {NEW_THREAD_KEY && (
          <DropdownMenuShortcut>{NEW_THREAD_KEY}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>,
    );
  }

  if (onNewTerminal) {
    for (const [i, name] of (folders.length <= 1
      ? [null]
      : folders
    ).entries()) {
      createItems.push(
        <DropdownMenuItem
          key={`terminal:${i}`}
          onClick={() => onNewTerminal(i)}
        >
          <TerminalIcon />
          <span className="truncate">
            {name ? `New terminal in ${name}` : 'New terminal'}
          </span>
          {folders.length <= 1 && TERMINAL_KEY && (
            <DropdownMenuShortcut>{TERMINAL_KEY}</DropdownMenuShortcut>
          )}
        </DropdownMenuItem>,
      );
    }
  }

  if (onNewBrowser) {
    createItems.push(
      <DropdownMenuItem key="browser" onClick={onNewBrowser}>
        <ArtifactIcon kind="browser" />
        <span>New browser</span>
        {BROWSER_KEY && (
          <DropdownMenuShortcut>{BROWSER_KEY}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>,
    );
  }

  if (onOpenExplorer) {
    createItems.push(
      <DropdownMenuItem key="explorer" onClick={onOpenExplorer}>
        <ArtifactIcon kind="explorer" />
        <span>File explorer</span>
        {EXPLORER_KEY && (
          <DropdownMenuShortcut>{EXPLORER_KEY}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>,
    );
  }

  if (onOpenNewArtifact) {
    createItems.push(
      <DropdownMenuItem key="new-artifact" onClick={onOpenNewArtifact}>
        <LayersIcon />
        <span>New artefact</span>
        {NEW_TAB_KEY && (
          <DropdownMenuShortcut>{NEW_TAB_KEY}</DropdownMenuShortcut>
        )}
      </DropdownMenuItem>,
    );
  }

  const splitSection = onSplit ? (
    <DropdownMenuGroup key="split">
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <SquareSplitHorizontalIcon />
          <span>Split pane</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-44">
          <DropdownMenuItem onClick={() => onSplit('right')}>
            <PanelRightIcon />
            <span>Split right</span>
            {SPLIT_RIGHT_KEY && (
              <DropdownMenuShortcut>{SPLIT_RIGHT_KEY}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onSplit('bottom')}>
            <PanelBottomIcon />
            <span>Split down</span>
            {SPLIT_DOWN_KEY && (
              <DropdownMenuShortcut>{SPLIT_DOWN_KEY}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onSplit('left')}>
            <PanelLeftIcon />
            <span>Split left</span>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => onSplit('top')}>
            <PanelTopIcon />
            <span>Split up</span>
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </DropdownMenuGroup>
  ) : null;

  const threadItems: ReactNode[] = [
    ...openTabs.map(t => (
      <DropdownMenuItem key={`tab:${t.id}`} onClick={() => onOpenTab(t.id)}>
        {t.kind === 'terminal' ? (
          <TerminalIcon />
        ) : (
          <ArtifactIcon kind={t.kind} />
        )}
        <span className="truncate">{t.title}</span>
        <span className={menuMetaClass}>
          {t.kind === 'terminal' ? 'Terminal' : ARTIFACT_KIND_LABEL[t.kind]}
        </span>
      </DropdownMenuItem>
    )),
    ...artifacts.map(a => (
      <DropdownMenuItem
        key={`artifact:${a.group}`}
        onClick={() => onOpenArtifact(a.group)}
      >
        <ArtifactIcon kind={a.kind} />
        <span className="truncate">{a.title}</span>
        <span className={menuMetaClass}>
          {artifactNote(a.kind, a.versions)}
        </span>
      </DropdownMenuItem>
    )),
  ];

  const modItems: ReactNode[] = [
    ...(onOpenModArtifact
      ? modArtifacts.map(a => (
          <DropdownMenuItem
            key={`mod-artifact:${a.id}`}
            onClick={() => onOpenModArtifact(a.id)}
          >
            {a.icon}
            <span className="truncate">{a.title}</span>
            <span className={menuMetaClass}>{a.modName}</span>
          </DropdownMenuItem>
        ))
      : []),
    ...(onOpenModPanel
      ? modPanels.map(p => (
          <DropdownMenuItem
            key={`mod-panel:${p.id}`}
            onClick={() => onOpenModPanel(p.id)}
          >
            {p.icon}
            <span className="truncate">{p.title}</span>
            <span className={menuMetaClass}>{p.modName}</span>
          </DropdownMenuItem>
        ))
      : []),
  ];

  const sections: {key: string; node: ReactNode}[] = [];

  if (createItems.length > 0) {
    sections.push({
      key: 'create',
      node: <DropdownMenuGroup>{createItems}</DropdownMenuGroup>,
    });
  }

  if (splitSection) {
    sections.push({key: 'split', node: splitSection});
  }

  if (threadItems.length > 0) {
    sections.push({
      key: 'thread',
      node: (
        <DropdownMenuGroup>
          <DropdownMenuLabel>In this thread</DropdownMenuLabel>
          {threadItems}
        </DropdownMenuGroup>
      ),
    });
  }

  if (modItems.length > 0) {
    sections.push({
      key: 'mods',
      node: (
        <DropdownMenuGroup>
          <DropdownMenuLabel>From mods</DropdownMenuLabel>
          {modItems}
        </DropdownMenuGroup>
      ),
    });
  }

  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <button
                  type="button"
                  aria-label="New tab"
                  className={cn(
                    'grid w-9 shrink-0 cursor-pointer place-items-center text-muted-ink outline-none transition-colors duration-(--duration-fast) hover:bg-floor-hover hover:text-ink focus-visible:bg-floor-hover data-popup-open:bg-selected data-popup-open:text-ink',
                    triggerClassName,
                  )}
                />
              }
            />
          }
        >
          <PlusIcon size={14} />
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          New tab
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={6}
        className="min-w-56"
      >
        {sections.map((section, i) => (
          <Fragment key={section.key}>
            {i > 0 && <DropdownMenuSeparator />}
            {section.node}
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function artifactNote(kind: ArtifactKind, versions: number): string {
  const base = ARTIFACT_KIND_LABEL[kind];

  return versions > 1 ? `${base} · ${versions}` : base;
}
