import type {Place} from '@n8n-werk/protocol/host-api/inputs';
import {
  HOOK_TRIGGERS,
  type HookTrigger,
  type ScriptRunState,
} from '@n8n-werk/protocol/host-api/scripts';
import {
  ExternalLinkIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {
  PanelAction,
  PanelEmpty,
  PanelHeader,
  PanelSubTabs,
} from '@/components/panel-header';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useArtifacts} from '@/features/artifacts/context';
import {type Edge, WithSplitMenu} from '@/features/panes';
import {cn} from '@/lib/utils';

import {useScripts} from './use-scripts';

type ScriptsTab = 'scripts' | 'hooks';

const HOOK_TRIGGER_LABELS: Record<HookTrigger, string> = {
  'worktree:create': 'On worktree create',
  'worktree:archive': 'On worktree archive',
  'worktree:land': 'On worktree land',
  'agent:start': 'Before agent starts',
  'agent:finished': 'After agent finishes',
  'thread:create': 'On thread create',
  'thread:archive': 'On thread archive',
  'git:commit': 'On git commit',
};

function formatRunMeta(run: ScriptRunState | undefined): string | undefined {
  if (!run) return undefined;
  if (run.status === 'running') return 'Running';
  if (run.status === 'stopped') return 'Stopped';

  const duration =
    run.startedAt && run.finishedAt
      ? `${((run.finishedAt - run.startedAt) / 1000).toFixed(1)}s`
      : undefined;

  if (run.status === 'succeeded') {
    return duration ? `Done · ${duration}` : 'Done';
  }

  if (run.status === 'failed') {
    const code =
      run.exitCode !== undefined && run.exitCode !== null
        ? `exit ${run.exitCode}`
        : 'failed';

    return duration ? `${code} · ${duration}` : code;
  }

  return undefined;
}

