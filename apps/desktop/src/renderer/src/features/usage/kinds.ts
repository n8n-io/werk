import type {UsageFeature} from '@n8n-werk/protocol/host-api/types';
import {
  BotIcon,
  CircleDashedIcon,
  EyeIcon,
  GitPullRequestIcon,
  type LucideIcon,
  MessageCircleIcon,
  MoonIcon,
  NetworkIcon,
  SparklesIcon,
  TargetIcon,
  TypeIcon,
} from 'lucide-react';

/** The kinds of model call the usage page tells apart: the ledger's features, some grouped. */
export type UsageKind =
  | 'agent'
  | 'subagent'
  | 'review'
  | 'title'
  | 'bots'
  | 'goals'
  | 'other'
  | 'observer'
  | 'suggestions'
  | 'dreaming';

const KIND_OF: Record<UsageFeature, UsageKind> = {
  agent: 'agent',
  subagent: 'subagent',
  'review-guide': 'review',
  title: 'title',
  'bot-draft': 'bots',
  'action-summary': 'bots',
  'auto-approval': 'other',
  'bot-status': 'bots',
  'bot-reply': 'bots',
  'connection-test': 'other',
  btw: 'other',
  'prompt-suggestion': 'other',
  'goal-check': 'goals',
  other: 'other',
  'memory.observer': 'observer',
  'memory.reflector': 'observer',
  'memory.review': 'suggestions',
  'memory.classify': 'suggestions',
  'memory.dream': 'dreaming',
  skills: 'dreaming',
};

export const kindOf = (f: UsageFeature): UsageKind => KIND_OF[f] ?? 'other';

export interface KindInfo {
  id: UsageKind;
  label: string;
  /** What it is, in a line, for the row's tooltip and the scope's header. */
  about: string;
  icon: LucideIcon;
  /** Doing the work the user asked for, or keeping memory. */
  group: 'work' | 'memory';
  color: string;
}

/** Every kind of model call the usage page tells apart, in the order the page lists them. */
export const KINDS: readonly KindInfo[] = [
  {
    id: 'agent',
    label: 'Agent turns',
    about: "The thread's own model calls",
    icon: BotIcon,
    group: 'work',
    color: 'bg-accent-3',
  },
  {
    id: 'subagent',
    label: 'Subagents',
    about: 'Agents the thread started, on their own model',
    icon: NetworkIcon,
    group: 'work',
    color: 'bg-[#3d86d9]',
  },
  {
    id: 'review',
    label: 'Reviews',
    about: 'Review guides and questions about them',
    icon: GitPullRequestIcon,
    group: 'work',
    color: 'bg-[#d98a3d]',
  },
  {
    id: 'title',
    label: 'Thread titles',
    about: 'Naming threads',
    icon: TypeIcon,
    group: 'work',
    color: 'bg-[#a39d93]',
  },
  {
    id: 'bots',
    label: 'Bot upkeep',
    about:
      'Bots’ status lines, quick replies and action summaries, and drafting new bots',
    icon: MessageCircleIcon,
    group: 'work',
    color: 'bg-[#c46fa8]',
  },
  {
    id: 'goals',
    label: 'Goal checks',
    about: 'Checking after each turn whether a thread’s goal is met',
    icon: TargetIcon,
    group: 'work',
    color: 'bg-[#c9534f]',
  },
  {
    id: 'other',
    label: 'Other',
    about: 'Testing model connections, and calls not tagged otherwise',
    icon: CircleDashedIcon,
    group: 'work',
    color: 'bg-[#c9c4bb]',
  },
  {
    id: 'observer',
    label: 'Observational memory',
    about: 'The Observer and Reflector condensing long threads',
    icon: EyeIcon,
    group: 'memory',
    color: 'bg-[#8a6fd1]',
  },
  {
    id: 'suggestions',
    label: 'Memory suggestions',
    about: 'Memory watch reading threads for things worth remembering',
    icon: SparklesIcon,
    group: 'memory',
    color: 'bg-[#3c8f55]',
  },
  {
    id: 'dreaming',
    label: 'Memory tidy-up',
    about: 'Dreaming: merging memories and learning skills',
    icon: MoonIcon,
    group: 'memory',
    color: 'bg-[#5aa9a0]',
  },
];

export const kindInfo = (k: UsageKind): KindInfo =>
  KINDS.find(x => x.id === k) ?? KINDS[0]!;
