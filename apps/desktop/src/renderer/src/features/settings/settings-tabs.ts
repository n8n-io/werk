import {
  CloudIcon,
  DownloadIcon,
  FlaskConicalIcon,
  MonitorIcon,
  PlugIcon,
  TerminalIcon,
} from 'lucide-react';

import {ShieldIcon, SparkIcon} from '@/components/icons';
import {type FeatureFlagId, useFeatureFlags} from '@/features/feature-flags';
import {useAccountStatus} from '@/lib/account';
import {local} from '@/lib/host';

import {shownTabs} from './shown-tabs';

/**
 * Each tab of Settings; `keywords` are the words someone might type in the palette (Cmd+K) to find it. A tab with a
 * `flag` or `flags` only shows while a matching feature flag is on.
 */
export const SETTINGS_TABS = [
  {
    id: 'editor',
    label: 'Editor',
    icon: MonitorIcon,
    blurb: 'Set how n8n Loop looks and reads on this device.',
    keywords:
      'appearance theme dark mode light workspace names rail sidebar overview thread lists show pr status pull request compact rows composer send enter cmd shortcut working status words transcript web links browser privacy telemetry analytics crash reports',
  },
  {
    id: 'terminal',
    label: 'Terminal',
    icon: TerminalIcon,
    blurb: 'Colors, fonts, rendering, and shell settings for terminal tabs.',
    keywords:
      'terminal automatic sync ghostty iterm2 kitty alacritty wezterm warp vscode cursor zed theme colors padding contrast rendering bold weight gpu images clipboard copy paste osc 52 mouse pointer scrolling font nerd font family size line height cursor blink shell zsh bash fish startup command env environment scrollback option meta',
  },
  {
    id: 'models',
    label: 'Models',
    icon: SparkIcon,
    blurb: 'Manage your providers and model settings.',
    keywords:
      'api key provider anthropic openai claude gpt openrouter bifrost gateway ollama reasoning effort context window',
  },
  {
    id: 'agent',
    label: 'Agent',
    icon: ShieldIcon,
    blurb: 'Control how n8n Loop works on your behalf.',
    keywords:
      'approval approve ask first auto permissions sandbox seatbelt network access worktrees subagents bots teams hierarchy depth steps time limit archive retention',
  },
  {
    id: 'mcp',
    label: 'MCP',
    icon: PlugIcon,
    blurb:
      'Add connections to give the agent more tools. Workspaces can add their own or turn these off.',
    keywords:
      'connect connections integrations tools servers slack notion linear github sentry jira google drive',
  },
  {
    id: 'cloud',
    label: 'Account & Cloud',
    icon: CloudIcon,
    blurb:
      'Sign in for cloud sandboxes and sync, or keep everything running locally.',
    keywords:
      'account sign in google cloud sandbox remote api key git token sync storage optimize',
    flag: 'cloud' satisfies FeatureFlagId,
  },
  {
    id: 'updates',
    label: 'Updates',
    icon: DownloadIcon,
    blurb: 'New versions download in the background and install on restart.',
    keywords: 'version upgrade release install restart',
    localOnly: true,
  },
  {
    id: 'flags',
    label: 'Feature flags',
    icon: FlaskConicalIcon,
    blurb: 'Features still being built. They are off until you turn them on.',
    keywords: 'experimental beta labs',
  },
] as const;

export type SettingsTabId = (typeof SETTINGS_TABS)[number]['id'];

/** The tabs to offer now: those behind a feature flag that's off, or desktop-only on web, are left out. */
export function useSettingsTabs(): (typeof SETTINGS_TABS)[number][] {
  const flags = useFeatureFlags();
  const account = useAccountStatus();
  const signedIn = Boolean(account?.signedIn);

  return shownTabs(
    SETTINGS_TABS,
    id => flags.enabled(id) || (id === 'cloud' && signedIn),
    Boolean(local()),
  );
}
