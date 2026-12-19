import type {Place} from '@n8n-loop/protocol/host-api/inputs';
import type {ListeningPort} from '@n8n-loop/protocol/host-api/ports';
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  LayersIcon,
  ListIcon,
  RefreshCwIcon,
  SearchIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import {type ReactElement, useMemo, useState} from 'react';

import {
  PanelAction,
  PanelEmpty,
  PanelHeader,
  PanelSubTabs,
} from '@/components/panel-header';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArtifacts} from '@/features/artifacts/context';
import {type Edge, SplitContextSubmenu} from '@/features/panes';
import {local as localApi} from '@/lib/host';
import {cn} from '@/lib/utils';

import {PortDetailsDialog} from './port-details-dialog';
import {
  describePort,
  detailsJson,
  groupPortsByApp,
  matchesPortQuery,
  type PortGroup,
  portKey,
  urlFor,
} from './ports-pure';
import {usePorts} from './use-ports';

type PortsTab = 'mine' | 'other';

function CopyPortButton({port, label}: {port: ListeningPort; label?: string}) {
  const [copied, setCopied] = useState(false);
  const url = urlFor(port);

  return (
    <button
      type="button"
      title={`Copy ${url}`}
      aria-label={label ?? 'Copy address'}
      onClick={e => {
        e.stopPropagation();
        void navigator.clipboard.writeText(url);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      }}
      className={cn(
        'inline-flex cursor-pointer items-center justify-center gap-1 rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink',
        label ? 'px-2 py-1 text-[11px]' : 'size-6',
      )}
    >
      {copied ? (
        <CheckIcon size={12} className="text-diff-insert-ink" />
      ) : (
        <CopyIcon size={12} />
      )}
      {label && <span>{copied ? 'Copied' : label}</span>}
    </button>
  );
}

function PortContextMenu({
  port,
  onOpenUrl,
  onStop,
  onShowDetails,
  children,
}: {
  port: ListeningPort;
  onOpenUrl: (url: string, split?: Edge) => void;
  onStop: (port: ListeningPort) => void;
  onShowDetails: (port: ListeningPort) => void;
  children: ReactElement;
}) {
  const {canSplit} = useArtifacts();
  const url = urlFor(port);
  const canStop = port.ownedByPlace && port.pid !== null;

  return (
    <ContextMenu>
      <ContextMenuTrigger render={children} />
      <ContextMenuContent>
        <DropdownMenuItem onClick={() => onOpenUrl(url)}>
          Open in browser
        </DropdownMenuItem>
        {canSplit && (
          <SplitContextSubmenu onSplit={edge => onOpenUrl(url, edge)} />
        )}
        <DropdownMenuItem
          onClick={() => void navigator.clipboard.writeText(url)}
        >
          Copy address
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => void navigator.clipboard.writeText(detailsJson(port))}
        >
          Copy details
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => onShowDetails(port)}>
          Show details
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          variant="destructive"
          disabled={!canStop}
          onClick={() => onStop(port)}
        >
          Stop process
        </DropdownMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function ExpandedPortDetails({
  port,
  onOpenUrl,
  onStop,
}: {
  port: ListeningPort;
  onOpenUrl: (url: string, split?: Edge) => void;
  onStop?: (port: ListeningPort) => void;
}) {
  const url = urlFor(port);
  const canStop = Boolean(onStop && port.ownedByPlace && port.pid !== null);

  return (
    <div className="mx-1.5 mb-1.5 rounded-(--radius-sm) bg-surface px-2.5 py-2 text-[11px]">
      <div className="grid grid-cols-[58px_1fr] gap-x-2 gap-y-1">
        <span className="text-muted-soft">Address</span>
        <span className="font-mono text-ink">
          {port.bindAddress ?? '127.0.0.1'}:{port.port} ({port.protocol})
        </span>
        <span className="text-muted-soft">PID</span>
        <span className="font-mono text-ink">{port.pid ?? '-'}</span>
        <span className="text-muted-soft">Command</span>
        <span className="break-all font-mono text-[10.5px] text-muted-ink">
          {port.command ?? '-'}
        </span>
      </div>
      <div className="mt-2 flex items-center gap-1 border-t border-hairline-soft pt-1.5">
        <button
          type="button"
          onClick={e => {
            e.stopPropagation();
            onOpenUrl(url);
          }}
          className="inline-flex cursor-pointer items-center gap-1 rounded-(--radius-xs) bg-selected px-2 py-1 text-[11px] font-medium text-ink hover:bg-floor-hover"
        >
          <ExternalLinkIcon size={11} />
          Open
        </button>
        <CopyPortButton port={port} label="Copy URL" />
        {canStop && onStop && (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onStop(port);
            }}
            className="ml-auto inline-flex cursor-pointer items-center gap-1 rounded-(--radius-xs) px-2 py-1 text-[11px] text-destructive hover:bg-floor-hover"
          >
            <SquareIcon size={10} />
            Stop
          </button>
        )}
      </div>
    </div>
  );
}

