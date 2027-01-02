import {Combobox} from '@base-ui/react/combobox';
import {CheckIcon, ChevronDownIcon, LayersIcon, SearchIcon} from 'lucide-react';
import {useMemo, useState} from 'react';

import {FolderIcon} from '@/components/icons';
import {ComboboxRoot} from '@/components/ui/combobox';
import {
  menuCheckClass,
  menuSearchClass,
  menuSearchInputClass,
} from '@/components/ui/menu-styles';
import {
  selectItemClass,
  selectListClass,
  selectPopupClass,
} from '@/components/ui/select';
import {cn} from '@/lib/utils';

interface Item {
  value: string;
  label: string;
  description?: string;
}

/** Picking it clears the others: no workspace picked means every one. */
const ALL: Item = {
  value: '',
  label: 'All workspaces',
  description: 'Every sidebar, now and later.',
};

/** The picker's label: every workspace, a name or two, or two names and how many more. */
function workspacesLabel(names: readonly string[]): string {
  if (names.length === 0) return ALL.label;
  if (names.length <= 2) return names.join(', ');

  return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
}

/**
 * Which workspaces' sidebars list a bot, as one searchable list that keeps open while you tick several. Picked ones
 * lead the list when it opens, so a choice far down a long list isn't hidden.
 */
export function BotWorkspacesPicker({
  workspaces,
  value,
  onChange,
}: {
  /** The user's workspaces (not bots' own places). */
  workspaces: readonly {id: string; name: string}[];
  /** The picked workspaces, by id; empty for every workspace. */
  value: readonly string[];
  onChange: (ids: string[]) => void;
}) {
  // Frozen while the list is open, so a row doesn't jump away from the pointer when it's ticked.
  const [lead, setLead] = useState<readonly string[]>(value);

  const items = useMemo(() => {
    const all = workspaces.map(w => ({value: w.id, label: w.name}));

    return [
      ALL,
      ...all.filter(i => lead.includes(i.value)),
      ...all.filter(i => !lead.includes(i.value)),
    ];
  }, [workspaces, lead]);

  const picked = useMemo(
    () => items.filter(i => i.value && value.includes(i.value)),
    [items, value],
  );

  return (
    <ComboboxRoot
      multiple
      items={items}
      value={picked.length ? picked : [ALL]}
      onOpenChange={open => open && setLead(value)}
      isItemEqualToValue={(a: Item, b: Item) => a.value === b.value}
      filter={(i: Item, query) =>
        i.label.toLowerCase().includes(query.trim().toLowerCase())
      }
      onValueChange={(next: Item[]) => {
        const wantsAll = next.some(i => i === ALL || i.value === '');
        if (wantsAll && picked.length) return onChange([]);
        onChange(next.flatMap(i => (i.value ? [i.value] : [])));
      }}
      autoHighlight
    >
      <Combobox.Trigger
        aria-label="Shows in"
        className="group/select-trigger inline-flex h-8 max-w-60 items-center gap-2 rounded-(--radius-control) bg-surface-card pr-2.5 pl-2 type-small font-medium text-ink transition-colors duration-(--duration-fast) outline-none hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-ring data-popup-open:bg-surface-strong"
      >
        <span className="min-w-0 flex-1 truncate text-left">
          {workspacesLabel(picked.map(i => i.label))}
        </span>
        <ChevronDownIcon
          size={14}
          className="shrink-0 text-muted-ink transition-transform duration-(--duration-fast) group-data-popup-open/select-trigger:rotate-180"
        />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          align="end"
          sideOffset={6}
          className="isolate z-50"
        >
          <Combobox.Popup
            aria-label="Workspaces"
            className={cn(selectPopupClass, 'flex max-h-80 w-64 flex-col')}
          >
            <div className={cn(menuSearchClass, 'shrink-0')}>
              <SearchIcon />
              <Combobox.Input
                placeholder="Search workspaces…"
                spellCheck={false}
                className={menuSearchInputClass}
              />
            </div>
            <Combobox.Empty className="px-3 py-6 text-center type-small text-muted-soft empty:hidden">
              No workspaces match.
            </Combobox.Empty>
            <Combobox.List
              className={cn(
                selectListClass,
                'min-h-0 overflow-y-auto empty:hidden',
              )}
            >
              {(item: Item) => (
                <Combobox.Item
                  key={item.value || 'all'}
                  value={item}
                  className={cn(
                    selectItemClass,
                    item.description && 'h-auto items-start py-1.5',
                  )}
                >
                  {item === ALL ? (
                    <LayersIcon size={14} />
                  ) : (
                    <FolderIcon size={14} />
                  )}
                  {item.description ? (
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{item.label}</span>
                      <span className="type-caption text-muted-ink">
                        {item.description}
                      </span>
                    </span>
                  ) : (
                    <span className="min-w-0 flex-1 truncate">
                      {item.label}
                    </span>
                  )}
                  <Combobox.ItemIndicator className={menuCheckClass}>
                    <CheckIcon />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </ComboboxRoot>
  );
}
