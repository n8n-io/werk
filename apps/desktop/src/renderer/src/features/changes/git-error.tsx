import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  ClockIcon,
  CopyIcon,
  SparklesIcon,
  TerminalIcon,
  XIcon,
} from 'lucide-react';
import {type ReactElement, useState} from 'react';

import {TAB_ICON_ACTION_LAST, TabIconAction} from '@/components/composer-tab';
import {cn} from '@/lib/utils';

import {fixGitErrorPrompt, summarizeGitError} from './git-error-summary';
import type {GitError} from './use-git-state';

/**
 * Compact, persistent git error card for SourceControl and ChangesPage.
 * Summarizes long hook/stderr output, lets the user ask the agent to fix it
 * (queuing cleanly if a turn is already running), and keeps full output behind
 * a capped, scrollable monospace drawer.
 */
export function GitErrorCard({
  error,
  running = false,
  onDismiss,
  onAskAgent,
  className,
}: {
  error: GitError;
  /** Whether the agent is currently running a turn; switches the action to queue the fix. */
  running?: boolean;
  onDismiss: () => void;
  onAskAgent?: (prompt: string) => void;
  className?: string;
}): ReactElement {
  const [openFor, setOpenFor] = useState<GitError | null>(null);
  const [copiedFor, setCopiedFor] = useState<GitError | null>(null);
  const open = openFor === error;
  const copied = copiedFor === error;
  const {title, summary, hasDetails} = summarizeGitError(error);

  const copy = () => {
    void navigator.clipboard.writeText(error.message).catch(() => {});
    setCopiedFor(error);
    setTimeout(() => setCopiedFor(cur => (cur === error ? null : cur)), 1400);
  };

  const askFix = () => {
    if (!onAskAgent) return;
    onAskAgent(fixGitErrorPrompt(error));
    onDismiss();
  };

  return (
    <div
      role="alert"
      className={cn(
        'rounded-(--radius-sm) border border-error-ink/20 bg-error-soft px-2.5 py-2 text-[12px]',
        className,
      )}
    >
      <div className="flex items-start gap-2">
        <CircleAlertIcon size={14} className="mt-0.5 shrink-0 text-error-ink" />
        <div className="min-w-0 flex-1">
          <div className="leading-snug font-medium text-ink">{title}</div>
          <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-ink">
            {summary}
          </p>
        </div>
        <button
          type="button"
          aria-label="Dismiss error"
          onClick={onDismiss}
          className="-mt-0.5 -mr-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
        >
          <XIcon size={12} />
        </button>
      </div>

      {(onAskAgent || hasDetails) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-5.5">
          {onAskAgent && (
            <button
              type="button"
              onClick={askFix}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-(--radius-xs) bg-surface px-2 text-[11px] font-medium text-ink transition-colors hover:bg-floor-hover"
            >
              {running ? (
                <ClockIcon size={11} className="text-muted-ink" />
              ) : (
                <SparklesIcon size={11} className="text-muted-ink" />
              )}
              <span>{running ? 'Queue fix' : 'Ask agent to fix'}</span>
            </button>
          )}
          {hasDetails && (
            <button
              type="button"
              onClick={() => setOpenFor(open ? null : error)}
              className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-(--radius-xs) px-1.5 text-[11px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            >
              {open ? (
                <ChevronDownIcon size={12} />
              ) : (
                <ChevronRightIcon size={12} />
              )}
              <span>{open ? 'Hide output' : 'Output'}</span>
            </button>
          )}
        </div>
      )}

      {open && hasDetails && (
        <div className="relative mt-2 overflow-hidden rounded-(--radius-xs) border border-hairline-soft bg-surface">
          <button
            type="button"
            onClick={copy}
            aria-label="Copy output"
            className="absolute top-1.5 right-1.5 inline-flex h-5 cursor-pointer items-center gap-1 rounded-(--radius-xs) bg-surface-card/90 px-1.5 text-[10.5px] text-muted-ink backdrop-blur-xs transition-colors hover:bg-floor-hover hover:text-ink"
          >
            {copied ? <CheckIcon size={10} /> : <CopyIcon size={10} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <pre className="max-h-52 overflow-auto p-2.5 pr-16 font-mono text-[10.5px] leading-[1.45] break-words whitespace-pre-wrap text-muted-ink">
            {error.message}
          </pre>
        </div>
      )}
    </div>
  );
}

/**
 * Single-line git error strip for ChangesBar (above the composer).
 * Never expands over the chat pane; full output opens in a capped scrollable drawer.
 */
export function GitErrorStrip({
  error,
  running = false,
  onDismiss,
  onAskAgent,
}: {
  error: GitError;
  running?: boolean;
  onDismiss: () => void;
  onAskAgent?: (prompt: string) => void;
}): ReactElement {
  const [openFor, setOpenFor] = useState<GitError | null>(null);
  const [copiedFor, setCopiedFor] = useState<GitError | null>(null);
  const open = openFor === error;
  const copied = copiedFor === error;
  const {title, summary, hasDetails} = summarizeGitError(error);

  const copy = () => {
    void navigator.clipboard.writeText(error.message).catch(() => {});
    setCopiedFor(error);
    setTimeout(() => setCopiedFor(cur => (cur === error ? null : cur)), 1400);
  };

  const askFix = () => {
    if (!onAskAgent) return;
    onAskAgent(fixGitErrorPrompt(error));
    onDismiss();
  };

  return (
    <div role="alert" className="border-t border-hairline">
      <div className="flex items-center gap-1.5 py-1 pr-2 pl-4 text-[12px]">
        <CircleAlertIcon size={12} className="shrink-0 text-error-ink" />
        {hasDetails ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpenFor(open ? null : error)}
            className="min-w-0 flex-1 cursor-pointer truncate py-1 text-left hover:text-ink"
            title={`${title}: ${summary}`}
          >
            <span className="font-medium text-error-ink">{title}</span>
            <span className="text-muted-ink"> · {summary}</span>
          </button>
        ) : (
          <span
            className="min-w-0 flex-1 truncate py-1"
            title={`${title}: ${summary}`}
          >
            <span className="font-medium text-error-ink">{title}</span>
            <span className="text-muted-ink"> · {summary}</span>
          </span>
        )}
        <TabIconAction
          label="Dismiss error"
          className={cn(!hasDetails && !onAskAgent && TAB_ICON_ACTION_LAST)}
          onClick={onDismiss}
        >
          <XIcon size={13} />
        </TabIconAction>
        {hasDetails && (
          <TabIconAction
            label={open ? 'Hide output' : 'Show output'}
            aria-expanded={open}
            className={cn(
              open && 'border-hairline-strong/40 bg-surface-strong text-ink',
              !onAskAgent && TAB_ICON_ACTION_LAST,
            )}
            onClick={() => setOpenFor(open ? null : error)}
          >
            <TerminalIcon size={13} />
          </TabIconAction>
        )}
        {onAskAgent && (
          <TabIconAction
            label={running ? 'Queue fix' : 'Ask agent to fix'}
            className={cn(
              'text-error-ink hover:text-error-ink',
              TAB_ICON_ACTION_LAST,
            )}
            onClick={askFix}
          >
            {running ? <ClockIcon size={13} /> : <SparklesIcon size={13} />}
          </TabIconAction>
        )}
      </div>
      {open && hasDetails && (
        <div className="relative border-t border-hairline-soft bg-surface-soft/70">
          <button
            type="button"
            onClick={copy}
            aria-label="Copy output"
            className="absolute top-1.5 right-2 inline-flex h-5 cursor-pointer items-center gap-1 rounded-(--radius-xs) bg-surface-card/90 px-1.5 text-[10.5px] text-muted-ink backdrop-blur-xs transition-colors hover:bg-floor-hover hover:text-ink"
          >
            {copied ? <CheckIcon size={10} /> : <CopyIcon size={10} />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
          <pre className="max-h-44 overflow-auto px-4 py-2 pr-16 font-mono text-[10.5px] leading-[1.45] break-words whitespace-pre-wrap text-muted-ink">
            {error.message}
          </pre>
        </div>
      )}
    </div>
  );
}
