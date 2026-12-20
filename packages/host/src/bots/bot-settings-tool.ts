import {type ExtraTools, appTool, fail, ok} from '@n8n-werk/core';
import {
  type AppProposal,
  ApprovalPolicy,
  type CoreEvent,
} from '@n8n-werk/protocol';
import {LOOP_THREAD_PREFIX} from '@n8n-werk/protocol/constants';
import {
  BOT_FACES,
  BOT_SHAPES,
  BROWSER_APP,
  accessIn,
  BotAccess,
  BotInput,
  type BotRoutineInput,
  randomBotFace,
  randomBotShape,
} from '@n8n-werk/protocol/host-api/bots';
import {
  ScheduleInput,
  describeSchedule,
  nextRunAt,
  resolveSchedule,
} from '@n8n-werk/protocol/host-api/schedule';
import {
  type BotTriggerInput,
  TRIGGER_EVENTS,
  TriggerWhen,
  describeTrigger,
  gatherWords,
} from '@n8n-werk/protocol/host-api/triggers';
import {z} from 'zod';

import {type StoredBot, validateBotParent} from './bots';

type BotProposal = Extract<AppProposal, {domain: 'bot'}>;
type Change = BotProposal['changes'][number];
const MANAGER_LABEL = 'Reports to';

export interface BotSettingsDeps {
  /** The bot whose conversation this is. */
  self(): StoredBot | undefined;
  bots(): readonly StoredBot[];
  events(threadId: string): readonly CoreEvent[];
  save(id: string | null, input: BotInput): StoredBot;
  /** Connected apps a bot can be given, by name. */
  apps(): readonly string[];
  /** Whether a model id is one the user has on. */
  knownModel(id: string): boolean;
  /** Rebuilds a conversation's session after its turn, so it picks up a change (e.g. a new bot to ask). */
  rebuild(threadId: string): void;
  /** The user's projects, so a trigger can be narrowed to one and its card names it. */
  projects?(): readonly {id: string; name: string}[];
  maxDepth?(): number;
  /** Whether the Board feature flag is enabled (exposes board trigger events). */
  boardEnabled?: boolean;
  /** Clock for resolving relative one-off schedules (`inMinutes`); defaults to `Date.now`. */
  now?(): number;
}

const Routine = z.object({
  id: z
    .string()
    .max(200)
    .optional()
    .describe(
      'A routine you already have, as `show` lists it; leave out for a new one',
    ),
  prompt: z
    .string()
    .min(1)
    .max(20_000)
    .describe(
      'What the bot is asked each time, e.g. "Send today\'s AI briefing"',
    ),
  schedule: ScheduleInput.describe(
    'On the local clock: {kind:"daily"|"weekdays", time:"09:00"}, {kind:"weekly", day:0-6 (0 Sunday), time}, {kind:"hourly", minute}, or one-off {kind:"once", date:"YYYY-MM-DD", time:"HH:MM"} or {kind:"once", inMinutes:15} (fires once and is removed automatically)',
  ),
  enabled: z.boolean().optional().describe('Default true'),
});

/** The events a trigger can wait for, and the values each can be narrowed by, for the tool's description. */
function eventGuide(boardEnabled: boolean): string {
  const events = boardEnabled
    ? TRIGGER_EVENTS
    : TRIGGER_EVENTS.filter(e => e.subject !== 'board');

  return events
    .map(
      e =>
        `${e.type} (${e.label.toLowerCase()}; match ${e.fields
          .map(f =>
            f.projects
              ? `${f.key}: project ids`
              : `${f.key}: ${f.options?.map(o => o.value).join('|')}`,
          )
          .join(', ')})`,
    )
    .join('; ');
}

