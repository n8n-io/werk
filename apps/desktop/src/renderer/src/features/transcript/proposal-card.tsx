import {
  type AppDomain,
  type AppProposal,
  describeProposal,
} from '@n8n-werk/protocol';
import {changesSetup} from '@n8n-werk/protocol/host-api/phone-calls';
import {MonitorIcon} from 'lucide-react';
import {type ComponentType, useContext} from 'react';

import {type ProposalCardProps, ProposalNote} from '@/components/proposal-card';
import {Button} from '@/components/ui/button';
import {BoardProposalCard} from '@/features/board/board-proposal-card';
import {BotProposalCard} from '@/features/bots/bot-proposal-card';
import {McpProposalCard} from '@/features/mcp';
import {MemoryProposalCard} from '@/features/memory/memory-proposal-card';
import {SettingsProposalCard} from '@/features/settings';
import {ThreadProposalCard} from '@/features/threads/thread-proposal-card';
import {ProjectProposalCard} from '@/features/worktrees/project-proposal-card';
import {WorktreeProposalCard} from '@/features/worktrees/worktree-proposal-card';
import {onDesktopHost} from '@/lib/host';

import type {ApprovalItem, ToolItem} from './group-items';
import {LiveProposals} from './live-proposals';
import type {Answer} from './transcript-reducer';

/** The card for each domain's proposals. */
const CARDS: {
  [D in AppDomain]: ComponentType<
    ProposalCardProps<Extract<AppProposal, {domain: D}>>
  >;
} = {
  mcp: McpProposalCard,
  settings: SettingsProposalCard,
  memory: MemoryProposalCard,
  worktree: WorktreeProposalCard,
  project: ProjectProposalCard,
  thread: ThreadProposalCard,
  bot: BotProposalCard,
  board: BoardProposalCard,
};

/** A proposal only the computer may approve, on a phone: what it is, and a way to decline it. */
function AtComputerCard({
  proposal,
  status,
  onDecline,
}: {
  proposal: AppProposal;
  status: ApprovalItem['status'];
  onDecline: () => void;
}) {
  const what = describeProposal(proposal);

  if (status !== 'pending')
    return (
      <ProposalNote icon={<MonitorIcon size={12} />}>
        {status === 'rejected' ? `Declined: ${what}` : what}
      </ProposalNote>
    );

  return (
    <div className="flex items-start gap-3 px-1.5 py-1">
      <MonitorIcon size={14} className="mt-0.5 shrink-0 text-muted-soft" />
      <div className="min-w-0 flex-1 type-small">
        <div className="break-words text-ink">{what}</div>
        <div className="text-muted-soft">Approve it on your computer.</div>
      </div>
      <Button size="sm" variant="outline" onClick={onDecline}>
        Decline
      </Button>
    </div>
  );
}

/** A change to n8n Werk the agent proposed, drawn by its domain's card; it stays in place, live, once answered. */
export function ProposalCard({
  item,
  call,
  onAnswer,
}: {
  item: ApprovalItem;
  call?: ToolItem;
  onAnswer: Answer;
}) {
  const live = useContext(LiveProposals);
  if (item.action.kind !== 'app') return null;
  const {proposal} = item.action;
  // A thread saved by a newer build can hold a domain this build has no card for; skip it rather than crash.
  const Card = CARDS[proposal.domain] as
    | ComponentType<ProposalCardProps>
    | undefined;

  if (!Card) return null;
  if (onDesktopHost() && changesSetup(item.action))
    return (
      <AtComputerCard
        proposal={proposal}
        status={item.status}
        onDecline={() => void onAnswer(item.id, false)}
      />
    );

  return (
    <Card
      proposal={proposal}
      status={item.status}
      live={live ? live.has(item.id) : true}
      result={call && {status: call.status, summary: call.summary}}
      onAnswer={(approved, revised, note) =>
        onAnswer(
          item.id,
          approved,
          note,
          revised && {kind: 'app', proposal: revised},
        )
      }
    />
  );
}
