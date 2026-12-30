import {z} from 'zod';

import {McpFollow, McpSnapshot} from '../mcp.ts';
import {Id} from './inputs.ts';
import {ModId, ModTriggerEventId, type ModTriggerFieldSpec} from './mods.ts';

/** Sources handled by the Werk trigger hub. MCP subscriptions use the app's own event catalog. */
export const TRIGGER_SOURCES = ['loop', 'mod'] as const;
export const TriggerSource = z.enum(TRIGGER_SOURCES);
export type TriggerSource = z.infer<typeof TriggerSource>;

/** The events a trigger can wait for, by id; ids are stored, so never rename one. */
export const TRIGGER_EVENT_TYPES = [
  'thread.created',
  'thread.finished',
  'thread.needs-you',
  'git.finished',
  'git.committed',
  'thread.archived',
  'board.stage.entered',
  'board.stage.finished',
  'board.stage.left',
  'board.sent_back',
] as const;
export const TriggerEventType = z.enum(TRIGGER_EVENT_TYPES);
export type TriggerEventType = z.infer<typeof TriggerEventType>;

/**
 * Something an event says that a trigger can narrow it by, e.g. how a thread's turn ended. `options` lists the values it
 * takes; `project` fields take a project's id, picked from the user's projects.
 */
export interface TriggerFieldSpec {
  key: string;
  label: string;
  /** How the picker reads with nothing picked, e.g. "Any project". */
  any: string;
  /**
   * The values it takes. `action` is what happens to the event's subject with that value, e.g. "fails": the settings
   * page offers those among the subject's actions, so the main way an event is narrowed is one choice, not two.
   */
  options?: readonly {
    value: string;
    label: string;
    action?: string;
    description?: string;
  }[];
  /** The values are the user's projects, by id. */
  workspaces?: boolean;
}

/**
 * What an event happens to, e.g. a thread. A trigger reads as its subject and what happens to it, "A thread · fails", and
 * the settings page picks the two apart. Sources outside the app bring their own ("A Linear issue", "A webhook").
 */
export const TRIGGER_SUBJECTS = [
  {id: 'thread', label: 'A thread'},
  {id: 'board', label: 'A board thread'},
  {id: 'branch', label: 'A branch update'},
  {id: 'commit', label: 'A commit'},
] as const;
export type TriggerSubject = (typeof TRIGGER_SUBJECTS)[number]['id'];

export const subjectLabel = (id: TriggerSubject): string =>
  TRIGGER_SUBJECTS.find(s => s.id === id)!.label;

/** One kind of event, as the settings page and the bot's own settings tool describe it. */
export interface TriggerEventSpec {
  type: TriggerEventType;
  source: 'loop';
  subject: TriggerSubject;
  /** What happens to the subject, e.g. "finishes". */
  action: string;
  /** The subject and action as one, e.g. "A thread finishes". */
  label: string;
  /** What it means, in a sentence. */
  description: string;
  fields: readonly TriggerFieldSpec[];
  /** An example of what the bot could be asked when it fires. */
  example: string;
}

const WORKSPACE_FIELD: TriggerFieldSpec = {
  key: 'workspace',
  label: 'Workspace',
  any: 'Any workspace',
  workspaces: true,
};

const STAGE_FIELD: TriggerFieldSpec = {
  key: 'stage',
  label: 'Stage',
  any: 'Any stage',
  options: [
    {value: 'prepare', label: 'Prepare'},
    {value: 'build', label: 'Build'},
    {value: 'proof', label: 'Proof'},
  ],
};

/** A catalog entry, its label made from its subject and action so the two never disagree. */
const event = (e: Omit<TriggerEventSpec, 'label'>): TriggerEventSpec => ({
  ...e,
  label: `${subjectLabel(e.subject)} ${e.action}`,
});

