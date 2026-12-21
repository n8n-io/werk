import type {
  ImportAppId,
  ImportScan,
} from '@n8n-werk/protocol/host-api/imports';
import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  Loader2Icon,
  type LucideIcon,
  MinusIcon,
  PlugIcon,
  SparklesIcon,
} from 'lucide-react';
import {useState} from 'react';
import {
  type SimpleIcon,
  siClaude,
  siClaudecode,
  siCursor,
  siGooglegemini,
  siOpencode,
  siWindsurf,
} from 'simple-icons';

import {McpLogo} from '@/features/mcp/mcp-icons';
import {McpIconsContext, useMcpIcons} from '@/features/mcp/use-mcp-icons';
import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {
  appBreakdown,
  appsWithItems,
  chosenItems,
  nextSkippedProjects,
  emptyChoices,
  formatRelativeActivity,
  IMPORT_KINDS,
  type ImportKind,
  importSummary,
  kindPreview,
  newItems,
  shownItems,
  toSelection,
} from './import-choices';

const ICONS: Record<ImportKind, LucideIcon> = {
  connections: PlugIcon,
  projects: FolderIcon,
  skills: SparklesIcon,
};

const KIND_LABELS: Record<ImportKind, string> = {
  connections: 'Connections',
  projects: 'Workspaces',
  skills: 'Skills',
};

const MAX_VISIBLE_APPS = 5;

// Codex has no simple-icons mark, so it borrows OpenAI's from the bundled provider logos.
const OPENAI_LOGO = import.meta.glob<string>(
  '../../assets/provider-logos/openai.svg',
  {eager: true, query: '?url&no-inline', import: 'default'},
)['../../assets/provider-logos/openai.svg'];

const APP_ICONS: Partial<Record<ImportAppId, SimpleIcon>> = {
  'claude-code': siClaudecode,
  'claude-desktop': siClaude,
  cursor: siCursor,
  windsurf: siWindsurf,
  'gemini-cli': siGooglegemini,
  opencode: siOpencode,
};

/** An app's logo in one colour, matching the surrounding text colour. */
export function AppLogo({app}: {app: ImportAppId}) {
  const icon = APP_ICONS[app];
  if (icon)
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-3.5 shrink-0"
        fill="currentColor"
      >
        <path d={icon.path} />
      </svg>
    );

  if (app === 'codex' && OPENAI_LOGO) {
    const mask = `url("${OPENAI_LOGO}") center / contain no-repeat`;

    return (
      <span
        aria-hidden
        className="size-3.5 shrink-0 bg-current"
        style={{mask, WebkitMask: mask}}
      />
    );
  }

  if (app === 'vscode')
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-3.5 shrink-0"
        fill="currentColor"
      >
        <path d="M17.5 2.2 9.7 9.6 5.1 6.1 3 7.3v9.4l2.1 1.2 4.6-3.5 7.8 7.4L21 20.1V3.9l-3.5-1.7Zm-.5 4.8v10L12.1 12 17 7Z" />
      </svg>
    );

  if (app === 'kiro')
    return (
      <svg
        viewBox="0 0 24 24"
        aria-hidden
        className="size-3.5 shrink-0"
        fill="currentColor"
      >
        <path d="M12 2.5C7.3 2.5 4 6 4 10.7v8.6c0 .8.9 1.3 1.6.8l2.5-1.9 2.3 1.8c.5.4 1.2.4 1.7 0l2.3-1.8 2.5 1.9c.7.5 1.6 0 1.6-.8v-8.6C18.5 6 16.7 2.5 12 2.5ZM9.5 11.5a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Zm5 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5Z" />
      </svg>
    );

  return null;
}

type CheckState = 'checked' | 'indeterminate' | 'unchecked';

function CheckBox({
  state,
  onClick,
  disabled,
  ariaLabel,
}: {
  state: CheckState;
  onClick?: () => void;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const active = state !== 'unchecked';
  const box = (
    <span
      aria-hidden={!onClick}
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors',
        active
          ? 'border-ink bg-ink text-canvas'
          : 'border-hairline-strong bg-transparent',
      )}
    >
      {state === 'checked' && <CheckIcon className="size-2.5 stroke-[2.75]" />}
      {state === 'indeterminate' && (
        <MinusIcon className="size-2.5 stroke-[2.75]" />
      )}
    </span>
  );

  if (!onClick) return box;

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-pressed={active}
      onClick={onClick}
      className="flex cursor-pointer items-center justify-center rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
    >
      {box}
    </button>
  );
}

