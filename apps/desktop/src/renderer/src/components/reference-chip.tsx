import type {MessageReference} from '@n8n-werk/protocol';
import {
  BoxIcon,
  CheckIcon,
  CopyIcon,
  FileCode2Icon,
  LayersIcon,
  RulerIcon,
  XIcon,
} from 'lucide-react';
import {useState} from 'react';

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';
import {cn} from '@/lib/utils';

function ReferenceKindIcon({
  kind,
  size,
  className,
}: {
  kind?: string;
  size: number;
  className?: string;
}) {
  const k = kind?.toLowerCase() ?? '';
  const props = {size, className, 'aria-hidden': true as const};

  if (
    k.includes('cad') ||
    k.includes('3d') ||
    k.includes('part') ||
    k.includes('mesh') ||
    k.includes('model')
  ) {
    return <BoxIcon {...props} />;
  }

  if (k.includes('measure') || k.includes('dim') || k.includes('coord')) {
    return <RulerIcon {...props} />;
  }

  if (k.includes('file') || k.includes('code') || k.includes('symbol')) {
    return <FileCode2Icon {...props} />;
  }

  return <LayersIcon {...props} />;
}

function formatKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, c => c.toUpperCase());
}

function formatScalar(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value;

  return JSON.stringify(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ReferenceDataEntries({
  data,
  depth = 0,
}: {
  data: Record<string, unknown>;
  depth?: number;
}) {
  const entries = Object.entries(data);
  if (entries.length === 0) return null;

  return (
    <dl
      className={cn(
        'flex flex-col gap-1.5 text-[12px]',
        depth > 0 && 'mt-1 border-l border-hairline pl-2.5',
      )}
    >
      {entries.map(([key, value]) => {
        if (isPlainRecord(value)) {
          const subEntries = Object.entries(value);
          const allScalars =
            subEntries.length > 0 &&
            subEntries.length <= 4 &&
            subEntries.every(
              ([, v]) =>
                v === null ||
                typeof v === 'string' ||
                typeof v === 'number' ||
                typeof v === 'boolean',
            );

          if (allScalars) {
            return (
              <div
                key={key}
                className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
              >
                <dt className="shrink-0 text-muted-ink">{formatKey(key)}</dt>
                <dd className="min-w-0 break-all font-mono text-[11px] text-ink">
                  {subEntries
                    .map(([sk, sv]) => `${sk}: ${formatScalar(sv)}`)
                    .join(', ')}
                </dd>
              </div>
            );
          }

          return (
            <div key={key} className="flex flex-col">
              <dt className="text-muted-ink">{formatKey(key)}</dt>
              <dd>
                <ReferenceDataEntries data={value} depth={depth + 1} />
              </dd>
            </div>
          );
        }

        if (Array.isArray(value)) {
          const scalarList = value.every(
            v =>
              v === null ||
              typeof v === 'string' ||
              typeof v === 'number' ||
              typeof v === 'boolean',
          );

          return (
            <div
              key={key}
              className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
            >
              <dt className="shrink-0 text-muted-ink">{formatKey(key)}</dt>
              <dd className="min-w-0 break-all font-mono text-[11px] text-ink">
                {scalarList
                  ? value.map(formatScalar).join(', ')
                  : JSON.stringify(value)}
              </dd>
            </div>
          );
        }

        return (
          <div key={key} className="flex items-baseline justify-between gap-3">
            <dt className="shrink-0 text-muted-ink">{formatKey(key)}</dt>
            <dd className="min-w-0 break-all text-right font-mono text-[11px] text-ink">
              {formatScalar(value)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

/**
 * Compact, accessible, inspectable reference chip rendered in the composer draft strip,
 * queue bar, and sent user messages. Clicking opens a popover showing the structured payload
 * without exposing raw JSON or internal reference IDs inline in chat.
 */
export function ReferenceChip({
  reference,
  onRemove,
  compact = false,
}: {
  reference: MessageReference;
  onRemove?: () => void;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const hasData =
    reference.data !== undefined && Object.keys(reference.data).length > 0;

  const copyPayload = () => {
    const payload = {
      label: reference.label,
      ...(reference.kind ? {kind: reference.kind} : {}),
      ...(reference.summary ? {summary: reference.summary} : {}),
      ...(reference.source ? {source: reference.source} : {}),
      ...(reference.data !== undefined ? {data: reference.data} : {}),
    };

    void navigator.clipboard
      ?.writeText(JSON.stringify(payload, null, 2))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      })
      .catch(() => {});
  };

  return (
    <span
      data-reference-chip=""
      data-reference-label={reference.label}
      className={cn(
        'inline-flex max-w-[260px] items-center rounded-(--radius-md) border border-hairline bg-surface-soft text-ink transition-colors duration-(--duration-fast) hover:border-hairline-strong/30',
        compact ? 'h-6 text-[11px]' : 'h-7 text-[12px]',
      )}
    >
      <Popover>
        <PopoverTrigger
          nativeButton
          render={
            <button
              type="button"
              aria-label={`Inspect reference ${reference.label}`}
              title={reference.summary ?? reference.label}
              className={cn(
                'inline-flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-(--radius-md) text-left text-ink transition-colors hover:bg-floor-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                compact ? 'px-1.5' : 'px-2',
                onRemove && 'rounded-r-none pr-1.5',
              )}
            />
          }
        >
          <ReferenceKindIcon
            kind={reference.kind}
            size={compact ? 11 : 12}
            className="shrink-0 text-muted-ink"
          />
          <span className="truncate font-medium">{reference.label}</span>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          sideOffset={6}
          className="w-80 max-w-[calc(100vw-2rem)] gap-2.5 p-3"
        >
          <PopoverHeader className="gap-1">
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <ReferenceKindIcon
                  kind={reference.kind}
                  size={13}
                  className="shrink-0 text-muted-ink"
                />
                <PopoverTitle className="truncate text-[13px] font-medium text-ink">
                  {reference.label}
                </PopoverTitle>
              </div>
              <button
                type="button"
                onClick={copyPayload}
                aria-label={`Copy structured data for ${reference.label}`}
                title="Copy structured JSON"
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
              >
                {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
              </button>
            </div>
            {(reference.kind || reference.source) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {reference.kind && (
                  <span className="inline-flex items-center rounded-md border border-hairline bg-surface-soft px-1.5 py-0.5 text-[10px] font-medium text-muted-ink">
                    {reference.kind}
                  </span>
                )}
                {reference.source && (
                  <span className="text-[11px] text-muted-soft">
                    from {reference.source}
                  </span>
                )}
              </div>
            )}
            {reference.summary && (
              <PopoverDescription className="pt-0.5 text-[12px] text-muted-ink">
                {reference.summary}
              </PopoverDescription>
            )}
          </PopoverHeader>

          {hasData && (
            <div className="max-h-60 overflow-y-auto rounded-lg border border-hairline bg-floor/60 px-2.5 py-2">
              <ReferenceDataEntries data={reference.data!} />
            </div>
          )}

          <p className="text-[11px] text-muted-soft">
            Attached as structured reference data for this message.
          </p>
        </PopoverContent>
      </Popover>

      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove reference ${reference.label}`}
          title={`Remove ${reference.label}`}
          className={cn(
            'inline-flex h-full shrink-0 cursor-pointer items-center justify-center rounded-r-(--radius-md) border-l border-hairline text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            compact ? 'w-5' : 'w-6',
          )}
        >
          <XIcon size={compact ? 10 : 11} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/** Renders a wrapped row of `ReferenceChip` items. */
export function ReferenceChipList({
  references,
  onRemove,
  align = 'start',
  compact = false,
  className,
}: {
  references: readonly MessageReference[];
  onRemove?: (id: string) => void;
  align?: 'start' | 'end';
  compact?: boolean;
  className?: string;
}) {
  if (references.length === 0) return null;

  return (
    <div
      data-reference-chip-list=""
      className={cn(
        'flex flex-wrap gap-1.5',
        align === 'end' ? 'justify-end' : 'justify-start',
        className,
      )}
    >
      {references.map(ref => (
        <ReferenceChip
          key={ref.id}
          reference={ref}
          compact={compact}
          onRemove={onRemove ? () => onRemove(ref.id) : undefined}
        />
      ))}
    </div>
  );
}
