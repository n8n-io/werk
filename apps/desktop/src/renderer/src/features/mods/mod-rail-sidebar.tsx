import type {
  ModRailContribution,
  ModRailNav,
  ModRailNavItem,
  ModRenderContext,
  ModUiTone,
} from '@n8n-werk/protocol/host-api/mods';
import {ChevronDown, ChevronRight, Search} from 'lucide-react';
import {createElement, useMemo, useState} from 'react';

import {host} from '@/lib/host';
import {showNotice} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {modPresses} from './mod-presses';
import {ModSlotRenderer} from './mod-slot-renderer';
import {modIcon} from './use-mod-ui';

const TONE_DOT: Record<ModUiTone, string> = {
  neutral: 'bg-muted/60',
  good: 'bg-success-ink',
  warn: 'bg-warning-ink',
  bad: 'bg-error-ink',
};

const TONE_BADGE: Record<ModUiTone, string> = {
  neutral: 'bg-surface-card text-muted-ink',
  good: 'bg-success-soft text-success-ink',
  warn: 'bg-warning-soft text-warning-ink',
  bad: 'bg-error-soft text-error-ink',
};

function matchesQuery(item: ModRailNavItem, q: string): boolean {
  if (!q) return true;
  if (item.label.toLowerCase().includes(q)) return true;
  if (item.subtitle?.toLowerCase().includes(q)) return true;

  return Boolean(item.children?.some(c => matchesQuery(c, q)));
}

function invokeItemRpc(
  modId: string,
  modName: string,
  rpcMethod: string,
  rpcPayload: unknown,
) {
  void modPresses
    .during(press =>
      host.modsRpc({id: modId, method: rpcMethod, payload: rpcPayload, press}),
    )
    .catch((err: unknown) => {
      showNotice({
        tone: 'error',
        title: `${modName}: action failed`,
        lines: [err instanceof Error ? err.message : String(err)],
      });
    });
}

