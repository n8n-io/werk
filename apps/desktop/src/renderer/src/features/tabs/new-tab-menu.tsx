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
import {
  DEFAULT_NEW_TAB_PLACEMENTS,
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
      <DropdownMenuSubTrigger>
        <SlidersHorizontalIcon />
        <span>Default placement</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-64 p-1.5">
        <DropdownMenuLabel className="px-1.5 pt-1 pb-1.5">
          Open each item in
        </DropdownMenuLabel>
        <div className="flex flex-col gap-0.5">
          {items.map(item => {
            const current = placements[item.kind];

            return (
              <div
                key={item.kind}
                className="flex h-7.5 items-center gap-2 rounded-(--radius-xs) px-1.5 type-small text-body-strong [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-ink"
              >
                {item.icon}
                <span className="truncate">{item.label}</span>
                <fieldset
                  aria-label={`${item.label} default placement`}
                  className="m-0 ml-auto flex items-center gap-0.5 rounded-(--radius-xs) border-0 bg-surface-card p-0.5"
                >
                  {PLACEMENT_OPTIONS.map(option => {
                    const active = current === option.value;

                    return (
                      <button
                        key={option.value}
                        type="button"
                        title={option.label}
                        aria-label={`${item.label}: ${option.label}`}
                        aria-pressed={active}
                        onClick={() => onSetPlacement(item.kind, option.value)}
                        className={cn(
                          'grid size-5 cursor-pointer place-items-center rounded-(--radius-xs) outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring [&_svg]:size-3!',
                          active
                            ? 'bg-selected text-ink [&_svg]:text-ink!'
                            : 'text-muted-soft hover:bg-floor-hover hover:text-ink [&_svg]:text-muted-soft! hover:[&_svg]:text-ink!',
                        )}
                      >
                        {option.icon}
                      </button>
                    );
                  })}
                </fieldset>
              </div>
            );
          })}
        </div>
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
          onClick={() => onNewTerminal(i)}
        >
          <TerminalIcon />
          <span className="truncate">
            {name ? `New terminal in ${name}` : 'New terminal'}
          </span>
          <CreateRowMeta
            canSplit={canSplit}
            placement={placements.terminal}
            shortcut={folders.length <= 1 ? TERMINAL_KEY : undefined}
          />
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
      <DropdownMenuItem key="browser" onClick={onNewBrowser}>
        <ArtifactIcon kind="browser" />
        <span>New browser</span>
        <CreateRowMeta
          canSplit={canSplit}
          placement={placements.browser}
          shortcut={BROWSER_KEY}
        />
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
      <DropdownMenuItem key="explorer" onClick={onOpenExplorer}>
        <ArtifactIcon kind="explorer" />
        <span>File explorer</span>
        <CreateRowMeta
          canSplit={canSplit}
          placement={placements.explorer}
          shortcut={EXPLORER_KEY}
        />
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
      <DropdownMenuItem key="new-artifact" onClick={onOpenNewArtifact}>
        <LayersIcon />
        <span>New artefact</span>
        <CreateRowMeta
          canSplit={canSplit}
          placement={placements.artifact}
          shortcut={NEW_TAB_KEY}
        />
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