/**
 * The last step of setup when other coding agents are on this computer: bring over their MCP servers, projects and
 * skills. Pick the tools to import from, then toggle or expand any category inline to choose specific items. What
 * n8n Werk already has is listed as added and can't be chosen. Nothing in the other apps changes.
 */
export function ImportStep({
  scan,
  onFinish,
}: {
  scan: ImportScan;
  /** Ends setup, after an import or without one. */
  onFinish: (
    importedFrom?: string,
    options?: {skipped?: boolean},
  ) => Promise<void>;
}) {
  const [choices, setChoices] = useState(emptyChoices);
  const [explicitProjects, setExplicitProjects] = useState<Set<string>>(
    () => new Set(),
  );

  const [showAllApps, setShowAllApps] = useState(false);
  const [openKind, setOpenKind] = useState<ImportKind | null>(null);

  const mcpIcons = useMcpIcons();
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const useful = appsWithItems(scan);
  const detectedApps = scan.apps.filter(app => useful.has(app.id));
  const visibleApps = showAllApps
    ? detectedApps
    : detectedApps.slice(0, MAX_VISIBLE_APPS);

  const hiddenApps = detectedApps.length - visibleApps.length;
  const hiddenSelected = showAllApps
    ? 0
    : detectedApps
        .slice(MAX_VISIBLE_APPS)
        .filter(app => choices.apps.has(app.id)).length;

  const allSelected =
    detectedApps.length > 0 &&
    detectedApps.every(app => choices.apps.has(app.id));

  let showMoreLabel = 'Show fewer';

  if (!showAllApps) {
    const noun = hiddenApps === 1 ? 'tool' : 'tools';
    showMoreLabel =
      hiddenSelected > 0
        ? `Show ${hiddenApps} more ${noun} (${hiddenSelected} selected)`
        : `Show ${hiddenApps} more ${noun}`;
  }

  const kinds = IMPORT_KINDS.filter(
    k => shownItems(scan, k.id, choices.apps).length > 0,
  );

  const selection = toSelection(scan, choices);
  const totalSelected =
    selection.connections.length +
    selection.projects.length +
    selection.skills.length;

  const toggleApp = (id: ImportAppId) =>
    setChoices(c => {
      const apps = new Set(c.apps);
      if (!apps.delete(id)) apps.add(id);

      return {
        ...c,
        apps,
        skipped: {
          ...c.skipped,
          projects: nextSkippedProjects(
            scan,
            apps,
            c.skipped.projects,
            explicitProjects,
          ),
        },
      };
    });

  const toggleAllApps = () =>
    setChoices(c => {
      const apps = allSelected
        ? new Set<ImportAppId>()
        : new Set<ImportAppId>(detectedApps.map(app => app.id));

      return {
        ...c,
        apps,
        skipped: {
          ...c.skipped,
          projects: nextSkippedProjects(
            scan,
            apps,
            c.skipped.projects,
            explicitProjects,
          ),
        },
      };
    });

  const toggleItem = (kind: ImportKind, id: string) => {
    if (kind === 'projects') {
      setExplicitProjects(prev => new Set(prev).add(id));
    }

    setChoices(c => {
      const next = new Set(c.skipped[kind]);
      if (next.has(id)) next.delete(id);
      else next.add(id);

      const fresh = newItems(shownItems(scan, kind, c.apps));
      const anyOn = fresh.some(item => !next.has(item.id));

      return {
        ...c,
        skipped: {...c.skipped, [kind]: next},
        kinds: {...c.kinds, [kind]: anyOn},
      };
    });
  };

  const toggleKindAll = (kind: ImportKind) => {
    if (kind === 'projects') {
      const shownIds = newItems(shownItems(scan, 'projects', choices.apps)).map(
        item => item.id,
      );

      setExplicitProjects(prev => new Set([...prev, ...shownIds]));
    }

    setChoices(c => {
      const fresh = newItems(shownItems(scan, kind, c.apps));
      const currentlyOn = c.kinds[kind]
        ? fresh.filter(item => !c.skipped[kind].has(item.id)).length
        : 0;

      const turnOn = currentlyOn === 0;
      const next = new Set(c.skipped[kind]);

      for (const item of fresh) {
        if (turnOn) next.delete(item.id);
        else next.add(item.id);
      }

      return {
        ...c,
        skipped: {...c.skipped, [kind]: next},
        kinds: {...c.kinds, [kind]: turnOn},
      };
    });
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);

    try {
      await work();
    } catch (err) {
      setError(ipcErrorMessage(err));
      setBusy(false);
      setImporting(false);
    }
  };

  const runImport = () =>
    run(async () => {
      setImporting(true);
      const result = await local()?.runImport(selection);
      const summary = result && importSummary(result);

      // Notices are one line each, so the follow-up is its own.
      if (summary) notify(summary);
      if (result && result.connections > 0)
        notify('Some connections ask you to sign in on first use', 'info');
      if (result && result.problems.length > 0)
        notify(
          `Couldn't import ${result.problems.length === 1 ? result.problems[0] : `${result.problems.length} items`}`,
          'warning',
        );
      await onFinish([...choices.apps].sort().join(',') || 'none');
    });

  let primaryLabel = 'Continue';
  if (totalSelected > 0)
    primaryLabel = `Import ${totalSelected} ${totalSelected === 1 ? 'item' : 'items'}`;

  return (
    <McpIconsContext.Provider value={mcpIcons}>
      <div className="flex flex-1 animate-in flex-col duration-200 fade-in">
        <div className="text-center">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
            Bring your setup with you
          </h1>
          <p className="mt-1.5 text-[14px] text-muted-soft">
            Found existing tools on this computer. Pick what you want to import.
          </p>
        </div>

        <div className="mt-4 flex items-center justify-between text-[12px]">
          <span className="font-medium text-muted-soft">
            Detected tools ({detectedApps.length})
          </span>
          {detectedApps.length > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={toggleAllApps}
              className="cursor-pointer text-muted-soft transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {allSelected ? 'Clear all' : 'Select all'}
            </button>
          )}
        </div>
        <div
          role="group"
          aria-label="Apps to import from"
          className="mt-2 overflow-hidden rounded-xl border border-hairline-soft bg-surface/50"
        >
          <div className="divide-y divide-hairline-soft">
            {/* Apps with nothing to bring aren't shown at all. */}
            {visibleApps.map(app => {
              const on = choices.apps.has(app.id);
              const breakdown = appBreakdown(scan, app.id);

              return (
                <button
                  key={app.id}
                  type="button"
                  aria-pressed={on}
                  disabled={busy}
                  onClick={() => toggleApp(app.id)}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
                    on ? 'bg-ink/[0.04]' : 'hover:bg-surface-hover/60',
                  )}
                >
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-canvas text-ink">
                    <AppLogo app={app.id} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-[13px] leading-snug font-medium text-ink">
                      {app.name}
                    </span>
                    <span className="truncate text-[11.5px] text-muted-soft">
                      {breakdown}
                    </span>
                  </span>
                  <CheckBox state={on ? 'checked' : 'unchecked'} />
                </button>
              );
            })}
          </div>
          {detectedApps.length > MAX_VISIBLE_APPS && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setShowAllApps(v => !v)}
              className="flex w-full cursor-pointer items-center justify-center border-t border-hairline-soft py-2 text-[12px] font-medium text-muted-soft transition-colors hover:bg-surface-hover/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              {showMoreLabel}
            </button>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between text-[12px]">
          <span className="font-medium text-muted-soft">
            What will be imported
          </span>
          {kinds.length > 0 && (
            <span className="text-muted-soft tabular-nums">
              {totalSelected} {totalSelected === 1 ? 'item' : 'items'}
            </span>
          )}
        </div>
        <div className="mt-2 divide-y divide-hairline-soft overflow-hidden rounded-xl border border-hairline-soft bg-surface/50">
          {kinds.length === 0 && (
            <p className="px-3.5 py-5 text-center text-[13px] text-muted-soft">
              Select a tool above to preview what will be imported.
            </p>
          )}
          {kinds.map(k => {
            const Icon = ICONS[k.id];
            const items = shownItems(scan, k.id, choices.apps);
            const fresh = newItems(items);
            const chosen = choices.kinds[k.id]
              ? chosenItems(scan, k.id, choices)
              : [];

            const isOpen = openKind === k.id;
            let checkState: CheckState = 'indeterminate';
            if (chosen.length === 0) checkState = 'unchecked';
            else if (chosen.length === fresh.length) checkState = 'checked';

            return (
              <div key={k.id}>
                <div className="flex items-center gap-3 px-3.5 py-2 transition-colors hover:bg-surface-hover/50">
                  <button
                    type="button"
                    disabled={busy}
                    aria-expanded={isOpen}
                    onClick={() => setOpenKind(isOpen ? null : k.id)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-canvas text-muted-ink">
                      <Icon className="size-3.5" />
                    </span>
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-2">
                        <span className="text-[13px] leading-snug font-medium text-ink">
                          {KIND_LABELS[k.id]}
                        </span>
                        {fresh.length > 0 && (
                          <span className="rounded bg-ink/[0.06] px-1.5 py-0.5 text-[11px] font-medium text-muted-ink tabular-nums">
                            {chosen.length === fresh.length
                              ? fresh.length
                              : `${chosen.length} / ${fresh.length}`}
                          </span>
                        )}
                      </span>
                      {!isOpen && (
                        <span className="truncate text-[11.5px] text-muted-soft">
                          {kindPreview(
                            chosen.map(i => i.name),
                            fresh.length,
                            items.length - fresh.length,
                          )}
                        </span>
                      )}
                    </span>
                    <ChevronDownIcon
                      className={cn(
                        'size-4 shrink-0 text-muted-soft transition-transform duration-150',
                        isOpen && 'rotate-180 text-ink',
                      )}
                    />
                  </button>
                  <CheckBox
                    state={checkState}
                    disabled={busy || fresh.length === 0}
                    ariaLabel={`Toggle all ${k.many}`}
                    onClick={() => toggleKindAll(k.id)}
                  />
                </div>
                {isOpen && (
                  <div className="max-h-[156px] divide-y divide-hairline-soft/60 overflow-y-auto border-t border-hairline-soft bg-canvas/40">
                    {items.map(item => {
                      const checked =
                        !item.existing &&
                        choices.kinds[k.id] &&
                        !choices.skipped[k.id].has(item.id);

                      const activity =
                        k.id === 'projects' && !item.existing
                          ? formatRelativeActivity(item.lastActiveAt)
                          : undefined;

                      return (
                        <button
                          key={item.id}
                          type="button"
                          disabled={busy || item.existing}
                          onClick={() => toggleItem(k.id, item.id)}
                          title={item.path}
                          className={cn(
                            'flex w-full items-center gap-3 px-3.5 py-2 text-left text-[12.5px] transition-colors',
                            item.existing
                              ? 'cursor-default opacity-60'
                              : 'cursor-pointer hover:bg-surface-hover/40',
                          )}
                        >
                          <span className="flex size-7 shrink-0 items-center justify-center text-muted-soft">
                            {k.id === 'connections' && (
                              <McpLogo server={item.name} size={14} />
                            )}
                            {k.id === 'projects' && (
                              <FolderIcon className="size-3.5" />
                            )}
                            {k.id === 'skills' && (
                              <SparklesIcon className="size-3.5" />
                            )}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium text-ink">
                            {item.name}
                          </span>
                          {activity && (
                            <span className="shrink-0 text-[11px] text-muted-soft tabular-nums">
                              {activity}
                            </span>
                          )}
                          {item.existing ? (
                            <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-soft">
                              Added
                              <CheckIcon className="size-3.5" />
                            </span>
                          ) : (
                            <CheckBox
                              state={checked ? 'checked' : 'unchecked'}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {error && (
          <p className="mt-3 text-center text-[12px] text-error-ink">{error}</p>
        )}
        <div className="mt-4 flex flex-col items-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void (totalSelected === 0
                ? run(() => onFinish(undefined, {skipped: true}))
                : runImport())
            }
            className="inline-flex h-10 w-[240px] cursor-pointer items-center justify-center gap-2 rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {importing ? (
              <>
                <Loader2Icon className="size-4 animate-spin" /> Importing…
              </>
            ) : (
              primaryLabel
            )}
          </button>
          {totalSelected > 0 && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(() => onFinish(undefined, {skipped: true}))
              }
              className="cursor-pointer text-[13px] text-muted-soft transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
            >
              Skip this step
            </button>
          )}
        </div>
      </div>
    </McpIconsContext.Provider>
  );
}