function CheckoutPortRow({
  port,
  expanded,
  onToggle,
  onOpenUrl,
  onStop,
  onShowDetails,
}: {
  port: ListeningPort;
  expanded: boolean;
  onToggle: () => void;
  onOpenUrl: (url: string, split?: Edge) => void;
  onStop: (port: ListeningPort) => void;
  onShowDetails: (port: ListeningPort) => void;
}) {
  const info = describePort(port);
  const url = urlFor(port);
  const canStop = port.ownedByPlace && port.pid !== null;

  return (
    <div
      className={cn(
        'rounded-(--radius-sm) transition-colors',
        expanded ? 'bg-floor-hover' : 'hover:bg-floor-hover',
      )}
    >
      <PortContextMenu
        port={port}
        onOpenUrl={onOpenUrl}
        onStop={onStop}
        onShowDetails={onShowDetails}
      >
        <div className="group relative flex items-center px-2 py-1.5">
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
          >
            <span className="shrink-0 rounded-[4px] bg-selected px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-ink tabular-nums">
              :{port.port}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-[12.5px] font-medium text-ink">
                  {info.label}
                </span>
                {info.runtime !== info.label && (
                  <span className="shrink-0 text-[10.5px] text-muted-soft">
                    {info.runtime}
                  </span>
                )}
                {info.isExposed && (
                  <span
                    title={`Bound to ${port.bindAddress}`}
                    className="shrink-0 text-muted-soft"
                  >
                    <GlobeIcon size={10} />
                  </span>
                )}
              </div>
              {info.detail && (
                <div className="truncate font-mono text-[10.5px] text-muted-soft">
                  {info.detail}
                </div>
              )}
            </div>
          </button>
          {/* Drawn over the row's right end on hover, so the command gets the row's full width the rest of the time. */}
          <div className="pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 rounded-(--radius-xs) pl-1 opacity-0 transition-opacity [background:linear-gradient(var(--color-floor-hover),var(--color-floor-hover)),var(--color-canvas)] group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
            <button
              type="button"
              title={`Open ${url}`}
              aria-label="Open in browser"
              onClick={e => {
                e.stopPropagation();
                onOpenUrl(url);
              }}
              className="flex size-6 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink"
            >
              <ExternalLinkIcon size={12} />
            </button>
            <CopyPortButton port={port} />
            {canStop && (
              <button
                type="button"
                title="Stop process"
                aria-label="Stop process"
                onClick={e => {
                  e.stopPropagation();
                  onStop(port);
                }}
                className="flex size-6 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-destructive"
              >
                <SquareIcon size={11} />
              </button>
            )}
          </div>
        </div>
      </PortContextMenu>
      {expanded && (
        <ExpandedPortDetails
          port={port}
          onOpenUrl={onOpenUrl}
          onStop={onStop}
        />
      )}
    </div>
  );
}

function FlatOtherPortRow({
  port,
  expanded,
  onToggle,
  onOpenUrl,
  onStop,
  onShowDetails,
}: {
  port: ListeningPort;
  expanded: boolean;
  onToggle: () => void;
  onOpenUrl: (url: string, split?: Edge) => void;
  onStop: (port: ListeningPort) => void;
  onShowDetails: (port: ListeningPort) => void;
}) {
  const info = describePort(port);

  return (
    <div
      className={cn(
        'rounded-(--radius-sm) transition-colors',
        expanded ? 'bg-floor-hover' : 'hover:bg-floor-hover',
      )}
    >
      <PortContextMenu
        port={port}
        onOpenUrl={onOpenUrl}
        onStop={onStop}
        onShowDetails={onShowDetails}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          className="group flex w-full cursor-pointer items-center gap-2.5 px-2 py-1.5 text-left"
        >
          <span className="shrink-0 rounded-(--radius-xs) bg-surface px-1.5 py-0.5 font-mono text-[11.5px] font-semibold text-muted-ink tabular-nums">
            :{port.port}
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[12.5px] font-medium text-ink">
              {info.label}
            </div>
            {info.detail && (
              <div className="truncate font-mono text-[10.5px] text-muted-soft">
                {info.detail}
              </div>
            )}
          </div>
        </button>
      </PortContextMenu>
      {expanded && <ExpandedPortDetails port={port} onOpenUrl={onOpenUrl} />}
    </div>
  );
}

