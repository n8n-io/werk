import type {BotInput} from '@n8n-werk/protocol/host-api/bots';
import type {
  ImportAppId,
  ImportItem,
  ImportScan,
} from '@n8n-werk/protocol/host-api/imports';
import {
  BotIcon,
  BugIcon,
  CheckIcon,
  ChevronRightIcon,
  DownloadIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchIcon,
  InboxIcon,
  Loader2Icon,
  SparklesIcon,
} from 'lucide-react';
import {type ReactNode, useEffect, useState} from 'react';
import {
  type SimpleIcon,
  siClaudecode,
  siCursor,
  siOpencode,
} from 'simple-icons';

import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

type TabId = 'workspace' | 'import' | 'bot';

const APP_ICONS: Partial<Record<ImportAppId, SimpleIcon>> = {
  'claude-code': siClaudecode,
  cursor: siCursor,
  opencode: siOpencode,
};

function AppMark({app, className}: {app: ImportAppId; className?: string}) {
  const icon = APP_ICONS[app];
  if (!icon) return null;

  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn('size-3.5 shrink-0', className)}
      fill="currentColor"
    >
      <path d={icon.path} />
    </svg>
  );
}

interface BotStarter {
  id: string;
  name: string;
  detail: string;
  icon: typeof BugIcon;
  draft: BotInput;
}

const BOT_STARTERS: BotStarter[] = [
  {
    id: 'bug-monitor',
    name: 'Bug monitor',
    detail: 'Watch error spikes & Slack bug reports, then draft Linear tickets',
    icon: BugIcon,
    draft: {
      name: 'Bug monitor',
      job: 'You watch PostHog error spikes and Slack bug reports for regressions. Group duplicates, summarize likely impact and repro steps, and ask before filing or escalating Linear tickets.',
      face: 'citrus',
      shape: 'orb',
      mcpServers: ['posthog', 'linear', 'slack'],
      policy: 'ask',
      routines: [
        {
          prompt:
            'Check for new error spikes or bug reports from the last hour. Group duplicates and flag any regressions that need a Linear ticket.',
          schedule: {kind: 'hourly', minute: 0},
          enabled: true,
        },
      ],
    },
  },
  {
    id: 'feedback-triage',
    name: 'Feedback triage',
    detail: 'Pull user feedback from Slack & email and link themes to Linear',
    icon: InboxIcon,
    draft: {
      name: 'Feedback triage',
      job: 'You collect product feedback from Slack channels and Gmail threads. Group recurring themes, link them to existing Linear issues or draft new ones, and ask before posting updates.',
      face: 'lagoon',
      shape: 'cushion',
      mcpServers: ['slack', 'gmail', 'linear'],
      policy: 'ask',
      routines: [
        {
          prompt:
            'Review new customer feedback in Slack and Gmail from the last day. Group recurring themes and map them to Linear issues.',
          schedule: {kind: 'weekdays', time: '09:00'},
          enabled: true,
        },
      ],
    },
  },
  {
    id: 'pr',
    name: 'PR watcher',
    detail: 'Review new pull requests and summarize CI failures',
    icon: GitBranchIcon,
    draft: {
      name: 'PR watcher',
      job: 'You keep an eye on open pull requests and CI checks. When something fails or waits on review, summarize the root cause and link directly to the PR.',
      face: 'iris',
      shape: 'drop',
      mcpServers: ['linear', 'slack'],
      policy: 'auto',
      routines: [
        {
          prompt:
            'Check open PRs waiting for review or failing CI and post a short status summary.',
          schedule: {kind: 'weekdays', time: '10:00'},
          enabled: true,
        },
      ],
    },
  },
];

function TopLuminance() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 h-[340px]"
      style={{
        background:
          'radial-gradient(50% 60% at 50% 0%, rgba(255,255,255,0.05) 0%, rgba(255,255,255,0) 100%)',
      }}
    />
  );
}

