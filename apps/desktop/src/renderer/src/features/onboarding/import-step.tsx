import type {
  ImportAppId,
  ImportScan,
} from '@n8n-werk/protocol/host-api/imports';
import {
  CheckIcon,
  FolderIcon,
  Loader2Icon,
  type LucideIcon,
  PlugIcon,
  SparklesIcon,
} from 'lucide-react';
import {useState} from 'react';
import {
  type SimpleIcon,
  siClaudecode,
  siCursor,
  siOpencode,
} from 'simple-icons';

import {Switch} from '@/components/ui/switch';
import {McpLogo} from '@/features/mcp/mcp-icons';
import {McpIconsContext, useMcpIcons} from '@/features/mcp/use-mcp-icons';
import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {
  appsWithItems,
  chosenItems,
  defaultSkippedProjects,
  emptyChoices,
  formatRelativeActivity,
  IMPORT_KINDS,
  type ImportKind,
  importSummary,
  kindPreview,
  kindTitle,
  newItems,
  shownItems,
  toSelection,
} from './import-choices';

const ICONS: Record<ImportKind, LucideIcon> = {
  connections: PlugIcon,
  projects: FolderIcon,
  skills: SparklesIcon,
};

// Codex has no simple-icons mark, so it borrows OpenAI's from the bundled provider logos.
const OPENAI_LOGO = import.meta.glob<string>(
  '../../assets/provider-logos/openai.svg',
  {eager: true, query: '?url&no-inline', import: 'default'},
)['../../assets/provider-logos/openai.svg'];

const APP_ICONS: Partial<Record<ImportAppId, SimpleIcon>> = {
  'claude-code': siClaudecode,
  cursor: siCursor,
  opencode: siOpencode,
};

/** An app's logo in one colour, the chip's text colour. */
function AppLogo({app}: {app: ImportAppId}) {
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

  return null;
}

/**
 * The last step of setup when other coding agents are on this computer: bring over their MCP servers, projects and
 * skills. Choose the apps, switch a kind off, or edit a kind's list item by item. What n8n Werk already has is listed
 * as added and can't be chosen. Nothing in the other apps changes.
 */