function GroupedOtherSection({
  groups,
  expandedKey,
  onToggleExpanded,
  onOpenUrl,
  onStop,
  onShowDetails,
}: {
  groups: PortGroup[];
  expandedKey: string | null;
  onToggleExpanded: (key: string) => void;
  onOpenUrl: (url: string, split?: Edge) => void;
  onStop: (port: ListeningPort) => void;
  onShowDetails: (port: ListeningPort) => void;
}) {
  return (
    <div className="space-y-1">
      {groups.map(group => {
        const single = group.ports.length === 1 ? group.ports[0] : undefined;
        let meta = `${group.ports.length} ports`;

        if (single) {
          meta = single.pid !== null ? `PID ${single.pid}` : '';
        }

        return (
          <div
            key={group.label}
            className="rounded-(--radius-sm) px-2 py-1.5 hover:bg-floor-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-[12.5px] font-medium text-ink">
                  {group.label}
                </span>
                {group.runtime !== group.label && (
                  <span className="shrink-0 text-[10.5px] text-muted-soft">
                    {group.runtime}
                  </span>
                )}
              </div>
              <span className="shrink-0 font-mono text-[10.5px] text-muted-soft">
                {meta}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1">
              {group.ports.map(p => {
                const key = portKey(p);

                return (
                  <PortContextMenu
                    key={key}
                    port={p}
                    onOpenUrl={onOpenUrl}
                    onStop={onStop}
                    onShowDetails={onShowDetails}
                  >
                    <button
                      type="button"
                      onClick={() => onToggleExpanded(key)}
                      aria-expanded={expandedKey === key}
                      title={`Inspect or open :${p.port}`}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1 rounded-(--radius-xs) px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors',
                        expandedKey === key
                          ? 'bg-selected font-semibold text-ink'
                          : 'bg-surface text-muted-ink hover:bg-selected hover:text-ink',
                      )}
                    >
                      :{p.port}
                    </button>
                  </PortContextMenu>
                );
              })}
            </div>
            {group.ports.map(p => {
              const key = portKey(p);

              if (expandedKey !== key) return null;

              return (
                <div key={`d-${key}`} className="mt-2">
                  <ExpandedPortDetails port={p} onOpenUrl={onOpenUrl} />
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

/** The right panel's Ports tab: the ports the checkout's servers listen on. */
export function PortsPanel(props: {
  place: Place | null;
  /** Whether the tab is in front, so it polls only while seen. */
  active: boolean;
  /** Opens a link (a server's address) in the app's browser. */
  onOpenUrl: (url: string, split?: Edge) => void;
}): ReactElement {
  const {place, active, onOpenUrl} = props;
  const {ports, error, refresh, stop} = usePorts(place, active);
  const [tab, setTab] = useState<PortsTab>('mine');
  const [filter, setFilter] = useState('');
  const [hideSystem, setHideSystem] = useState(true);
  const [groupOther, setGroupOther] = useState(true);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [details, setDetails] = useState<ListeningPort | null>(null);

  const mine = useMemo(() => ports.filter(p => p.ownedByPlace), [ports]);
  const otherAll = useMemo(() => ports.filter(p => !p.ownedByPlace), [ports]);
  const systemCount = useMemo(
    () => otherAll.filter(p => describePort(p).category === 'system').length,
    [otherAll],
  );

  const q = filter.trim().toLowerCase();
  const shownMine = useMemo(
    () => mine.filter(p => matchesPortQuery(p, q)),
    [mine, q],
  );

  const shownOther = useMemo(
    () =>
      otherAll
        .filter(p =>
          !hideSystem || q ? true : describePort(p).category !== 'system',
        )
        .filter(p => matchesPortQuery(p, q)),
    [otherAll, hideSystem, q],
  );

  const groupedOther = useMemo(() => groupPortsByApp(shownOther), [shownOther]);

  if (!place)
    return (
      <p className="px-4 py-2 type-small text-muted-ink">
        Ports aren't shown for a cloud checkout.
      </p>
    );

  if (!localApi())
    return (
      <p className="px-4 py-2 type-small text-muted-ink">
        Ports need a host running on this machine.
      </p>
    );

  const handleStop = (port: ListeningPort) => {
    if (!confirm(`Stop the process listening on :${port.port}?`)) return;
    void stop(port);
  };

  const toggleExpanded = (key: string) => {
    setExpandedKey(curr => (curr === key ? null : key));
  };

  let body: ReactElement;

  if (tab === 'mine') {
    body =
      shownMine.length > 0 ? (
        <div className="space-y-0.5">
          {shownMine.map(p => {
            const key = portKey(p);

            return (
              <CheckoutPortRow
                key={key}
                port={p}
                expanded={expandedKey === key}
                onToggle={() => toggleExpanded(key)}
                onOpenUrl={onOpenUrl}
                onStop={handleStop}
                onShowDetails={setDetails}
              />
            );
          })}
        </div>
      ) : (
        <PanelEmpty
          title={
            filter.trim()
              ? `No checkout ports matching "${filter.trim()}"`
              : 'No servers running in this checkout'
          }
        >
          Start a dev server here and it will appear automatically.
        </PanelEmpty>
      );
  } else if (shownOther.length === 0) {
    body = <PanelEmpty title={`No ports matching "${filter.trim()}"`} />;
  } else if (groupOther) {
    body = (
      <GroupedOtherSection
        groups={groupedOther}
        expandedKey={expandedKey}
        onToggleExpanded={toggleExpanded}
        onOpenUrl={onOpenUrl}
        onStop={handleStop}
        onShowDetails={setDetails}
      />
    );
  } else {
    body = (
      <div className="space-y-0.5">
        {shownOther.map(p => {
          const key = portKey(p);

          return (
            <FlatOtherPortRow
              key={key}
              port={p}
              expanded={expandedKey === key}
              onToggle={() => toggleExpanded(key)}
              onOpenUrl={onOpenUrl}
              onStop={handleStop}
              onShowDetails={setDetails}
            />
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Ports"
        actions={
          <Tooltip>
            <TooltipTrigger
              render={
                <PanelAction aria-label="Refresh ports" onClick={refresh} />
              }
            >
              <RefreshCwIcon size={13} />
            </TooltipTrigger>
            <TooltipContent side="left">Refresh ports</TooltipContent>
          </Tooltip>
        }
      >
        {error && (
          <p aria-live="polite" className="mb-2 type-caption text-destructive">
            {error}
          </p>
        )}
        <PanelSubTabs
          value={tab}
          onChange={setTab}
          tabs={[
            {id: 'mine', label: 'This checkout', count: mine.length},
            {id: 'other', label: 'Other', count: otherAll.length},
          ]}
        />
      </PanelHeader>

      {/* Single scrollable tab body */}
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        <div className="flex items-center gap-1.5 px-3 py-2">
          <div className="relative flex-1">
            <SearchIcon
              size={12}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-soft"
            />
            <input
              type="text"
              aria-label="Filter ports"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder="Filter ports…"
              className="h-7 w-full rounded-(--radius-sm) bg-surface pr-7 pl-7 text-[12px] text-ink placeholder:text-muted-soft focus:ring-1 focus:ring-hairline focus:outline-none"
            />
            {filter && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setFilter('')}
                className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer text-muted-soft hover:text-ink"
              >
                <XIcon size={12} />
              </button>
            )}
          </div>
          {tab === 'other' && (
            <button
              type="button"
              onClick={() => setGroupOther(g => !g)}
              title={groupOther ? 'Show flat list' : 'Group by app'}
              className={cn(
                'flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-sm) px-2 text-[11px] transition-colors',
                groupOther
                  ? 'bg-selected/15 text-ink'
                  : 'bg-surface text-muted-soft hover:bg-floor-hover hover:text-ink',
              )}
            >
              {groupOther ? <LayersIcon size={12} /> : <ListIcon size={12} />}
              <span>{groupOther ? 'Grouped' : 'Flat'}</span>
            </button>
          )}
        </div>

        <section className="px-2.5 py-2">
          {/* With nothing listed the empty state says so; a "0" caption over it only repeats the tab. */}
          {(tab === 'mine' ? shownMine.length : shownOther.length) > 0 && (
            <div className="mb-1.5 flex items-center justify-between px-1.5">
              <span className="flex items-center gap-1.5 text-[11px] font-medium tracking-[0.02em] text-muted-soft">
                <span>
                  {tab === 'mine' ? 'This checkout' : 'Other processes'}
                </span>
                <span className="rounded-full bg-surface px-1.5 py-[1px] font-mono text-[10px] text-muted-soft tabular-nums">
                  {tab === 'mine' ? shownMine.length : shownOther.length}
                </span>
              </span>
              {tab === 'other' && systemCount > 0 && (
                <button
                  type="button"
                  onClick={() => setHideSystem(h => !h)}
                  title="Toggle macOS system daemons"
                  className="cursor-pointer rounded-(--radius-xs) px-1.5 py-0.5 text-[11px] text-muted-soft hover:bg-floor-hover hover:text-ink"
                >
                  {hideSystem ? `+${systemCount} sys` : 'Hide sys'}
                </button>
              )}
            </div>
          )}
          {body}
        </section>
      </div>

      <PortDetailsDialog port={details} onClose={() => setDetails(null)} />
    </div>
  );
}
