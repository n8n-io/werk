import {
  ARTIFACT_KIND_LABEL,
  type ArtifactKind,
} from '@n8n-werk/protocol/host-api/artifacts';
import {
  AppWindowIcon,
  LayersIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PanelTopIcon,
  SlidersHorizontalIcon,
  SquareSplitHorizontalIcon,
} from 'lucide-react';
import {Fragment, type ReactElement, type ReactNode} from 'react';

import {PlusIcon, TerminalIcon} from '@/components/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {ArtifactIcon} from '@/features/artifacts';
import type {Edge} from '@/features/panes';
import {
  DEFAULT_NEW_TAB_PLACEMENTS,
  isNewTabPlacement,
  type NewTabItemKind,
  type NewTabPlacement,
  type NewTabPlacements,
} from '@/lib/new-tab-placement';
import {shortcutHint} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import type {
  ArtifactChoice,
  ModPanelChoice,
  OpenTabChoice,
} from './new-artifact-page';

const NEW_TAB_KEY = shortcutHint('new-tab');
const TERMINAL_KEY = shortcutHint('toggle-terminal');
const BROWSER_KEY = shortcutHint('new-browser');
const EXPLORER_KEY = shortcutHint('panel-files');
const SPLIT_RIGHT_KEY = shortcutHint('split-right');
const SPLIT_DOWN_KEY = shortcutHint('split-down');

interface PlacementOption {
  value: NewTabPlacement;
  label: string;
  icon: ReactNode;
}

const TAB_OPTION: PlacementOption = {
  value: 'tab',
  label: 'Current pane',
  icon: <AppWindowIcon />,
};

const PLACEMENT_OPTIONS: readonly PlacementOption[] = [
  TAB_OPTION,
  {value: 'right', label: 'Split right', icon: <PanelRightIcon />},
  {value: 'bottom', label: 'Split down', icon: <PanelBottomIcon />},
  {value: 'left', label: 'Split left', icon: <PanelLeftIcon />},
  {value: 'top', label: 'Split up', icon: <PanelTopIcon />},
];

function placementOption(placement: NewTabPlacement): PlacementOption {
  return (
    PLACEMENT_OPTIONS.find(option => option.value === placement) ?? TAB_OPTION
  );
}

function CreateRowMeta({
  canSplit,
  placement,
  shortcut,
}: {
  canSplit: boolean;
  placement: NewTabPlacement;
  shortcut?: string;
}) {
  const showGlyph = canSplit && placement !== 'tab';
  if (!showGlyph && !shortcut) return null;
  const option = showGlyph ? placementOption(placement) : null;

  return (
    <span className="ml-auto flex shrink-0 items-center gap-2">
      {option && (
        <span
          title={`Opens in: ${option.label}`}
          aria-label={`Default: ${option.label}`}
          className="inline-flex shrink-0 items-center text-muted-soft/80 [&_svg]:size-3!"
        >
          {option.icon}
        </span>
      )}
      {shortcut && (
        <DropdownMenuShortcut className="ml-0">{shortcut}</DropdownMenuShortcut>
      )}
    </span>
  );
}

interface ConfigurableItem {
  kind: NewTabItemKind;
  label: string;
  icon: ReactNode;
}

