import type {ModelSummary} from '@n8n-loop/protocol';
import type {AppSettings} from '@n8n-loop/protocol/host-api/types';
import {CheckIcon, ChevronDownIcon} from 'lucide-react';
import {type ReactElement, type ReactNode, useState} from 'react';

import {EffortIcon} from '@/components/icons';
import {ModelBrowser} from '@/components/model-browser';
import {Button} from '@/components/ui/button';
import {
  CommandItem,
  CommandLabel,
  CommandMeta,
  commandPanelClass,
} from '@/components/ui/command';
import {menuCheckableClass, menuCheckClass} from '@/components/ui/menu-styles';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {MobileSheet} from '@/features/mobile/mobile-sheet';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {capitalize, effectiveEffort, effortBars} from '@/lib/model-format';
import {notify} from '@/lib/notify';
import {useIsMobile} from '@/lib/use-is-mobile';
import {cn} from '@/lib/utils';

const effortLabel = (model: ModelSummary, level: string) =>
  model.reasoning?.via === 'toggle' ? 'Reasoning ' + level : capitalize(level);

/** The composer shows the current model's controls beside the shared picker. */
export function ModelEffortPicker({
  settings,
  modelId,
  effort,
  defaultLabel,
  onChange,
  extra,
  onManage,
  label = 'Model',
}: {
  settings: AppSettings;
  modelId: string | null;
  effort?: string | null;
  defaultLabel?: string;
  onChange: (
    model: ModelSummary | null,
    effort: string | null,
  ) => Promise<void> | void;
  extra?: (model: ModelSummary) => ReactNode;
  onManage?: () => void;
  label?: string;
}): ReactElement {
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const model = settings.models.find(m => m.id === modelId);
  const composer = effort !== undefined;
  const level = effectiveEffort(model, effort ?? null);

  const trigger = (
    <Button
      variant={composer ? 'ghost' : 'outline'}
      size="sm"
      className={cn(
        'min-w-0 max-w-56 font-normal',
        composer && 'max-w-64 px-1.5 text-[0.75rem]',
      )}
      aria-label={label}
      onClick={mobile ? () => setOpen(true) : undefined}
    >
      {composer && model?.reasoning && level && (
        <EffortIcon bars={effortBars(model.reasoning, level)} size={12} />
      )}
      <span className="min-w-0 truncate">
        {model?.name ?? defaultLabel ?? 'Choose a model'}
      </span>
      <ChevronDownIcon className="shrink-0 opacity-60" />
    </Button>
  );

  const browser = open && (
    <ModelBrowser
      settings={settings}
      modelId={modelId}
      defaultLabel={defaultLabel}
      onBack={close}
      onManage={
        onManage &&
        (() => {
          close();
          onManage();
        })
      }
      onSelect={async m => {
        await onChange(m, null);
        close();
      }}
    />
  );

  const controls =
    composer &&
    model &&
    modelControls(model, level, mobile, extra?.(model), l =>
      onChange(model, l),
    );

  if (mobile)
    return (
      <>
        {trigger}
        <MobileSheet
          open={open}
          onClose={close}
          title={label}
          subtitle={model?.name}
          tall
        >
          {browser}
          {controls}
        </MobileSheet>
      </>
    );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={trigger} />} />
        <TooltipContent>
          {model ? model.providerName + ' · ' + model.name : label}
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align={composer ? 'start' : 'end'}
        side={composer ? 'top' : 'bottom'}
        sideOffset={6}
        className={cn(
          commandPanelClass,
          'h-104 max-h-(--available-height) flex-row',
          controls ? 'w-[34rem]' : 'w-[23rem]',
        )}
      >
        {browser}
        {controls}
      </PopoverContent>
    </Popover>
  );
}

function modelControls(
  model: ModelSummary,
  level: string | null,
  mobile: boolean,
  context: ReactNode,
  onChange: (level: string) => Promise<void> | void,
): ReactElement | null {
  const levels = model.reasoning?.levels ?? [];
  if (!levels.length && !context) return null;

  return (
    <div
      className={cn(
        'shrink-0 overflow-y-auto p-1',
        mobile
          ? 'max-h-[35%] border-t border-hairline-soft'
          : 'w-44 border-l border-hairline-soft',
      )}
    >
      {!mobile && (
        <div
          className="truncate px-2 pt-2 pb-1 type-small font-medium"
          title={model.name}
        >
          {model.name}
        </div>
      )}
      {levels.length > 0 && <CommandLabel>Reasoning</CommandLabel>}
      {levels.map(l => (
        <PickerOption
          key={l}
          label={effortLabel(model, l)}
          checked={level === l}
          onClick={() =>
            void Promise.resolve(onChange(l)).catch(err =>
              notify(ipcErrorMessage(err), 'error'),
            )
          }
        />
      ))}
      {context}
    </div>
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
}): ReactElement {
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
export function PickerSection({children}: {children: ReactNode}): ReactElement {
  return (
    <CommandLabel className="mt-1 border-t border-hairline-soft pt-2">
      {children}
    </CommandLabel>
  );
}
