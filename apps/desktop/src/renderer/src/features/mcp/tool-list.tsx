import {
  ChevronDownIcon,
  EyeIcon,
  PencilLineIcon,
  SearchIcon,
  Trash2Icon,
  WrenchIcon,
  XIcon,
} from 'lucide-react';
import {useMemo, useState} from 'react';

import {cn} from '@/lib/utils';

import {
  filterTools,
  groupTools,
  type NamedTool,
  type ToolKind,
  toolKind,
} from './tool-groups';

/** How many tools fit on the page before the catalog needs search, groups, and its own scroll. */
const BROWSE_AT = 8;

/** A server's tools as a directory: grouped, and searchable once the list gets long. */
export function ToolList({
  tools,
  className,
}: {
  tools: NamedTool[];
  className?: string;
}) {
  const [query, setQuery] = useState('');
  const [groupId, setGroupId] = useState<string | null>(null);
  const [openName, setOpenName] = useState<string | null>(null);

  const browse = tools.length > BROWSE_AT;
  const groups = useMemo(() => groupTools(tools), [tools]);
  const grouped = groups.length > 1;
  const active =
    browse && grouped && groupId && groups.some(group => group.id === groupId)
      ? groupId
      : null;

  const pool = active
    ? (groups.find(group => group.id === active)?.tools ?? tools)
    : tools;

  const shown = useMemo(
    () => filterTools(pool, browse ? query : ''),
    [pool, query, browse],
  );

  const facets = useMemo(
    () =>
      browse && grouped
        ? groups.map(group => ({
            ...group,
            count: filterTools(group.tools, query).length,
          }))
        : [],
    [browse, grouped, groups, query],
  );

  const sectioned = grouped && !active && !query.trim();
  const activeLabel = groups.find(group => group.id === active)?.label;
  const toggle = (name: string) =>
    setOpenName(current => (current === name ? null : name));

  return (
    <div
      className={cn(
        'min-w-0 overflow-hidden rounded-(--radius-control) border border-hairline-soft bg-surface-soft',
        className,
      )}
    >
      {browse && (
        <div className="flex flex-col gap-2 border-b border-hairline-soft p-2">
          <label className="flex h-8 items-center gap-2 rounded-(--radius-xs) bg-surface px-2.5 ring-1 ring-hairline-soft focus-within:ring-hairline">
            <SearchIcon size={13} className="shrink-0 text-muted-ink" />
            <input
              dir="auto"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  setQuery('');
                }
              }}
              placeholder={`Search ${tools.length} tools`}
              aria-label="Search tools"
              spellCheck={false}
              autoComplete="off"
              className="min-w-0 flex-1 bg-transparent type-small text-ink outline-none placeholder:text-muted-soft"
            />
            {query && (
              <>
                <span className="shrink-0 type-caption text-muted-ink tabular-nums [--text-caption-size:11px]">
                  {shown.length} found
                </span>
                <button
                  type="button"
                  className="-mr-1 inline-flex size-5 items-center justify-center rounded-full text-muted-ink hover:bg-floor-hover hover:text-ink"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                >
                  <XIcon size={12} />
                </button>
              </>
            )}
          </label>

          {facets.length > 0 && (
            <div
              className="-mx-2 flex gap-1 overflow-x-auto px-2 [mask-image:linear-gradient(to_right,transparent,black_8px,black_calc(100%-40px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              role="toolbar"
              aria-label="Tool groups"
            >
              <GroupChip
                label="All"
                count={facets.reduce((sum, facet) => sum + facet.count, 0)}
                pressed={active === null}
                onClick={() => setGroupId(null)}
              />
              {facets.map(facet => (
                <GroupChip
                  key={facet.id}
                  label={facet.label}
                  count={facet.count}
                  pressed={active === facet.id}
                  onClick={() =>
                    setGroupId(active === facet.id ? null : facet.id)
                  }
                />
              ))}
              <span className="w-8 shrink-0" aria-hidden />
            </div>
          )}
        </div>
      )}

      <div
        className={cn(
          'p-1',
          browse && 'max-h-96 overflow-y-auto overscroll-contain',
        )}
      >
        {shown.length === 0 ? (
          <p className="px-3 py-8 text-center type-small text-muted-ink">
            {activeLabel
              ? `No ${activeLabel.toLowerCase()} tools match “${query.trim()}”.`
              : `No tools match “${query.trim()}”.`}
          </p>
        ) : sectioned ? (
          groups.map(group => (
            <section key={group.id} className="[&+&]:mt-1">
              <h3 className="sticky -top-1 z-10 flex items-center gap-1.5 bg-surface-soft px-2 pt-2.5 pb-1">
                <span className="type-caption font-medium text-body [--text-caption-size:11.5px]">
                  {group.label}
                </span>
                <span className="type-caption text-muted-soft tabular-nums [--text-caption-size:11px]">
                  {group.tools.length}
                </span>
              </h3>
              <ul className="flex flex-col">
                {group.tools.map(tool => (
                  <ToolRow
                    key={tool.name}
                    tool={tool}
                    open={openName === tool.name}
                    onToggle={() => toggle(tool.name)}
                  />
                ))}
              </ul>
            </section>
          ))
        ) : (
          <ul className="flex flex-col">
            {shown.map(tool => (
              <ToolRow
                key={tool.name}
                tool={tool}
                open={openName === tool.name}
                onToggle={() => toggle(tool.name)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function GroupChip({
  label,
  count,
  pressed,
  onClick,
}: {
  label: string;
  count: number;
  pressed: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      disabled={count === 0 && !pressed}
      className={cn(
        'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-(--radius-chip) px-2.5 type-caption whitespace-nowrap ring-1 transition-colors duration-(--duration-fast) [--text-caption-size:11.5px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-40',
        pressed
          ? 'bg-ink text-surface ring-ink'
          : 'bg-surface text-body ring-hairline-soft hover:text-ink hover:ring-hairline',
      )}
    >
      {label}
      <span
        className={cn(
          'tabular-nums',
          pressed ? 'opacity-60' : 'text-muted-soft',
        )}
      >
        {count}
      </span>
    </button>
  );
}

const KIND: Record<
  ToolKind | 'other',
  {icon: typeof EyeIcon; label: string; className: string}
> = {
  read: {icon: EyeIcon, label: 'Reads', className: 'text-muted-ink'},
  write: {
    icon: PencilLineIcon,
    label: 'Makes changes',
    className: 'text-syntax-function',
  },
  remove: {
    icon: Trash2Icon,
    label: 'Deletes or stops things',
    className: 'text-error-ink',
  },
  other: {icon: WrenchIcon, label: 'Tool', className: 'text-muted-soft'},
};

function ToolRow({
  tool,
  open,
  onToggle,
}: {
  tool: NamedTool;
  open: boolean;
  onToggle: () => void;
}) {
  const description = tool.description?.trim();
  const kind = KIND[toolKind(tool.name) ?? 'other'];
  const Icon = kind.icon;

  const body = (
    <>
      <span
        className={cn(
          'mt-px inline-flex size-6 shrink-0 items-center justify-center rounded-(--radius-xs) bg-surface',
          kind.className,
        )}
        title={kind.label}
      >
        <Icon size={12} strokeWidth={2.25} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-mono text-[12px] leading-5 text-ink">
          {tool.name}
        </span>
        {description && (
          <span
            className={cn(
              'type-caption text-muted-ink [--text-caption-size:11.5px]',
              open
                ? 'leading-relaxed whitespace-pre-wrap break-words text-body'
                : 'line-clamp-1',
            )}
          >
            {description}
          </span>
        )}
      </span>
    </>
  );

  if (!description) {
    return (
      <li className="flex items-start gap-2.5 rounded-(--radius-xs) px-2 py-1.5">
        {body}
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        className={cn(
          'group flex w-full items-start gap-2.5 rounded-(--radius-xs) px-2 py-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-floor-hover focus-visible:bg-floor-hover focus-visible:outline-none',
          open && 'bg-floor-hover',
        )}
        aria-expanded={open}
        onClick={onToggle}
      >
        {body}
        <ChevronDownIcon
          size={13}
          className={cn(
            'mt-1.5 shrink-0 text-muted-soft opacity-0 transition-[opacity,transform] duration-(--duration-fast) group-hover:opacity-100 [@media(hover:none)]:opacity-100',
            open && 'rotate-180 opacity-100',
          )}
        />
      </button>
    </li>
  );
}