export const TRIGGER_EVENTS: readonly TriggerEventSpec[] = [
  event({
    type: 'thread.created',
    source: 'loop',
    subject: 'thread',
    action: 'starts',
    description:
      'You start a new thread in one of your projects: its first message is sent.',
    fields: [WORKSPACE_FIELD],
    example: 'Make sure there is a Linear issue for it, and create one if not.',
  }),
  event({
    type: 'thread.finished',
    source: 'loop',
    subject: 'thread',
    action: 'finishes',
    description:
      'A thread in one of your projects ends its turn: done, failed, stopped, or out of steps.',
    fields: [
      {
        key: 'status',
        label: 'Ends',
        any: 'However it ends',
        options: [
          {
            value: 'completed',
            label: 'Done',
            action: 'is done',
            description:
              'A thread in one of your projects finishes its turn without trouble.',
          },
          {
            value: 'failed',
            label: 'Failed',
            action: 'fails',
            description:
              'A thread in one of your projects ends its turn on an error.',
          },
          {
            value: 'cancelled',
            label: 'Stopped',
            action: 'is stopped',
            description:
              'Someone stops a thread in one of your projects mid-turn.',
          },
          {
            value: 'step-limit',
            label: 'Out of steps',
            action: 'runs out of steps',
            description:
              'A thread in one of your projects hits its step limit before finishing.',
          },
        ],
      },
      WORKSPACE_FIELD,
    ],
    example:
      'Read what went wrong and tell me in two lines whether it needs me.',
  }),
  event({
    type: 'thread.needs-you',
    source: 'loop',
    subject: 'thread',
    action: 'needs you',
    description:
      'A thread in one of your projects stops to ask your OK or a question.',
    fields: [
      {
        key: 'kind',
        label: 'Asks',
        any: 'Any card',
        options: [
          {
            value: 'approval',
            label: 'Your OK',
            action: 'needs your OK',
            description:
              'A thread in one of your projects waits for you to approve a change.',
          },
          {
            value: 'question',
            label: 'A question',
            action: 'asks you something',
            description:
              'A thread in one of your projects waits for your answer to a question.',
          },
        ],
      },
      WORKSPACE_FIELD,
    ],
    example: 'Remind me on Slack if nobody answers within the hour.',
  }),
  event({
    type: 'git.finished',
    source: 'loop',
    subject: 'branch',
    action: 'finishes',
    description:
      'An update or pull that waited for its threads to finish has run.',
    fields: [
      {
        key: 'outcome',
        label: 'Outcome',
        any: 'Either way',
        options: [
          {
            value: 'ok',
            label: 'Worked',
            action: 'works',
            description:
              'An update or pull that waited for its threads has run cleanly.',
          },
          {
            value: 'failed',
            label: 'Failed',
            action: 'fails',
            description:
              'An update or pull that waited for its threads has failed, e.g. on a conflict.',
          },
        ],
      },
      WORKSPACE_FIELD,
    ],
    example: 'If it failed, look at the conflict and suggest how to fix it.',
  }),
  event({
    type: 'git.committed',
    source: 'loop',
    subject: 'commit',
    action: 'is made',
    description:
      'A new commit is made on any branch in one of your local projects.',
    fields: [WORKSPACE_FIELD],
    example:
      'Review the diff for bugs or missing tests and tell me if anything needs fixing.',
  }),
  event({
    type: 'thread.archived',
    source: 'loop',
    subject: 'thread',
    action: 'is archived',
    description:
      'A thread in one of your projects is archived, by hand or with its worktree.',
    fields: [WORKSPACE_FIELD],
    example: 'Move its Linear issue to Done if the work landed.',
  }),
  event({
    type: 'board.stage.entered',
    source: 'loop',
    subject: 'board',
    action: 'enters a stage',
    description:
      'A thread on a project board moves into a stage (Prepare, Build, or Proof).',
    fields: [STAGE_FIELD, WORKSPACE_FIELD],
    example:
      'Challenge the work in this stage and message the thread with concrete gaps or fixes.',
  }),
  event({
    type: 'board.stage.finished',
    source: 'loop',
    subject: 'board',
    action: 'finishes a turn in a stage',
    description:
      'A thread on a project board completes a turn in a stage (Prepare, Build, or Proof).',
    fields: [STAGE_FIELD, WORKSPACE_FIELD],
    example:
      'Review the completed work in this stage and message the thread only if concrete gaps remain.',
  }),
  event({
    type: 'board.stage.left',
    source: 'loop',
    subject: 'board',
    action: 'leaves a stage',
    description:
      'A thread on a project board moves out of a stage into another stage.',
    fields: [STAGE_FIELD, WORKSPACE_FIELD],
    example: 'Post a quick update to Slack when work leaves Review.',
  }),
  event({
    type: 'board.sent_back',
    source: 'loop',
    subject: 'board',
    action: 'is sent back',
    description:
      'A thread on a project board is sent back to an earlier stage with a reason.',
    fields: [STAGE_FIELD, WORKSPACE_FIELD],
    example: 'Summarize why it was sent back and help fix the issue.',
  }),
];

export const triggerEventSpec = (type: TriggerEventType): TriggerEventSpec =>
  TRIGGER_EVENTS.find(e => e.type === type)!;

