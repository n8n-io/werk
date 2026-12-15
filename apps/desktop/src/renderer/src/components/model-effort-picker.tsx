import type {ModelSummary} from '@n8n-loop/protocol';
import {CheckIcon, ChevronDownIcon} from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';

import {EffortIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {
  CommandFooter,
  CommandItem,
  CommandLabel,
  CommandMeta,
  CommandNote,
  CommandSearch,
  commandPanelClass,
} from '@/components/ui/command';
import {menuCheckableClass, menuCheckClass} from '@/components/ui/menu-styles';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {MobileSheet} from '@/features/mobile/mobile-sheet';
import {
  capitalize,
  effectiveEffort,
  effortBars,
  formatTokens,
} from '@/lib/model-format';
import {useIsMobile} from '@/lib/use-is-mobile';
import {cn} from '@/lib/utils';

interface Row {
  id: string | null;
  model: ModelSummary | undefined;
  label: string;
  group: string | null;
}

const effortLabel = (model: ModelSummary, level: string) =>
  model.reasoning?.via === 'toggle' ? `Reasoning ${level}` : capitalize(level);

/**
 * The app's one model menu, used by the composer and bots: a searchable list of models by provider (after an optional
 * "follow the default" entry) beside a settings pane that always shows the chosen model's reasoning levels (and the
 * composer's context window), so model and effort are set in one view rather than a submenu per model. The pane
 * doesn't follow the pointer: crossing other rows on the way to it would swap it. A level equal to the model's own is
 * saved as null, "follow the model".
 */
export function ModelEffortPicker({
  models,
  defaultModelId,
  modelId,
  effort,
  defaultLabel,
  onChange,
  extra,
  mobileExtra,
  footer,
  mobileFooter,
  align = 'start',
  className,
}: {
  models: readonly ModelSummary[];
  /** The model a null `modelId` follows. */
  defaultModelId: string | null;
  modelId: string | null;
  effort: string | null;
  /** What the "follow the default" entry and the trigger say when `modelId` is null; without it there's no such entry. */
  defaultLabel?: string;
  onChange: (next: {modelId: string | null; effort: string | null}) => void;
  /** More of the settings pane under the effort levels, e.g. the composer's context window, built from PickerSection and PickerOption. */
  extra?: (model: ModelSummary) => ReactNode;
  /** Mobile sheet equivalent of `extra`, rendered inline under the selected model's effort pills. */
  mobileExtra?: (model: ModelSummary) => ReactNode;
  /** An action at the foot of the picker, e.g. "Add model…", called with a close helper. */
  footer?: (close: () => void) => ReactNode;
  /** Mobile sheet equivalent of `footer`, called with a close helper. */
  mobileFooter?: (close: () => void) => ReactNode;
  /** Which edge of the trigger the menu lines up with: "end" for a picker at the right of a settings row. */
  align?: 'start' | 'end';
  className?: string;
}) {
  const isMobile = useIsMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const model = models.find(m => m.id === (modelId ?? defaultModelId));
  const level = effectiveEffort(model, effort);
  const fallback = models.find(m => m.id === defaultModelId);

  const pick = (id: string | null, m: ModelSummary | undefined, l?: string) =>
    onChange({modelId: id, effort: l && m && l !== m.effort ? l : null});

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The highlighted row, by pointer or keys; -1 once the pointer leaves the list, so only one row in the menu is lit.
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const q = query.trim().toLowerCase();
  const all: Row[] = [
    ...(defaultLabel !== undefined
      ? [{id: null, model: fallback, label: defaultLabel, group: null}]
      : []),
    ...models.map(m => ({
      id: m.id,
      model: m,
      label: m.name,
      group: m.providerName,
    })),
  ];

  const rows = all.filter(
    r =>
      !q ||
      r.label.toLowerCase().includes(q) ||
      (r.group ?? '').toLowerCase().includes(q),
  );

  const groups = [...new Set(rows.map(r => r.group))].map(label => ({
    label,
    rows: rows.filter(r => r.group === label),
  }));

  const levels = model?.reasoning?.levels ?? [];

  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-item="${active}"]`)
      ?.scrollIntoView({block: 'nearest'});
  }, [active]);

  const choose = (r: Row) => {
    pick(r.id, r.model);
    setOpen(false);
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    const move = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;

    if (move && rows.length) {
      e.preventDefault();
      const from = active < 0 ? (move > 0 ? -1 : 0) : active;
      setActive((from + move + rows.length) % rows.length);
    } else if (e.key === 'Enter' && rows[active]) {
      e.preventDefault();
      choose(rows[active]);
    }
  };

  const triggerLabel =
    modelId === null
      ? (defaultLabel ?? model?.name ?? 'Choose a model')
      : (model?.name ?? 'A removed model');

  if (isMobile) {
    const providers = [...new Set(models.map(m => m.providerName))];
    const activeLevels = model?.reasoning?.levels ?? [];
    const activeEffort = model ? (effectiveEffort(model, effort) ?? '') : '';

    return (
      <>
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            'min-w-0 max-w-full px-1.5 text-[0.75rem] font-normal',
            className,
          )}
          aria-label="Model"
          onClick={() => setSheetOpen(true)}
        >
          {model?.reasoning && level && (
            <EffortIcon bars={effortBars(model.reasoning, level)} size={12} />
          )}
          <span className="min-w-0 truncate">{triggerLabel}</span>
          <ChevronDownIcon className="shrink-0 opacity-60" />
        </Button>
        <MobileSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title="Model & reasoning"
          subtitle={model ? `${model.providerName} · ${model.name}` : undefined}
        >
          {model && (activeLevels.length > 0 || mobileExtra) && (
            <div className="flex flex-col gap-3 border-b border-hairline-soft bg-surface-soft/50 px-4 py-3">
              {activeLevels.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <span className="type-caption font-medium text-muted-ink">
                    Reasoning effort
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {activeLevels.map(l => {
                      const active = activeEffort === l;

                      return (
                        <button
                          key={l}
                          type="button"
                          onClick={() => pick(modelId, model, l)}
                          className={cn(
                            'rounded-md border px-2.5 py-1 type-caption font-medium transition-colors',
                            active
                              ? 'border-ink bg-ink text-surface'
                              : 'border-hairline bg-surface text-ink hover:bg-floor-hover',
                          )}
                        >
                          {effortLabel(model, l)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {mobileExtra?.(model)}
            </div>
          )}
          <div className="flex flex-col gap-3 px-3 py-3">
            {defaultLabel !== undefined && (
              <button
                type="button"
                onClick={() => {
                  pick(null, fallback);
                  setSheetOpen(false);
                }}
                className={cn(
                  'flex items-center justify-between rounded-lg px-3 py-2.5 text-left type-small transition-colors',
                  modelId === null
                    ? 'bg-selected font-medium text-ink'
                    : 'text-ink hover:bg-floor-hover',
                )}
              >
                <span className="min-w-0 truncate">{defaultLabel}</span>
                {modelId === null && (
                  <CheckIcon size={15} className="shrink-0 text-ink" />
                )}
              </button>
            )}
            {providers.map(provider => (
              <div key={provider} className="flex flex-col gap-0.5">
                <div className="px-3 pb-1 type-caption font-medium text-muted-ink">
                  {provider}
                </div>
                {models
                  .filter(m => m.providerName === provider)
                  .map(m => {
                    const selected = m.id === modelId;

                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          pick(m.id, m);
                          if (!m.reasoning?.levels?.length) setSheetOpen(false);
                        }}
                        className={cn(
                          'flex items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-left type-small transition-colors',
                          selected
                            ? 'bg-selected font-medium text-ink'
                            : 'text-ink hover:bg-floor-hover',
                        )}
                      >
                        <span className="min-w-0 truncate">{m.name}</span>
                        {selected && (
                          <CheckIcon size={15} className="shrink-0 text-ink" />
                        )}
                      </button>
                    );
                  })}
              </div>
            ))}
            {mobileFooter && (
              <div className="border-t border-hairline-soft pt-2">
                {mobileFooter(() => setSheetOpen(false))}
              </div>
            )}
          </div>
        </MobileSheet>
      </>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);

        if (next) {
          setQuery('');
          setActive(
            Math.max(
              0,
              all.findIndex(r => r.id === modelId),
            ),
          );
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn(
                    'max-w-64 px-1.5 text-[0.75rem] font-normal',
                    className,
                  )}
                  aria-label="Model"
                />
              }
            />
          }
        >
          {model?.reasoning && level && (
            <EffortIcon bars={effortBars(model.reasoning, level)} size={12} />
          )}
          <span className="min-w-0 truncate">{triggerLabel}</span>
          <ChevronDownIcon className="opacity-60" />
        </TooltipTrigger>
        <TooltipContent>Model</TooltipContent>
      </Tooltip>
      <PopoverContent
        align={align}
        side="top"
        sideOffset={6}
        className={cn(commandPanelClass, 'w-[34rem]')}
      >
        <div className="flex h-96 min-h-0">
          <div className="flex min-w-0 flex-1 flex-col border-r border-hairline-soft">
            <CommandSearch
              autoFocus
              placeholder="Search models…"
              value={query}
              onChange={e => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
            />
            <div
              ref={listRef}
              onMouseLeave={() => setActive(-1)}
              className="min-h-0 flex-1 overflow-y-auto p-1"
            >
              {rows.length === 0 && (
                <CommandNote>No model by that name</CommandNote>
              )}
              {groups.map(g => (
                <div key={g.label ?? 'default'}>
                  {g.label && <CommandLabel>{g.label}</CommandLabel>}
                  {g.rows.map(r => {
                    const at = rows.indexOf(r);
                    const chosen = r.id === modelId;

                    return (
                      <CommandItem
                        key={r.id ?? 'default'}
                        data-item={at}
                        active={at === active}
                        onMouseMove={() => {
                          if (at !== active) setActive(at);
                        }}
                        onClick={() => choose(r)}
                      >
                        <span className="min-w-0 truncate">{r.label}</span>
                        {chosen && <CheckIcon className="text-primary!" />}
                        {r.model && (
                          <CommandMeta className="pl-2">
                            {formatTokens(
                              r.model.contextLimit ?? r.model.contextWindow,
                            )}
                          </CommandMeta>
                        )}
                      </CommandItem>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <div className="flex w-48 shrink-0 flex-col overflow-y-auto p-1">
            {model ? (
              <>
                <CommandLabel>Reasoning</CommandLabel>
                {levels.length === 0 ? (
                  <CommandNote>No reasoning setting</CommandNote>
                ) : (
                  levels.map(l => (
                    <PickerOption
                      key={l}
                      label={effortLabel(model, l)}
                      meta={l === model.effort ? 'Default' : undefined}
                      checked={level === l}
                      onClick={() => pick(modelId, model, l)}
                    />
                  ))
                )}
                {extra?.(model)}
              </>
            ) : (
              <CommandNote>Pick a model to see its settings</CommandNote>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-hairline-soft">
          <CommandFooter
            className="border-t-0 bg-transparent"
            keys={[
              ['↑↓', 'Move'],
              ['↵', 'Choose'],
              ['esc', 'Close'],
            ]}
          />
          {footer && (
            <div className="px-1 py-1">{footer(() => setOpen(false))}</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** A choice in the picker's settings pane, e.g. a reasoning level or a context window size. */
export function PickerOption({
  label,
  meta,
  checked,
  onClick,
}: {
  label: ReactNode;
  meta?: ReactNode;
  checked: boolean;
  onClick: () => void;
}) {
  return (
    <CommandItem
      aria-pressed={checked}
      onClick={onClick}
      className={cn('hover:bg-floor-hover hover:text-ink', menuCheckableClass)}
    >
      <span className="min-w-0 truncate">{label}</span>
      {meta && <CommandMeta>{meta}</CommandMeta>}
      {checked && (
        <span className={menuCheckClass}>
          <CheckIcon />
        </span>
      )}
    </CommandItem>
  );
}

/** A heading in the picker's settings pane, set off from what's above it. */
export function PickerSection({children}: {children: ReactNode}) {
  return (
    <CommandLabel className="mt-1 border-t border-hairline-soft pt-2">
      {children}
    </CommandLabel>
  );
}
