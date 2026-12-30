import type {AppProposal} from '@n8n-werk/protocol';
import type {ReactNode} from 'react';

/** What every domain's card for an app proposal gets. */
export interface ProposalCardProps<P extends AppProposal = AppProposal> {
  proposal: P;
  status: 'pending' | 'approved' | 'rejected';
  /** Once approved: whether this card shows its target live, or just what it did because a newer card does. */
  live?: boolean;
  /** The tool call applying it: still running, or how it went. */
  result?: {status: 'running' | 'ok' | 'error'; summary?: string};
  /** How many consecutive failed attempts were folded into this card. */
  attempts?: number;
  /** Approves (with `revised` when the user changed the proposal) or declines it, with a note for the agent. */
  onAnswer: (approved: boolean, revised?: P, note?: string) => Promise<void>;
}

export {Kbd} from '@/components/ui/kbd';

/** One quiet line for a proposal that's done with, e.g. declined. */
export function ProposalNote({
  icon,
  suffix,
  children,
}: {
  icon: ReactNode;
  /** Non-truncating trailing metadata, e.g. "(4 attempts)". */
  suffix?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1.5 px-1.5 py-[3px] type-small text-muted-soft">
      <span className="flex size-3 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span className="min-w-0 truncate">{children}</span>
      {suffix && <span className="shrink-0">{suffix}</span>}
    </div>
  );
}
