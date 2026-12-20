import type {AppProposal} from '@n8n-werk/protocol';
import type {ComponentProps, ReactNode} from 'react';

import {cn} from '@/lib/utils';

/** What every domain's card for an app proposal gets. */
export interface ProposalCardProps<P extends AppProposal = AppProposal> {
  proposal: P;
  status: 'pending' | 'approved' | 'rejected';
  /** Once approved: whether this card shows its target live, or just what it did because a newer card does. */
  live?: boolean;
  /** The tool call applying it: still running, or how it went. */
  result?: {status: 'running' | 'ok' | 'error'; summary?: string};
  /** Approves (with `revised` when the user changed the proposal) or declines it, with a note for the agent. */
  onAnswer: (approved: boolean, revised?: P, note?: string) => Promise<void>;
}

/** A keyboard key, for shortcut hints. */
export function Kbd({className, ...props}: ComponentProps<'kbd'>) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-hairline bg-surface px-1 font-sans text-[10.5px] font-medium text-muted-ink tabular-nums',
        className,
      )}
      {...props}
    />
  );
}

/** One quiet line for a proposal that's done with, e.g. declined. */
export function ProposalNote({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5 px-1.5 py-[3px] type-small text-muted-soft">
      <span className="flex size-3 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </div>
  );
}
