import {
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleIcon,
  ExternalLinkIcon,
  PinIcon,
} from 'lucide-react';
import {useState} from 'react';

import {SourceIcon} from '@/components/source-icons';
import type {ParsedPinnedTaskMessage} from '@/features/todos/task-draft-pin-store';
import {cn} from '@/lib/utils';

/**
 * Compact pinned-task card rendered above a sent user message in the thread.
 * Expands in place to show the task's notes and checklist when present.
 */
export function SentTaskPinCard({task}: {task: ParsedPinnedTaskMessage}) {
  const hasDetails = Boolean(task.details || task.checklist.length > 0);
  const [expanded, setExpanded] = useState(false);

  const showKey = Boolean(task.key && task.key !== task.taskId);
  const doneCount = task.checklist.filter(c => c.done).length;
  const totalCount = task.checklist.length;

  return (
    <div className="max-w-full overflow-hidden rounded-[12px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-3 py-2">
        <PinIcon size={11} className="shrink-0 text-muted-soft" />
        <SourceIcon source={task.source} size={13} className="shrink-0" />
        {showKey && (
          <span className="shrink-0 rounded-[4px] border border-hairline-soft bg-surface-soft px-1.5 py-0.5 font-mono text-[10.5px] leading-none font-medium text-ink">
            {task.key}
          </span>
        )}
        <span
          className="min-w-0 truncate text-[12.5px] font-medium text-ink"
          title={task.title}
        >
          {task.title}
        </span>
        <span
          className="hidden max-w-[160px] shrink-0 truncate rounded-[4px] border border-hairline-soft bg-surface-soft/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-muted-soft sm:inline-block"
          title={`Task ID: ${task.taskId}`}
        >
          {task.taskId}
        </span>
        {totalCount > 0 && !expanded && (
          <span className="shrink-0 text-[11px] text-muted-soft">
            {doneCount}/{totalCount}
          </span>
        )}
        {task.url && (
          <a
            href={task.url}
            target="_blank"
            rel="noreferrer"
            title="Open in source"
            className="shrink-0 text-muted-soft transition-colors hover:text-ink"
          >
            <ExternalLinkIcon size={12} />
          </a>
        )}
        {hasDetails && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded(v => !v)}
            className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-[5px] px-1 text-[11px] text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
          >
            <ChevronRightIcon
              size={11}
              className={cn(
                'shrink-0 transition-transform duration-150',
                expanded && 'rotate-90',
              )}
            />
            <span>{expanded ? 'Hide' : 'Details'}</span>
          </button>
        )}
      </div>

      {expanded && hasDetails && (
        <div className="mx-2 mb-2 flex flex-col gap-2 rounded-[8px] border border-hairline-soft bg-surface px-3 py-2">
          {task.details && (
            <p className="text-[12px] leading-relaxed whitespace-pre-wrap text-muted-ink">
              {task.details}
            </p>
          )}
          {task.checklist.length > 0 && (
            <ul
              className={cn(
                'flex flex-col gap-1',
                task.details && 'border-t border-hairline-soft pt-2',
              )}
            >
              {task.checklist.map((step, i) => (
                <li
                  key={`${i}-${step.text}`}
                  className="flex items-start gap-1.5 text-[11.5px] leading-snug"
                >
                  {step.done ? (
                    <CheckCircle2Icon
                      size={12}
                      className="mt-0.5 shrink-0 text-muted-soft"
                    />
                  ) : (
                    <CircleIcon
                      size={12}
                      className="mt-0.5 shrink-0 text-muted-soft"
                    />
                  )}
                  <span
                    className={cn(
                      'min-w-0 flex-1',
                      step.done ? 'text-muted-soft line-through' : 'text-ink',
                    )}
                  >
                    {step.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
