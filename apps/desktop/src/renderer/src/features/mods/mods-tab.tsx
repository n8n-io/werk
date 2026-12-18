import type {ModGroup, ModView} from '@n8n-loop/protocol/host-api/mods';
import {
  BlocksIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MoreHorizontalIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {SettingsHeader} from '@/components/settings-group';
import {StatusDot, type StatusTone} from '@/components/status-dot';
import {Button} from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {Switch} from '@/components/ui/switch';
import {cn} from '@/lib/utils';

import type {ModsState} from './use-mods';

type FilterId = 'all' | 'active' | 'off' | 'attention';

const EMPTY_MODS: ModView[] = [];
const EMPTY_GROUPS: ModGroup[] = [];

const STARTER_IDEAS = [
  {
    title: 'Telegram Bridge',
    prompt:
      'Build a Telegram Bridge host mod that connects my bots to Telegram, sends replies when turns finish, and lets me approve prompts from Telegram.',
  },
  {
    title: 'Long-Task Chime',
    prompt:
      'Build a mod that notifies me whenever a thread finishes after running for more than 2 minutes.',
  },
  {
    title: 'End-of-Day Digest',
    prompt:
      'Build a mod that logs every completed thread each day so I can ask for an end-of-day summary.',
  },
];

function rowTone(mod: ModView, paused: boolean): StatusTone {
  if (mod.status === 'error') return 'bad';
  if (mod.status === 'needs-review') return 'warn';
  if (paused && mod.enabled) return 'warn';
  if (mod.status === 'active') return 'good';

  return 'idle';
}

export function ModsTab({
  blurb,
  mods,
  onAskLoop,
}: {
  blurb: string;
  mods: ModsState;
  onAskLoop: (prompt: string) => void;
}) {
  const [filter, setFilter] = useState<FilterId>('all');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newModOpen, setNewModOpen] = useState(false);
  const [newModPrompt, setNewModPrompt] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  const view = mods.view;
  const allMods = view?.mods ?? EMPTY_MODS;
  const groups = view?.groups ?? EMPTY_GROUPS;
  const paused = view?.paused ?? false;

  const counts = useMemo(() => {
    let active = 0;
    let off = 0;
    let attention = 0;

    for (const m of allMods) {
      if (m.status === 'error' || m.status === 'needs-review') attention++;
      else if (m.status === 'active') active++;
      else off++;
    }

    return {all: allMods.length, active, off, attention};
  }, [allMods]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();

    return allMods.filter(m => {
      if (filter === 'active' && m.status !== 'active') return false;
      if (filter === 'off' && m.status !== 'disabled') return false;

      if (
        filter === 'attention' &&
        m.status !== 'error' &&
        m.status !== 'needs-review'
      ) {
        return false;
      }

      if (!q) return true;

      return (
        m.name.toLowerCase().includes(q) ||
        m.description.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q)
      );
    });
  }, [allMods, filter, query]);

  const grouped = useMemo(() => {
    const byGroup = new Map<string, ModView[]>();

    for (const m of filtered) {
      const list = byGroup.get(m.groupId) ?? [];
      list.push(m);
      byGroup.set(m.groupId, list);
    }

    return groups
      .map(g => ({
        group: g,
        items: byGroup.get(g.id) ?? [],
        allInGroup: allMods.filter(m => m.groupId === g.id),
      }))
      .filter(entry => entry.items.length > 0);
  }, [filtered, groups, allMods]);

  const visibleOrder = useMemo(
    () => grouped.flatMap(g => (collapsed[g.group.id] ? [] : g.items)),
    [grouped, collapsed],
  );

  // Keyboard shortcuts: "/" focuses search, ArrowUp/ArrowDown steps through rows, Esc closes inspector.
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === '/' && !typing && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        searchRef.current?.focus();

        return;
      }

      if (e.key === 'Escape') {
        if (newModOpen) {
          setNewModOpen(false);
          e.stopPropagation();

          return;
        }

        if (newGroupOpen) {
          setNewGroupOpen(false);
          e.stopPropagation();

          return;
        }

        if (mods.inspectorOpen) {
          mods.setInspectorOpen(false);
          e.stopPropagation();

          return;
        }
      }

      if (typing || visibleOrder.length === 0) return;

      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const idx = visibleOrder.findIndex(m => m.id === mods.selectedId);
        const nextIdx =
          e.key === 'ArrowDown'
            ? idx < 0
              ? 0
              : Math.min(visibleOrder.length - 1, idx + 1)
            : idx <= 0
              ? 0
              : idx - 1;

        const next = visibleOrder[nextIdx];
        if (next) mods.selectMod(next.id, true);
      }
    }

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visibleOrder, mods, newModOpen, newGroupOpen]);

  function startNewMod(prompt: string) {
    const clean = prompt.trim();
    if (!clean) return;
    const dir = view?.userDir ?? '~/.n8n-loop/mods';
    setNewModOpen(false);
    setNewModPrompt('');
    onAskLoop(
      `Create a new n8n Loop mod in ${dir}/<mod-id>/ with a mod.json manifest and host.ts entrypoint, then tell me to refresh Settings → Mods. What I want it to do: ${clean}`,
    );
  }

  async function submitNewGroup() {
    const clean = newGroupName.trim();
    if (!clean) return;
    await mods.createGroup(clean);
    setNewGroupName('');
    setNewGroupOpen(false);
  }

  return (
    <div className="flex flex-col pb-12">
      <div className="flex items-start justify-between gap-4">
        <SettingsHeader title="Mods" description={blurb} />
        <div className="flex shrink-0 items-center gap-1.5 pt-1">
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label="More mod actions"
                  className="px-2"
                />
              }
            >
              <MoreHorizontalIcon size={15} />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => void mods.setPaused(!paused)}>
                {paused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
                {paused ? 'Resume all mods' : 'Pause all mods'}
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setNewGroupOpen(true)}>
                <FolderPlusIcon size={13} />
                New group
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void mods.refresh()}>
                <RefreshCwIcon size={13} />
                Rescan folders
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void mods.openFolder()}>
                <FolderOpenIcon size={13} />
                Open mods folder
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <Button
            size="sm"
            variant="default"
            onClick={() => setNewModOpen(true)}
          >
            <PlusIcon size={13} />
            New mod
          </Button>
        </div>
      </div>

      {/* Paused banner */}
      {paused && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-warn-ink/25 bg-warn-soft/50 px-3 py-2">
          <span className="type-caption text-ink">
            All mods are paused. Individual switches are kept as you left them.
          </span>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void mods.setPaused(false)}
          >
            Resume
          </Button>
        </div>
      )}

      {/* Error banner */}
      {mods.error && (
        <div className="mb-4 rounded-lg border border-error-ink/25 bg-error-soft px-3 py-2 type-caption text-error-ink">
          {mods.error}
        </div>
      )}

      {/* Inline new group form */}
      {newGroupOpen && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border border-hairline bg-surface-soft/50 px-3 py-2">
          <input
            autoFocus
            value={newGroupName}
            onChange={e => setNewGroupName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void submitNewGroup();
              if (e.key === 'Escape') setNewGroupOpen(false);
            }}
            placeholder="Group name (e.g. Git & PRs)"
            className="h-7 flex-1 bg-transparent type-small text-ink placeholder:text-muted-ink focus:outline-none"
          />
          <Button
            size="sm"
            variant="default"
            disabled={!newGroupName.trim()}
            onClick={() => void submitNewGroup()}
          >
            Create
          </Button>
          <button
            type="button"
            onClick={() => setNewGroupOpen(false)}
            className="rounded p-1 text-muted-ink hover:text-ink"
            aria-label="Cancel"
          >
            <XIcon size={13} />
          </button>
        </div>
      )}

      {/* New mod prompt box */}
      {newModOpen && (
        <div className="mb-5 rounded-xl border border-hairline bg-surface p-4 shadow-(--shadow-sm)">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <SparklesIcon size={13} className="text-accent" />
              <span className="type-small font-medium text-ink">
                Ask Loop to build a mod
              </span>
            </div>
            <button
              type="button"
              onClick={() => setNewModOpen(false)}
              className="rounded p-1 text-muted-ink hover:text-ink"
              aria-label="Close"
            >
              <XIcon size={13} />
            </button>
          </div>
          <p className="mt-1 type-caption text-muted-ink">
            Describe what you want Loop to automate or connect. Loop will write
            the mod folder for you.
          </p>
          <textarea
            autoFocus
            rows={2}
            value={newModPrompt}
            onChange={e => setNewModPrompt(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                startNewMod(newModPrompt);
              }
            }}
            placeholder="e.g. Send me a Telegram message whenever a task finishes, and let me reply from there"
            className="mt-2.5 w-full resize-none rounded-lg border border-hairline bg-canvas px-3 py-2 type-small text-ink placeholder:text-muted-ink/70 focus:border-accent focus:outline-none"
          />
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {STARTER_IDEAS.map(idea => (
                <button
                  key={idea.title}
                  type="button"
                  onClick={() => setNewModPrompt(idea.prompt)}
                  className="rounded-full border border-hairline-soft bg-surface-soft px-2.5 py-0.5 text-[11px] text-muted-ink transition-colors hover:border-hairline hover:text-ink"
                >
                  {idea.title}
                </button>
              ))}
            </div>
            <Button
              size="sm"
              variant="default"
              disabled={!newModPrompt.trim()}
              onClick={() => startNewMod(newModPrompt)}
            >
              Build with Loop
            </Button>
          </div>
        </div>
      )}

      {/* Filter tabs + Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline-soft">
        <div className="flex items-center gap-4">
          {(
            [
              ['all', 'All', counts.all],
              ['active', 'Active', counts.active],
              ['off', 'Off', counts.off],
              ['attention', 'Needs attention', counts.attention],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cn(
                'relative inline-flex items-center gap-1.5 pb-2.5 type-small transition-colors',
                filter === id
                  ? 'font-medium text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-ink'
                  : 'text-muted-ink hover:text-ink',
              )}
            >
              <span>{label}</span>
              <span
                className={cn(
                  'tabular-nums text-[11px]',
                  id === 'attention' && count > 0
                    ? 'text-warn-ink'
                    : 'text-muted-ink/80',
                )}
              >
                {count}
              </span>
            </button>
          ))}
        </div>

        <div className="relative mb-2 flex items-center">
          <SearchIcon
            size={12}
            className="pointer-events-none absolute left-2.5 text-muted-ink"
          />
          <input
            ref={searchRef}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Filter mods…"
            className="h-7 w-48 rounded-md border border-hairline-soft bg-surface-soft/60 pr-6 pl-7 type-caption text-ink placeholder:text-muted-ink/70 focus:border-hairline focus:bg-floor-hover focus:outline-none"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-1.5 rounded p-0.5 text-muted-ink hover:text-ink"
              aria-label="Clear filter"
            >
              <XIcon size={11} />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2 rounded border border-hairline-soft px-1 font-mono text-[10px] text-muted-ink/70">
              /
            </kbd>
          )}
        </div>
      </div>

      {/* Empty state */}
      {allMods.length === 0 && !mods.loading ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-hairline-soft bg-surface-soft text-muted-ink">
            <BlocksIcon size={16} />
          </div>
          <p className="type-small font-medium text-ink">No mods yet</p>
          <p className="mt-1 max-w-sm type-caption text-muted-ink">
            Ask Loop to build a mod — like a Telegram bridge or a custom
            notification — or drop a mod folder into your mods directory.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <Button
              size="sm"
              variant="default"
              onClick={() => setNewModOpen(true)}
            >
              <PlusIcon size={13} />
              New mod
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void mods.openFolder()}
            >
              Open folder
            </Button>
          </div>
        </div>
      ) : grouped.length === 0 ? (
        <div className="py-12 text-center type-caption text-muted-ink">
          No mods match this filter.
        </div>
      ) : (
        <div className="flex flex-col">
          {grouped.map(({group, items, allInGroup}) => {
            const isCollapsed = Boolean(collapsed[group.id]);
            const activeInGroup = allInGroup.filter(
              m => m.status === 'active',
            ).length;

            const anyEnabled = allInGroup.some(m => m.enabled);

            return (
              <section key={group.id} className="mt-3">
                {/* Sticky group header */}
                <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-hairline-soft bg-surface/95 py-1.5 backdrop-blur-xs">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed(prev => ({
                        ...prev,
                        [group.id]: !prev[group.id],
                      }))
                    }
                    className="inline-flex items-center gap-1.5 type-caption font-medium text-muted-ink transition-colors hover:text-ink"
                  >
                    {isCollapsed ? (
                      <ChevronRightIcon size={12} />
                    ) : (
                      <ChevronDownIcon size={12} />
                    )}
                    <span>{group.name}</span>
                    <span className="tabular-nums text-[11px] text-muted-ink/70">
                      {activeInGroup}/{allInGroup.length}
                    </span>
                  </button>

                  {!paused && allInGroup.some(m => m.approved) && (
                    <button
                      type="button"
                      onClick={() =>
                        void mods.setGroupEnabled(group.id, !anyEnabled)
                      }
                      className="text-[11px] text-muted-ink transition-colors hover:text-ink"
                    >
                      {anyEnabled ? 'Turn off' : 'Turn on'}
                    </button>
                  )}
                </div>

                {/* Dense single-line rows */}
                {!isCollapsed && (
                  <div className="divide-y divide-hairline-soft/60">
                    {items.map(mod => {
                      const selected =
                        mods.inspectorOpen && mods.selectedId === mod.id;

                      return (
                        <div
                          key={mod.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => mods.selectMod(mod.id, true)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              mods.selectMod(mod.id, true);
                            }
                          }}
                          className={cn(
                            'group flex h-10 cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 transition-colors',
                            selected
                              ? 'bg-selected/55'
                              : 'hover:bg-floor-hover',
                          )}
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2.5">
                            <StatusDot tone={rowTone(mod, paused)} />
                            <span className="shrink-0 type-small font-medium text-ink">
                              {mod.name}
                            </span>
                            <span className="truncate type-caption text-muted-ink">
                              {mod.description}
                            </span>
                          </div>

                          <div className="flex shrink-0 items-center gap-2.5">
                            {mod.scope === 'workspace' && (
                              <span className="rounded bg-surface-soft px-1.5 py-0.5 text-[10.5px] text-muted-ink">
                                {mod.workspaceName ?? 'Workspace'}
                              </span>
                            )}

                            {mod.status === 'needs-review' ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={e => {
                                  e.stopPropagation();
                                  mods.selectMod(mod.id, true);
                                }}
                              >
                                Review
                              </Button>
                            ) : mod.status === 'error' ? (
                              <span className="text-[11px] font-medium text-error-ink">
                                Error
                              </span>
                            ) : (
                              <div
                                onClick={e => e.stopPropagation()}
                                onKeyDown={e => e.stopPropagation()}
                              >
                                <Switch
                                  checked={mod.enabled}
                                  disabled={paused}
                                  aria-label={`Toggle ${mod.name}`}
                                  onCheckedChange={(v: boolean) =>
                                    void mods.setEnabled(mod.id, v)
                                  }
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
