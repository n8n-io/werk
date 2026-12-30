import type {AppProposal} from '@n8n-werk/protocol';
import {Columns3Icon} from 'lucide-react';
import {useState} from 'react';

import {AlertIcon, CheckIcon, SpinnerIcon, XIcon} from '@/components/icons';
import {type ProposalCardProps, ProposalNote} from '@/components/proposal-card';
import {Button} from '@/components/ui/button';
import {CARD_TARGET, cardAnswerTarget} from '@/features/vim/nav-targets';
import {VimKeyHint} from '@/features/vim/vim-key-hint';

type BoardProposal = Extract<AppProposal, {domain: 'board'}>;

function proposalTitle(
  proposal: BoardProposal,
  tense: 'pending' | 'running' | 'approved' | 'rejected' | 'failed',
): string {
  if (tense === 'pending') {
    if (proposal.action === 'send') {
      return `Send "${proposal.title}" to board${proposal.stage ? ` (${proposal.stage})` : ''}`;
    }

    if (proposal.action === 'send_back') {
      return `Send "${proposal.title}" back to ${proposal.stage ?? 'earlier stage'}`;
    }

    if (proposal.action === 'remove') {
      return `Remove "${proposal.title}" from board`;
    }

    return `Move "${proposal.title}" to ${proposal.stage ?? 'next stage'}`;
  }

  if (tense === 'running') {
    if (proposal.action === 'send') {
      return `Sending "${proposal.title}" to board${proposal.stage ? ` (${proposal.stage})` : ''}…`;
    }

    if (proposal.action === 'send_back') {
      return `Sending "${proposal.title}" back to ${proposal.stage ?? 'earlier stage'}…`;
    }

    if (proposal.action === 'remove') {
      return `Removing "${proposal.title}" from board…`;
    }

    return `Moving "${proposal.title}" to ${proposal.stage ?? 'next stage'}…`;
  }

  if (tense === 'failed') {
    if (proposal.action === 'send') {
      return `Couldn't send "${proposal.title}" to board`;
    }

    if (proposal.action === 'send_back') {
      return `Couldn't send "${proposal.title}" back to ${proposal.stage ?? 'earlier stage'}`;
    }

    if (proposal.action === 'remove') {
      return `Couldn't remove "${proposal.title}" from board`;
    }

    return `Couldn't move "${proposal.title}" to ${proposal.stage ?? 'next stage'}`;
  }

  if (tense === 'rejected') {
    if (proposal.action === 'send') {
      return `Declined sending "${proposal.title}" to board`;
    }

    if (proposal.action === 'send_back') {
      return `Declined sending "${proposal.title}" back`;
    }

    if (proposal.action === 'remove') {
      return `Kept "${proposal.title}" on board`;
    }

    return `Declined moving "${proposal.title}" to ${proposal.stage ?? 'next stage'}`;
  }

  if (proposal.action === 'send') {
    return `Sent "${proposal.title}" to board${proposal.stage ? ` (${proposal.stage})` : ''}`;
  }

  if (proposal.action === 'send_back') {
    return `Sent "${proposal.title}" back to ${proposal.stage ?? 'earlier stage'}`;
  }

  if (proposal.action === 'remove') {
    return `Removed "${proposal.title}" from board`;
  }

  return `Moved "${proposal.title}" to ${proposal.stage ?? 'next stage'}`;
}

export function BoardProposalCard({
  proposal,
  status,
  result,
  attempts,
  onAnswer,
}: ProposalCardProps<BoardProposal>) {
  const [answering, setAnswering] = useState(false);

  async function answer(approved: boolean) {
    if (answering) return;
    setAnswering(true);

    try {
      await onAnswer(approved);
    } finally {
      setAnswering(false);
    }
  }

  if (status === 'rejected') {
    return (
      <ProposalNote icon={<XIcon size={12} />}>
        {proposalTitle(proposal, 'rejected')}
      </ProposalNote>
    );
  }

  if (status === 'approved') {
    if (result?.status === 'error') {
      return (
        <ProposalNote
          icon={<AlertIcon size={12} />}
          suffix={
            attempts && attempts > 1 ? `(${attempts} attempts)` : undefined
          }
        >
          {proposalTitle(proposal, 'failed')}
          {result.summary ? `: ${result.summary}` : ''}
        </ProposalNote>
      );
    }

    const running = result?.status === 'running';

    return (
      <ProposalNote
        icon={running ? <SpinnerIcon size={12} /> : <CheckIcon size={12} />}
      >
        {proposalTitle(proposal, running ? 'running' : 'approved')}
      </ProposalNote>
    );
  }

  if (status === 'pending') {
    return (
      <div
        {...CARD_TARGET}
        className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card"
      >
        <div className="flex items-start gap-2 px-4 pt-2.5 pb-1 type-small text-ink">
          <span className="flex h-5 w-[18px] shrink-0 items-center justify-center">
            <Columns3Icon size={14} className="text-muted-ink" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="min-w-0 leading-5 font-medium text-pretty">
              {proposalTitle(proposal, 'pending')}
            </span>
            {proposal.reason && (
              <span className="type-caption text-pretty text-muted-ink">
                {proposal.reason}
              </span>
            )}
          </span>
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={answering}
            {...cardAnswerTarget('reject')}
            onClick={() => void answer(false)}
          >
            Decline
            <VimKeyHint command="card.reject" />
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={answering}
            {...cardAnswerTarget('allow')}
            onClick={() => void answer(true)}
          >
            Approve
            <VimKeyHint command="card.allow" />
          </Button>
        </div>
      </div>
    );
  }

  return null;
}