export function ImportStep({
  scan,
  onFinish,
  editing,
  onEditingChange,
}: {
  scan: ImportScan;
  /** Ends setup, after an import or without one. */
  onFinish: (
    importedFrom?: string,
    options?: {skipped?: boolean},
  ) => Promise<void>;
  /** Currently open per-kind editor subview, controlled by the host shell so Back stays in the footer. */
  editing: ImportKind | null;
  onEditingChange: (next: ImportKind | null) => void;
}) {
  const [choices, setChoices] = useState(emptyChoices);
  const [projectsEdited, setProjectsEdited] = useState(false);

  const setEditing = onEditingChange;

  const [draft, setDraft] = useState<ReadonlySet<string>>(new Set());
  const mcpIcons = useMcpIcons();
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const useful = appsWithItems(scan);
  const kinds = IMPORT_KINDS.filter(
    k => shownItems(scan, k.id, choices.apps).length > 0,
  );

  const selection = toSelection(scan, choices);
  const nothing =
    selection.connections.length +
      selection.projects.length +
      selection.skills.length ===
    0;

  const toggleApp = (id: ImportAppId) =>
    setChoices(c => {
      const apps = new Set(c.apps);
      if (!apps.delete(id)) apps.add(id);

      return {
        ...c,
        apps,
        skipped: projectsEdited
          ? c.skipped
          : {...c.skipped, projects: defaultSkippedProjects(scan, apps)},
      };
    });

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

  if (editing) {
    const kind = IMPORT_KINDS.find(k => k.id === editing)!;
    const items = shownItems(scan, editing, choices.apps);
    const fresh = newItems(items);
    const added = items.length - fresh.length;
    const on = fresh.filter(i => !draft.has(i.id)).length;
    const all = on === fresh.length;

    const save = () => {
      if (editing === 'projects') setProjectsEdited(true);
      setChoices(c => ({
        ...c,
        skipped: {...c.skipped, [editing]: draft},
        // Saving a list with nothing in it turns the kind off; choosing something turns it back on.
        kinds: {...c.kinds, [editing]: on > 0},
      }));

      setEditing(null);
    };

    return (
      <div
        key={editing}
        className="flex min-h-0 flex-1 animate-in flex-col duration-200 fade-in"
      >
        <div className="text-center">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink capitalize">
            {kind.many}
          </h1>
          <div className="mt-1.5 flex items-center justify-center gap-3">
            <p className="text-[13px] text-muted-soft">
              {fresh.length > 0 && `${on} of ${fresh.length} selected`}
              {fresh.length > 0 && added > 0 && ' · '}
              {added > 0 && `${added} already added`}
            </p>
            {fresh.length > 0 && (
              <button
                type="button"
                onClick={() =>
                  // Items of apps that aren't chosen keep their own state.
                  setDraft(d => {
                    const next = new Set(d);
                    for (const i of fresh)
                      if (all) next.add(i.id);
                      else next.delete(i.id);

                    return next;
                  })
                }
                className="text-[12px] text-muted-soft underline decoration-hairline underline-offset-4 transition-colors hover:text-ink"
              >
                {all ? 'Disable all' : 'Enable all'}
              </button>
            )}
          </div>
        </div>
        <McpIconsContext.Provider value={mcpIcons}>
          <div className="mt-6 flex max-h-[340px] min-h-0 flex-col divide-y divide-hairline-soft overflow-y-auto border-y border-hairline-soft">
            {items.map(item => (
              <label
                key={item.id}
                className={cn(
                  'flex items-center gap-3 py-2.5',
                  !item.existing && 'cursor-pointer',
                )}
              >
                {editing === 'connections' && (
                  // A fixed box, so the smaller plug fallback lines up with real logos.
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    <McpLogo server={item.name} size={16} />
                  </span>
                )}
                {editing === 'projects' && (
                  <FolderIcon className="size-4 shrink-0 text-muted-ink" />
                )}
                <span className="flex min-w-0 flex-1 items-baseline gap-2">
                  <span
                    className={cn(
                      'max-w-[60%] truncate text-[13px] font-medium',
                      item.existing ? 'text-muted-soft' : 'text-ink',
                    )}
                  >
                    {item.name}
                  </span>
                  <span
                    className="truncate text-[12px] text-muted-soft"
                    title={item.path}
                  >
                    {item.path
                      ? item.path.replace(/^\/(?:Users|home)\/[^/]+/, '~')
                      : scan.apps
                          .filter(a => item.from.includes(a.id))
                          .map(a => a.name)
                          .join(', ')}
                  </span>
                </span>
                {editing === 'projects' && item.lastActiveAt !== undefined && (
                  <span className="shrink-0 text-[11px] text-muted-soft tabular-nums">
                    {formatRelativeActivity(item.lastActiveAt)}
                  </span>
                )}
                {item.existing ? (
                  <span className="flex shrink-0 items-center gap-1 text-[12px] text-muted-soft">
                    <CheckIcon className="size-3.5" /> Added
                  </span>
                ) : (
                  <Switch
                    checked={!draft.has(item.id)}
                    onCheckedChange={checked =>
                      setDraft(d => {
                        const next = new Set(d);
                        if (checked) next.delete(item.id);
                        else next.add(item.id);

                        return next;
                      })
                    }
                  />
                )}
              </label>
            ))}
          </div>
        </McpIconsContext.Provider>
        <div className="mt-7 flex justify-center">
          <button
            type="button"
            onClick={save}
            className="inline-flex h-10 w-[240px] items-center justify-center rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90"
          >
            Save
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-1 animate-in flex-col duration-200 fade-in">
      <div className="text-center">
        <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
          Bring your setup with you
        </h1>
        <p className="mt-1.5 text-[14px] text-muted-soft">
          Found existing tools on this computer. Pick what you want to import.
        </p>
      </div>
      <div
        role="group"
        aria-label="Apps to import from"
        className="mt-6 flex flex-wrap justify-center gap-2"
      >
        {/* Apps with nothing to bring aren't shown at all. */}
        {scan.apps
          .filter(app => useful.has(app.id))
          .map(app => {
            const on = choices.apps.has(app.id);

            return (
              <button
                key={app.id}
                type="button"
                aria-pressed={on}
                disabled={busy}
                onClick={() => toggleApp(app.id)}
                className={cn(
                  'inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg border px-3.5 text-[13px] font-medium shadow-xs transition-[background-color,border-color,color,box-shadow] duration-(--duration-fast) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50',
                  on
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-hairline-strong bg-surface text-ink hover:border-ink/50 hover:bg-surface-hover',
                )}
              >
                <AppLogo app={app.id} />
                <span>{app.name}</span>
                <span
                  aria-hidden
                  className={cn(
                    'flex size-4 items-center justify-center rounded-full border transition-colors',
                    on
                      ? 'border-canvas/30 bg-canvas text-ink'
                      : 'border-hairline-strong bg-transparent',
                  )}
                >
                  {on && <CheckIcon className="size-2.5 stroke-[2.75]" />}
                </span>
              </button>
            );
          })}
      </div>
      <div className="mt-6 divide-y divide-hairline-soft border-y border-hairline-soft">
        {kinds.length === 0 && (
          <p className="py-6 text-center text-[13px] text-muted-soft">
            Pick at least one app above.
          </p>
        )}
        {kinds.map(k => {
          const Icon = ICONS[k.id];
          const shown = shownItems(scan, k.id, choices.apps);
          const chosen = chosenItems(scan, k.id, choices);
          const fresh = newItems(shown).length;

          return (
            <div
              key={k.id}
              className="flex items-center justify-between gap-3 py-3"
            >
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <Icon className="size-4 shrink-0 text-muted-ink" />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-ink">
                    {fresh > 0
                      ? kindTitle(k.id, chosen.length, fresh)
                      : kindTitle(k.id, shown.length, shown.length)}
                  </div>
                  <div className="truncate text-[12px] text-muted-soft">
                    {kindPreview(
                      chosen.map(i => i.name),
                      fresh,
                      shown.length - fresh,
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDraft(choices.skipped[k.id]);
                  setEditing(k.id);
                }}
                className="shrink-0 text-[12px] font-medium text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
              >
                Edit
              </button>
              <Switch
                aria-label={`Import ${k.many}`}
                checked={choices.kinds[k.id] && chosen.length > 0}
                disabled={busy || chosen.length === 0}
                onCheckedChange={checked =>
                  setChoices(c => ({
                    ...c,
                    kinds: {...c.kinds, [k.id]: checked},
                  }))
                }
              />
            </div>
          );
        })}
      </div>
      {error && (
        <p className="mt-3 text-center text-[12px] text-error-ink">{error}</p>
      )}
      <div className="mt-8 flex flex-col items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void (nothing
              ? run(() => onFinish(undefined, {skipped: true}))
              : runImport())
          }
          className="inline-flex h-10 w-[240px] items-center justify-center gap-2 rounded-lg bg-ink text-[14px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {importing ? (
            <>
              <Loader2Icon className="size-4 animate-spin" /> Importing…
            </>
          ) : nothing ? (
            'Continue'
          ) : (
            'Import and continue'
          )}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => onFinish(undefined, {skipped: true}))}
          className="text-[13px] text-muted-soft transition-colors hover:text-ink disabled:opacity-50"
        >
          Skip this step
        </button>
      </div>
    </div>
  );
}