function NavItemRow({
  modId,
  modName,
  item,
  depth,
  query,
  collapsedMap,
  toggleCollapse,
}: {
  modId: string;
  modName: string;
  item: ModRailNavItem;
  depth: number;
  query: string;
  collapsedMap: Record<string, boolean>;
  toggleCollapse: (id: string, currentlyCollapsed: boolean) => void;
}) {
  const hasChildren = Boolean(item.children?.length);
  const isCollapsed =
    !query && (collapsedMap[item.id] ?? Boolean(item.collapsed)) && hasChildren;

  const iconEl = item.icon
    ? createElement(modIcon(item.icon), {
        className: 'size-3.5 shrink-0 text-muted-ink',
      })
    : null;

  const visibleChildren = useMemo(
    () => (item.children ?? []).filter(c => matchesQuery(c, query)),
    [item.children, query],
  );

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (item.rpcMethod) {
            invokeItemRpc(modId, modName, item.rpcMethod, item.rpcPayload);
          } else if (hasChildren && item.collapsible !== false) {
            toggleCollapse(item.id, isCollapsed);
          }
        }}
        style={{paddingLeft: `${8 + depth * 14}px`}}
        className={cn(
          'group flex w-full items-center gap-2 rounded-md py-1.5 pr-2 text-left text-[13px] transition-colors',
          item.active
            ? 'bg-surface-soft font-medium text-ink'
            : 'text-ink/85 hover:bg-floor-hover hover:text-ink',
        )}
      >
        {hasChildren && item.collapsible !== false ? (
          <span
            role="presentation"
            onClick={e => {
              e.stopPropagation();
              toggleCollapse(item.id, isCollapsed);
            }}
            className="flex size-4 shrink-0 items-center justify-center rounded text-muted-ink hover:text-ink"
          >
            {isCollapsed ? (
              <ChevronRight className="size-3.5" />
            ) : (
              <ChevronDown className="size-3.5" />
            )}
          </span>
        ) : iconEl ? (
          iconEl
        ) : item.tone ? (
          <span
            className={cn('size-2 shrink-0 rounded-full', TONE_DOT[item.tone])}
          />
        ) : null}

        <span className="min-w-0 flex-1 truncate">
          <span className="block truncate">{item.label}</span>
          {item.subtitle ? (
            <span className="block truncate text-[11px] text-muted-ink">
              {item.subtitle}
            </span>
          ) : null}
        </span>

        {item.badge !== undefined ? (
          <span
            className={cn(
              'shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium leading-none',
              TONE_BADGE[item.tone ?? 'neutral'],
            )}
          >
            {item.badge}
          </span>
        ) : null}
      </button>

      {hasChildren && !isCollapsed && visibleChildren.length > 0 ? (
        <div className="mt-0.5 space-y-0.5">
          {visibleChildren.map(child => (
            <NavItemRow
              key={child.id}
              modId={modId}
              modName={modName}
              item={child}
              depth={depth + 1}
              query={query}
              collapsedMap={collapsedMap}
              toggleCollapse={toggleCollapse}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function DeclarativeRailNav({
  modId,
  modName,
  nav,
}: {
  modId: string;
  modName: string;
  nav: ModRailNav;
}) {
  const [query, setQuery] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({});

  const [collapsedItems, setCollapsedItems] = useState<Record<string, boolean>>(
    {},
  );

  const normalizedQuery = query.trim().toLowerCase();

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {(nav.searchPlaceholder || nav.headerActions?.length) && (
        <div className="flex items-center gap-1.5 px-2.5 pb-2 pt-1">
          {nav.searchPlaceholder ? (
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-ink" />
              <input
                dir="auto"
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder={nav.searchPlaceholder}
                aria-label={nav.searchPlaceholder}
                className="h-7 w-full rounded-md border border-hairline bg-surface pl-7 pr-2 text-xs text-ink placeholder:text-muted-ink focus:border-primary focus:outline-none"
              />
            </div>
          ) : (
            <div className="flex-1" />
          )}

          {nav.headerActions?.map(action => {
            const iconEl = action.icon
              ? createElement(modIcon(action.icon), {className: 'size-3.5'})
              : null;

            return (
              <button
                key={action.id}
                type="button"
                title={action.detail ?? action.label}
                aria-label={action.label}
                onClick={() =>
                  invokeItemRpc(
                    modId,
                    modName,
                    action.rpcMethod,
                    action.rpcPayload,
                  )
                }
                className="flex h-7 items-center gap-1 rounded-md border border-hairline bg-surface px-2 text-xs text-ink/85 hover:bg-floor-hover hover:text-ink"
              >
                {iconEl}
                {!iconEl ? <span>{action.label}</span> : null}
              </button>
            );
          })}
        </div>
      )}

      <div className="flex-1 space-y-3 overflow-y-auto px-2 pb-4">
        {nav.sections.map(section => {
          const items = section.items.filter(it =>
            matchesQuery(it, normalizedQuery),
          );

          if (normalizedQuery && items.length === 0) return null;

          const isCollapsed =
            !normalizedQuery &&
            (collapsedSections[section.id] ?? Boolean(section.collapsed));

          return (
            <div key={section.id}>
              {section.label ? (
                <button
                  type="button"
                  disabled={!section.collapsible}
                  onClick={() => {
                    if (!section.collapsible) return;
                    setCollapsedSections(prev => ({
                      ...prev,
                      [section.id]: !isCollapsed,
                    }));
                  }}
                  className={cn(
                    'mb-1 flex w-full items-center gap-1 px-2 text-[11px] font-medium uppercase tracking-wider text-muted-ink',
                    section.collapsible && 'cursor-pointer hover:text-ink',
                  )}
                >
                  {section.collapsible ? (
                    isCollapsed ? (
                      <ChevronRight className="size-3" />
                    ) : (
                      <ChevronDown className="size-3" />
                    )
                  ) : null}
                  <span className="truncate">{section.label}</span>
                </button>
              ) : null}

              {!isCollapsed ? (
                <div className="space-y-0.5">
                  {items.map(item => (
                    <NavItemRow
                      key={item.id}
                      modId={modId}
                      modName={modName}
                      item={item}
                      depth={0}
                      query={normalizedQuery}
                      collapsedMap={collapsedItems}
                      toggleCollapse={(id, currentlyCollapsed) =>
                        setCollapsedItems(prev => ({
                          ...prev,
                          [id]: !currentlyCollapsed,
                        }))
                      }
                    />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Renders a full-page mod's left sidebar inside Werk's native `railNav` slot.
 * Supports both declarative native navigation and custom ViewSpec/HTML sidebars.
 */
export function ModRailSidebar({
  page,
  context,
}: {
  page: ModRailContribution;
  context?: ModRenderContext;
}) {
  const sidebar = page.leftSidebar;
  if (!sidebar) return null;

  if (sidebar.mode === 'nav') {
    return (
      <DeclarativeRailNav
        modId={page.modId}
        modName={page.modName}
        nav={sidebar.nav}
      />
    );
  }

  return (
    <ModSlotRenderer
      modId={page.modId}
      kind="rail-sidebar"
      slotId={page.id}
      title={sidebar.title ?? page.title}
      context={context}
      className="h-full"
    />
  );
}
