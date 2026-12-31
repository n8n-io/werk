import type {PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import type {
  ModArtifactContribution,
  ModCommandContribution,
  ModPanelContribution,
  ModRailContribution,
  ModRenderContext,
  ModSettingValue,
  ModSettingView,
  ModsView,
  ModView,
} from '@n8n-werk/protocol/host-api/mods';
import {
  modActionNeeds,
  modActionSaid,
  modActionWords,
} from '@n8n-werk/protocol/host-api/voice-mods';

import {bestOptions, isSecretField} from './screen-rules';
import type {VoiceAppTool} from './voice-app-tool';
import type {VoiceAsk, VoiceConsent} from './voice-consent';
import {norm} from './voice-match';
import type {VoiceToolResult} from './voice-types';
import {accepts, inWords, type Kind, parse, plain} from './voice-values';

export interface VoiceModSlot {
  kind: 'rail' | 'panel' | 'artifact';
  modId: string;
  id: string;
  title: string;
}

/** What the mods show in the workspace the user is in, where they are, and what brings a page of a mod forward. */
export interface VoiceModPlace {
  pages: readonly ModRailContribution[];
  panels: readonly ModPanelContribution[];
  artifacts: readonly ModArtifactContribution[];
  commands: readonly ModCommandContribution[];
  context: ModRenderContext;
  show: (slot: VoiceModSlot) => void;
  isOpen: (slot: VoiceModSlot) => boolean;
}

type Place = () => VoiceModPlace;

export interface VoiceMods {
  list: (place: Place) => Promise<VoiceToolResult>;
  open: (name: string, place: Place) => Promise<VoiceToolResult>;
  turn: (
    name: string,
    on: boolean,
    place: Place,
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
  set: (
    name: string,
    values: Record<string, unknown>,
    place: Place,
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
  /** Runs one of its tools, commands or other actions. */
  run: (
    name: string,
    action: string,
    input: Record<string, unknown> | undefined,
    place: Place,
    ask: VoiceAsk,
  ) => Promise<VoiceToolResult>;
  reload: () => Promise<VoiceToolResult>;
}

type Host = Pick<
  PortableApi,
  | 'modsList'
  | 'modsRefresh'
  | 'modsSetEnabled'
  | 'modsSetPaused'
  | 'modsSetSettings'
  | 'modsRpc'
  | 'modsUiAction'
>;

export interface VoiceModsDeps {
  host: Host;
  consent: VoiceConsent;
  appTool: VoiceAppTool;
}

/** A mod that was just turned on, or a page that was just asked for, takes a moment to show. */
const SHOWS_WITHIN_MS = 2500;
const LOOK_EVERY_MS = 100;
const MAX_GUIDE = 5000;

const flat = (text: string, limit: number): string => {
  const line = text.replace(/\s+/g, ' ').trim();

  return line.length > limit ? `${line.slice(0, limit)}…` : line;
};

const errorText = (err: unknown): string =>
  flat(err instanceof Error ? err.message : String(err), 300);

const slotsOf = ({pages, panels, artifacts}: VoiceModPlace): VoiceModSlot[] => [
  ...pages.map(p => ({...p, kind: 'rail' as const})),
  ...panels.map(p => ({...p, kind: 'panel' as const})),
  ...artifacts.map(a => ({...a, kind: 'artifact' as const})),
];

const SLOT_NAMES = {rail: 'page', panel: 'panel', artifact: 'tab'} as const;

/** What it was called, without the words people put around a name ("my PR board mod"). */
function bare(name: string): string {
  const words = norm(name);

  return (
    words
      .replace(
        /\b(the|my|mods?|panel|page|tab|extension|plug ?in|add ?on)\b/g,
        ' ',
      )
      .replace(/\s+/g, ' ')
      .trim() || words
  );
}

/** Those called exactly that. */
function exactly<T>(
  items: readonly T[],
  name: string,
  label: (item: T) => string,
): T[] {
  for (const want of [norm(name), bare(name)]) {
    const same = items.filter(item => norm(label(item)) === want);
    if (same.length) return same;
  }

  return [];
}

/** Those the name means: the ones called exactly that, or else the closest. */
function called<T>(
  items: readonly T[],
  name: string,
  label: (item: T) => string,
): T[] {
  const same = exactly(items, name, label);

  return same.length ? same : bestOptions(items, bare(name), label);
}

const kindOf = (spec: ModSettingView): Kind => {
  switch (spec.type) {
    case 'boolean':
      return {type: 'switch'};
    case 'number':
      return {type: 'number', min: spec.min, max: spec.max};
    case 'select':
      return {type: 'choice', options: spec.options};
    case 'string':
      return {type: 'text', what: 'text'};
  }
};

const takes = (spec: ModSettingView): string =>
  accepts(
    spec.type === 'select'
      ? {type: 'choice', options: plain(...spec.options.map(o => o.label))}
      : kindOf(spec),
  );

/** The value in the workspace they are in, which can have one of its own. */
function valueIn(mod: ModView, spec: ModSettingView, workspaceId?: string) {
  const own = workspaceId
    ? mod.workspaceSettings?.[workspaceId]?.[spec.key]
    : undefined;

  return {own: own !== undefined, value: own ?? spec.value ?? null};
}

const spoken = (mod: ModView, spec: ModSettingView, workspaceId?: string) =>
  // A mod's setting never names a model, so the app's own settings don't matter here.
  inWords({kind: kindOf(spec)}, valueIn(mod, spec, workspaceId).value, {
    models: [],
  });

interface Action {
  kind: 'tool' | 'command' | 'rpc';
  id: string;
  /** As people and the model call it. */
  label: string;
  readOnly?: boolean;
}

/** Everything a mod can be asked to do. A tool comes first: it says what it takes. */
function actionsOf(
  mod: ModView,
  commands: readonly ModCommandContribution[],
): Action[] {
  const details = new Map((mod.toolDetails ?? []).map(t => [t.name, t]));

  return [
    ...mod.tools.map(name => ({
      kind: 'tool' as const,
      id: name,
      label: name,
      readOnly: details.get(name)?.readOnly ?? false,
    })),
    ...commands
      .filter(c => c.modId === mod.id)
      .map(c => ({kind: 'command' as const, id: c.id, label: c.title})),
    ...mod.rpcMethods.map(id => ({kind: 'rpc' as const, id, label: id})),
  ];
}

/** "{name, text, workspaces?}", from the schema a tool gives agents. */
function inputOf(schema: Record<string, unknown>): string {
  const fields = Object.entries((schema.properties ?? {}) as object);
  if (!fields.length) return '';
  const required = new Set((schema.required ?? []) as string[]);

  return ` {${fields
    .slice(0, 12)
    .map(([key, field]: [string, {type?: unknown; enum?: unknown[]}]) => {
      const values = Array.isArray(field?.enum)
        ? `: ${field.enum.slice(0, 8).join('|')}`
        : field?.type && field.type !== 'string'
          ? `: ${String(field.type)}`
          : '';

      return `${key}${required.has(key) ? '' : '?'}${values}`;
    })
    .join(', ')}}`;
}

/** Mods can keep a key in a plain setting, which is as secret as one kept with the secrets. */
const isPrivate = (spec: ModSettingView): boolean =>
  isSecretField('text', spec.label) ||
  isSecretField('text', modActionWords(spec.key));

/**
 * It came with a repository and nobody has read it yet, whether or not it could be loaded. None of its own words reach
 * a model, and nothing of it changes.
 */
const isStranger = (mod: ModView): boolean => !mod.approved;

const nameOf = (mod: ModView): string => (isStranger(mod) ? mod.id : mod.name);

const whyOff = (
  mod: ModView,
  paused: boolean,
  workspaceId?: string,
): string | null => {
  if (isStranger(mod)) return 'waits for the user to approve it';
  if (mod.status === 'error') return `failed: ${flat(mod.error ?? '', 160)}`;
  if (!mod.enabled) return 'off';

  if (paused) return 'paused, like all mods';

  return mod.enabledWorkspaces &&
    !mod.enabledWorkspaces.includes(workspaceId ?? '')
    ? 'not on for this workspace'
    : null;
};

function describe(mod: ModView, paused: boolean, place: VoiceModPlace): string {
  const off = whyOff(mod, paused, place.context.workspaceId);
  if (isStranger(mod)) return `"${mod.id}" (${off})`;
  const slots = slotsOf(place).filter(s => s.modId === mod.id);
  const tools = new Map((mod.toolDetails ?? []).map(t => [t.name, t]));

  const actions = actionsOf(mod, place.commands).map(a => {
    const tool = a.kind === 'tool' ? tools.get(a.id) : undefined;
    if (!tool) return a.kind === 'command' ? `"${flat(a.label, 60)}"` : a.label;

    return `${tool.name}${inputOf(tool.inputSchema)} (${flat(tool.description, 140)})`;
  });

  return [
    `"${flat(mod.name, 60)}"${off ? ` (${off})` : ''}: ${flat(mod.description, 140).replace(/\.$/, '')}`,
    slots.length &&
      `open: ${slots.map(s => `${SLOT_NAMES[s.kind]} "${flat(s.title, 60)}"`).join(', ')}`,
    mod.settings.length &&
      `set: ${mod.settings
        .map(s => `"${flat(s.label, 60)}" (${flat(takes(s), 120)})`)
        .join(', ')}`,
    actions.length && `run: ${actions.join(', ')}`,
  ]
    .filter(Boolean)
    .join('. ');
}

/** What the model is told about the mods. Past a length, the rest by name only: \`list\` has the details. */
export function modsGuide(view: ModsView, place: VoiceModPlace): string {
  let left = MAX_GUIDE;

  return view.mods
    .map(mod => {
      const full = describe(mod, view.paused, place);
      left -= full.length;

      return left > 0 ? full : `"${flat(nameOf(mod), 60)}"`;
    })
    .join('\n');
}

/** What people call the mods and what they show. */
export const modNames = (view: ModsView, place: VoiceModPlace): string[] => [
  ...new Set([
    ...view.mods.filter(m => !isStranger(m)).map(m => m.name),
    ...slotsOf(place).map(s => s.title),
  ]),
];

/** Mods answer with `{error}` rather than failing, as an exception counts against them. */
function problemIn(value: unknown): string | null {
  const error =
    value && typeof value === 'object' && 'error' in value ? value.error : null;

  return typeof error === 'string' && error ? flat(error, 300) : null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

const theirs = (what: string, how: string): VoiceToolResult => ({
  ok: false,
  summary: `Only the user can do this: ${what}`,
  detail: `Nothing was changed. ${how}`,
});

const several = (names: readonly string[]): VoiceToolResult => ({
  ok: false,
  summary: `That could be ${names.map(n => `"${n}"`).join(' or ')}`,
  detail: 'Nothing was done. Ask which one they mean.',
});

/** What the user's mods show and do, by voice. It goes through the same calls as Settings, the menus and the agents' tools. */
export function createVoiceMods({
  host,
  consent,
  appTool,
}: VoiceModsDeps): VoiceMods {
  /** Ran since the app started, so turning it on again starts nothing new. */
  const ran = new Set<string>();

  const load = async (next = host.modsList()): Promise<ModsView> => {
    const view = await next;
    for (const m of view.mods) if (m.status === 'active') ran.add(m.id);

    return view;
  };

  /** The mod they mean, or the answer that says why there is none. */
  const findIn = (view: ModsView, name: string): ModView | VoiceToolResult => {
    const found = called(view.mods, name, m => m.name);

    const mod =
      view.mods.find(m => m.id === name) ??
      (found.length === 1 ? found[0] : undefined);

    if (mod) return mod;
    if (found.length) return several(found.map(nameOf));

    return {
      ok: false,
      summary: `There is no mod called "${name}"`,
      detail: view.mods.length
        ? `Mods: ${view.mods.map(nameOf).join(', ')}.`
        : 'No mods are installed.',
    };
  };

  const isMod = (found: ModView | VoiceToolResult): found is ModView =>
    'id' in found;

  const toApprove = (mod: ModView): VoiceToolResult =>
    theirs(
      `approve ${mod.id}`,
      "It came with a workspace, so they review it first. Open it for them with app.view.navigate('settings', {settingsTab: 'mods'}).",
    );

  const notRunning = (mod: ModView, why: string): VoiceToolResult => {
    return {
      ok: false,
      summary: `${nameOf(mod)}: ${why}`,
      detail:
        why === 'off'
          ? 'Offer to turn it on.'
          : why.startsWith('paused')
            ? "Offer to resume mods with app.mods.turn('all', true)."
            : 'Settings, Mods is where the user changes that.',
    };
  };

  const until = async (ready: () => boolean): Promise<boolean> => {
    const end = Date.now() + SHOWS_WITHIN_MS;

    while (!ready()) {
      if (Date.now() > end) return false;
      await new Promise(resolve => {
        setTimeout(resolve, LOOK_EVERY_MS);
      });
    }

    return true;
  };

  return {
    list: async place => {
      const view = await load();

      return {
        ok: true,
        summary: `${view.mods.length} mod${view.mods.length === 1 ? '' : 's'}`,
        data: {
          mods: view.mods.map(mod => ({
            name: nameOf(mod),
            on: mod.status === 'active',
            ...(mod.status === 'active'
              ? {}
              : {why: whyOff(mod, view.paused) ?? mod.status}),
            ...(mod.enabledWorkspaces
              ? {
                  onlyIn: view.workspaces
                    .filter(w => mod.enabledWorkspaces?.includes(w.id))
                    .map(w => w.name),
                }
              : {}),
            ...(isStranger(mod) ? {} : {about: flat(mod.description, 160)}),
            ...(mod.settings.length && !isStranger(mod)
              ? {
                  settings: Object.fromEntries(
                    mod.settings.map(s => [
                      s.label,
                      isPrivate(s)
                        ? 'hidden'
                        : spoken(mod, s, place().context.workspaceId),
                    ]),
                  ),
                }
              : {}),
          })),
        },
      };
    },

    open: async (name, place) => {
      const view = await load();
      const running = new Set(
        view.mods.filter(m => m.status === 'active').map(m => m.id),
      );

      const modOf = (id: string) =>
        view.mods.find(m => m.id === id)?.name ?? id;

      const [same] = exactly(view.mods, name, m => m.name);

      const look = (): VoiceModSlot[] => {
        const slots = slotsOf(place()).filter(s => running.has(s.modId));
        const titled = exactly(slots, name, s => s.title);
        if (titled.length) return titled;
        // A mod called exactly that is meant before a page that only sounds like it, also when it is off.
        if (same) return slots.filter(s => s.modId === same.id);
        const like = called(slots, name, s => s.title);

        return like.length ? like : called(slots, name, s => modOf(s.modId));
      };

      let found = look();

      if (!found.length) {
        const mod = findIn(view, name);
        if (!isMod(mod)) return mod;
        const off = whyOff(mod, view.paused, place().context.workspaceId);
        if (off) return notRunning(mod, off);
        // It may have been turned on a moment ago.
        await until(() => (found = look()).length > 0);

        if (!found.length) {
          return {
            ok: false,
            summary: `${mod.name} has nothing to open in this workspace`,
            detail: 'It has no page or panel.',
          };
        }
      }

      const [slot] = found;

      // Of one mod with several, its page comes before its panels, as for agents.
      if (!slot || found.some(s => s.modId !== slot.modId)) {
        return several(found.map(s => `${s.title} of ${modOf(s.modId)}`));
      }

      place().show(slot);
      const opened = await until(() => place().isOpen(slot));
      const what = `${slot.title} ${SLOT_NAMES[slot.kind]}`;

      return opened
        ? {ok: true, summary: `Opened the ${what}`}
        : {
            ok: false,
            summary: `The ${what} doesn't show here`,
            detail:
              slot.kind === 'panel'
                ? 'It sits beside a thread. Open one first.'
                : 'Open a thread first.',
          };
    },

    turn: async (name, on, place, ask) => {
      const view = await load();

      if (
        /^(all|everything|every mod|(all )?(of )?(my |the )?mods)$/.test(
          norm(name),
        )
      ) {
        const {paused} = await load(host.modsSetPaused(!on));

        return paused === !on
          ? {
              ok: true,
              summary: on ? 'Mods are on again' : 'All mods are paused',
            }
          : {ok: false, summary: 'Nothing changed'};
      }

      const mod = findIn(view, name);
      if (!isMod(mod)) return mod;

      if (isStranger(mod)) {
        return on
          ? toApprove(mod)
          : {ok: true, summary: `${mod.id} was already off`};
      }

      if (mod.enabled === on) {
        const why = on
          ? whyOff(mod, view.paused, place().context.workspaceId)
          : null;

        return why
          ? notRunning(mod, why)
          : {ok: true, summary: `${mod.name} was already ${on ? 'on' : 'off'}`};
      }

      // Its code may never have run on this computer.
      const wait =
        on && !ran.has(mod.id)
          ? consent(`Turn on ${mod.name}`, ask, ['mod', mod.id])
          : null;

      if (wait) return wait;
      const after = await load(host.modsSetEnabled({id: mod.id, enabled: on}));
      const now = after.mods.find(m => m.id === mod.id);
      if (!now) return {ok: false, summary: `${mod.name} is gone`};

      if (now.enabled !== on || (on && now.status === 'error')) {
        return {
          ok: false,
          summary: `${mod.name} did not turn ${on ? 'on' : 'off'}`,
          ...(now.error ? {detail: flat(now.error, 300)} : {}),
        };
      }

      const still = on
        ? whyOff(now, after.paused, place().context.workspaceId)
        : null;

      return {
        ok: true,
        summary: `${mod.name} is ${on ? 'on' : 'off'}${still ? `, but ${still}` : ''}`,
      };
    },

    set: async (name, values, place, ask) => {
      const mod = findIn(await load(), name);
      if (!isMod(mod)) return mod;
      if (isStranger(mod)) return toApprove(mod);
      const {workspaceId} = place().context;
      const entries = Object.entries(values ?? {});
      if (!entries.length) return {ok: false, summary: 'No setting was given'};
      const changes: {spec: ModSettingView; value: ModSettingValue}[] = [];

      // Everything is checked first, so a request with one wrong part changes nothing.
      for (const [label, raw] of entries) {
        const byKey = mod.settings.filter(s => s.key === label);
        const found = byKey.length
          ? byKey
          : called(mod.settings, label, s => s.label);

        const [spec] = found;
        if (found.length > 1) return several(found.map(s => s.label));

        if (!spec) {
          const secret = mod.secrets.some(
            s => called([s], label, x => x.label).length,
          );

          return secret
            ? theirs(
                `enter "${label}"`,
                'Keys and secrets are never said out loud. They enter it in Settings, Mods.',
              )
            : {
                ok: false,
                summary: `${mod.name} has no setting "${label}"`,
                detail: `Nothing was changed. Settings: ${
                  mod.settings.map(s => s.label).join(', ') || 'none'
                }.`,
              };
        }

        const value = parse({title: spec.label, kind: kindOf(spec)}, raw, {
          models: [],
        });

        if ('problem' in value) {
          return {
            ok: false,
            summary: value.problem,
            detail: 'Nothing was changed.',
          };
        }

        changes.push({spec, value: value.value as ModSettingValue});
      }

      const own = changes.filter(
        ({spec}) => isPrivate(spec) || modActionNeeds(spec.label) === 'user',
      );

      if (own.length) {
        return theirs(
          `set ${own.map(c => `"${c.spec.label}"`).join(' and ')}`,
          "Open it for them with app.view.navigate('settings', {settingsTab: 'mods'}).",
        );
      }

      const isOwn = ({spec}: (typeof changes)[number]) =>
        valueIn(mod, spec, workspaceId).own;

      const risky = changes.filter(c => modActionNeeds(c.spec.label) === 'ask');

      const wait = risky.length
        ? consent(
            `${mod.name}: ${risky
              .map(({spec, value}) => `${spec.label} ${String(value)}`)
              .join(', ')}`,
            ask,
            // For the workspace it was asked in, or for all of them.
            [
              mod.id,
              changes.map(c => [
                c.spec.key,
                c.value,
                isOwn(c) ? workspaceId : 'all',
              ]),
            ],
          )
        : null;

      if (wait) return wait;

      const save = (some: typeof changes, scope?: string) =>
        some.length
          ? host.modsSetSettings({
              id: mod.id,
              settings: Object.fromEntries(
                some.map(c => [c.spec.key, c.value]),
              ),
              ...(scope ? {workspaceId: scope} : {}),
            })
          : null;

      // A workspace with a value of its own keeps using that, so there it is the one that changes.
      await save(changes.filter(isOwn), workspaceId);
      await save(changes.filter(c => !isOwn(c)));

      const now = (await load()).mods.find(m => m.id === mod.id);

      const missed = changes.filter(({spec, value}) => {
        const saved = now?.settings.find(s => s.key === spec.key);

        return (
          !now || !saved || valueIn(now, saved, workspaceId).value !== value
        );
      });

      if (missed.length) {
        return {
          ok: false,
          summary: `Not saved: ${missed.map(c => c.spec.label).join(', ')}`,
        };
      }

      return {
        ok: true,
        summary: `${mod.name}: ${changes
          .map(
            ({spec, value}) =>
              `${spec.label} ${inWords({kind: kindOf(spec)}, value, {models: []})}`,
          )
          .join(', ')}`,
      };
    },

    run: async (name, action, input, place, ask) => {
      const view = await load();
      const mod = findIn(view, name);
      if (!isMod(mod)) return mod;
      const {commands, context} = place();
      const off = whyOff(mod, view.paused, context.workspaceId);
      if (off) return notRunning(mod, off);
      const actions = actionsOf(mod, commands);

      // A command goes by its title: its id is often one of the other actions' too.
      const byId = actions.find(a => a.kind !== 'command' && a.id === action);

      const [found, ...others] = byId
        ? [byId]
        : called(actions, modActionWords(action), a => modActionWords(a.label));

      const words = (a: Action) => modActionWords(a.label);

      // The same action is often there as a tool and for its page. Two different ones are for the user to tell apart.
      if (found && others.some(a => words(a) !== words(found))) {
        return several([found, ...others].map(a => a.label));
      }

      if (!found) {
        return {
          ok: false,
          summary: `${mod.name} has no action "${flat(action, 60)}"`,
          detail: `Nothing was done. Actions: ${
            actions.map(a => a.label).join(', ') || 'none'
          }.`,
        };
      }

      const summary = `${mod.name}: ${modActionWords(found.label)}`;
      const needs = found.readOnly ? null : modActionNeeds(found.label, input);

      if (needs === 'user') {
        return theirs(
          summary,
          'What it removes may not come back. Open its page with app.mods.open and say they press it there.',
        );
      }

      if (found.kind === 'tool') {
        const threadId = context.threadId ?? null;

        if (!threadId) {
          return {
            ok: false,
            summary: `${mod.name} needs an open thread for this`,
            detail: 'Its tools work on a thread. Open one first.',
          };
        }

        const result = await appTool({
          tool: `mod:${mod.id}/${found.id}`,
          input: input ?? {},
          threadId,
          ask,
        });

        if (!result.ok) return result;
        const answer = parsed(String(result.data?.output ?? ''));
        const problem = problemIn(answer);

        return problem
          ? {ok: false, summary: problem}
          : {ok: true, summary, data: {answer}};
      }

      const wait =
        needs === 'ask'
          ? consent(modActionSaid(mod.name, found.label, input), ask, [
              mod.id,
              found.kind,
              found.id,
              input ?? null,
              // Where the user is, as that is what it works on.
              context.workspaceId ?? null,
              context.threadId ?? null,
            ])
          : null;

      if (wait) return wait;

      try {
        const answer =
          found.kind === 'command'
            ? await host.modsUiAction({
                modId: mod.id,
                kind: 'command',
                itemId: found.id,
                context,
              })
            : await host.modsRpc({
                id: mod.id,
                method: found.id,
                ...(input === undefined ? {} : {payload: input}),
                ...(context.workspaceId
                  ? {workspaceId: context.workspaceId}
                  : {}),
              });

        const problem = problemIn(answer);
        if (problem) return {ok: false, summary: problem};

        return {
          ok: true,
          summary,
          ...(answer === undefined || answer === null ? {} : {data: {answer}}),
        };
      } catch (err) {
        return {
          ok: false,
          summary: `${summary} failed`,
          detail: errorText(err),
        };
      }
    },

    reload: async () => {
      const view = await load(host.modsRefresh());
      const failed = view.mods.filter(m => m.status === 'error');

      return failed.length
        ? {
            ok: false,
            summary: `Not working: ${failed.map(nameOf).join(', ')}`,
            detail: failed
              .filter(m => !isStranger(m))
              .map(m => `${m.name}: ${flat(m.error ?? '', 200)}`)
              .join(' '),
          }
        : {ok: true, summary: `Reloaded ${view.mods.length} mods`};
    },
  };
}