export function ScriptsPanel({
  place,
  active,
  onOpenInTerminal,
}: {
  place: Place | null;
  active: boolean;
  onOpenInTerminal?: (command: string, split?: Edge) => void;
}) {
  const {
    scripts,
    hooks,
    runs,
    error,
    available,
    createScript,
    updateScript,
    deleteScript,
    createHook,
    updateHook,
    deleteHook,
    run,
    stop,
  } = useScripts(place, active);

  const {canSplit} = useArtifacts();
  const [tab, setTab] = useState<ScriptsTab>('scripts');
  const [creating, setCreating] = useState(false);
  const [selectedScriptId, setSelectedScriptId] = useState<string | null>(null);
  const [selectedHookId, setSelectedHookId] = useState<string | null>(null);

  // Create form state
  const [newName, setNewName] = useState('');
  const [newCommand, setNewCommand] = useState('');
  const [newHookTrigger, setNewHookTrigger] =
    useState<HookTrigger>('worktree:create');

  // Inline edit state
  const [editingScriptId, setEditingScriptId] = useState<string | null>(null);
  const [editScriptName, setEditScriptName] = useState('');
  const [editScriptCommand, setEditScriptCommand] = useState('');

  const [editingHookId, setEditingHookId] = useState<string | null>(null);
  const [editHookCommand, setEditHookCommand] = useState('');

  const outputRef = useRef<HTMLPreElement | null>(null);

  const placeKey = place
    ? `${place.workspaceId}:${place.worktreeId ?? 'local'}:${place.placement}`
    : '';

  const [prevPlaceKey, setPrevPlaceKey] = useState(placeKey);

  if (prevPlaceKey !== placeKey) {
    setPrevPlaceKey(placeKey);
    setCreating(false);
    setNewName('');
    setNewCommand('');
    setEditingScriptId(null);
    setEditingHookId(null);
    setSelectedScriptId(null);
    setSelectedHookId(null);
  }

  const selectedScript =
    scripts.find(s => s.id === selectedScriptId) ?? scripts[0] ?? null;

  const selectedHook =
    hooks.find(h => h.id === selectedHookId) ?? hooks[0] ?? null;

  const activeHooksCount = hooks.filter(h => h.enabled).length;

  const drawerItem =
    tab === 'scripts' && selectedScript
      ? {
          id: selectedScript.id,
          kind: 'script' as const,
          name: selectedScript.name,
          command: selectedScript.command,
          run: runs[selectedScript.id],
        }
      : tab === 'hooks' && selectedHook
        ? {
            id: selectedHook.id,
            kind: 'hook' as const,
            name: HOOK_TRIGGER_LABELS[selectedHook.trigger],
            command: selectedHook.command,
            run: runs[selectedHook.id],
          }
        : null;

  const drawerOutput = drawerItem?.run?.output.length
    ? drawerItem.run.output
    : drawerItem
      ? [`$ ${drawerItem.command}`]
      : [];

  useEffect(() => {
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [drawerOutput.length, drawerItem?.id]);

  const handleCreateScript = async () => {
    const name = newName.trim();
    const command = newCommand.trim();
    if (!name || !command) return;
    const created = await createScript({name, command});

    if (created) {
      setSelectedScriptId(created.id);
      setNewName('');
      setNewCommand('');
      setCreating(false);
    }
  };

  const handleCreateHook = async () => {
    const command = newCommand.trim();
    if (!command) return;
    const created = await createHook({
      trigger: newHookTrigger,
      command,
      enabled: true,
    });

    if (created) {
      setSelectedHookId(created.id);
      setNewCommand('');
      setCreating(false);
    }
  };

  const saveScriptEdit = async (id: string) => {
    const name = editScriptName.trim();
    const command = editScriptCommand.trim();
    setEditingScriptId(null);
    if (!name || !command) return;
    await updateScript({id, name, command});
  };

  const saveHookEdit = async (id: string) => {
    const command = editHookCommand.trim();
    setEditingHookId(null);
    if (!command) return;
    await updateHook({id, command});
  };

  if (!available) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
        <p className="text-[12.5px] font-medium text-ink">
          Scripts are available on local workspaces
        </p>
        <p className="mt-1 text-[11.5px] text-muted-soft">
          Open a local project or worktree to run scripts and lifecycle hooks.
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Scripts"
        actions={
          <Tooltip>
            <TooltipTrigger
              render={
                <PanelAction
                  onClick={() => setCreating(v => !v)}
                  aria-label={
                    creating
                      ? 'Close form'
                      : tab === 'scripts'
                        ? 'Add a new script'
                        : 'Add a new lifecycle hook'
                  }
                />
              }
            >
              {creating ? <XIcon size={13} /> : <PlusIcon size={13} />}
            </TooltipTrigger>
            <TooltipContent side="left">
              {creating
                ? 'Close form'
                : tab === 'scripts'
                  ? 'Add a new script'
                  : 'Add a new lifecycle hook'}
            </TooltipContent>
          </Tooltip>
        }
      >
        <PanelSubTabs
          value={tab}
          onChange={setTab}
          tabs={[
            {id: 'scripts', label: 'Scripts', count: scripts.length},
            {id: 'hooks', label: 'Hooks', count: activeHooksCount},
          ]}
        />
      </PanelHeader>

      {error && (
        <div className="shrink-0 border-b border-hairline-soft bg-destructive/10 px-3.5 py-2 text-[11px] text-destructive">
          {error}
        </div>
      )}

      {creating && (
        <div className="shrink-0 border-b border-hairline-soft bg-surface/50 px-3.5 py-3">
          {tab === 'scripts' ? (
            <div className="space-y-2">
              <input
                dir="auto"
                type="text"
                autoFocus
                placeholder="Script name"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Escape') setCreating(false);
                }}
                className="w-full bg-transparent text-[12.5px] font-medium text-ink placeholder:text-muted-soft/70 focus:outline-none"
              />
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <span className="text-muted-soft/70 select-none">$</span>
                <input
                  type="text"
                  placeholder="pnpm --filter desktop dev"
                  value={newCommand}
                  onChange={e => setNewCommand(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') void handleCreateScript();
                    if (e.key === 'Escape') setCreating(false);
                  }}
                  className="w-full bg-transparent font-mono text-[11px] text-ink placeholder:text-muted-soft/60 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="cursor-pointer rounded-(--radius-xs) px-2 py-1 text-[11px] text-muted-soft hover:bg-floor-hover hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!newName.trim() || !newCommand.trim()}
                  onClick={() => void handleCreateScript()}
                  className="cursor-pointer rounded-(--radius-xs) bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Add script
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <Select
                value={newHookTrigger}
                onValueChange={v => {
                  if (v) setNewHookTrigger(v as HookTrigger);
                }}
              >
                <SelectTrigger
                  size="sm"
                  className="h-7 w-full border-hairline-soft bg-canvas/60 text-[12px] text-ink"
                >
                  <SelectValue>
                    {HOOK_TRIGGER_LABELS[newHookTrigger]}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {HOOK_TRIGGERS.map(trigger => (
                    <SelectItem
                      key={trigger}
                      value={trigger}
                      className="text-[12px]"
                    >
                      {HOOK_TRIGGER_LABELS[trigger]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex items-center gap-1.5 font-mono text-[11px]">
                <span className="text-muted-soft/70 select-none">$</span>
                <input
                  type="text"
                  autoFocus
                  placeholder="pnpm install --frozen-lockfile"
                  value={newCommand}
                  onChange={e => setNewCommand(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') void handleCreateHook();
                    if (e.key === 'Escape') setCreating(false);
                  }}
                  className="w-full bg-transparent font-mono text-[11px] text-ink placeholder:text-muted-soft/60 focus:outline-none"
                />
              </div>
              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                <button
                  type="button"
                  onClick={() => setCreating(false)}
                  className="cursor-pointer rounded-(--radius-xs) px-2 py-1 text-[11px] text-muted-soft hover:bg-floor-hover hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!newCommand.trim()}
                  onClick={() => void handleCreateHook()}
                  className="cursor-pointer rounded-(--radius-xs) bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Add hook
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {tab === 'scripts' ? (
          scripts.length === 0 ? (
            // While the add form is open above, the empty state would only repeat it.
            !creating && (
              <PanelEmpty
                title="No scripts yet"
                action={{label: 'Add script', onClick: () => setCreating(true)}}
              >
                Save commands you run often, like dev servers, tests, or builds.
              </PanelEmpty>
            )
          ) : (
            <div className="space-y-0.5">
              {scripts.map(s => {
                const isSelected = selectedScript?.id === s.id;
                const runState = runs[s.id];
                const isRunning = runState?.status === 'running';
                const isEditing = editingScriptId === s.id;

                return (
                  <div
                    key={s.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setSelectedScriptId(s.id)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedScriptId(s.id);
                      }
                    }}
                    className={cn(
                      'group flex cursor-pointer items-center gap-2 rounded-(--radius-sm) px-2 py-2 transition-colors',
                      isSelected ? 'bg-selected' : 'hover:bg-floor-hover',
                    )}
                  >
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              setSelectedScriptId(s.id);
                              if (isRunning) void stop(s.id, 'script');
                              else void run(s.id, 'script');
                            }}
                            aria-label={
                              isRunning
                                ? 'Stop running script'
                                : 'Run script in this checkout'
                            }
                            className={cn(
                              'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-xs) transition-colors',
                              isRunning
                                ? 'text-destructive hover:bg-floor-hover'
                                : 'text-muted-soft hover:bg-floor-hover hover:text-ink',
                            )}
                          />
                        }
                      >
                        {isRunning ? (
                          <SquareIcon size={11} />
                        ) : (
                          <PlayIcon size={11} />
                        )}
                      </TooltipTrigger>
                      <TooltipContent side="left">
                        {isRunning
                          ? 'Stop running script'
                          : 'Run script in this checkout'}
                      </TooltipContent>
                    </Tooltip>

                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <div
                          className="space-y-1"
                          onBlur={e => {
                            if (
                              !e.currentTarget.contains(
                                e.relatedTarget as Node | null,
                              )
                            ) {
                              void saveScriptEdit(s.id);
                            }
                          }}
                        >
                          <input
                            type="text"
                            autoFocus
                            value={editScriptName}
                            onClick={e => e.stopPropagation()}
                            onChange={e => setEditScriptName(e.target.value)}
                            onKeyDown={e => {
                              e.stopPropagation();
                              if (e.key === 'Enter') void saveScriptEdit(s.id);
                              if (e.key === 'Escape') setEditingScriptId(null);
                            }}
                            className="h-5 w-full rounded-(--radius-xs) bg-canvas px-1.5 text-[12px] font-medium text-ink ring-1 ring-hairline focus:outline-none"
                          />
                          <input
                            type="text"
                            value={editScriptCommand}
                            onClick={e => e.stopPropagation()}
                            onChange={e => setEditScriptCommand(e.target.value)}
                            onKeyDown={e => {
                              e.stopPropagation();
                              if (e.key === 'Enter') void saveScriptEdit(s.id);
                              if (e.key === 'Escape') setEditingScriptId(null);
                            }}
                            className="h-5 w-full rounded-(--radius-xs) bg-canvas px-1.5 font-mono text-[10.5px] text-ink ring-1 ring-hairline focus:outline-none"
                          />
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-medium text-ink">
                              {s.name}
                            </span>
                            {runState?.status === 'failed' && (
                              <span className="shrink-0 font-mono text-[10px] text-destructive">
                                failed
                              </span>
                            )}
                          </div>
                          <div className="truncate font-mono text-[10.5px] text-muted-soft">
                            {s.command}
                          </div>
                        </>
                      )}
                    </div>

                    {!isEditing && (
                      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label="Edit script name and command"
                                onClick={e => {
                                  e.stopPropagation();
                                  setEditingScriptId(s.id);
                                  setEditScriptName(s.name);
                                  setEditScriptCommand(s.command);
                                }}
                                className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink"
                              />
                            }
                          >
                            <PencilIcon size={11} />
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            Edit script name and command
                          </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label="Delete script"
                                onClick={e => {
                                  e.stopPropagation();
                                  void deleteScript(s.id);
                                }}
                                className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-destructive"
                              />
                            }
                          >
                            <Trash2Icon size={11} />
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            Delete script
                          </TooltipContent>
                        </Tooltip>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )
        ) : hooks.length === 0 ? (
          !creating && (
            <PanelEmpty
              title="No hooks yet"
              action={{label: 'Add hook', onClick: () => setCreating(true)}}
            >
              Run commands automatically on worktree, thread, agent, or git
              lifecycle events.
            </PanelEmpty>
          )
        ) : (
          <div className="space-y-0.5">
            {hooks.map(h => {
              const isSelected = selectedHook?.id === h.id;
              const runState = runs[h.id];
              const isRunning = runState?.status === 'running';
              const isEditing = editingHookId === h.id;

              return (
                <div
                  key={h.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedHookId(h.id)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedHookId(h.id);
                    }
                  }}
                  className={cn(
                    'group flex cursor-pointer items-center gap-2 rounded-(--radius-sm) px-2 py-2 transition-colors',
                    isSelected ? 'bg-selected' : 'hover:bg-floor-hover',
                  )}
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            setSelectedHookId(h.id);
                            if (isRunning) void stop(h.id, 'hook');
                            else void run(h.id, 'hook');
                          }}
                          aria-label={
                            isRunning
                              ? 'Stop running hook'
                              : 'Test run this hook now'
                          }
                          className={cn(
                            'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-xs) transition-colors',
                            isRunning
                              ? 'text-destructive hover:bg-floor-hover'
                              : 'text-muted-soft hover:bg-floor-hover hover:text-ink',
                          )}
                        />
                      }
                    >
                      {isRunning ? (
                        <SquareIcon size={11} />
                      ) : (
                        <PlayIcon size={11} />
                      )}
                    </TooltipTrigger>
                    <TooltipContent side="left">
                      {isRunning
                        ? 'Stop running hook'
                        : 'Test run this hook now'}
                    </TooltipContent>
                  </Tooltip>

                  <div
                    className={cn(
                      'min-w-0 flex-1 transition-opacity',
                      !h.enabled && 'opacity-45',
                    )}
                  >
                    <div className="truncate text-[12.5px] font-medium text-ink">
                      {HOOK_TRIGGER_LABELS[h.trigger]}
                    </div>
                    {isEditing ? (
                      <input
                        type="text"
                        autoFocus
                        value={editHookCommand}
                        onClick={e => e.stopPropagation()}
                        onChange={e => setEditHookCommand(e.target.value)}
                        onBlur={() => void saveHookEdit(h.id)}
                        onKeyDown={e => {
                          e.stopPropagation();
                          if (e.key === 'Enter') void saveHookEdit(h.id);
                          if (e.key === 'Escape') setEditingHookId(null);
                        }}
                        className="mt-0.5 h-5 w-full rounded-(--radius-xs) bg-canvas px-1.5 font-mono text-[10.5px] text-ink ring-1 ring-hairline focus:outline-none"
                      />
                    ) : (
                      <div
                        onDoubleClick={e => {
                          e.stopPropagation();
                          setEditingHookId(h.id);
                          setEditHookCommand(h.command);
                        }}
                        className="truncate font-mono text-[10.5px] text-muted-soft"
                      >
                        {h.command}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {!isEditing && (
                      <>
                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label="Edit hook command"
                                onClick={e => {
                                  e.stopPropagation();
                                  setEditingHookId(h.id);
                                  setEditHookCommand(h.command);
                                }}
                                className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-floor-hover hover:text-ink"
                              />
                            }
                          >
                            <PencilIcon size={11} />
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            Edit hook command
                          </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                          <TooltipTrigger
                            render={
                              <button
                                type="button"
                                aria-label="Delete hook"
                                onClick={e => {
                                  e.stopPropagation();
                                  void deleteHook(h.id);
                                }}
                                className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 hover:bg-floor-hover hover:text-destructive"
                              />
                            }
                          >
                            <Trash2Icon size={11} />
                          </TooltipTrigger>
                          <TooltipContent side="top">
                            Delete hook
                          </TooltipContent>
                        </Tooltip>
                      </>
                    )}

                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            onClick={e => {
                              e.stopPropagation();
                              void updateHook({id: h.id, enabled: !h.enabled});
                            }}
                            aria-label={
                              h.enabled
                                ? 'Disable automatic hook'
                                : 'Enable automatic hook'
                            }
                            className={cn(
                              'flex cursor-pointer items-center gap-1.5 rounded-(--radius-xs) px-1.5 py-0.5 text-[10.5px] transition-colors',
                              h.enabled
                                ? 'text-muted-ink hover:bg-floor-hover hover:text-ink'
                                : 'text-muted-soft hover:bg-floor-hover hover:text-ink',
                            )}
                          />
                        }
                      >
                        <span
                          className={cn(
                            'size-1.5 rounded-full',
                            h.enabled
                              ? 'bg-diff-insert-ink'
                              : 'bg-muted-soft/50',
                          )}
                        />
                        <span>{h.enabled ? 'On' : 'Off'}</span>
                      </TooltipTrigger>
                      <TooltipContent side="top">
                        {h.enabled
                          ? 'Disable hook so it stops running automatically'
                          : 'Enable hook to run automatically'}
                      </TooltipContent>
                    </Tooltip>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {drawerItem && (
        <div className="shrink-0 border-t border-hairline-soft bg-surface/60">
          <div className="flex items-center justify-between px-3 py-1.5">
            <div className="flex min-w-0 items-center gap-2">
              {drawerItem.run?.status === 'running' && (
                <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-diff-insert-ink" />
              )}
              <span className="truncate text-[11.5px] font-medium text-ink">
                {drawerItem.name}
              </span>
              {formatRunMeta(drawerItem.run) && (
                <span
                  className={cn(
                    'shrink-0 font-mono text-[10px]',
                    drawerItem.run?.status === 'failed'
                      ? 'text-destructive'
                      : 'text-muted-soft',
                  )}
                >
                  {formatRunMeta(drawerItem.run)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={
                        drawerItem.run?.status === 'running'
                          ? 'Restart and re-run from scratch'
                          : 'Re-run this command'
                      }
                      onClick={() => void run(drawerItem.id, drawerItem.kind)}
                      className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink"
                    />
                  }
                >
                  <RotateCwIcon size={11} />
                </TooltipTrigger>
                <TooltipContent side="top">
                  {drawerItem.run?.status === 'running'
                    ? 'Restart and re-run from scratch'
                    : 'Re-run this command'}
                </TooltipContent>
              </Tooltip>

              {onOpenInTerminal && (
                <WithSplitMenu
                  openLabel="Open in terminal"
                  onOpen={() => onOpenInTerminal(drawerItem.command)}
                  onSplit={
                    canSplit
                      ? edge => onOpenInTerminal(drawerItem.command, edge)
                      : undefined
                  }
                >
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          aria-label="Run this command in a new terminal tab"
                          onClick={() => onOpenInTerminal(drawerItem.command)}
                          className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink"
                        />
                      }
                    >
                      <ExternalLinkIcon size={11} />
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      Run this command in a new terminal tab
                    </TooltipContent>
                  </Tooltip>
                </WithSplitMenu>
              )}
            </div>
          </div>
          <pre
            ref={outputRef}
            className="max-h-36 overflow-auto border-t border-hairline-soft px-3 py-2 font-mono text-[10.5px] leading-relaxed whitespace-pre-wrap text-muted-ink"
          >
            {drawerOutput.join('\n')}
          </pre>
        </div>
      )}
    </div>
  );
}