function makeTriggerSchema(boardEnabled: boolean) {
  return z.object({
    id: z
      .string()
      .max(200)
      .optional()
      .describe(
        'A trigger you already have, as `show` lists it; leave out for a new one',
      ),
    when: TriggerWhen.describe(
      `What it waits for: {source:"loop", event, match?}. Events: ${eventGuide(boardEnabled)}. A match key left out matches anything`,
    ),
    prompt: z
      .string()
      .min(1)
      .max(20_000)
      .describe(
        'What the bot is asked each time it fires, e.g. "Tell me in two lines whether this failure needs me". What happened is added below it',
      ),
    gather: z
      .number()
      .int()
      .min(0)
      .max(1440)
      .optional()
      .describe(
        'Minutes to gather events for before asking once about all of them, e.g. 15 when a burst of them is likely; leave out to ask on each event',
      ),
    enabled: z.boolean().optional().describe('Default true'),
  });
}

const Trigger = makeTriggerSchema(false);

const Input = z.object({
  action: z
    .enum(['show', 'create', 'update'])
    .describe(
      "show: inspect bots (or your own settings in a bot conversation). create: make a new bot. update: change a bot's settings (only the fields you pass change).",
    ),
  bot: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe(
      'update (from a regular thread): which bot to change, by id or name. Ignored in a bot conversation, which only updates itself.',
    ),
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .optional()
    .describe('create: required'),
  job: z
    .string()
    .trim()
    .max(20_000)
    .optional()
    .describe(
      'create: required. What the bot automates and how it should behave, which it reads before every turn for as long as it exists: its scope, what it keeps track of, what it leaves to other bots, and when to check with the user. Written to the bot ("You keep track of…"), 2 to 5 short sentences, general enough to cover the whole workflow. Never just the one task that prompted it: "summarise this week\'s AI news" makes a bot that tracks AI news on an ongoing basis, not one that only does this week\'s summary. Hand the task over with message_bot once it exists, and put recurring work in routines.',
    ),
  apps: z
    .array(z.string().min(1).max(200))
    .max(100)
    .optional()
    .describe('Connected apps (MCP servers) it can use, by name'),
  access: z
    .record(z.string().min(1).max(200), BotAccess)
    .optional()
    .describe(
      `How far it may go in each app: read, ask (reads freely, asks before changing) or auto. Absent apps: ask. "${BROWSER_APP}" is the built-in browser, which every bot has: opening and reading pages are reads, clicking, typing and scripts are changes; absent, it's auto`,
    ),
  policy: ApprovalPolicy.optional().describe(
    'What it may do without asking with files and commands. A new bot starts on ask',
  ),
  folders: z
    .array(z.string().min(1).max(4096))
    .max(20)
    .optional()
    .describe('Folders it works in besides its own, by absolute path'),
  model: z.string().min(1).max(200).optional().describe('A model id'),
  face: z.enum(BOT_FACES).optional().describe('The colour of its face'),
  shape: z.enum(BOT_SHAPES).optional().describe('The shape of its face'),
  routines: z
    .array(Routine)
    .max(20)
    .optional()
    .describe(
      'update: the full list, replacing the current one (keep the ids of routines that stay). create: what it does on a schedule',
    ),
  triggers: z
    .array(Trigger)
    .max(20)
    .optional()
    .describe(
      'update: the full list, replacing the current one (keep the ids of triggers that stay). create: what it does when something happens in n8n Werk, e.g. a thread failing',
    ),
  canCreateBots: z
    .boolean()
    .optional()
    .describe('Whether it may make other bots without being asked to'),
  muted: z
    .boolean()
    .optional()
    .describe(
      'Whether notifications (banners and finish chimes) for this bot are muted',
    ),
  parent: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .nullable()
    .optional()
    .describe(
      'The manager bot this bot reports to (by name or id), or null for top-level (subject to the configured max hierarchy depth)',
    ),
  reason: z
    .string()
    .max(500)
    .optional()
    .describe('Why, in a sentence, for the card'),
});

type Input = z.infer<typeof Input>;

/** Turns nobody typed: the bot can make a bot in them only when the user gave it the right in its settings. */
const UNASKED = new Set([
  'routine',
  'trigger',
  'bot',
  'bot-reply',
  'task',
  'task-reply',
]);