function DefaultPlacementSub({
  items,
  placements,
  onSetPlacement,
}: {
  items: readonly ConfigurableItem[];
  placements: NewTabPlacements;
  onSetPlacement: (kind: NewTabItemKind, placement: NewTabPlacement) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger icon={<SlidersHorizontalIcon />}>
        <span>Default placement</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="min-w-52">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Open each item in</DropdownMenuLabel>
          {items.map(item => {
            const current = placements[item.kind];
            const currentOption = placementOption(current);

            return (
              <DropdownMenuSub key={item.kind}>
                <DropdownMenuSubTrigger
                  className="[&>svg:last-child]:ml-1!"
                  icon={item.icon}
                  rightContent={currentOption.label}
                >
                  <span className="truncate">{item.label}</span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="min-w-44">
                  <DropdownMenuRadioGroup
                    value={current}
                    onValueChange={value => {
                      if (isNewTabPlacement(value)) {
                        onSetPlacement(item.kind, value);
                      }
                    }}
                  >
                    {PLACEMENT_OPTIONS.map(option => (
                      <DropdownMenuRadioItem
                        key={option.value}
                        value={option.value}
                        closeOnClick={false}
                        icon={option.icon}
                      >
                        <span>{option.label}</span>
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export interface NewTabMenuProps {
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
  /** Remembered default open placement per create item. */
  placements?: NewTabPlacements;
  /** Updates the remembered default open placement for one create item. */
  onSetPlacement?: (kind: NewTabItemKind, placement: NewTabPlacement) => void;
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
 * The + button's dropdown in a pane's tab strip: opens a new tab (terminal, browser, file explorer, or the New
 * artefact picker page), splits the pane, configures default open placement, or jumps to an open tab, artefact, or mod
 * view in this thread.
 */
export function NewTabMenu({
  folders,
  onNewTerminal,
  onNewBrowser,
  onOpenExplorer,
  onOpenNewArtifact,
  onSplit,
  placements = DEFAULT_NEW_TAB_PLACEMENTS,
  onSetPlacement,
  openTabs,
  onOpenTab,
  artifacts,
  onOpenArtifact,
  modArtifacts = [],
  onOpenModArtifact,
  modPanels = [],
  onOpenModPanel,
  triggerClassName,
}: NewTabMenuProps & {triggerClassName?: string}): ReactElement {
  const canSplit = Boolean(onSplit);
  const createItems: ReactNode[] = [];
  const configurableItems: ConfigurableItem[] = [];

  if (onNewTerminal) {
    configurableItems.push({
      kind: 'terminal',
      label: 'Terminal',
      icon: <TerminalIcon />,
    });

    for (const [i, name] of (folders.length <= 1
      ? [null]
      : folders
    ).entries()) {
      createItems.push(
        <DropdownMenuItem
          key={`terminal:${i}`}
          icon={<TerminalIcon />}
          rightContent={
            <CreateRowMeta
              canSplit={canSplit}
              placement={placements.terminal}
              shortcut={folders.length <= 1 ? TERMINAL_KEY : undefined}
            />
          }
          onClick={() => onNewTerminal(i)}
        >
          <span className="truncate">
            {name ? `New terminal in ${name}` : 'New terminal'}
          </span>
        </DropdownMenuItem>,
      );
    }
  }

  if (onNewBrowser) {
    configurableItems.push({
      kind: 'browser',
      label: 'Browser',
      icon: <ArtifactIcon kind="browser" />,
    });

    createItems.push(
      <DropdownMenuItem
        key="browser"
        icon={<ArtifactIcon kind="browser" />}
        rightContent={
          <CreateRowMeta
            canSplit={canSplit}
            placement={placements.browser}
            shortcut={BROWSER_KEY}
          />
        }
        onClick={onNewBrowser}
      >
        <span>New browser</span>
      </DropdownMenuItem>,
    );
  }

  if (onOpenExplorer) {
    configurableItems.push({
      kind: 'explorer',
      label: 'File explorer',
      icon: <ArtifactIcon kind="explorer" />,
    });

    createItems.push(
      <DropdownMenuItem
        key="explorer"
        icon={<ArtifactIcon kind="explorer" />}
        rightContent={
          <CreateRowMeta
            canSplit={canSplit}
            placement={placements.explorer}
            shortcut={EXPLORER_KEY}
          />
        }
        onClick={onOpenExplorer}
      >
        <span>File explorer</span>
      </DropdownMenuItem>,
    );
  }

  if (onOpenNewArtifact) {
    configurableItems.push({
      kind: 'artifact',
      label: 'Artefact',
      icon: <LayersIcon />,
    });

    createItems.push(
      <DropdownMenuItem
        key="new-artifact"
        icon={<LayersIcon />}
        rightContent={
          <CreateRowMeta
            canSplit={canSplit}
            placement={placements.artifact}
            shortcut={NEW_TAB_KEY}
          />
        }
        onClick={onOpenNewArtifact}
      >
        <span>New artefact</span>
      </DropdownMenuItem>,
    );
  }

  const splitSection = onSplit ? (
    <DropdownMenuGroup key="split">
      <DropdownMenuSub>
        <DropdownMenuSubTrigger icon={<SquareSplitHorizontalIcon />}>
          <span>Split pane</span>
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="min-w-44">
          <DropdownMenuItem
            icon={<PanelRightIcon />}
            rightContent={
              SPLIT_RIGHT_KEY && (
                <DropdownMenuShortcut>{SPLIT_RIGHT_KEY}</DropdownMenuShortcut>
              )
            }
            onClick={() => onSplit('right')}
          >
            <span>Split right</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<PanelBottomIcon />}
            rightContent={
              SPLIT_DOWN_KEY && (
                <DropdownMenuShortcut>{SPLIT_DOWN_KEY}</DropdownMenuShortcut>
              )
            }
            onClick={() => onSplit('bottom')}
          >
            <span>Split down</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<PanelLeftIcon />}
            onClick={() => onSplit('left')}
          >
            <span>Split left</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            icon={<PanelTopIcon />}
            onClick={() => onSplit('top')}
          >
            <span>Split up</span>
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      {onSetPlacement && configurableItems.length > 0 && (
        <DefaultPlacementSub
          items={configurableItems}
          placements={placements}
          onSetPlacement={onSetPlacement}
        />
      )}
    </DropdownMenuGroup>
  ) : null;

  const threadItems: ReactNode[] = [
    ...openTabs.map(t => (
      <DropdownMenuItem
        key={`tab:${t.id}`}
        icon={
          t.kind === 'terminal' ? (
            <TerminalIcon />
          ) : (
            <ArtifactIcon kind={t.kind} />
          )
        }
        rightContent={
          t.kind === 'terminal' ? 'Terminal' : ARTIFACT_KIND_LABEL[t.kind]
        }
        onClick={() => onOpenTab(t.id)}
      >
        <span className="truncate">{t.title}</span>
      </DropdownMenuItem>
    )),
    ...artifacts.map(a => (
      <DropdownMenuItem
        key={`artifact:${a.group}`}
        icon={<ArtifactIcon kind={a.kind} />}
        rightContent={artifactNote(a.kind, a.versions)}
        onClick={() => onOpenArtifact(a.group)}
      >
        <span className="truncate">{a.title}</span>
      </DropdownMenuItem>
    )),
  ];

  const modItems: ReactNode[] = [
    ...(onOpenModArtifact
      ? modArtifacts.map(a => (
          <DropdownMenuItem
            key={`mod-artifact:${a.id}`}
            icon={a.icon}
            rightContent={a.modName}
            onClick={() => onOpenModArtifact(a.id)}
          >
            <span className="truncate">{a.title}</span>
          </DropdownMenuItem>
        ))
      : []),
    ...(onOpenModPanel
      ? modPanels.map(p => (
          <DropdownMenuItem
            key={`mod-panel:${p.id}`}
            icon={p.icon}
            rightContent={p.modName}
            onClick={() => onOpenModPanel(p.id)}
          >
            <span className="truncate">{p.title}</span>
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
