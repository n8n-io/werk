import {CheckIcon, CircleAlertIcon, CopyIcon} from 'lucide-react';
import {type ReactElement, useId, useState} from 'react';

import {
  type GitError,
  summarizeGitError,
} from '@/features/changes/git-error-summary';

import {requestLinkClass as linkClass} from './file-groups';

/**
 * A git error fix request in the same outer-card + inset-panel frame as `CommitRequestCard`:
 * a header naming the failure and git action, and an inset panel with the one-line summary
 * and the raw git stderr tucked behind "Show output".
 */
export function GitErrorRequestCard({error}: {error: GitError}): ReactElement {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const {title, summary, hasDetails} = summarizeGitError(error);
  const raw = error.message.trim();
  const showToggle = hasDetails || raw !== summary;
  const actionLabel =
    error.action === 'agent' ? 'git commit' : `git ${error.action}`;

  const copy = () => {
    void navigator.clipboard.writeText(raw).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <div className="w-[480px] max-w-full overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
        <CircleAlertIcon size={14} className="shrink-0 text-error-ink" />
        <span className="min-w-0 type-small font-medium text-ink">{title}</span>
        <span className="type-caption text-muted-ink">· {actionLabel}</span>
      </div>

      <div className="mx-2 mb-2 flex flex-col gap-2.5 rounded-[12px] border border-hairline-soft bg-surface px-3 py-2.5">
        <p className="type-small wrap-break-word text-pretty text-ink">
          {summary}
        </p>

        {open && showToggle && (
          <div
            id={`${id}-output`}
            className="relative -mx-1 overflow-hidden rounded-[8px] border border-hairline-soft bg-surface-card/60"
          >
            <button
              type="button"
              onClick={copy}
              aria-label="Copy output"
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
              aria-controls={`${id}-output`}
              onClick={() => setOpen(o => !o)}
              className={linkClass}
            >
              {open ? 'Hide output' : 'Show output'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