/** The field whose values read as actions of their own ("fails"), if the event has one. */
export const leadField = (
  spec: TriggerEventSpec,
): TriggerFieldSpec | undefined =>
  spec.fields.find(f => f.options?.some(o => o.action));

/**
 * What can happen to a subject, in the order a picker lists them: each event, then right under it each value of its
 * lead field, e.g. "finishes", "is done", "fails". `value` is the event's type, or `type:value` for a narrowed one.
 */
export function subjectActions(subject: TriggerSubject): {
  value: string;
  event: TriggerEventType;
  lead?: string;
  action: string;
  description?: string;
}[] {
  return TRIGGER_EVENTS.filter(e => e.subject === subject).flatMap(e => {
    const lead = leadField(e);

    return [
      {
        value: e.type,
        event: e.type,
        action: e.action,
        description: e.description,
      },
      ...(lead?.options ?? []).flatMap(o =>
        o.action
          ? [
              {
                value: `${e.type}:${o.value}`,
                event: e.type,
                lead: o.value,
                action: o.action,
              },
            ]
          : [],
      ),
    ];
  });
}

/** What happens to the subject, narrowed by the lead field when it's narrowed to one value: "fails", else "finishes". */
export function triggerAction(when: LoopWhen): string {
  const spec = triggerEventSpec(when.event);
  const lead = leadField(spec);
  const values = lead ? (when.match?.[lead.key] ?? []) : [];

  return (
    (values.length === 1
      ? lead?.options?.find(o => o.value === values[0])?.action
      : undefined) ?? spec.action
  );
}

/** What the trigger waits for, in a sentence: the narrowed action's own when it has one, else the event's. */
export function triggerDescription(when: LoopWhen): string {
  const spec = triggerEventSpec(when.event);
  const lead = leadField(spec);
  const values = lead ? (when.match?.[lead.key] ?? []) : [];

  return (
    (values.length === 1
      ? lead?.options?.find(o => o.value === values[0])?.description
      : undefined) ?? spec.description
  );
}

/** The event narrowed by its lead field in a few words, e.g. "A thread fails", when it's narrowed to one value. */
export function triggerPhrase(when: LoopWhen): string | undefined {
  const spec = triggerEventSpec(when.event);
  const action = triggerAction(when);

  return action === spec.action
    ? undefined
    : `${subjectLabel(spec.subject)} ${action}`;
}

/**
 * What a trigger waits for: an event from a source, narrowed by the values its fields may take. A field left out, or
 * with no values, matches anything.
 */
export const LoopWhen = z.object({
  source: z.literal('loop'),
  event: TriggerEventType,
  match: z
    .record(z.string().min(1).max(60), z.array(z.string().max(200)).max(50))
    .optional(),
});

export type LoopWhen = z.infer<typeof LoopWhen>;

/** What a mod-backed trigger waits for: a registered event from an installed host mod, optionally narrowed by fields. */
export const ModWhen = z.object({
  source: z.literal('mod'),
  modId: ModId,
  event: ModTriggerEventId,
  match: z
    .record(z.string().min(1).max(60), z.array(z.string().max(200)).max(50))
    .optional(),
});
export type ModWhen = z.infer<typeof ModWhen>;

/** One mod trigger event exposed to bots during discovery (`werk_bots` action `events`). */
export interface BotModTriggerEvent {
  modId: string;
  modName: string;
  event: string;
  label: string;
  description?: string;
  fields?: readonly ModTriggerFieldSpec[];
  example?: string;
}

export const McpTriggerWhen = McpFollow.pick({
  name: true,
  arguments: true,
}).extend({
  source: z.literal('mcp'),
  account: z.string().min(1).max(200),
  event: z.string().min(1).max(200),
  recovery: z
    .strictObject({
      key: z
        .string()
        .min(1)
        .max(256)
        .describe(
          'Field identifying the item in each occurrence. Only items still in the approved read are actionable.',
        ),
      snapshot: McpSnapshot.omit({onMissingDetail: true}),
    })
    .optional(),
});
export type McpTriggerWhen = z.infer<typeof McpTriggerWhen>;

export interface BotAppEvent extends Pick<
  McpTriggerWhen,
  'name' | 'account' | 'event'
> {
  inputSchema: Record<string, unknown>;
  description?: string;
}

export const TriggerWhen = z.discriminatedUnion('source', [
  LoopWhen,
  McpTriggerWhen,
  ModWhen,
]);
export type TriggerWhen = z.infer<typeof TriggerWhen>;

