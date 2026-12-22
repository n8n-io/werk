import {CheckIcon, CircleAlertIcon, CopyIcon} from 'lucide-react';
import {type ReactElement, useId, useState} from 'react';

import type {PreviewErrorMessage} from '@/lib/preview-error-message';

import {requestLinkClass as linkClass} from './file-groups';

/**
 * A preview error fix request in the same outer-card + inset-panel frame as `CommitRequestCard`: a header with
 * the error icon and version pill, and an inset panel showing the preview title, optional page label, and the
 * error summary, with multi-line output tucked behind "Show details".
 */
export function PreviewErrorRequestCard({
  message,
}: {
  message: PreviewErrorMessage;
}): ReactElement {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const raw = message.error.trim();
  const lines = raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  const summary = lines[0] ?? raw;
  const showToggle = lines.length > 1;

  const copy = () => {
    void navigator.clipboard.writeText(raw).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="w-[480px] max-w-full overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
        <CircleAlertIcon size={14} className="shrink-0 text-error-ink" />
        <span className="min-w-0 truncate type-small font-medium text-ink">
          Preview error
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 type-caption text-muted-soft">
          <span className="inline-flex h-5 items-center rounded-full border border-hairline-soft bg-surface px-2 font-mono text-[11.5px] text-muted-ink">
            v{message.version}
          </span>
        </span>
      </div>

      <div className="mx-2 mb-2 flex flex-col gap-2.5 rounded-[12px] border border-hairline-soft bg-surface px-3 py-2.5">
        <div className="flex flex-col gap-1">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <p className="min-w-0 truncate type-small font-medium text-ink">
              {message.title}
            </p>
            {message.pageLabel && (
              <span className="shrink-0 type-caption text-muted-soft">
                · {message.pageLabel}
              </span>
            )}
          </div>
          <p className="font-mono text-[12px] leading-[1.45] wrap-break-word text-muted-ink">
            {summary}
          </p>
        </div>

        {open && showToggle && (
          <div
            id={`${id}-details`}
            className="relative -mx-1 overflow-hidden rounded-[8px] border border-hairline-soft bg-surface-card/60"
          >
            <button
              type="button"
              onClick={copy}
              aria-label="Copy error"
              className="absolute top-1.5 right-1.5 inline-flex h-5 cursor-pointer items-center gap-1 rounded-(--radius-xs) bg-surface/90 px-1.5 text-[10.5px] text-muted-ink backdrop-blur-xs transition-colors hover:bg-floor-hover hover:text-ink"
            >
              {copied ? <CheckIcon size={10} /> : <CopyIcon size={10} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
            <pre className="max-h-[240px] overflow-auto px-2.5 py-2 pr-16 font-mono text-[11px] leading-[1.45] wrap-break-word whitespace-pre-wrap text-muted-ink">
              {raw}
            </pre>
          </div>
        )}

        {showToggle && (
          <div className="flex items-center gap-3">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-details`}
              onClick={() => setOpen(o => !o)}
              className={linkClass}
            >
              {open ? 'Hide details' : 'Show details'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