/** Whether the user asked in the message this turn answers, rather than a routine, another bot or a task. */
function userAsked(events: readonly CoreEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i];
    if (e?.type !== 'turn.started' || e.intent?.kind === 'resume') continue;

    return !e.intent || !UNASKED.has(e.intent.kind);
  }

  return true;
}

/** A stored bot as the settings page would save it again. */
function inputOf(bot: StoredBot): BotInput {
  const {
    id: _id,
    projectId: _p,
    threadId: _t,
    createdAt: _c,
    updatedAt: _u,
    icon: _i,
    routines,
    triggers,
    ...rest
  } = bot;

  return {
    ...rest,
    routines: routines.map(r => ({
      id: r.id,
      prompt: r.prompt,
      schedule: r.schedule,
      enabled: r.enabled,
    })),
    ...(triggers?.length && {
      triggers: triggers.map(t => ({
        id: t.id,
        when: t.when,
        prompt: t.prompt,
        ...(t.gather && {gather: t.gather}),
        enabled: t.enabled,
      })),
    }),
  };
}

const POLICY_WORDS: Record<ApprovalPolicy, string> = {
  'read-only': 'Read only',
  ask: 'Asks first',
  auto: 'Acts in its folder, asks for the rest',
  yolo: 'Acts without asking',
};

const ACCESS_WORDS: Record<BotAccess, string> = {
  read: 'reads only',
  ask: 'asks before changes',
  auto: 'acts without asking',
};

const listOr = (items: readonly string[] | undefined, none = 'None') =>
  items?.length ? items.join(', ') : none;

/** Its apps and how far it may go in each, then in the browser, which every bot has; `only` narrows it to the apps a change touches. */
function accessText(input: BotInput, only?: ReadonlySet<string>): string {
  const apps = input.mcpServers.filter(a => !only || only.has(a));
  const browser = !only || only.has(BROWSER_APP);
  if (!apps.length && !browser) return 'Not given';

  return [
    ...apps.map(a => `${a}: ${ACCESS_WORDS[accessIn(input.access, a)]}`),
    ...(browser
      ? [`Browser: ${ACCESS_WORDS[accessIn(input.access, BROWSER_APP)]}`]
      : []),
  ].join(', ');
}

/** The apps (and the browser) whose access differs between two versions of a bot: given, taken away, or allowed more or less. */
function appsChanged(a: BotInput, b: BotInput): Set<string> {
  const level = (x: BotInput, app: string) =>
    app === BROWSER_APP || x.mcpServers.includes(app)
      ? accessIn(x.access, app)
      : undefined;

  return new Set(
    [...a.mcpServers, ...b.mcpServers, BROWSER_APP].filter(
      app => level(a, app) !== level(b, app),
    ),
  );
}

/** Its access to the browser, kept apart from its apps since every bot has the browser; nothing when it's the usual `auto`. */
const browserAccess = (
  ...choices: (BotInput['access'] | undefined)[]
): Record<string, BotAccess> => {
  const level = choices.map(c => c?.[BROWSER_APP]).find(Boolean);

  return level && level !== accessIn(undefined, BROWSER_APP)
    ? {[BROWSER_APP]: level}
    : {};
};

/** One routine a line, each whole, so a change anywhere in one shows. */
function routinesText(routines: readonly BotRoutineInput[]): string {
  if (!routines.length) return 'None';

  return routines
    .map(
      r =>
        `${describeSchedule(r.schedule)}: ${r.prompt.trim().replace(/\s*\n\s*/g, ' ')}${r.enabled ? '' : ' (off)'}`,
    )
    .join('\n');
}

/** One trigger a line, each whole, so a change anywhere in one shows. */
function triggersText(
  triggers: readonly BotTriggerInput[],
  project?: (id: string) => string | undefined,
): string {
  if (!triggers.length) return 'None';

  return triggers
    .map(
      t =>
        `${describeTrigger(t.when, project)}${t.gather ? ` (gathered for ${gatherWords(t.gather)})` : ''}: ${t.prompt.trim().replace(/\s*\n\s*/g, ' ')}${t.enabled ? '' : ' (off)'}`,
    )
    .join('\n');
}

