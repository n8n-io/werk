import type {
  ModPromptRequest,
  ModPromptResponseInput,
} from '@n8n-werk/protocol/host-api/mods';
import {useEffect, useMemo, useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {setNoticesCovered} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {stackPickButtons} from './mod-prompt-layout';

/** Native dialog for interactive mod prompts (`ctx.ui.confirm`, `ctx.ui.pick`, `ctx.ui.prompt`). */
export function ModPromptDialog({
  request,
  onRespond,
}: {
  request: ModPromptRequest | null;
  onRespond: (response: ModPromptResponseInput) => void;
}) {
  const [textState, setTextState] = useState<{
    requestId: string;
    value: string;
  } | null>(null);

  const [filterState, setFilterState] = useState<{
    requestId: string;
    query: string;
  } | null>(null);

  const textValue =
    request?.kind === 'prompt'
      ? textState?.requestId === request.requestId
        ? textState.value
        : (request.defaultValue ?? '')
      : '';

  const filterQuery =
    request?.kind === 'pick' && filterState?.requestId === request.requestId
      ? filterState.query
      : '';

  const filteredOptions = useMemo(() => {
    if (!request || request.kind !== 'pick') return [];
    const q = filterQuery.trim().toLowerCase();
    if (!q) return request.options;

    return request.options.filter(
      opt =>
        opt.label.toLowerCase().includes(q) ||
        opt.value.toLowerCase().includes(q) ||
        opt.description?.toLowerCase().includes(q),
    );
  }, [request, filterQuery]);

  // Notices would sit on the dialog and its close button, so they wait until it closes.
  const open = Boolean(request);
  useEffect(() => {
    if (!open) return;
    setNoticesCovered(true);

    return () => setNoticesCovered(false);
  }, [open]);

  if (!request) return null;

  // Options that carry a tone are choices to press, drawn as buttons rather than a list.
  const asButtons =
    request.kind === 'pick' && request.options.some(opt => opt.tone);

  const stacked =
    asButtons && stackPickButtons(request.options.map(opt => opt.label));

  // A required answer can't be sent empty.
  const missing =
    request.kind === 'prompt' && request.required === true && !textValue.trim();

  const cancel = () =>
    onRespond({requestId: request.requestId, cancelled: true});

  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open) cancel();
      }}
    >
      <DialogContent
        className="sm:max-w-[440px] gap-4"
        data-mod-prompt-kind={request.kind}
      >
        <DialogHeader>
          <p className="type-caption text-muted-ink">{request.modName}</p>
          <DialogTitle>{request.title}</DialogTitle>
          {request.message && (
            <DialogDescription className="max-h-72 overflow-y-auto text-pretty break-words whitespace-pre-line">
              {request.message}
            </DialogDescription>
          )}
        </DialogHeader>

        {request.kind === 'prompt' && (
          <form
            onSubmit={e => {
              e.preventDefault();
              if (missing) return;
              onRespond({
                requestId: request.requestId,
                cancelled: false,
                value: textValue,
              });
            }}
            className="flex flex-col gap-3"
          >
            {request.multiline ? (
              <Textarea
                autoFocus
                rows={12}
                className="max-h-96 overflow-y-auto"
                maxLength={10000}
                value={textValue}
                onChange={e =>
                  setTextState({
                    requestId: request.requestId,
                    value: e.target.value,
                  })
                }
                placeholder={request.placeholder ?? 'Enter text…'}
                aria-label={request.title}
              />
            ) : (
              <Input
                autoFocus
                value={textValue}
                onChange={e =>
                  setTextState({
                    requestId: request.requestId,
                    value: e.target.value,
                  })
                }
                placeholder={request.placeholder ?? 'Enter value…'}
                aria-label={request.title}
              />
            )}
            {missing && (
              <p className="type-caption text-muted-ink">
                This cannot be sent empty.
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={missing}>
                {request.confirmLabel ?? 'Submit'}
              </Button>
            </DialogFooter>
          </form>
        )}

        {request.kind === 'pick' && asButtons && (
          <DialogFooter
            className={cn(
              'sm:flex-wrap',
              stacked && 'flex-col sm:flex-col sm:items-stretch',
            )}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(stacked && 'order-last')}
              onClick={cancel}
            >
              Cancel
            </Button>
            {request.options.map(opt => (
              <Button
                key={opt.value}
                type="button"
                size="sm"
                variant={opt.tone === 'primary' ? 'default' : 'outline'}
                title={opt.description}
                data-mod-pick-value={opt.value}
                className={cn(
                  'h-auto min-h-7 max-w-full py-1 whitespace-normal',
                  opt.tone === 'primary' &&
                    'border-primary bg-primary font-medium text-primary-foreground hover:bg-primary/85 hover:text-primary-foreground',
                )}
                onClick={() =>
                  onRespond({
                    requestId: request.requestId,
                    cancelled: false,
                    value: opt.value,
                  })
                }
              >
                {opt.label}
              </Button>
            ))}
          </DialogFooter>
        )}

        {request.kind === 'pick' && !asButtons && (
          <div className="flex flex-col gap-2.5">
            {(request.options.length > 6 || request.placeholder) && (
              <Input
                autoFocus
                value={filterQuery}
                onChange={e =>
                  setFilterState({
                    requestId: request.requestId,
                    query: e.target.value,
                  })
                }
                placeholder={request.placeholder ?? 'Filter options…'}
                aria-label="Filter options"
                className="h-8 type-caption"
              />
            )}
            <div
              role="listbox"
              aria-label={request.title}
              className="flex max-h-64 flex-col gap-1 overflow-y-auto"
            >
              {filteredOptions.length === 0 ? (
                <p className="py-4 text-center type-caption text-muted-ink">
                  No matching options
                </p>
              ) : (
                filteredOptions.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={false}
                    data-mod-pick-value={opt.value}
                    onClick={() =>
                      onRespond({
                        requestId: request.requestId,
                        cancelled: false,
                        value: opt.value,
                      })
                    }
                    className={cn(
                      'flex w-full cursor-pointer flex-col items-start rounded-(--radius-control) border border-transparent px-3 py-2 text-left transition-colors',
                      'hover:border-hairline-soft hover:bg-floor-hover focus-visible:border-hairline focus-visible:bg-floor-hover focus-visible:outline-none',
                    )}
                  >
                    <span className="type-small font-medium text-ink">
                      {opt.label}
                    </span>
                    {opt.description && (
                      <span className="mt-0.5 type-caption text-muted-ink">
                        {opt.description}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                Cancel
              </Button>
            </DialogFooter>
          </div>
        )}

        {request.kind === 'confirm' && (
          <DialogFooter>
            <Button type="button" variant="ghost" size="sm" onClick={cancel}>
              {request.cancelLabel ?? 'Cancel'}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={request.destructive ? 'ghost' : 'default'}
              className={
                request.destructive
                  ? 'bg-error-soft text-error-ink hover:bg-error-soft/80 hover:text-error-ink'
                  : undefined
              }
              onClick={() =>
                onRespond({
                  requestId: request.requestId,
                  cancelled: false,
                  value: true,
                })
              }
            >
              {request.confirmLabel ?? 'Confirm'}
            </Button>
          </DialogFooter>
        )}
      </DialogContent>
    </Dialog>
  );
}