function WorkspacePanel({
  isLocal,
  busy,
  onOpenFolder,
}: {
  isLocal: boolean;
  busy: boolean;
  onOpenFolder: () => void;
}) {
  let ctaLabel = isLocal ? 'Choose folder…' : 'New workspace';
  if (busy) ctaLabel = 'Opening workspace…';

  return (
    <div className="flex flex-1 flex-col items-center justify-center text-center">
      <div className="flex size-12 items-center justify-center rounded-xl border border-hairline-soft bg-surface text-ink">
        <FolderPlusIcon className="size-5" />
      </div>
      <div className="mt-4 text-[15px] font-medium text-ink">
        {isLocal ? 'Open a local folder' : 'Create a workspace'}
      </div>
      <p className="mt-1 max-w-[330px] text-[13px] text-muted-soft">
        {isLocal
          ? 'n8n Werk reads and edits only inside the folders you add. Pick a folder to start your first thread right away.'
          : 'Each thread works on its own copy of your repository in a cloud sandbox, so nothing runs on this device.'}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onOpenFolder}
        className="mt-5 inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-ink px-4 text-[13px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {busy ? (
          <Loader2Icon className="size-3.5 animate-spin" />
        ) : (
          <FolderOpenIcon className="size-3.5" />
        )}
        {ctaLabel}
      </button>
    </div>
  );
}

