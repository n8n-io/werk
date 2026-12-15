import type {FusionRequest} from '@n8n-loop/protocol';
import {LayersIcon} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';

import {
  type FusionModel,
  fusionCommentsHint,
  fusionModelName,
  fusionPreset,
} from './fusion';

const labels = {
  off: 'Off',
  fast: 'Fast',
  balanced: 'Balanced',
  custom: 'Custom',
};

export function FusionPicker({
  models,
  hasComments,
  primary,
  value,
  onChange,
}: {
  models: FusionModel[];
  hasComments: boolean;
  primary?: string;
  value?: FusionRequest;
  onChange: (next?: FusionRequest) => void;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const active = value?.mode ?? 'off';
  const selected =
    value?.modelIds.filter(id => models.some(m => m.id === id)) ?? [];

  const matches = models.filter(
    model =>
      !selected.includes(model.id) &&
      `${fusionModelName(model)} ${model.providerName} ${model.id}`
        .toLowerCase()
        .includes(needle),
  );
  const visible = models.filter(model => selected.includes(model.id));
  if (active === 'custom') visible.push(...matches.slice(0, 30));

  const choose = (mode: keyof typeof labels) => {
    if (mode === 'off') return onChange();
    if (mode === 'custom' && value) return onChange({mode, modelIds: selected});
    onChange(fusionPreset(mode, models));
  };

  let hint = 'Fast uses 2 models. Balanced uses 3 and compares drafts.';
  if (hasComments)
    hint = value
      ? fusionCommentsHint
      : 'Fusion is unavailable with pending comments.';
  else if (models.length < 2)
    hint = 'Add at least two models in Settings to use Fusion.';
  else if (active === 'custom')
    hint = `Choose 2 or 3 models · ${selected.length} selected`;

  return (
    <Popover onOpenChange={() => setQuery('')}>
      <PopoverTrigger
        render={
          <Button
            variant={value ? 'secondary' : 'ghost'}
            size="sm"
            className="rounded-full px-2 type-caption text-muted-ink"
          />
        }
      >
        <LayersIcon />
        Fusion{value && ` · ${labels[active]}`}
      </PopoverTrigger>
      <PopoverContent side="top" align="start" className="w-80">
        <PopoverTitle>Fusion for this message</PopoverTitle>
        <PopoverDescription className="type-caption">
          Only the current prompt text goes to the panel, not thread history or
          attachments. Drafts are saved in this chat. Extra calls, including
          automatic retries, may cost more.
          <strong className="mt-1 block">
            Final answer: {primary ?? 'Thread model'}
          </strong>
        </PopoverDescription>
        <div className="flex gap-1">
          {(['off', 'fast', 'balanced', 'custom'] as const).map(mode => (
            <Button
              key={mode}
              size="xs"
              variant={mode === active ? 'default' : 'ghost'}
              aria-pressed={mode === active}
              disabled={
                mode !== 'off' &&
                (hasComments || models.length < (mode === 'balanced' ? 3 : 2))
              }
              onClick={() => choose(mode)}
            >
              {labels[mode]}
            </Button>
          ))}
        </div>
        <p className="type-caption text-muted-ink">{hint}</p>
        {active === 'custom' && models.length > 6 && (
          <Input
            aria-label="Search Fusion models"
            placeholder="Search by model or provider"
            value={query}
            onChange={event => setQuery(event.target.value)}
          />
        )}
        {value && (
          <div className="max-h-52 overflow-y-auto">
            {visible.map(model => {
              const checked = selected.includes(model.id);

              return (
                <label
                  key={model.id}
                  className="flex items-center gap-2 rounded-md px-1.5 py-1.5 type-caption hover:bg-floor-hover"
                >
                  {active === 'custom' && (
                    <input
                      type="checkbox"
                      checked={checked}
                      disabled={
                        hasComments || (!checked && selected.length >= 3)
                      }
                      onChange={() =>
                        onChange({
                          mode: 'custom',
                          modelIds: checked
                            ? selected.filter(id => id !== model.id)
                            : [...selected, model.id],
                        })
                      }
                    />
                  )}
                  <span className="min-w-0 wrap-anywhere">
                    {fusionModelName(model)}
                  </span>
                  <span className="ml-auto text-muted-soft">
                    {model.providerName}
                  </span>
                  {active !== 'fast' && model.id === selected[0] && (
                    <span className="text-muted-ink">Compares drafts</span>
                  )}
                </label>
              );
            })}
            {active === 'custom' && matches.length > 30 && (
              <p className="type-caption text-muted-ink">
                Search to narrow {matches.length} available models.
              </p>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
