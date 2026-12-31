import {type ReactNode, useState} from 'react';

import {
  CommandFooter,
  CommandItem,
  CommandLabel,
  commandPanelClass,
} from '@/components/ui/command';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {cn} from '@/lib/utils';

import type {PlaceAction} from './place-actions';
import {PLACE_ICON_BUTTON} from './place-format';

const GROUP_LABEL: Record<PlaceAction['group'], string> = {
  conflicts: 'Conflicts',
  sync: 'Sync',
  branch: 'Branch',
};

/** A place's actions as grouped popover rows (`Sync` and `Branch`), for a command picker; `at` is the keyboard-highlighted one. */
export function ActionRows({
  actions,
  at,
  first = 0,
  onHover,
  onRun,
}: {
  actions: PlaceAction[];
  at: number;
  /** The first row's index among the picker's rows. */
  first?: number;
  onHover: (i: number) => void;
  onRun: (a: PlaceAction) => void;
}): ReactNode {
  let lastGroup: PlaceAction['group'] | null = null;

  return actions.map((a, n) => {
    const i = first + n;
    const showGroup = a.group !== lastGroup;
    lastGroup = a.group;

    return (
      <div key={a.key}>
        {showGroup && (
          <CommandLabel className={n > 0 ? 'mt-1' : undefined}>
            {GROUP_LABEL[a.group]}
          </CommandLabel>
        )}
        <CommandItem
          data-item={i}
          active={i === at}
          disabled={!!a.blocked}
          data-disabled={a.blocked ? '' : undefined}
          title={a.blocked ?? a.label}
          onMouseMove={() => i !== at && onHover(i)}
          icon={
            <a.icon
              size={14}
              className={cn(
                'shrink-0',
                a.tone === 'attention'
                  ? 'text-attention-ink'
                  : 'text-muted-ink',
              )}
            />
          }
          rightContent={a.hint}
          onClick={() => onRun(a)}
        >
          <span
            className={cn(
              'min-w-0 flex-1 truncate',
              a.tone === 'attention' && 'font-medium text-attention-ink',
            )}
          >
            {a.label}
          </span>
        </CommandItem>
      </div>
    );
  });
}

/**
 * A place's git actions, opened from a row icon or a custom trigger (right Git panel, composer bar) as a uniform
 * command picker: arrows to move, Enter to run. Without actions, renders just the trigger/icon.
 */
export function PlaceActionsPicker({
  name,
  actions,
  icon,
  trigger,
  triggerClassName,
  triggerTitle,
  side,
  align = 'start',
}: {
  name: string;
  actions: PlaceAction[];
  /** The row's icon, drawn as the picker's trigger. */
  icon?: ReactNode;
  /** Custom trigger label; when given, replaces the default icon button. */
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Native tooltip text; pass `null` when a custom `<Tooltip>` wraps the trigger. */
  triggerTitle?: string | null;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end' | 'center';
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  if (actions.length === 0) return trigger ?? icon ?? null;
  const at = Math.min(active, actions.length - 1);

  const run = (a: PlaceAction | undefined) => {
    if (!a || a.blocked) return;
    setOpen(false);
    a.act();
  };

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);
        // Start on the first action that can run.
        if (next)
          setActive(
            Math.max(
              0,
              actions.findIndex(a => !a.blocked),
            ),
          );
      }}
    >
      {trigger ? (
        <PopoverTrigger
          className={triggerClassName}
          title={
            triggerTitle === null
              ? undefined
              : (triggerTitle ?? `Git actions for ${name}`)
          }
          aria-label={triggerTitle ?? `Git actions for ${name}`}
        >
          {trigger}
        </PopoverTrigger>
      ) : (
        <PopoverTrigger
          className={PLACE_ICON_BUTTON}
          title={
            triggerTitle === null
              ? undefined
              : (triggerTitle ?? `Git actions for ${name}`)
          }
          aria-label={triggerTitle ?? `Git actions for ${name}`}
        >
          {icon}
        </PopoverTrigger>
      )}
      <PopoverContent
        aria-label="Workspace actions"
        align={align}
        side={side}
        sideOffset={4}
        className={commandPanelClass}
      >
        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- the panel itself takes the arrow keys.
          tabIndex={0}
          autoFocus
          className="p-1 outline-hidden"
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setActive((at + step + actions.length) % actions.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              run(actions[at]);
            }
          }}
        >
          <ActionRows
            actions={actions}
            at={at}
            onHover={setActive}
            onRun={run}
          />
        </div>
        <CommandFooter
          keys={[
            ['↵', 'Run'],
            ['esc', 'Close'],
          ]}
        />
      </PopoverContent>
    </Popover>
  );
}
