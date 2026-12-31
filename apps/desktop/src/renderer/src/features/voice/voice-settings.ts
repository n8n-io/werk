import {
  APPROVAL_POLICIES,
  MAX_BOT_TEAM_MAX_DEPTH,
  MIN_BOT_TEAM_MAX_DEPTH,
  NETWORK_ACCESS,
} from '@n8n-werk/protocol';
import type {SettingsUpdate} from '@n8n-werk/protocol/host-api/inputs';
import {KeepAwakeMode, type PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import type {AppSettings} from '@n8n-werk/protocol/host-api/types';

import {
  isTerminalTheme,
  TERMINAL_THEMES,
} from '../../../../shared/terminal-themes';
import {getAccessibility, setAccessibility} from '../../lib/accessibility';
import {getFinishChime, setFinishChime} from '../../lib/finish-chime';
import {local} from '../../lib/host';
import {
  BUILT_IN_ICON_THEME,
  getIconThemeId,
  getUserIconThemes,
  setIconTheme,
} from '../../lib/icon-theme';
import {IS_MAC} from '../../lib/platform';
import {
  getConfirmBeforeSubmit,
  setConfirmBeforeSubmit,
} from '../../lib/question-submit';
import {getRailNames, setRailNames} from '../../lib/rail-names';
import {getRailScratchpad, setRailScratchpad} from '../../lib/rail-scratchpad';
import {getSendKey, setSendKey} from '../../lib/send-key';
import {
  getTerminalSettings,
  setTerminalSettings,
  type TerminalSettings,
} from '../../lib/terminal-settings';
import {
  BUILT_IN_THEME,
  getThemeId,
  getThemePreference,
  getUserThemes,
  setTheme,
  setThemePreference,
} from '../../lib/theme';
import {getVimMode, setVimMode} from '../../lib/vim-mode';
import {
  voiceMacAccess,
  voiceRecordings,
  voiceScreenAccess,
} from '../../lib/voice-choices';
import {linkTarget, setLinkTarget} from '../../lib/web-links';
import {getWords, setWorkingWords} from '../../lib/working-words';
import type {VoiceAsk, VoiceConsent} from './voice-consent';
import {norm, scoreMatch} from './voice-match';
import {VOICE_MODELS, VOICES_BY_PROVIDER} from './voice-models';
import type {VoiceToolResult} from './voice-types';

type Value = string | number | boolean | string[] | null;

interface Choice {
  value: string;
  label: string;
}

type Kind =
  | {type: 'switch'}
  | {type: 'choice'; options: readonly Choice[]}
  /** Known only while the app runs, such as the user's own themes. */
  | {type: 'named'; what: string; options: () => readonly Choice[]}
  | {type: 'number'; min: number; max: number; unit?: string}
  | {type: 'model'; auto: string}
  | {type: 'text'; what: string}
  | {type: 'list'; what: string};

/** What someone agrees to before voice works on screen. */
export const SCREEN_ACCESS =
  'Read what n8n Werk shows and use its buttons. Your AI models get to see it';

export const SCREEN_QUESTION =
  'For that I have to read what n8n Werk shows and use its buttons, until you switch that off in Settings. Your AI models get to see it too. Is that OK?';

/** What someone agrees to before voice works in other Mac apps. */
export const MAC_ACCESS =
  'Read and use the windows of your other Mac apps. Your AI models get to see them';

export const MAC_QUESTION =
  'For that I have to read and use the windows of your other Mac apps, until you switch that off in Settings. Your AI models get to see them too. Is that OK?';

interface VoiceSetting {
  /** As the Settings page calls it. */
  title: string;
  /** Its entry in `SETTINGS_INDEX`. */
  entry?: string;
  /** Said to the model when the title alone could mislead. */
  note?: string;
  kind: Kind;
  shown?: () => boolean;
  read: (settings: AppSettings) => Value | Promise<Value>;
  write: (value: never) => unknown;
  /** What to ask before setting this value, or null to just do it. */
  risk?: (value: Value) => string | null;
  /**
   * What going from the current value to this one would do that a misheard word must never do: allow more in every
   * thread from now on, or delete something for good. Or null.
   */
  byHand?: (value: Value, current: Value) => string | null;
}

type Host = Pick<PortableApi, 'getSettings'>;

export interface VoiceSettingsDeps {
  host: Host;
  save: (patch: SettingsUpdate) => Promise<unknown>;
  consent: VoiceConsent;
}

export interface VoiceSettings {
  /** Every setting a request can name, with what it takes, as one line for the model. */
  guide: () => string;
  get: (name?: string) => Promise<VoiceToolResult>;
  set: (
    values: Record<string, unknown>,
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
}

const labels = (
  record: Readonly<Record<string, {label: string}>>,
): readonly Choice[] =>
  Object.entries(record).map(([value, {label}]) => ({value, label}));

const plain = (...values: readonly string[]): readonly Choice[] =>
  values.map(value => ({value, label: value}));

const SWITCH: Kind = {type: 'switch'};

/** How long an archive window keeps threads, in days: 0 is forever, and so is a value we can't read, to be safe. */
const keepsFor = (days: Value): number => Number(days) || Infinity;

function settingsFor(save: VoiceSettingsDeps['save']): readonly VoiceSetting[] {
  /** A setting the host keeps under one key. */
  const kept = <K extends keyof SettingsUpdate & keyof AppSettings>(
    key: K,
    title: string,
    kind: Kind,
    more: Partial<VoiceSetting> = {},
  ): VoiceSetting => ({
    title,
    kind,
    read: s => s[key] as Value,
    write: value => save({[key]: value}),
    ...more,
  });

  const terminal = (
    key: keyof TerminalSettings,
    title: string,
    kind: Kind,
    more: Partial<VoiceSetting> = {},
  ): VoiceSetting => ({
    title,
    kind,
    read: () => getTerminalSettings()[key] as Value,
    write: value => setTerminalSettings({[key]: value}),
    ...more,
  });

  const accessible = (
    key: keyof ReturnType<typeof getAccessibility>,
    title: string,
    entry: string,
  ): VoiceSetting => ({
    title,
    entry,
    kind: SWITCH,
    read: () => getAccessibility()[key],
    write: (value: boolean) => setAccessibility({[key]: value}),
  });

  const terminalThemes = () => [
    {value: 'auto', label: 'Automatic'},
    ...plain(...Object.keys(TERMINAL_THEMES)),
  ];

  const onDesktop = () => Boolean(local());

  return [
    {
      title: 'Theme',
      entry: 'editor-theme',
      note: 'colours, not light or dark',
      kind: {
        type: 'named',
        what: 'a theme',
        options: () => [
          {value: BUILT_IN_THEME, label: 'n8n'},
          ...getUserThemes().map(t => ({value: t.id, label: t.name})),
        ],
      },
      read: getThemeId,
      write: setTheme,
    },
    {
      title: 'File icon theme',
      entry: 'editor-icon-theme',
      kind: {
        type: 'named',
        what: 'an icon theme',
        options: () => [
          {value: BUILT_IN_ICON_THEME, label: 'Default'},
          ...getUserIconThemes().map(t => ({value: t.id, label: t.name})),
        ],
      },
      read: getIconThemeId,
      write: setIconTheme,
    },
    {
      title: 'Mode',
      entry: 'editor-mode',
      kind: {type: 'choice', options: plain('light', 'dark', 'system')},
      read: getThemePreference,
      write: setThemePreference,
    },
    {
      title: 'Workspace names in rail',
      entry: 'editor-rail',
      note: 'off shows icons only',
      kind: SWITCH,
      read: getRailNames,
      write: setRailNames,
    },
    {
      title: 'Show Scratchpad in rail',
      entry: 'editor-scratchpad',
      kind: SWITCH,
      read: getRailScratchpad,
      write: setRailScratchpad,
    },
    {
      title: 'Send message',
      entry: 'editor-send-key',
      kind: {
        type: 'choice',
        options: [
          {value: 'enter', label: 'Enter'},
          {value: 'mod-enter', label: IS_MAC ? 'Command Enter' : 'Ctrl Enter'},
        ],
      },
      read: getSendKey,
      write: setSendKey,
    },
    {
      title: 'Vim-style navigation',
      entry: 'editor-vim',
      kind: SWITCH,
      read: getVimMode,
      write: setVimMode,
    },
    {
      title: 'Confirm before submitting answers',
      entry: 'editor-confirm-before-submit',
      kind: SWITCH,
      read: getConfirmBeforeSubmit,
      write: setConfirmBeforeSubmit,
    },
    {
      title: 'Open web links in',
      entry: 'editor-links',
      shown: onDesktop,
      kind: {
        type: 'choice',
        options: [
          {value: 'system', label: 'Default browser'},
          {value: 'tab', label: 'Tab in n8n Werk'},
          {value: 'side', label: 'Side by side'},
        ],
      },
      read: linkTarget,
      write: setLinkTarget,
    },
    {
      title: 'Play sound when a turn finishes',
      entry: 'editor-chime',
      kind: SWITCH,
      read: getFinishChime,
      write: setFinishChime,
    },
    kept('telemetryEnabled', 'Share anonymous usage & crash reports', SWITCH, {
      entry: 'editor-telemetry',
    }),
    accessible('reduceMotion', 'Reduce motion', 'a11y-motion'),
    {
      title: 'Spinner words',
      entry: 'a11y-spinner',
      kind: {
        type: 'choice',
        options: plain('plain', 'playful', 'custom', 'off'),
      },
      read: getWords,
      write: setWorkingWords,
    },
    accessible('increaseContrast', 'Increase contrast', 'a11y-contrast'),
    accessible('showLineCounts', 'Show line counts', 'a11y-line-counts'),
    accessible('announceProgress', 'Announce progress', 'a11y-announce'),
    accessible(
      'screenReader',
      'Terminal and code editor support for screen readers',
      'a11y-terminal-editor',
    ),
    terminal(
      'theme',
      'Terminal theme',
      {type: 'named', what: 'a terminal theme', options: terminalThemes},
      {entry: 'term-theme'},
    ),
    terminal(
      'lightTheme',
      'Terminal theme in light mode',
      {
        type: 'named',
        what: 'a terminal theme, or none',
        options: () => [{value: '', label: 'None'}, ...terminalThemes()],
      },
      {
        entry: 'term-light-theme',
        read: () => getTerminalSettings().lightTheme ?? '',
        write: (value: string) =>
          setTerminalSettings({
            lightTheme: isTerminalTheme(value) ? value : null,
          }),
      },
    ),
    terminal(
      'fontFamily',
      'Terminal font',
      {type: 'text', what: 'a font name'},
      {entry: 'term-font-family'},
    ),
    terminal(
      'fontSize',
      'Terminal font size',
      {type: 'number', min: 10, max: 24},
      {entry: 'term-font-size'},
    ),
    terminal('ligatures', 'Terminal font ligatures', SWITCH, {
      entry: 'term-ligatures',
    }),
    terminal(
      'cursorStyle',
      'Terminal cursor',
      {type: 'choice', options: plain('bar', 'block', 'underline')},
      {entry: 'term-cursor'},
    ),
    terminal('cursorBlink', 'Terminal cursor blinks', SWITCH),
    terminal('macOptionIsMeta', 'Option key as Meta', SWITCH, {
      entry: 'term-option-meta',
      shown: () => IS_MAC,
    }),
    terminal('copyOnSelect', 'Terminal copy on selection', SWITCH, {
      entry: 'term-copy-selection',
    }),
    terminal('rightClickPaste', 'Terminal paste on right-click', SWITCH, {
      entry: 'term-paste-right-click',
    }),
    terminal(
      'scrollback',
      'Terminal scrollback',
      {type: 'number', min: 500, max: 100_000, unit: 'lines'},
      {entry: 'term-scrollback'},
    ),
    kept(
      'smallModelId',
      'Small model',
      {type: 'model', auto: 'Automatic'},
      {entry: 'models-small', note: 'titles and other quick jobs'},
    ),
    kept(
      'subagentModelId',
      'Subagent model',
      {type: 'model', auto: 'Same as thread'},
      {entry: 'models-subagent', note: 'for new threads'},
    ),
    kept(
      'observerModelId',
      'Memory model',
      {type: 'model', auto: 'Same as small model'},
      {entry: 'models-memory'},
    ),
    kept(
      'decisionModelId',
      'Decision model',
      {type: 'model', auto: 'Same as small model'},
      {entry: 'models-decision'},
    ),
    kept(
      'policy',
      'Approval policy',
      {type: 'choice', options: labels(APPROVAL_POLICIES)},
      {
        entry: 'agent-policy',
        note: 'the default for new threads; the open thread has its own, set with update({policy})',
        byHand: value =>
          value === 'yolo'
            ? 'Let new threads do everything without asking'
            : null,
      },
    ),
    kept('sandbox', 'Sandbox commands', SWITCH, {
      entry: 'agent-sandbox',
      byHand: value =>
        value === false ? 'Run commands outside the sandbox' : null,
    }),
    kept(
      'network',
      'Network for commands',
      {type: 'choice', options: labels(NETWORK_ACCESS)},
      {
        entry: 'agent-network',
        note: 'the default for new threads; the open thread has its own, set with update({network})',
      },
    ),
    kept(
      'startThreadsIn',
      'Start new threads in',
      {
        type: 'choice',
        options: [
          {value: 'checkout', label: 'Main checkout'},
          {value: 'worktree', label: 'New worktree'},
        ],
      },
      {entry: 'agent-worktrees'},
    ),
    kept('autoPullDefaultBranch', 'Auto-pull default branch', SWITCH, {
      entry: 'agent-autopull',
    }),
    kept('autoWorktrees', 'Create worktrees without asking', SWITCH, {
      entry: 'agent-worktree-confirm',
    }),
    kept('autoThreads', 'Start threads without asking', SWITCH, {
      entry: 'agent-threads-confirm',
    }),
    kept('pushSnapshots', 'Push thread snapshots', SWITCH, {
      entry: 'agent-snapshots',
    }),
    kept(
      'worktreeCopy',
      'Copy into new worktrees',
      {type: 'list', what: 'file patterns'},
      {entry: 'agent-copy-worktree'},
    ),
    kept(
      'archiveRetentionDays',
      'Archive window',
      {type: 'number', min: 0, max: 365, unit: 'days, 0 keeps them forever'},
      {
        entry: 'agent-archive',
        note: 'you can only make it longer',
        // The next cleanup deletes what a shorter window leaves out, and setting it back doesn't bring that back.
        byHand: (value, current) =>
          keepsFor(value) < keepsFor(current)
            ? 'Delete archived threads sooner'
            : null,
      },
    ),
    kept('commitAttribution', 'Commit attribution', SWITCH, {
      entry: 'agent-coauthor',
    }),
    kept(
      'messageWhileRunning',
      'Message while the agent is working',
      {
        type: 'choice',
        options: [
          {value: 'steer', label: 'Steer'},
          {value: 'queue', label: 'Queue'},
          {value: 'interrupt', label: 'Interrupt'},
        ],
      },
      {
        entry: 'agent-steer',
        note: 'steer joins the running turn, queue waits until it is done, interrupt stops it',
      },
    ),
    kept('promptSuggestions', 'Suggested prompts', SWITCH, {
      entry: 'agent-suggestions',
    }),
    kept(
      'maxSteps',
      'Steps per turn',
      {type: 'number', min: 10, max: 10_000},
      {entry: 'agent-steps'},
    ),
    kept(
      'maxImages',
      'Images per request',
      {type: 'number', min: 1, max: 500},
      {entry: 'agent-images'},
    ),
    {
      title: 'Keep this computer awake',
      entry: 'agent-awake',
      shown: onDesktop,
      kind: {
        type: 'choice',
        options: [
          {value: 'off', label: 'Off'},
          {value: 'agents', label: 'While agents work'},
          {value: 'always', label: 'Always'},
        ],
      },
      read: async () => (await local()?.keepAwake())?.mode ?? null,
      write: (value: string) =>
        local()?.setKeepAwake(KeepAwakeMode.parse(value)),
    },
    kept(
      'subagentAccess',
      'Subagent access',
      {
        type: 'choice',
        options: [
          {value: 'thread', label: 'Same as thread'},
          {value: 'read-only', label: 'Read only'},
        ],
      },
      {entry: 'agent-subagents'},
    ),
    kept('subagentMaxSteps', 'Subagent steps', {
      type: 'number',
      min: 10,
      max: 10_000,
    }),
    kept('subagentTimeoutMinutes', 'Subagent time limit', {
      type: 'number',
      min: 1,
      max: 1440,
      unit: 'minutes',
    }),
    kept('subagentMaxConcurrent', 'Subagents at once', {
      type: 'number',
      min: 1,
      max: 64,
    }),
    kept(
      'botTeamMaxDepth',
      'Maximum team depth',
      {
        type: 'number',
        min: MIN_BOT_TEAM_MAX_DEPTH,
        max: MAX_BOT_TEAM_MAX_DEPTH,
      },
      {entry: 'agent-bot-teams', note: 'bots managing bots'},
    ),
    kept('memoryAskFirst', 'Ask before saving memories', SWITCH),
    kept('voiceSpokenReplies', 'Spoken replies', SWITCH, {
      note: 'you talking back',
    }),
    kept(
      'voiceInputMode',
      'Voice input mode',
      {
        type: 'choice',
        options: [
          {value: 'live', label: 'Live'},
          {value: 'ptt', label: 'Hold to talk'},
        ],
      },
      {read: s => s.voiceInputMode ?? 'live'},
    ),
    {
      title: 'Work on screen',
      note: 'lets voice read what n8n Werk shows and use its controls',
      kind: SWITCH,
      read: voiceScreenAccess.get,
      write: voiceScreenAccess.set,
      risk: value => (value === true ? SCREEN_ACCESS : null),
    },
    {
      title: 'Work in other Mac apps',
      note: 'lets voice read the window in front and use its controls',
      shown: () => onDesktop() && IS_MAC,
      kind: SWITCH,
      read: voiceMacAccess.get,
      write: voiceMacAccess.set,
      risk: value => (value === true ? MAC_ACCESS : null),
    },
    {
      title: 'Record voice requests',
      note: 'kept on this computer to find out what went wrong',
      shown: onDesktop,
      kind: SWITCH,
      read: voiceRecordings.get,
      write: voiceRecordings.set,
    },
    kept('voiceModelId', 'Voice model', {
      type: 'choice',
      options: VOICE_MODELS.map(({id, name}) => ({value: id, label: name})),
    }),
    kept('voiceName', 'Voice', {
      type: 'choice',
      options: Object.values(VOICES_BY_PROVIDER).flat(),
    }),
  ];
}

/** What the model may pass for a setting. */
function accepts(kind: Kind): string {
  switch (kind.type) {
    case 'switch':
      return 'on/off';
    case 'choice':
      return kind.options.map(o => o.value).join('|');
    case 'number':
      return `${kind.min}-${kind.max}${kind.unit ? ` ${kind.unit}` : ''}`;
    case 'model':
      return `a model or "${kind.auto}"`;
    case 'named':
    case 'text':
      return kind.what;
    case 'list':
      return `list of ${kind.what}`;
  }
}

/** The option a word means: by its value, its exact label, then the closest one, the shortest of equals. */
function pickChoice(
  options: readonly Choice[],
  wanted: string,
): Choice | undefined {
  const want = norm(wanted);

  return (
    options.find(o => norm(o.value) === want || norm(o.label) === want) ??
    options
      .map(option => ({
        option,
        score: Math.max(
          scoreMatch(option.label, wanted),
          scoreMatch(option.value, wanted),
        ),
      }))
      .filter(o => o.score >= 60)
      .sort(
        (a, b) =>
          b.score - a.score || a.option.label.length - b.option.label.length,
      )[0]?.option
  );
}

const ON = /^(?:on|true|yes|enabled?|1)$/i;
const OFF = /^(?:off|false|no|disabled?|0)$/i;

const modelChoices = (settings: AppSettings): Choice[] =>
  settings.models.map(m => ({value: m.id, label: m.name}));

/** The value to save for what the model passed, or why it can't be. */
function parse(
  {title, kind}: VoiceSetting,
  raw: unknown,
  settings: AppSettings,
): {value: Value} | {problem: string} {
  const text =
    typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';

  const among = (options: readonly Choice[]) => {
    const found = pickChoice(options, text);

    return found
      ? {value: found.value}
      : {
          problem: `${title} can be: ${options
            .map(o => o.label)
            .slice(0, 40)
            .join(', ')}.`,
        };
  };

  switch (kind.type) {
    case 'switch':
      if (typeof raw === 'boolean') return {value: raw};
      if (ON.test(text)) return {value: true};
      if (OFF.test(text)) return {value: false};

      return {problem: `${title} is on or off.`};

    case 'number': {
      const value = Number(text.replaceAll(',', ''));

      return text && value >= kind.min && value <= kind.max
        ? {value}
        : {problem: `${title} goes from ${kind.min} to ${kind.max}.`};
    }

    case 'choice':
      return among(kind.options);

    case 'named':
      return among(kind.options());

    case 'model':
      return raw === null ||
        /^auto(?:matic)?$/i.test(text) ||
        text === kind.auto
        ? {value: null}
        : among(modelChoices(settings));

    case 'text':
      return typeof raw === 'string'
        ? {value: raw.trim()}
        : {problem: `${title} is ${kind.what}.`};

    case 'list':
      return Array.isArray(raw) && raw.every(r => typeof r === 'string')
        ? {value: raw}
        : {problem: `${title} is a list of ${kind.what}.`};
  }
}

/** A saved value in the words the Settings page uses. */
function inWords(
  {kind}: VoiceSetting,
  value: Value,
  settings: AppSettings,
): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (Array.isArray(value)) return value.join(', ') || 'none';

  if (kind.type === 'model') {
    return value === null
      ? kind.auto
      : (modelChoices(settings).find(m => m.value === value)?.label ??
          String(value));
  }

  const options =
    kind.type === 'choice'
      ? kind.options
      : kind.type === 'named'
        ? kind.options()
        : [];

  return (
    options.find(o => o.value === value)?.label ??
    (value === null || value === '' ? 'default' : String(value))
  );
}

const same = (a: Value, b: Value) => JSON.stringify(a) === JSON.stringify(b);

/** Index entries that have a direct setting, for the test that keeps the list complete. */
export const settingEntries = (): readonly string[] =>
  settingsFor(async () => {}).flatMap(s => s.entry ?? []);

/** Reads and changes the app's settings without opening a page. It reports what is saved, not what was asked for. */
export function createVoiceSettings({
  host,
  save,
  consent,
}: VoiceSettingsDeps): VoiceSettings {
  let shown: readonly VoiceSetting[] | null = null;

  // On first use, when the window has its bridge to the desktop.
  const all = () =>
    (shown ??= settingsFor(save).filter(s => s.shown?.() ?? true));

  const find = (name: string) => {
    const choice = pickChoice(
      all().map(s => ({value: s.title, label: s.title})),
      name,
    );

    return all().find(s => s.title === choice?.value);
  };

  const unknown = (name: string): VoiceToolResult => ({
    ok: false,
    summary: `There is no setting called "${name}"`,
    detail: `Nothing was changed. Settings: ${all()
      .map(s => s.title)
      .join(', ')}.`,
  });

  return {
    guide: () =>
      all()
        .map(
          s => `${s.title} (${accepts(s.kind)}${s.note ? `; ${s.note}` : ''})`,
        )
        .join('; '),
    get: async name => {
      const settings = await host.getSettings();

      if (name) {
        const setting = find(name);
        if (!setting) return unknown(name);
        const value = inWords(setting, await setting.read(settings), settings);

        return {
          ok: true,
          summary: `${setting.title}: ${value}`,
          data: {value, accepts: accepts(setting.kind)},
        };
      }

      const values = await Promise.all(
        all().map(async s => [
          s.title,
          inWords(s, await s.read(settings), settings),
        ]),
      );

      return {
        ok: true,
        summary: 'Read the settings',
        data: {settings: Object.fromEntries(values) as Record<string, string>},
      };
    },
    set: async (values, ask) => {
      const entries = Object.entries(values ?? {});

      if (!entries.length) {
        return {ok: false, summary: 'No setting was given'};
      }

      const settings = await host.getSettings();
      const changes: {setting: VoiceSetting; value: Value}[] = [];

      // Everything is checked first, so a request with one wrong part changes nothing.
      for (const [name, raw] of entries) {
        const setting = find(name);
        if (!setting) return unknown(name);
        const parsed = parse(setting, raw, settings);

        if ('problem' in parsed) {
          return {
            ok: false,
            summary: parsed.problem,
            detail: 'Nothing was changed.',
          };
        }

        changes.push({setting, value: parsed.value});
      }

      const own: string[] = [];

      for (const {setting, value} of changes) {
        const what = setting.byHand?.(value, await setting.read(settings));
        if (what) own.push(what);
      }

      if (own.length) {
        return {
          ok: false,
          summary: `Only the user can do this: ${own.join(' and ')}`,
          detail:
            "Nothing was changed. Open it for them with app.view.navigate('settings', {settingsTab: 'agent'}) and say that they have to switch it themselves.",
        };
      }

      const risks = changes.flatMap(
        ({setting, value}) => setting.risk?.(value) ?? [],
      );

      if (risks.length) {
        const wait = consent(
          risks.join(' and '),
          ask,
          changes.map(({setting, value}) => [setting.title, value]),
        );

        if (wait) return wait;
      }

      for (const {setting, value} of changes) {
        await setting.write(value as never);
      }

      const after = await host.getSettings();
      const lines: string[] = [];
      const missed: string[] = [];

      for (const {setting, value} of changes) {
        const now = await setting.read(after);
        const line = `${setting.title}: ${inWords(setting, now, after)}`;
        (same(now, value) ? lines : missed).push(line);
      }

      return missed.length
        ? {
            ok: false,
            summary: `Not saved. ${missed.join('; ')}`,
            ...(lines.length ? {detail: `Saved: ${lines.join('; ')}`} : {}),
          }
        : {ok: true, summary: lines.join('; ')};
    },
  };
}
