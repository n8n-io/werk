import type {LocalBranch, Placement} from '@n8n-werk/protocol/host-api/types';
import {ChevronDownIcon, GitBranchIcon, GitForkIcon} from 'lucide-react';
import {type ReactNode, useEffect, useRef, useState} from 'react';

import {CheckIcon, PlusIcon, SpinnerIcon} from '@/components/icons';
import {
  CommandFooter,
  CommandLabel,
  CommandNote,
  CommandSearch,
  commandPanelClass,
} from '@/components/ui/command';
import {menuItemClass} from '@/components/ui/menu-styles';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {host} from '@/lib/host';
import {keyHint} from '@/lib/shortcut-labels';
import {cn} from '@/lib/utils';

import type {PlaceAction} from './place-actions';
import {ActionRows} from './place-actions-picker';
import {BRANCH_LINE, PLACE_ICON_BUTTON} from './place-format';

/** Why a branch can't be switched to right now. */
const WAITING = `Switching waits for the git change under way. ${keyHint('↵')} still opens it in a new worktree.`;

/**
 * Local's branch, as a command-menu popover: type to filter or name a new branch, arrows to move, Enter to switch
 * (or create), ⌘Enter to open the highlighted branch in a new worktree instead. When switching isn't clean (uncommitted
 * changes, or a worktree has the branch) it asks what should happen, and hands anything past a plain checkout to the
 * agent. Below the branches come the place's git actions (pull, merge from, rebase onto and merge into its base) and New worktree. Branches are loaded each time it
 * opens.
 */