/** Shortens text for the card at a word, with an ellipsis, never mid-word. */
function clip(s: string, n = 2000): string {
  if (s.length <= n) return s;
  const cut = s.slice(0, n - 1);
  const space = cut.lastIndexOf(' ');

  return `${(space > n * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Each setting as words, for the card. `sensitive` ones widen what the bot may reach or do unasked. */
function describe(
  input: BotInput,
  project?: (id: string) => string | undefined,
  bot?: (id: string) => string | undefined,
): {
  key: string;
  label: string;
  text: string;
  sensitive: boolean;
  /** Nothing set, so a change from it shows no "before". */
  blank?: boolean;
  /** What any new bot starts with, so a new bot's card leaves it out. */
  usual?: boolean;
}[] {
  return [
    {key: 'name', label: 'Name', text: input.name, sensitive: false},
    {
      key: 'job',
      label: 'Job',
      text: input.job.trim() || '(empty)',
      sensitive: false,
      blank: !input.job.trim(),
    },
    {
      key: 'parentId',
      label: MANAGER_LABEL,
      text: input.parentId
        ? (bot?.(input.parentId) ?? input.parentId)
        : 'Top-level',
      sensitive: false,
      blank: !input.parentId,
      usual: !input.parentId,
    },
    {
      key: 'routines',
      label: 'Routines',
      text: routinesText(input.routines),
      sensitive: false,
      blank: !input.routines.length,
      usual: !input.routines.length,
    },
    {
      key: 'triggers',
      label: 'Triggers',
      text: triggersText(input.triggers ?? [], project),
      sensitive: false,
      blank: !input.triggers?.length,
      usual: !input.triggers?.length,
    },
    {
      key: 'apps',
      label: 'Apps',
      text: accessText(input),
      sensitive: true,
      usual:
        !input.mcpServers.length &&
        accessIn(input.access, BROWSER_APP) ===
          accessIn(undefined, BROWSER_APP),
    },
    {
      key: 'policy',
      label: 'Files and commands',
      text: POLICY_WORDS[input.policy],
      sensitive: true,
      usual: input.policy === 'ask',
    },
    {
      key: 'folders',
      label: 'Folders',
      text: listOr(input.folders),
      sensitive: true,
      blank: !input.folders?.length,
      usual: !input.folders?.length,
    },
    {
      key: 'canCreateBots',
      label: 'Makes other bots',
      text: input.canCreateBots ? 'Yes' : 'No',
      sensitive: true,
      usual: !input.canCreateBots,
    },
    {
      key: 'muted',
      label: 'Notifications',
      text: input.muted ? 'Muted' : 'On',
      sensitive: false,
      usual: !input.muted,
    },
    {
      key: 'model',
      label: 'Model',
      text: input.model ?? 'Default',
      sensitive: false,
      usual: !input.model,
    },
    {
      key: 'face',
      label: 'Face',
      text: [input.face, input.shape].filter(Boolean).join(', ') || 'Default',
      sensitive: false,
    },
  ];
}

/** Whether a setting gives more than a new bot starts with: asked about on a card whatever the bot's policy. */
function widens(input: BotInput): boolean {
  return (
    (input.policy !== 'ask' && input.policy !== 'read-only') ||
    Object.values(input.access ?? {}).some(a => a === 'auto') ||
    !!input.folders?.length ||
    !!input.canCreateBots
  );
}

/**
 * Lets a bot change its own settings and make other bots, and lets a regular thread inspect, create, or update bots,
 * as the settings page would. In a bot conversation, every change goes through the approval card unless the bot acts
 * without asking; a change to what it may reach or do unasked (apps, access, policy, folders, making bots) is always
 * asked about, so a bot can't widen its own reach, and it makes a bot only when the user asked for one in this turn
 * or gave it the right in its settings. In a regular thread, every create or update is always shown on a card.
 */
export function botSettingsTools(deps: BotSettingsDeps): ExtraTools {
  const isBot = Boolean(deps.self());

  const check = (input: Input) => {
    const apps = new Set(deps.apps());
    if (input.apps?.includes(BROWSER_APP))
      throw new Error(
        `Every bot has the browser, so it isn't one of its apps: set how far it may go there with access.${BROWSER_APP}.`,
      );
    const unknown = (input.apps ?? []).filter(a => !apps.has(a));
    if (unknown.length)
      throw new Error(
        `There's no connected app called ${unknown.join(', ')}. The apps: ${listOr([...apps], 'none')}.`,
      );
    if (input.model && !deps.knownModel(input.model))
      throw new Error(
        `There's no model ${input.model} turned on. Leave model out to keep the default.`,
      );
  };

  const projectName = (id: string) =>
    deps.projects?.().find(p => p.id === id)?.name;

  const botName = (id: string) => deps.bots().find(b => b.id === id)?.name;

  const resolveParent = (
    raw: string | null | undefined,
  ): string | undefined => {
    if (raw === undefined || raw === null) return undefined;
    const all = deps.bots();
    const want = raw.trim().toLowerCase();
    const found =
      all.find(b => b.name.trim().toLowerCase() === want) ??
      all.find(b => b.id === raw.trim());

    if (!found)
      throw new Error(
        `There's no bot called ${raw}. The bots: ${listOr(
          all.map(b => b.name),
          'none',
        )}.`,
      );

    return found.id;
  };

  const triggersOf = (ts: Input['triggers']): BotTriggerInput[] | undefined => {
    if (
      !deps.boardEnabled &&
      ts?.some(t => t.when.event.startsWith('board.'))
    ) {
      throw new Error(
        'Board triggers require the Board feature flag to be turned on in Settings → Feature flags.',
      );
    }

    return ts?.map(t => ({
      ...(t.id && {id: t.id}),
      when: t.when,
      prompt: t.prompt,
      ...(t.gather && {gather: t.gather}),
      enabled: t.enabled ?? true,
    }));
  };

  const routinesOf = (
    rs: Input['routines'],
    existing?: StoredBot['routines'],
  ): BotRoutineInput[] | undefined => {
    if (!rs) return undefined;
    const now = deps.now?.() ?? Date.now();

    return rs.map(r => {
      const schedule = resolveSchedule(r.schedule, now);

      const enabled = r.enabled ?? true;

      if (enabled && schedule.kind === 'once') {
        const had = r.id ? existing?.find(x => x.id === r.id) : undefined;
        const alreadyPending =
          had &&
          had.enabled &&
          had.nextRunAt !== null &&
          JSON.stringify(had.schedule) === JSON.stringify(schedule);

        if (!alreadyPending && nextRunAt(schedule, now) === null)
          throw new Error(
            `One-off routine time (${schedule.date} ${schedule.time}) is in the past. Pick a future date and time, or pass inMinutes.`,
          );
      }

      return {
        ...(r.id && {id: r.id}),
        prompt: r.prompt,
        schedule,
        enabled,
      };
    });
  };

  const propose = (input: Input): BotProposal | null => {
    const me = deps.self();
    if (isBot && !me) throw new Error('This conversation is no longer a bot.');
    if (input.action === 'show') return null;
    check(input);

    if (input.action === 'create') {
      if (me && !me.canCreateBots && !userAsked(deps.events(me.threadId)))
        throw new Error(
          'You can make a bot only when the user asks you to in their message, or turns on "Makes other bots" in your settings. Tell the user what bot you\'d make instead.',
        );
      if (!input.name || !input.job?.trim())
        throw new Error('A new bot needs a name and a job.');
      const taken = input.name.trim().toLowerCase();
      if (deps.bots().some(b => b.name.trim().toLowerCase() === taken))
        throw new Error(
          me
            ? `There's already a bot called ${input.name}. Pick another name, or ask that bot with message_bot.`
            : `There's already a bot called ${input.name}. Pick another name, or update it with action: "update".`,
        );

      const apps = input.apps ?? [];
      const others = deps.bots();
      const parentId = resolveParent(input.parent);
      validateBotParent(others, '__new__', parentId, deps.maxDepth?.());
      const made = BotInput.parse({
        name: input.name,
        job: input.job,
        mcpServers: apps,
        // A new bot reads freely in its apps and checks before changing anything there, until the user trusts it more.
        access: {
          ...Object.fromEntries(apps.map(a => [a, input.access?.[a] ?? 'ask'])),
          ...browserAccess(input.access),
        },
        policy: input.policy ?? 'ask',
        ...(input.folders?.length && {folders: input.folders}),
        ...(input.model && {model: input.model}),
        // Its look is picked here rather than on save, so the card shows the face the bot will have.
        face: input.face ?? randomBotFace(others.map(b => b.face)),
        shape: input.shape ?? randomBotShape(others.map(b => b.shape)),
        routines: routinesOf(input.routines) ?? [],
        ...(input.triggers?.length && {triggers: triggersOf(input.triggers)}),
        ...(input.canCreateBots && {canCreateBots: true}),
        ...(input.muted && {muted: true}),
        ...(parentId && {parentId}),
      });

      return {
        domain: 'bot',
        action: 'create',
        name: made.name,
        input: made,
        // The face is drawn in the card's header; settings every new bot starts with are left out.
        changes: describe(made, projectName, botName)
          .filter(d => d.key !== 'name' && d.key !== 'face' && !d.usual)
          .map(d => ({label: d.label, after: clip(d.text)})),
        ...(widens(made) && {sensitive: true}),
        ...(input.reason && {reason: input.reason}),
      };
    }

    let target: StoredBot;

    if (me) {
      if (
        input.bot &&
        input.bot !== me.id &&
        input.bot.toLowerCase() !== me.name.trim().toLowerCase()
      )
        throw new Error('A bot can change only its own settings.');
      target = me;
    } else {
      if (!input.bot)
        throw new Error(
          'Specify which bot to update in `bot` (by id or name). Call show first to list them.',
        );
      const q = input.bot.toLowerCase();
      const found = deps
        .bots()
        .find(b => b.id === input.bot || b.name.trim().toLowerCase() === q);

      if (!found)
        throw new Error(
          `There's no bot called ${input.bot}. Call show to list existing bots.`,
        );
      target = found;
    }

    if (input.name) {
      const taken = input.name.trim().toLowerCase();
      if (
        deps
          .bots()
          .some(
            b => b.id !== target.id && b.name.trim().toLowerCase() === taken,
          )
      )
        throw new Error(
          `There's already a bot called ${input.name}. Pick another name.`,
        );
    }

    const parentSpecified = input.parent !== undefined;

    const nextParentId = parentSpecified
      ? resolveParent(input.parent)
      : target.parentId;

    if (nextParentId !== target.parentId) {
      validateBotParent(
        deps.bots(),
        target.id,
        nextParentId,
        deps.maxDepth?.(),
      );
    }

    const before = inputOf(target);
    const apps = input.apps ?? before.mcpServers;
    const after = BotInput.parse({
      ...before,
      ...(input.name && {name: input.name}),
      ...(input.job !== undefined && {job: input.job}),
      mcpServers: apps,
      access: {
        ...Object.fromEntries(
          apps.map(a => [a, input.access?.[a] ?? before.access?.[a] ?? 'ask']),
        ),
        ...browserAccess(input.access, before.access),
      },
      ...(input.policy && {policy: input.policy}),
      ...(input.folders && {folders: input.folders}),
      ...(input.model && {model: input.model}),
      ...(input.face && {face: input.face}),
      ...(input.shape && {shape: input.shape}),
      ...(input.routines && {
        routines: routinesOf(input.routines, target.routines),
      }),
      ...(input.triggers && {triggers: triggersOf(input.triggers)}),
      ...(input.canCreateBots !== undefined && {
        canCreateBots: input.canCreateBots,
      }),
      ...(input.muted !== undefined && {muted: input.muted || undefined}),
      ...(parentSpecified && {parentId: nextParentId ?? null}),
    });

    const was = new Map(
      describe(before, projectName, botName).map(d => [d.key, d]),
    );

    const changed = describe(after, projectName, botName).filter(
      d => was.get(d.key)?.text !== d.text,
    );

    if (!changed.length)
      throw new Error(
        me
          ? 'That changes nothing: your settings already say so.'
          : `That changes nothing: ${target.name}'s settings already say so.`,
      );

    return {
      domain: 'bot',
      action: 'update',
      botId: target.id,
      name: after.name,
      input: after,
      changes: changed.map((d): Change => {
        // Only the apps that change, rather than every app before and after.
        if (d.key === 'apps') {
          const only = appsChanged(before, after);

          return {
            label: d.label,
            before: accessText(before, only),
            after: accessText(after, only),
          };
        }

        const old = was.get(d.key)!;

        return {
          label: d.label,
          // Nothing set before is no news: "None → …" only adds noise.
          ...(!old.blank && {before: clip(old.text)}),
          after: clip(d.text),
        };
      }),
      ...(changed.some(d => d.sensitive) && {sensitive: true}),
      ...(input.reason && {reason: input.reason}),
    };
  };

  return {
    tools: {
      werk_bots: appTool({
        domain: 'bot',
        description: isBot
          ? 'See and change your own settings as a bot (name, job, routines on a recurring or one-off schedule, triggers on things that happen in n8n Werk, apps and how far you may go in them, policy, folders, model, face), and make new bots. Use it when the user asks you to change how you work, to add or change a routine ("every day at 9" or once at a specific time / in N minutes) or a trigger ("whenever a thread fails"), or to set up a bot for an ongoing job. Making a bot needs the user to ask for it in their message, unless your settings let you make bots. A new bot gets its own conversation and runs its routines on its own; after making one, hand it work with message_bot if needed. Changes to apps, access, policy, folders or making bots are always shown to the user on a card. Call show first to see your routines\' and triggers\' ids before replacing them.'
          : 'Inspect, create, or update n8n Werk bots (name, job, routines on a recurring or one-off schedule, triggers on things that happen in n8n Werk, apps and how far they may go in them, policy, folders, model, face). Make a bot only when the user wants an ongoing assistant with a job of its own; a reminder or a schedule for the work in this thread ("remind me to come back to this", "check this again tomorrow") goes on the thread with werk_threads action schedule, not on a new bot. Call show first to see existing bots (including their ids, routines, and triggers), connected apps, and projects a trigger can narrow to. create makes a new bot (needs name and job); update changes an existing bot named in bot (by id or name; only the fields you pass change). Every create or update is shown to the user on a card they approve.',
        schema: deps.boardEnabled
          ? Input.extend({
              triggers: z
                .array(makeTriggerSchema(true))
                .max(20)
                .optional()
                .describe(
                  'update: the full list, replacing the current one (keep the ids of triggers that stay). create: what it does when something happens in n8n Werk, e.g. a thread failing',
                ),
            })
          : Input,
        propose,
        // In a bot conversation, a change follows the bot's own policy unless it widens reach; a regular thread always asks.
        autoApprove: proposal => {
          const me = deps.self();

          return (
            !!me &&
            !proposal.sensitive &&
            (me.policy === 'auto' || me.policy === 'yolo')
          );
        },
        async run(input, approved) {
          const me = deps.self();
          if (isBot && !me)
            return fail('This conversation is no longer a bot.');

          if (!approved) {
            if (!me) {
              const all = deps.bots();

              return ok(
                [
                  all.length
                    ? `Bots:\n${JSON.stringify(
                        all.map(b => ({id: b.id, ...inputOf(b)})),
                        null,
                        2,
                      )}`
                    : 'Bots: none.',
                  `Apps a bot could be given: ${listOr(deps.apps(), 'none')}.`,
                  `Projects a trigger can narrow to: ${listOr(
                    (deps.projects?.() ?? []).map(p => `${p.name} (${p.id})`),
                    'none',
                  )}.`,
                ].join('\n'),
                'Listed bots',
              );
            }

            const others = deps.bots().filter(b => b.id !== me.id);

            return ok(
              [
                'Your settings:',
                ...(me.parentId
                  ? [
                      `Reports to: ${botName(me.parentId) ?? me.parentId} (${me.parentId})`,
                    ]
                  : []),
                JSON.stringify(inputOf(me), null, 2),
                `Apps you could be given: ${listOr(deps.apps(), 'none')}.`,
                `Projects a trigger can narrow to: ${listOr(
                  (deps.projects?.() ?? []).map(p => `${p.name} (${p.id})`),
                  'none',
                )}.`,
                `Other bots: ${
                  others
                    .map(b => {
                      const mgr = b.parentId ? botName(b.parentId) : undefined;
                      const job = b.job.split('\n')[0]!.slice(0, 120);

                      return `${b.name} [${b.id}] (${mgr ? `reports to ${mgr}; ` : ''}${job})`;
                    })
                    .join('; ') || 'none'
                }.`,
              ].join('\n'),
              'Read its settings',
            );
          }

          const {proposal} = approved;
          const parsed = BotInput.safeParse(proposal.input);
          if (!parsed.success)
            return fail(
              `Those settings aren't valid: ${parsed.error.issues[0]?.message ?? 'unknown'}`,
            );

          // Re-resolve routines at approval time so relative `inMinutes` schedules count from when the user approved
          // and explicit one-off times that passed while waiting on approval fail clearly instead of saving disabled.
          const resolveAtApproval = (
            existing?: StoredBot['routines'],
          ): {data: BotInput} | {error: string} => {
            if (!input.routines) return {data: parsed.data};

            try {
              return {
                data: {
                  ...parsed.data,
                  routines: routinesOf(input.routines, existing) ?? [],
                },
              };
            } catch (err) {
              return {error: err instanceof Error ? err.message : String(err)};
            }
          };

          if (proposal.action === 'update') {
            if (me && proposal.botId !== me.id)
              return fail('A bot can change only its own settings.');
            const target = me ?? deps.bots().find(b => b.id === proposal.botId);
            if (!target) return fail('That bot no longer exists.');
            const resolved = resolveAtApproval(target.routines);
            if ('error' in resolved) return fail(resolved.error);
            // A move while an unrelated change was on a card must not be undone by approval.
            if (!proposal.changes.some(c => c.label === MANAGER_LABEL))
              delete resolved.data.parentId;
            deps.save(target.id, resolved.data);
            const labels = proposal.changes
              .map(c => c.label.toLowerCase())
              .join(', ');

            return ok(
              me
                ? `Saved. They apply from your next turn: ${labels}.`
                : `Saved ${resolved.data.name}'s settings: ${labels}.`,
              `Changed ${labels}`,
            );
          }

          const resolved = resolveAtApproval();
          if ('error' in resolved) return fail(resolved.error);

          const made = deps.save(null, resolved.data);
          // Bots learn of this one from the note listing the bots, at their next step; their sessions are rebuilt after
          // their turn too, so anything else built from the bots catches up.
          for (const b of deps.bots())
            if (b.id !== made.id) deps.rebuild(b.threadId);

          const runs = made.routines.filter(r => r.enabled);
          const scheduleNote = runs.length
            ? ` It runs ${runs.map(r => describeSchedule(r.schedule).toLowerCase()).join(' and ')} on its own.`
            : '';

          return ok(
            me
              ? `Made ${made.name}.${scheduleNote} You can hand it work with message_bot now. Tell the user in a line.`
              : `Made ${made.name} (id ${made.id}).${scheduleNote} Link its conversation to the user as [${made.name}](${LOOP_THREAD_PREFIX}${made.threadId}).`,
            `Made ${made.name}`,
          );
        },
      }),
    },
  };
}
