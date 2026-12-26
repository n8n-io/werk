import type {
  FindingSeverity,
  ReviewFinding,
} from '@n8n-werk/protocol/host-api/review';
import {SparklesIcon, Undo2Icon} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

import {findingAnchor} from './anchors';
import {Inline} from './ask-card';
import {lineLabel} from './review';
import {SEVERITY} from './severity';

function Pill({severity}: {severity: FindingSeverity}) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-full px-1.5 type-caption leading-5 font-medium',
        SEVERITY[severity].pill,
      )}
    >
      {SEVERITY[severity].label}
    </span>
  );
}

/** An agent review's finding under its lines, in the same box as a question or a comment. */
export function FindingNote({
  finding: f,
  onDecide,
}: {
  finding: ReviewFinding;
  onDecide: (decision: 'added' | 'dismissed' | null) => void;
}) {
  // Decided: one line, so the diff reads on. An added finding's text is in the pending comment shown under it.
  if (f.decision) {
    return (
      <div
        id={findingAnchor(f.id)}
        className="flex h-9 items-center gap-2 rounded-[12px] border border-hairline bg-surface pr-1.5 pl-3 type-caption text-muted-ink"
      >
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            SEVERITY[f.severity].dot,
          )}
        />
        <span
          className={cn(
            'min-w-0 truncate',
            f.decision === 'dismissed' && 'line-through',
          )}
        >
          {f.title}
        </span>
        <span aria-hidden>·</span>
        <span className="shrink-0 font-medium text-ink">
          {f.decision === 'added' ? 'In your review' : 'Dismissed'}
        </span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 rounded-full px-2.5 text-muted-soft hover:text-ink"
          onClick={() => onDecide(null)}
        >
          <Undo2Icon size={12} />
          Undo
        </Button>
      </div>
    );
  }

  return (
    <div
      id={findingAnchor(f.id)}
      className="rounded-[16px] border border-hairline bg-surface pt-2.5 pr-2 pb-3 pl-4 shadow-(--shadow-md)"
    >
      <div className="flex h-6 items-center gap-1.5 type-caption text-muted-soft">
        <SparklesIcon size={12} className="text-attention-ink" />
        <span className="font-medium text-muted-ink">Agent review</span>
        <span aria-hidden>·</span>
        <span>{lineLabel({side: 'new', ...f})}</span>
        <span className="ml-auto">
          <Pill severity={f.severity} />
        </span>
      </div>
      <p className="mt-1 pr-2 font-medium text-pretty text-ink">{f.title}</p>
      <p className="mt-1 pr-2 leading-relaxed whitespace-pre-wrap text-pretty text-body">
        <Inline text={f.comment} />
      </p>
      {f.suggestion && (
        <div className="mt-3 mr-2 overflow-hidden rounded-[10px] border border-hairline">
          <div className="border-b border-hairline px-3 py-1 type-caption text-muted-ink">
            Suggested change
          </div>
          <pre className="overflow-x-auto bg-diff-insert-line/40 px-3 py-2 font-mono text-[12px] leading-[19px] text-ink">
            {f.suggestion}
          </pre>
        </div>
      )}
      {f.severity !== 'good' && (
        <div className="mt-3 flex items-center gap-1.5">
          <Button size="sm" onClick={() => onDecide('added')}>
            Add to review
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-ink"
            onClick={() => onDecide('dismissed')}
          >
            Dismiss
          </Button>
        </div>
      )}
    </div>
  );
}