export function BranchPicker({
  icon,
  trigger,
  triggerClassName,
  triggerTitle,
  side,
  workspaceId,
  placement,
  repo,
  repoCount = 1,
  current,
  dirty,
  disabled,
  onSwitch,
  onWorktree,
  onGoTo,
  onAgent,
  onNewWorktree,
  actions = [],
}: {
  /** Drawn as the place row's own icon, made a button, rather than as a line under its name. */
  icon?: ReactNode;
  /** Custom trigger label; when given, replaces the default branch-line trigger. */
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Native tooltip text; pass `null` when a custom `<Tooltip>` wraps the trigger. */
  triggerTitle?: string | null;
  side?: 'top' | 'bottom';
  workspaceId: string;
  /** Whose branches: Local's, or Cloud's on the project's machine. */
  placement: Placement;
  /** The one repository it lists and switches, by folder name; all of them when absent. */
  repo?: string;
  /** How many repositories it switches together, shown after the branch when more than one. */
  repoCount?: number;
  /** Local's branch; null while detached. */
  current: string | null;
  /** Local's uncommitted files, which come along when it switches. */
  dirty: number;
  /** A git change is under way: switching waits for it, but the picker still opens to make a worktree. */
  disabled: boolean;
  /** Checks a branch out in Local; with `create`, cuts it as a new branch first. */
  onSwitch: (branch: string, create?: boolean) => void;
  onWorktree: (branch: string) => void;
  /** Goes to the worktree that has a branch checked out, by its name. */
  onGoTo: (worktree: string) => void;
  /** Asks the agent, in a new thread in this checkout, to do a git job. */
  onAgent: (text: string) => void;
  onNewWorktree: () => void;
  /** The place's git actions, listed above New worktree. */
  actions?: PlaceAction[];
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<LocalBranch[] | null>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  /** The branch being switched to while it asks what to do first. */
  const [pending, setPending] = useState<LocalBranch | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const then = (fn: () => void) => () => {
    setOpen(false);
    fn();
  };

  const q = query.trim();
  const needle = q.toLowerCase();
  // Local's own branch first: it's where you are, and the one row with nothing to do.
  const ordered =
    branches &&
    [
      ...branches.filter(b => b.name === current),
      ...branches.filter(b => b.name !== current),
    ].filter(b => !needle || b.name.toLowerCase().includes(needle));

  const exact = branches?.find(b => b.name === q);
  // A name git would take: no spaces, no leading dash.
  const canCreate = !!q && !exact && /^[^-\s]\S*$/.test(q);
  const place = repo ?? (placement === 'cloud' ? 'Cloud' : 'Local');

  interface Choice {
    label: string;
    hint?: string;
    act: () => void;
  }
  const changes = `${dirty} uncommitted ${dirty === 1 ? 'change' : 'changes'}`;

  /** What switching to `b` can do first, when it isn't a clean checkout. */
  const choicesFor = (b: LocalBranch): Choice[] => {
    const back = {label: 'Back', act: () => setPending(null)};
    const leftover = dirty
      ? ` ${place} also has ${changes}: ask me what to do with them before switching.`
      : '';

    if (b.heldBy) {
      const held = b.heldBy;

      return [
        {
          label: `Move ${b.name} into ${place}`,
          hint: 'agent',
          act: () =>
            onAgent(
              `I want \`${b.name}\` checked out in ${place}, but the ${held} worktree has it. Check that worktree for uncommitted or unpushed work and ask me before dropping any, then free the branch there and check \`${b.name}\` out in ${place}.${leftover}`,
            ),
        },
        {label: `Go to the ${held} worktree`, act: () => onGoTo(held)},
        back,
      ];
    }

    return [
      {
        label: 'Bring them along',
        hint: 'git checkout',
        act: () => onSwitch(b.name),
      },
      {
        label: 'Stash them, then switch',
        hint: 'agent',
        act: () =>
          onAgent(
            `Stash the ${changes} in ${place} with a message saying where they came from, then check out \`${b.name}\`. Tell me the stash's name so I can get them back.`,
          ),
      },
      {
        label: 'Commit them, then switch',
        hint: 'agent',
        act: () =>
          onAgent(
            `Commit the ${changes} in ${place} on \`${current ?? 'HEAD'}\` with a fitting message (show me the message and files first), then check out \`${b.name}\`.`,
          ),
      },
      back,
    ];
  };

  // Every row the arrows walk, top to bottom: Create, the branches, the git actions, New worktree; or what to do first.
  type Item =
    | {kind: 'create'}
    | {kind: 'branch'; branch: LocalBranch}
    | {kind: 'action'; action: PlaceAction}
    | {kind: 'worktree'}
    | {kind: 'choice'; choice: Choice};
  const choices = pending ? choicesFor(pending) : null;
  const items: Item[] = choices
    ? choices.map(choice => ({kind: 'choice', choice}) as const)
    : [
        ...(canCreate ? [{kind: 'create'} as const] : []),
        ...(ordered ?? []).map(branch => ({kind: 'branch', branch}) as const),
        ...actions.map(action => ({kind: 'action', action}) as const),
        {kind: 'worktree'},
      ];

  const at = Math.min(active, items.length - 1);

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-item="${at}"]`)
      ?.scrollIntoView({block: 'nearest'});
  }, [at]);

  /** What a row does: Enter or click, or with ⌘ a new worktree for a branch that can have one. */
  const run = (item: Item | undefined, alt = false) => {
    if (!item) return;

    if (item.kind === 'choice') {
      if (item.choice.label === 'Back') return item.choice.act();

      return then(item.choice.act)();
    }

    if (item.kind === 'worktree') return then(onNewWorktree)();
    // A worktree for a branch (⌘) still goes ahead: the host makes it once the change under way is done.
    if (disabled && !(item.kind === 'branch' && alt)) return;
    if (item.kind === 'create') return then(() => onSwitch(q, true))();

    if (item.kind === 'action') {
      if (item.action.blocked) return;

      return then(item.action.act)();
    }

    const b = item.branch;
    if (b.name === current) return;
    if (alt && !b.heldBy) return then(() => onWorktree(b.name))();

    if (b.heldBy || dirty > 0) {
      setPending(b);
      setActive(0);

      return;
    }

    then(() => onSwitch(b.name))();
  };

  const row = cn(menuItemClass, 'cursor-pointer');
  const hover = (i: number) => ({
    'data-item': i,
    'data-active': i === at ? '' : undefined,
    onMouseMove: () => i !== at && setActive(i),
  });

  const firstBranch = canCreate ? 1 : 0;

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        if (!next) return;
        setQuery('');
        setActive(0);
        setPending(null);
        setBranches(null);
        void host
          .listLocalBranches(workspaceId, placement, repo)
          .then(setBranches)
          .catch(() => setBranches([]));
      }}
    >
      {icon ? (
        <PopoverTrigger
          className={PLACE_ICON_BUTTON}
          title={repo ? `Switch ${repo}'s branch` : 'Switch branch'}
          aria-label={repo ? `Switch ${repo}'s branch` : 'Switch branch'}
        >
          {icon}
        </PopoverTrigger>
      ) : trigger ? (
        <PopoverTrigger
          title={
            triggerTitle === null
              ? undefined
              : (triggerTitle ?? (repo ? `${repo}'s branches` : 'Branches'))
          }
          className={triggerClassName}
        >
          <span className="sr-only">
            {triggerTitle ?? (repo ? `${repo}'s branches` : 'Branches')}
          </span>
          {trigger}
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          title={triggerTitle ?? (repo ? `${repo}'s branches` : 'Branches')}
          className={cn(
            BRANCH_LINE,
            '-ml-1 cursor-pointer rounded-(--radius-xs) px-1 text-muted-ink hover:bg-floor-hover hover:text-ink data-popup-open:bg-hairline-soft data-popup-open:text-ink',
          )}
        >
          <GitBranchIcon size={10} className="shrink-0" />
          {repo && <span className="shrink-0 text-muted-soft">{repo}</span>}
          <span className="truncate">{current ?? 'detached HEAD'}</span>
          {repo && dirty > 0 && (
            <span
              className="size-1.5 shrink-0 rounded-full bg-attention-ink"
              aria-label={`${dirty} uncommitted ${dirty === 1 ? 'change' : 'changes'}`}
            />
          )}
          {repoCount > 1 && (
            <span className="shrink-0 text-muted-soft">
              · {repoCount} repos
            </span>
          )}
          <ChevronDownIcon size={10} className="shrink-0" />
        </PopoverTrigger>
      )}
      <PopoverContent
        aria-label="Switch or create a branch"
        align="start"
        side={side}
        sideOffset={4}
        className={commandPanelClass}
      >
        <CommandSearch
          autoFocus
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            setPending(null);
            setActive(0);
          }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setActive((at + step + items.length) % items.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(items[at], e.metaKey || e.ctrlKey);
            }
          }}
          placeholder="Switch or create branch…"
          aria-label="Switch or create branch"
        />
        <div ref={listRef} className="p-1">
          {/* A fixed height (a label and five rows) whatever the query matches: the popover keeps its size as you
              type, so it doesn't flip or jump; the rest scroll, and New worktree stays in view below. */}
          <div className="h-44 overflow-y-auto">
            {pending && choices && (
              <>
                <CommandLabel>
                  {pending.heldBy
                    ? `${pending.name} is in the ${pending.heldBy} worktree`
                    : `${changes} in ${place}`}
                </CommandLabel>
                {choices.map((c, i) => (
                  <button
                    key={c.label}
                    type="button"
                    {...hover(i)}
                    onClick={() => run(items[i])}
                    className={row}
                  >
                    <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    {c.hint && (
                      <span className="shrink-0 type-caption text-muted-soft">
                        {c.hint}
                      </span>
                    )}
                  </button>
                ))}
              </>
            )}
            {!pending && canCreate && (
              <>
                <CommandLabel>Create</CommandLabel>
                <button
                  type="button"
                  {...hover(0)}
                  onClick={() => run(items[0])}
                  title={
                    disabled
                      ? WAITING
                      : `Create ${q} from ${current ?? 'HEAD'} and switch ${place} to it`
                  }
                  className={cn(row, disabled && 'opacity-50')}
                >
                  <PlusIcon size={14} className="shrink-0 text-muted-ink" />
                  <span className="min-w-0 flex-1 truncate">
                    Create branch{' '}
                    <span className="font-medium text-attention-ink">{q}</span>
                  </span>
                  <span className="shrink-0 type-caption text-muted-soft">
                    from {current ?? 'HEAD'}
                  </span>
                </button>
              </>
            )}
            {!pending && ordered === null && (
              <CommandNote>
                <SpinnerIcon size={11} />
                Loading branches
              </CommandNote>
            )}
            {!pending && ordered?.length === 0 && !canCreate && (
              <CommandNote>
                {q ? 'No matching branches' : 'No branches'}
              </CommandNote>
            )}
            {!pending && !!ordered?.length && (
              <CommandLabel>Branches</CommandLabel>
            )}
            {!pending &&
              ordered?.map((b, n) => {
                const i = firstBranch + n;
                const isCurrent = b.name === current;

                return (
                  <button
                    key={b.name}
                    type="button"
                    aria-current={isCurrent || undefined}
                    {...hover(i)}
                    onClick={() => run(items[i])}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                        e.preventDefault();
                        run(items[i], true);
                      }
                    }}
                    title={
                      isCurrent
                        ? `${place} is on ${b.name}`
                        : b.heldBy
                          ? `In the ${b.heldBy} worktree`
                          : disabled
                            ? WAITING
                            : `Check out ${b.name} in ${place}`
                    }
                    className={cn(
                      'group/branch',
                      row,
                      disabled && !isCurrent && 'text-muted-ink',
                    )}
                  >
                    {b.heldBy ? (
                      <GitForkIcon
                        size={14}
                        className="shrink-0 text-muted-ink"
                      />
                    ) : (
                      <GitBranchIcon
                        size={14}
                        className="shrink-0 text-muted-ink"
                      />
                    )}
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate',
                        isCurrent && 'font-medium text-ink',
                      )}
                    >
                      {b.name}
                    </span>
                    {(b.heldBy || (b.isDefault && !isCurrent)) && (
                      <span className="max-w-28 shrink-0 truncate type-caption text-muted-soft">
                        {b.heldBy ?? 'default'}
                      </span>
                    )}
                    {isCurrent && (
                      <CheckIcon
                        size={14}
                        className="shrink-0 text-attention-ink!"
                      />
                    )}
                  </button>
                );
              })}
          </div>
          {!pending && (
            <>
              <ActionRows
                actions={actions}
                at={at}
                first={items.length - 1 - actions.length}
                onHover={setActive}
                onRun={a => run({kind: 'action', action: a})}
              />
              <div className="my-1 border-t border-hairline-soft" />
              <button
                type="button"
                {...hover(items.length - 1)}
                onClick={() => run(items[items.length - 1])}
                className={row}
              >
                <GitForkIcon size={14} className="shrink-0 text-muted-ink" />
                <span className="flex-1">New worktree…</span>
              </button>
            </>
          )}
        </div>
        <CommandFooter
          keys={
            pending
              ? [
                  ['↵', 'Choose'],
                  ['esc', 'Close'],
                ]
              : [
                  ['↵', 'Switch'],
                  [keyHint('↵'), 'Worktree'],
                  ['esc', 'Close'],
                ]
          }
        />
      </PopoverContent>
    </Popover>
  );
}