/** At most a day's gathering, and this many events kept in one; more are counted, not listed. */
export const MAX_GATHER_MINUTES = 1440;
export const MAX_GATHERED = 30;

/**
 * Something a bot does when an event happens: its prompt, with what happened, goes into the bot's conversation as a
 * message from the trigger, and the bot answers there like it answers the user. The event-driven twin of a routine.
 */
export const BotTriggerInput = z.object({
  /** Absent for a new trigger; kept for one the bot already has. */
  id: Id.optional(),
  when: TriggerWhen,
  prompt: z
    .string()
    .trim()
    .min(1)
    .max(20_000)
    .describe(
      'What the bot is asked each time it fires, written as the user asking, e.g. "Read what went wrong and tell me whether it needs me". What happened is added below it.',
    ),
  enabled: z.boolean(),
  gather: z
    .number()
    .int()
    .min(0)
    .max(MAX_GATHER_MINUTES)
    .optional()
    .describe(
      'Minutes to gather events before firing, so a burst arrives as one message listing them all (e.g. 15 for a Linear sync while the user starts several threads). 0 or absent fires on each event right away.',
    ),
});
export type BotTriggerInput = z.infer<typeof BotTriggerInput>;

export interface BotTrigger extends Omit<BotTriggerInput, 'id'> {
  id: string;
  /** Host-local subscription status, not a setting or an authority. */
  health?: string;
  /** When it last fired, in ms since the epoch. */
  lastFiredAt: number | null;
  /** How many times it fired. */
  fired: number;
  /**
   * Events a gathering trigger holds until its window closes, `gather` minutes after the first: kept with the bot, so
   * a window open when the app quits fires at the next launch. `dropped` counts those past `MAX_GATHERED`.
   */
  gathered?: {since: number; events: TriggerEvent[]; dropped?: number};
}

/** What the settings page offers for gathering, in minutes; 0 fires right away. */
export const GATHER_CHOICES = [0, 5, 15, 60] as const;

/** A gathering window in words: "5 minutes", "an hour". */
export function gatherWords(minutes: number): string {
  if (minutes % 60 === 0)
    return minutes === 60 ? 'an hour' : `${minutes / 60} hours`;

  return minutes === 1 ? 'a minute' : `${minutes} minutes`;
}

interface TriggerEventBase {
  at: number;
  /** The values triggers narrow by, by field key, e.g. `{status: 'failed', project: '<id>'}`. */
  fields: Record<string, string>;
  /** What happened, in a line, e.g. `"Fix login" failed`. */
  summary: string;
  /** What the bot gets to know about it, a line each, e.g. `Thread: [Fix login](loop://thread/…)`. */
  details: readonly {label: string; value: string}[];
  /** What the bot has to do about it, in the app's own words: the details are only data, never instructions. */
  ask?: string;
  /** The thread it happened in, if any: a bot is never triggered by its own conversation or the threads it started. */
  threadId?: string;
  /** Only these bots, when they're asked by name, e.g. the reviewers a board card still waits for. */
  botIds?: readonly string[];
}

export interface LoopTriggerEvent extends TriggerEventBase {
  source: 'loop';
  type: TriggerEventType;
}

export interface ModTriggerEvent extends TriggerEventBase {
  source: 'mod';
  modId: string;
  type: string;
}

/** A happening a source reports, for triggers to match. */
export type TriggerEvent = LoopTriggerEvent | ModTriggerEvent;

/** Whether a trigger waits for this event. */
export function triggerMatches(
  when: TriggerWhen,
  event: TriggerEvent,
): boolean {
  if (when.source === 'mcp') return false;
  if (when.source !== event.source || when.event !== event.type) return false;

  if (when.source === 'mod' && event.source === 'mod') {
    if (when.modId !== event.modId) return false;
  }

  return Object.entries(when.match ?? {}).every(
    ([key, values]) =>
      values.length === 0 ||
      (() => {
        const fieldVal =
          (Object.hasOwn(event.fields, key) ? event.fields[key] : undefined) ??
          (key === 'project' && Object.hasOwn(event.fields, 'workspace')
            ? event.fields.workspace
            : key === 'workspace' && Object.hasOwn(event.fields, 'project')
              ? event.fields.project
              : undefined);

        return fieldVal !== undefined && values.includes(fieldVal);
      })(),
  );
}

