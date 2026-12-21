import {
  BrainIcon,
  CalendarClockIcon,
  GlobeIcon,
  LayoutDashboardIcon,
  PlugIcon,
  SparklesIcon,
  ZapIcon,
} from 'lucide-react';

export type FeatureId =
  | 'bots-team'
  | 'bots-threads'
  | 'memory'
  | 'apps'
  | 'views'
  | 'prototypes'
  | 'browser';

export interface ShowcaseFeature {
  id: FeatureId;
  shortLabel: string;
  title: string;
  subtitle: string;
  icon: typeof PlugIcon;
}

export const SHOWCASE_FEATURES: ShowcaseFeature[] = [
  {
    id: 'bots-team',
    shortLabel: 'Connected automations',
    title: 'Bots work together and hand off tasks',
    subtitle:
      'Give each bot a focused job. They run scheduled routines, ask other bots for help, and surface approvals right in your chat.',
    icon: CalendarClockIcon,
  },
  {
    id: 'bots-threads',
    shortLabel: 'Bots & threads',
    title: 'Bots launch threads, and threads trigger bots',
    subtitle:
      'A bot can spin up a dedicated thread for heavy work and bring back its report. Or wake a bot automatically whenever a thread finishes or needs you.',
    icon: ZapIcon,
  },
  {
    id: 'memory',
    shortLabel: 'Long-term memory',
    title: 'Remembers how you work across every thread',
    subtitle:
      'n8n Werk learns your preferences, workspace facts, and tool conventions, and always lets you edit or forget anything.',
    icon: BrainIcon,
  },
  {
    id: 'apps',
    shortLabel: 'Connected apps',
    title: 'Work across all your tools in one thread',
    subtitle:
      'Connect Gmail, Calendar, Drive, Linear, Notion, and more, then pull them into any thread or bot with @.',
    icon: PlugIcon,
  },
  {
    id: 'views',
    shortLabel: 'Rich views',
    title: 'Interactive native cards instead of walls of text',
    subtitle:
      'Metrics, charts, schedules, and comparisons render as live interactive cards with expandable details and tabs right in chat.',
    icon: LayoutDashboardIcon,
  },
  {
    id: 'prototypes',
    shortLabel: 'Prototypes',
    title: 'Click through live UI variants before you build',
    subtitle:
      'Ask n8n Werk to mock up a screen, flow, or component. Compare interactive options side by side, test states, and check responsive widths.',
    icon: SparklesIcon,
  },
  {
    id: 'browser',
    shortLabel: 'Built-in browser',
    title: 'Browse and automate together in one tab',
    subtitle:
      'n8n Werk opens pages in its built-in browser with persistent sign-ins, clicking, filling forms, and pausing for you to take over anytime.',
    icon: GlobeIcon,
  },
];