function ImportPanel({
  scanning,
  projects,
  appNames,
  selected,
  busy,
  onToggleProject,
  onToggleAll,
  onImport,
  onOpenFolderTab,
}: {
  scanning: boolean;
  projects: ImportItem[];
  appNames: string;
  selected: Set<string>;
  busy: boolean;
  onToggleProject: (id: string) => void;
  onToggleAll: () => void;
  onImport: () => void;
  onOpenFolderTab: () => void;
}) {
  if (scanning) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-[13px] text-muted-soft">
        <Loader2Icon className="size-4 animate-spin" />
        Scanning for workspaces…
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center text-center">
        <div className="text-[14px] font-medium text-ink">
          No workspaces found to import
        </div>
        <p className="mt-1 max-w-[300px] text-[13px] text-muted-soft">
          We checked Cursor, Claude Code, Codex, and OpenCode on this computer.
        </p>
        <button
          type="button"
          onClick={onOpenFolderTab}
          className="mt-4 inline-flex h-8 cursor-pointer items-center rounded-lg border border-hairline bg-surface px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-floor-hover"
        >
          Open a folder instead
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[14px] font-medium text-ink">
          Found {projects.length}{' '}
          {projects.length === 1 ? 'workspace' : 'workspaces'}
          {appNames ? ` in ${appNames}` : ''}
        </div>
        <button
          type="button"
          onClick={onToggleAll}
          className="cursor-pointer text-[12px] text-muted-soft transition-colors hover:text-ink"
        >
          {selected.size === projects.length ? 'Clear' : 'Select all'}
        </button>
      </div>
      <div className="mt-3 max-h-[220px] divide-y divide-hairline-soft overflow-y-auto border-y border-hairline-soft">
        {projects.map(p => {
          const on = selected.has(p.id);
          const shortPath = p.path?.replace(/^\/Users\/[^/]+/, '~');

          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onToggleProject(p.id)}
              className="flex w-full cursor-pointer items-center gap-3 py-2.5 text-left"
            >
              <span
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
                  on
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-hairline-strong bg-transparent',
                )}
              >
                {on && <CheckIcon className="size-3" />}
              </span>
              <span className="text-[13px] font-medium text-ink">{p.name}</span>
              <span className="min-w-0 flex-1 truncate text-[12px] text-muted-soft">
                {shortPath}
              </span>
              <span className="flex shrink-0 items-center gap-1.5 text-muted-soft">
                {p.from.map(app => (
                  <AppMark key={app} app={app} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-between">
        <span className="text-[12px] text-muted-soft">
          Nothing in your other tools changes.
        </span>
        <button
          type="button"
          disabled={busy || selected.size === 0}
          onClick={onImport}
          className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg bg-ink px-4 text-[13px] font-medium text-canvas transition-opacity hover:opacity-90 disabled:opacity-40"
        >
          {busy && <Loader2Icon className="size-3.5 animate-spin" />}
          {busy
            ? 'Importing…'
            : `Import ${selected.size} ${selected.size === 1 ? 'workspace' : 'workspaces'}`}
        </button>
      </div>
    </div>
  );
}

function BotPanel({onCreateBot}: {onCreateBot: (draft?: BotInput) => void}) {
  return (
    <div className="flex flex-1 flex-col">
      <div className="text-[14px] font-medium text-ink">
        Start with an autonomous bot
      </div>
      <p className="mt-0.5 text-[12.5px] text-muted-soft">
        Pick a template to customize, or build one from scratch.
      </p>
      <div className="mt-3 divide-y divide-hairline-soft border-y border-hairline-soft">
        {BOT_STARTERS.map(b => {
          const Icon = b.icon;

          return (
            <button
              key={b.id}
              type="button"
              onClick={() => onCreateBot(b.draft)}
              className="-mx-2 flex w-[calc(100%+16px)] cursor-pointer items-center gap-3 rounded-md px-2 py-2.5 text-left transition-colors hover:bg-floor-hover"
            >
              <Icon className="size-4 shrink-0 text-muted-ink" />
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium text-ink">{b.name}</div>
                <div className="truncate text-[12px] text-muted-soft">
                  {b.detail}
                </div>
              </div>
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-soft" />
            </button>
          );
        })}
      </div>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          onClick={() => onCreateBot(undefined)}
          className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-muted-soft transition-colors hover:text-ink"
        >
          <SparklesIcon className="size-3.5" />
          Create a custom bot →
        </button>
      </div>
    </div>
  );
}

export function Welcome({
  onCreateProject,
  onCreateBot,
}: {
  onCreateProject: () => void;
  onCreateBot: (draft?: BotInput) => void;
}): ReactNode {
  const isLocal = Boolean(local());
  const [tab, setTab] = useState<TabId>('workspace');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [scan, setScan] = useState<ImportScan | null>(null);
  const [scanning, setScanning] = useState(isLocal);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const api = local();
    if (!api) return;
    let live = true;
    void api
      .scanImports()
      .then(result => {
        if (!live) return;
        setScan(result);
        const fresh = result.projects.filter(p => !p.existing);
        setSelected(new Set(fresh.slice(0, 2).map(p => p.id)));
      })
      .catch(() => {
        if (live)
          setScan({apps: [], connections: [], projects: [], skills: []});
      })
      .finally(() => {
        if (live) setScanning(false);
      });

    return () => {
      live = false;
    };
  }, []);

  const freshProjects = (scan?.projects ?? []).filter(p => !p.existing);
  const appNames = (scan?.apps ?? []).map(a => a.name).join(' & ');

  const openFolder = async () => {
    setError(null);
    const api = local();

    if (!api) {
      onCreateProject();

      return;
    }

    setBusy(true);

    try {
      const paths = await api.pickFolders();
      const first = paths?.[0];
      if (!paths || !first) return;
      const name = first.split('/').filter(Boolean).pop() ?? 'Workspace';
      await host.createProject({
        name,
        sources: paths.map(path => ({kind: 'folder' as const, path})),
      });
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleProject = (id: string) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);

      return next;
    });

  const toggleAll = () => {
    if (selected.size === freshProjects.length) setSelected(new Set());
    else setSelected(new Set(freshProjects.map(p => p.id)));
  };

  const importSelected = async () => {
    const api = local();
    if (!api || selected.size === 0) return;
    setError(null);
    setBusy(true);

    try {
      const result = await api.runImport({
        connections: [],
        projects: [...selected],
        skills: [],
      });

      if (result.problems.length > 0 && result.projects === 0) {
        setError(result.problems[0] ?? 'Import failed.');

        return;
      }

      if (result.projects > 0) {
        const ws = await host.getWorkspace();
        const imported =
          ws.projects.find(p =>
            p.sources.some(s => s.kind === 'folder' && selected.has(s.path)),
          ) ?? ws.projects[0];

        if (!ws.activeProjectId && imported) {
          await host.newThread(imported.id);
        }
      }
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const tabs: {id: TabId; label: string; icon: typeof FolderOpenIcon}[] = [
    {id: 'workspace', label: 'Start with a workspace', icon: FolderOpenIcon},
    ...(isLocal
      ? [
          {
            id: 'import' as const,
            label: 'Import workspace',
            icon: DownloadIcon,
          },
        ]
      : []),
    {id: 'bot', label: 'Start with a bot', icon: BotIcon},
  ];

  return (
    <div className="relative isolate flex min-h-full w-full flex-col items-center justify-center overflow-y-auto px-6 py-12">
      <TopLuminance />
      <div className="relative z-10 flex w-full max-w-[740px] flex-col items-center animate-in fade-in slide-in-from-bottom-2 duration-200">
        <div className="text-center">
          <h1 className="text-[22px] font-semibold tracking-[-0.025em] text-ink">
            Ready when you are
          </h1>
          <p className="mt-1.5 text-[14px] text-muted-soft">
            {isLocal
              ? 'Choose how you want to begin: a local workspace, an existing setup, or an autonomous bot.'
              : 'Choose how you want to begin: a workspace or an autonomous bot.'}
          </p>
        </div>

        <div className="mt-7 grid w-full grid-cols-1 gap-4 md:grid-cols-[224px_minmax(0,1fr)] md:items-start">
          <div
            role="tablist"
            tabIndex={-1}
            aria-label="n8n Werk features"
            aria-orientation="vertical"
            onKeyDown={moveTabFocus}
            className="flex flex-col gap-1"
          >
            {tabs.map(t => {
              const Icon = t.icon;
              const isSelected = tab === t.id;

              return (
                <button
                  key={t.id}
                  role="tab"
                  tabIndex={isSelected ? 0 : -1}
                  type="button"
                  aria-selected={isSelected}
                  onClick={() => {
                    setError(null);
                    setTab(t.id);
                  }}
                  className={cn(
                    'flex cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors',
                    isSelected
                      ? 'bg-selected text-ink'
                      : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    <Icon
                      className={cn(
                        'size-4 shrink-0',
                        isSelected ? 'text-ink' : 'text-muted-soft',
                      )}
                    />
                    <span className="truncate text-[13px] font-medium">
                      {t.label}
                    </span>
                  </span>
                  <ChevronRightIcon
                    className={cn(
                      'size-3.5 shrink-0 text-muted-soft transition-opacity',
                      isSelected ? 'opacity-100' : 'opacity-0',
                    )}
                  />
                </button>
              );
            })}
          </div>

          <div
            key={tab}
            role="tabpanel"
            className="flex min-h-[296px] flex-col justify-between rounded-2xl border border-hairline bg-surface-card/35 p-6 shadow-[0_12px_36px_-18px_rgba(0,0,0,0.28)] animate-in fade-in duration-150"
          >
            {tab === 'workspace' && (
              <WorkspacePanel
                isLocal={isLocal}
                busy={busy}
                onOpenFolder={() => void openFolder()}
              />
            )}

            {tab === 'import' && (
              <ImportPanel
                scanning={scanning}
                projects={freshProjects}
                appNames={appNames}
                selected={selected}
                busy={busy}
                onToggleProject={toggleProject}
                onToggleAll={toggleAll}
                onImport={() => void importSelected()}
                onOpenFolderTab={() => setTab('workspace')}
              />
            )}

            {tab === 'bot' && <BotPanel onCreateBot={onCreateBot} />}

            {error && (
              <div className="mt-3 rounded-md bg-danger-soft px-3 py-2 text-[12px] text-danger">
                {error}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