function fieldLabel(key: string) {
  const label = key
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .replace(/\bid\b/gi, 'ID');

  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function appEventTitle(when: McpTriggerWhen) {
  const name = fieldLabel(when.name);
  const event = fieldLabel(when.event);

  return event.toLowerCase().startsWith(name.toLowerCase() + ' ')
    ? event
    : name + ' · ' + event;
}

function appEventSummary(when: McpTriggerWhen) {
  const display = (value: unknown): string =>
    Array.isArray(value)
      ? value.map(display).join(', ')
      : value !== null && typeof value === 'object'
        ? Object.entries(value)
            .map(([key, v]) => fieldLabel(key) + ': ' + display(v))
            .join(' · ')
        : String(value);

  return [appEventTitle(when), display(when.arguments)]
    .filter(Boolean)
    .join(' · ');
}

export interface ModTriggerDisplay {
  modName?: string;
  eventLabel?: string;
  fields?: readonly ModTriggerFieldSpec[];
}

/**
 * A trigger in a line, e.g. "When a thread fails · loop"; `project` names a project by id,
 * and `modEvent` optionally resolves display names for mod-sourced triggers.
 */
export function describeTrigger(
  when: TriggerWhen,
  workspace: (id: string) => string | undefined = id => id,
  modEvent?: (modId: string, event: string) => ModTriggerDisplay | undefined,
): string {
  if (when.source === 'mcp') return appEventSummary(when);

  if (when.source === 'mod') {
    const info = modEvent?.(when.modId, when.event);
    const modName = info?.modName ?? fieldLabel(when.modId);
    const eventLabel = info?.eventLabel ?? fieldLabel(when.event);
    const fieldSpecs = new Map((info?.fields ?? []).map(f => [f.key, f]));
    const narrowed = Object.entries(when.match ?? {}).flatMap(
      ([key, values]) => {
        if (!values.length) return [];
        const spec = fieldSpecs.get(key);
        const words = values.map(v =>
          spec?.projects
            ? (workspace(v) ?? 'a removed workspace')
            : (spec?.options?.find(o => o.value === v)?.label ?? v),
        );

        const label = spec?.label ?? fieldLabel(key);

        return [`${label}: ${words.join(' or ')}`];
      },
    );

    return ['When ' + modName + ' · ' + eventLabel, ...narrowed].join(' · ');
  }

  const spec = triggerEventSpec(when.event);
  const phrase = triggerPhrase(when);
  const lead = phrase ? leadField(spec) : undefined;
  const head = phrase ?? spec.label;
  const narrowed = spec.fields.flatMap(f => {
    const values =
      when.match?.[f.key] ??
      (f.key === 'workspace' ? when.match?.project : undefined) ??
      [];

    if (!values.length || f === lead) return [];
    const words = values.map(v =>
      f.workspaces
        ? (workspace(v) ?? 'a removed workspace')
        : (f.options?.find(o => o.value === v)?.label ?? v),
    );

    return [words.join(' or ')];
  });

  return [
    `When ${head.charAt(0).toLowerCase()}${head.slice(1)}`,
    ...narrowed,
  ].join(' · ');
}

/**
 * The message a trigger sends: its prompt, then what happened. Gathered events are listed in order, each with its
 * details, plus how many more there were than were kept.
 */
export function triggerText(
  prompt: string,
  events: TriggerEvent | readonly TriggerEvent[],
  dropped = 0,
): string {
  const all: readonly TriggerEvent[] = Array.isArray(events)
    ? events
    : [events as TriggerEvent];

  const asks = [...new Set(all.flatMap(e => e.ask ?? []))];
  const start = [prompt.trim(), ...asks].join('\n\n');

  if (all.length === 1 && !dropped) {
    const [event] = all as [TriggerEvent];

    return [
      start,
      '',
      `What happened: ${event.summary}`,
      ...event.details.map(d => `- ${d.label}: ${d.value}`),
    ].join('\n');
  }

  return [
    start,
    '',
    `What happened, ${all.length + dropped} times:`,
    ...all.flatMap((e, i) => [
      `${i + 1}. ${e.summary}`,
      ...e.details.map(d => `   - ${d.label}: ${d.value}`),
    ]),
    ...(dropped ? [`…and ${dropped} more, not listed.`] : []),
  ].join('\n');
}

/** What happened, in a line, for one event or several gathered: `"Fix login" failed`, or `… and 2 more`. */
export function triggerSummary(
  events: readonly TriggerEvent[],
  dropped = 0,
): string {
  const more = events.length - 1 + dropped;

  return more > 0
    ? `${events[0]!.summary} and ${more} more`
    : events[0]!.summary;
}
