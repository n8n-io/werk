import type {AddModelInput} from '@n8n-werk/protocol/host-api/inputs';
import type {
  CredentialSummary,
  ModelSummary,
} from '@n8n-werk/protocol/host-api/types';
import {type ReactNode, useState} from 'react';

import {Field, FieldDescription, FieldLabel} from '@/components/field';
import {PageForm} from '@/components/page';
import {Button} from '@/components/ui/button';
import {DialogFooter} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {parsePrice, PRICE_FIELDS, priceText} from '@/lib/custom-price';
import {capitalize} from '@/lib/model-format';

const CUSTOM_REASONING: {
  id: string;
  label: string;
  value: string[] | 'toggle';
}[] = [
  {id: 'none', label: 'None', value: []},
  {id: 'toggle', label: 'On / off', value: 'toggle'},
  {id: 'basic', label: 'Low, medium, high', value: ['low', 'medium', 'high']},
  {
    id: 'full',
    label: 'Low to max',
    value: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
];

/** The reasoning option a saved model was added with; levels that match no option fall back to the closest. */
function reasoningOption(model: ModelSummary): string {
  const r = model.reasoning;
  if (!r) return 'none';
  if (r.via === 'toggle') return 'toggle';

  return (
    CUSTOM_REASONING.find(
      o => Array.isArray(o.value) && o.value.join() === r.levels.join(),
    )?.id ?? (r.levels.length > 3 ? 'full' : 'basic')
  );
}

/** The form for a custom model: blank to add one, or filled from `model` to edit it. */
export function CustomTab({
  credentials,
  defaultCredentialId,
  model,
  error,
  onCancel,
  onSubmit,
}: {
  credentials: CredentialSummary[];
  defaultCredentialId?: string;
  model?: ModelSummary;
  /** Shown just above the actions. */
  error?: ReactNode;
  onCancel: () => void;
  onSubmit: (inputs: AddModelInput[]) => void;
}) {
  const [name, setName] = useState(model?.name ?? '');
  const [modelId, setModelId] = useState(model?.modelId ?? '');
  const [credentialId, setCredentialId] = useState(
    model?.credentialId ?? defaultCredentialId ?? credentials[0]?.id ?? '',
  );

  const [contextWindow, setContextWindow] = useState(
    String(model?.contextWindow ?? 128000),
  );

  const [maxOutput, setMaxOutput] = useState(
    model?.maxOutput ? String(model.maxOutput) : '',
  );

  const initialReasoning = model ? reasoningOption(model) : 'none';
  const [reasoning, setReasoning] = useState(initialReasoning);

  const [prices, setPrices] = useState(() => priceText(model?.price));
  const [supportsTools, setSupportsTools] = useState(
    model?.capabilities?.tools ?? true,
  );

  const [supportsVision, setSupportsVision] = useState(
    model?.capabilities?.vision ?? false,
  );

  const [supportsStructuredOutput, setSupportsStructuredOutput] = useState(
    model?.capabilities?.structuredOutput ?? true,
  );

  const [touchedCaps, setTouchedCaps] = useState<{
    tools?: boolean;
    vision?: boolean;
    structuredOutput?: boolean;
  }>({});

  const price = parsePrice(prices);

  const credential = credentials.find(c => c.id === credentialId);
  const maxOutputNum = maxOutput.trim() === '' ? 0 : Number(maxOutput);
  const maxOutputValid = Number.isInteger(maxOutputNum) && maxOutputNum >= 0;

  const valid =
    credential &&
    name.trim() &&
    modelId.trim() &&
    Number(contextWindow) >= 1000 &&
    maxOutputValid &&
    'price' in price;

  return (
    <PageForm
      className="gap-5"
      onSubmit={e => {
        e.preventDefault();
        if (!valid) return;
        onSubmit([
          {
            kind: 'custom',
            name,
            modelId,
            credentialId,
            contextWindow: Number(contextWindow),
            ...(maxOutputNum > 0 ? {maxOutput: maxOutputNum} : {}),
            reasoning: CUSTOM_REASONING.find(r => r.id === reasoning)!.value,
            ...('price' in price && price.price && {price: price.price}),
            ...(() => {
              if (!model) {
                return {
                  capabilities: {
                    tools: supportsTools,
                    vision: supportsVision,
                    structuredOutput: supportsStructuredOutput,
                    reasoning: reasoning !== 'none',
                    streaming: true,
                  },
                };
              }

              // Preserve unspecified capabilities when editing unless the user toggled them.
              const next = {...model.capabilities};
              if (touchedCaps.tools) next.tools = supportsTools;
              if (touchedCaps.vision) next.vision = supportsVision;

              if (touchedCaps.structuredOutput) {
                next.structuredOutput = supportsStructuredOutput;
              }

              if (reasoning !== initialReasoning) {
                next.reasoning = reasoning !== 'none';
              }

              return Object.keys(next).length > 0 ? {capabilities: next} : {};
            })(),
          },
        ]);
      }}
    >
      <Field>
        <FieldLabel htmlFor="custom-model-name">Name</FieldLabel>
        <Input
          id="custom-model-name"
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="Llama 3.3 70B"
          autoFocus
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="custom-model-id">Model ID</FieldLabel>
        <Input
          id="custom-model-id"
          value={modelId}
          onChange={e => setModelId(e.target.value)}
          placeholder="llama-3.3-70b-instruct"
          spellCheck={false}
        />
        <FieldDescription>
          Exactly what the provider's API expects.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="custom-model-credential">Credential</FieldLabel>
        <Select
          value={credentials.length === 0 ? undefined : credentialId}
          onValueChange={value => value && setCredentialId(value)}
          disabled={credentials.length === 0}
          items={credentials.map(c => ({value: c.id, label: c.name}))}
        >
          <SelectTrigger id="custom-model-credential" className="w-full">
            <SelectValue placeholder="No credentials yet" />
          </SelectTrigger>
          <SelectContent>
            {credentials.map(c => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>
          {credential
            ? `Sends requests to ${credential.baseURL ?? `the official ${credential.providerName} API`}.`
            : 'Add a credential first: it holds the key, endpoint and API type this model uses.'}
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="custom-model-context">
          Context window (tokens)
        </FieldLabel>
        <Input
          id="custom-model-context"
          type="number"
          min={1000}
          value={contextWindow}
          onChange={e => setContextWindow(e.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="custom-model-max-output">
          Max output tokens
        </FieldLabel>
        <Input
          id="custom-model-max-output"
          type="number"
          min={0}
          placeholder="Provider default"
          value={maxOutput}
          onChange={e => setMaxOutput(e.target.value)}
        />
        <FieldDescription>
          Leave blank to use the provider's default cap.
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="custom-model-reasoning">
          Reasoning effort
        </FieldLabel>
        <Select
          value={reasoning}
          onValueChange={value => value && setReasoning(value)}
          items={CUSTOM_REASONING.map(r => ({value: r.id, label: r.label}))}
        >
          <SelectTrigger id="custom-model-reasoning" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {CUSTOM_REASONING.map(r => (
              <SelectItem key={r.id} value={r.id}>
                {r.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {!model && reasoning !== 'none' && (
          <FieldDescription>
            Starts at {capitalize(reasoning === 'toggle' ? 'off' : 'low')}.
          </FieldDescription>
        )}
      </Field>
      <Field>
        <FieldLabel>Capabilities</FieldLabel>
        <div className="divide-y divide-hairline-soft rounded-control border border-hairline bg-surface-soft/40">
          <label className="flex items-center justify-between gap-3 px-3 py-2.5">
            <span className="min-w-0">
              <span className="block type-small font-medium text-ink">
                Tool calling
              </span>
              <span className="block type-caption text-muted-ink">
                Required for reading files, running commands, and using tools.
              </span>
            </span>
            <Switch
              checked={supportsTools}
              onCheckedChange={v => {
                setSupportsTools(v);
                setTouchedCaps(t => ({...t, tools: true}));
              }}
            />
          </label>
          <label className="flex items-center justify-between gap-3 px-3 py-2.5">
            <span className="min-w-0">
              <span className="block type-small font-medium text-ink">
                Vision (images)
              </span>
              <span className="block type-caption text-muted-ink">
                Send attached images and screenshots to this model.
              </span>
            </span>
            <Switch
              checked={supportsVision}
              onCheckedChange={v => {
                setSupportsVision(v);
                setTouchedCaps(t => ({...t, vision: true}));
              }}
            />
          </label>
          <label className="flex items-center justify-between gap-3 px-3 py-2.5">
            <span className="min-w-0">
              <span className="block type-small font-medium text-ink">
                Structured output (JSON schema)
              </span>
              <span className="block type-caption text-muted-ink">
                Use native JSON schema mode for titles, memory, and structured
                steps.
              </span>
            </span>
            <Switch
              checked={supportsStructuredOutput}
              onCheckedChange={v => {
                setSupportsStructuredOutput(v);
                setTouchedCaps(t => ({...t, structuredOutput: true}));
              }}
            />
          </label>
        </div>
      </Field>
      <Field>
        <FieldLabel>Price per 1M tokens</FieldLabel>
        <div className="grid grid-cols-4 gap-2 max-md:grid-cols-2">
          {PRICE_FIELDS.map(f => (
            <label key={f.key} className="grid gap-1">
              <span className="type-caption text-muted-ink">{f.label}</span>
              <span className="relative">
                <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 type-small text-muted-ink">
                  $
                </span>
                <Input
                  id={`custom-model-price-${f.key}`}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="any"
                  className="pl-6"
                  placeholder={f.key.startsWith('cache') ? 'Input' : '0.00'}
                  value={prices[f.key]}
                  onChange={e =>
                    setPrices(p => ({...p, [f.key]: e.target.value}))
                  }
                />
              </span>
            </label>
          ))}
        </div>
        <FieldDescription>
          {'invalid' in price
            ? price.invalid
            : 'Optional. Without one, usage counts tokens but no spend. Cache tokens without a price are charged at the input price.'}
        </FieldDescription>
      </Field>
      {error}
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={!valid}>
          {model ? 'Save' : 'Add model'}
        </Button>
      </DialogFooter>
    </PageForm>
  );
}
