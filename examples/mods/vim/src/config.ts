// A person's settings file over the plugin's own keys. Nothing here throws or gives up on the whole file: what can't be
// used is left out and said, in words that name the way out, and the rest applies. No DOM here, so Node tests it and the
// server reports the same problems the page shows.

import {
  ACTIONS,
  type Action,
  type Binding,
  DEFAULTS,
  defaultsOn,
  GROUPS,
  type Groups,
  type Keymap,
  type When,
} from './keymap.ts';

export interface Config {
  /** The keymaps, the first that knows a key deciding: the person's own, then the plugin's. */
  readonly keymaps: readonly Keymap[];
  readonly groups: Groups;
  /** Two characters that leave insert mode typed quickly; `null`: none. */
  readonly insertEscape: readonly [string, string] | null;
  /** What was left out, and why. */
  readonly problems: readonly string[];
}

const CONTEXTS = Object.keys(DEFAULTS) as readonly When[];
/** Where a letter pressed is a letter typed: a binding of a plain key there would make it impossible to write. */
const TYPED: ReadonlySet<string> = new Set<When>([
  'editor',
  'overlay',
  'field',
  'insert',
]);

const SETTINGS = [
  'leader',
  'insertEscape',
  'defaults',
  'groups',
  'map',
  'unmap',
];

/** Keys with a name, as people write them, and as a press is named (`tokenOf`). */
const NAMED: Readonly<Record<string, string>> = Object.fromEntries(
  [
    ['Space', 'SPC'],
    ['SPC', 'SPC'],
    ['Esc', 'Esc'],
    ['Escape', 'Esc'],
    ['Enter', 'Enter'],
    ['Return', 'Enter'],
    ['CR', 'Enter'],
    ['Tab', 'Tab'],
    ['Backspace', 'Backspace'],
    ['BS', 'Backspace'],
    ['Delete', 'Delete'],
    ['Home', 'Home'],
    ['End', 'End'],
    ['PageUp', 'PageUp'],
    ['PageDown', 'PageDown'],
    ['Up', 'ArrowUp'],
    ['Down', 'ArrowDown'],
    ['Left', 'ArrowLeft'],
    ['Right', 'ArrowRight'],
    ...Array.from(
      {length: 12},
      (_, at) => [`F${at + 1}`, `F${at + 1}`] as const,
    ),
  ].map(([written, token]) => [String(written).toLowerCase(), String(token)]),
);

/**
 * The mod's settings (`mod.json`) as `configOf` reads them. The three with several lines hold one thing each:
 * `normal Leader z = werk:settings (Settings)`, `normal C-e` and `Leader g = go`. What a line begins with is anything
 * the user wrote, so these objects inherit nothing it could name; `configOf` says which of it is wrong.
 */
export function settingsOf(get: (key: string) => unknown): {
  raw: Record<string, unknown>;
  problems: string[];
} {
  const problems: string[] = [];
  const text = (key: string) => String(get(key) ?? '').trim();

  /** `read` takes a line in, or says why it can't. */
  const lines = (
    key: string,
    name: string,
    read: (line: string) => string | undefined,
  ) =>
    text(key)
      .split('\n')
      .forEach((line, at) => {
        const why = line.trim() === '' ? undefined : read(line.trim());
        if (why !== undefined)
          problems.push(`${name}, line ${at + 1}: "${line.trim()}" ${why}`);
      });

  const bare = <T>() => Object.create(null) as Record<string, T>;
  const map = bare<Record<string, unknown>>();
  const unmap = bare<string[]>();
  const groups = bare<string>();

  lines('map', 'Your own keys', line => {
    const [, when, keys, runs, label] =
      /^(\w+)\s+(.+?)\s+=\s+([^()]+?)(?:\s+\((.+)\))?$/.exec(line) ?? [];

    if (!when || !keys || !runs) return "isn't one";
    const own = (map[when] ??= bare());
    if (keys in own) return 'is mapped already, further up';
    const run = runs.split(/\s*\|\s*/);
    own[keys] = {
      run: run.length > 1 ? run : runs,
      ...(label ? {label} : {}),
    };

    return undefined;
  });

  lines('unmap', 'Keys to leave out', line => {
    const [, when, keys] = /^(\w+)\s+(.+)$/.exec(line) ?? [];
    if (!when || !keys) return "isn't one";
    (unmap[when] ??= []).push(keys);

    return undefined;
  });

  lines('groups', 'Menu names', line => {
    const [, keys, name] = /^(.+?)\s+=\s+(.+)$/.exec(line) ?? [];
    if (!keys || !name) return "isn't one";
    groups[keys] = name;

    return undefined;
  });

  const raw = {
    leader: text('leader') || undefined,
    insertEscape: text('insertEscape') || undefined,
    defaults: get('defaults'),
    map,
    unmap,
    groups,
  };

  return {raw, problems};
}

/** A mod that brings keys for its commands, one a line: `text s = jump (Jump)`. */
export interface Plugin {
  /** The mod's id. */
  readonly id: string;
  readonly keys: string;
}

/**
 * Adds plugins' keys to the mod's own. A plugin can only name commands of its own, and never takes a key that is
 * there: the mod's come first, then the plugins' by their ids. `Your own keys` is another keymap, before all of these.
 */
function plug(
  plugins: readonly Plugin[],
  leader: string,
  base: Record<When, Binding[]>,
  say: Say,
): void {
  const from = new Map<Binding, string>();

  for (const {id, keys: lines} of plugins)
    for (const line of lines.split('\n').map(each => each.trim())) {
      if (line === '') continue;
      const [, when, keys, command, label] =
        /^(\w+)\s+(.+?)\s+=\s+([\w.-]+)(?:\s+\((.+)\))?$/.exec(line) ?? [];

      const known = CONTEXTS.find(each => each === when);
      const where = `${id} "${keys ?? line}"`;

      if (known === undefined || !keys || !command) {
        say(where, "isn't a key and one of its commands");
        continue;
      }

      const read = keysOf(keys, leader);
      const first = 'value' in read ? (read.value.split(' ')[0] ?? '') : '';

      if ('why' in read) say(where, read.why);
      else if (/^[1-9]$/.test(first)) say(where, 'a digit begins a count');
      else if (TYPED.has(known) && ([...first].length === 1 || first === 'SPC'))
        say(where, 'would keep you from typing it');
      else {
        const {value} = read;
        const other = base[known].find(
          ([own]) =>
            own === value ||
            own.startsWith(`${value} `) ||
            value.startsWith(`${own} `),
        );

        if (other)
          say(where, `is taken by ${from.get(other) ?? 'Vim'} ("${other[0]}")`);
        else {
          const binding: Binding = [
            value,
            `werk:mod:${id}/${command}`,
            label ?? '',
          ];

          from.set(binding, id);
          base[known].push(binding);
        }
      }
    }
}

type Read<T> = {readonly value: T} | {readonly why: string};

/** One key as written (`j`, `C-d`, `Space`), as a press is named. */
function keyOf(written: string, leader: string): Read<string> {
  if (written.toLowerCase() === 'leader') return {value: leader};
  const held = /^(C|A|Ctrl|Alt)[-+](.+)$/i.exec(written);
  const key = held?.[2] ?? written;
  const name = key.toLowerCase();
  const token =
    [...key].length === 1
      ? key
      : Object.hasOwn(NAMED, name)
        ? NAMED[name]
        : undefined;

  if (token === undefined) {
    if (/^(M|D|Cmd|Meta|Super)[-+]./i.test(written))
      return {why: `"${written}": Cmd keys stay the app's`};
    if (/^[a-z]{2,3}$/i.test(written))
      return {
        why: `"${written}" isn't a key; for one after the other write "${[...written].join(' ')}"`,
      };

    return {
      why: `"${written}" isn't a key${closest(written, Object.values(NAMED))}`,
    };
  }

  if (held === null) return {value: token};

  return /^c/i.test(held[1] ?? '')
    ? {value: `C-${token.length === 1 ? token.toLowerCase() : token}`}
    : {value: `A-${token}`};
}

/** Keys as written, a space between them (`Leader a n`), as presses are named. */
export function keysOf(written: string, leader: string): Read<string> {
  const tokens: string[] = [];

  for (const each of written.trim().split(/\s+/)) {
    const token = keyOf(each, leader);
    if ('why' in token) return token;
    tokens.push(token.value);
  }

  return tokens.join(' ') === ''
    ? {why: 'a binding without keys'}
    : {value: tokens.join(' ')};
}

/** Reads `raw`, a settings file's content (`undefined`: no file), for a Mac (`apple`) or another computer. */
export function configOf(
  raw: unknown,
  apple = true,
  plugins: readonly Plugin[] = [],
): Config {
  const problems: string[] = [];
  const say = (where: string, why: string) =>
    void problems.push(`${where}: ${why}`);

  const file = objectOf(raw) ?? {};
  if (raw !== undefined && raw !== null && objectOf(raw) === undefined)
    say('the file', 'must be an object, { … }');
  for (const name of Object.keys(file))
    if (!SETTINGS.includes(name) && name !== '$schema')
      say(`"${name}"`, `isn't a setting${closest(name, SETTINGS)}`);

  const flag = (name: 'defaults'): boolean | undefined => {
    const value = file[name];
    if (value === undefined || typeof value === 'boolean') return value;
    say(name, 'must be true or false');

    return undefined;
  };

  const defaults = flag('defaults') ?? true;

  let leader = 'SPC';

  if (file.leader !== undefined) {
    const read =
      typeof file.leader === 'string'
        ? keyOf(file.leader, '')
        : {why: 'must be one key, like "Space"'};

    if ('why' in read) say('leader', read.why);
    else if (read.value === '' || /^\d$/.test(read.value))
      say('leader', 'must be one key, like "Space" or ","');
    else leader = read.value;
  }

  let insertEscape: Config['insertEscape'] = null;

  if (file.insertEscape !== undefined && file.insertEscape !== null) {
    const [first, second, ...more] =
      typeof file.insertEscape === 'string' ? [...file.insertEscape] : [];

    if (first === undefined || second === undefined || more.length > 0)
      say('insertEscape', 'must be two characters, like "jk", or null');
    else insertEscape = [first, second];
  }

  const groups: Record<string, string> = {};

  const nameGroups = (
    named: Readonly<Record<string, unknown>>,
    where: string,
  ) => {
    for (const [written, name] of Object.entries(named)) {
      const keys = keysOf(written, leader);
      if ('why' in keys) say(where, keys.why);
      else if (typeof name !== 'string')
        say(`${where} "${written}"`, 'must be its name, a text');
      else groups[keys.value] = name;
    }
  };

  nameGroups(GROUPS, 'groups');

  if (file.groups !== undefined) {
    const named = objectOf(file.groups);
    if (named === undefined)
      say('groups', 'must be an object, like { "Leader w": "windows" }');
    else nameGroups(named, 'groups');
  }

  const own = mapOf(file.map, leader, say);
  const base = Object.fromEntries(
    CONTEXTS.map(when => [
      when,
      defaults
        ? defaultsOn(apple)[when].map(
            ([keys, ...rest]) => [written(keys, leader), ...rest] as const,
          )
        : [],
    ]),
  ) as Record<When, Binding[]>;

  // Keys left out make room for a plugin's, and a plugin's can be left out too.
  const early = unmap(file.unmap, leader, base);
  plug(plugins, leader, base, say);
  unmap(file.unmap, leader, base, say, early);

  return {keymaps: [own, base], groups, insertEscape, problems};
}

/** The plugin's own keys, which are written right. */
function written(keys: string, leader: string): string {
  const read = keysOf(keys, leader);

  return 'value' in read ? read.value : keys;
}

type Say = (where: string, why: string) => void;

function mapOf(raw: unknown, leader: string, say: Say): Keymap {
  const own = Object.fromEntries(
    CONTEXTS.map(when => [when, [] as Binding[]]),
  ) as Record<When, Binding[]>;

  for (const [when, entries] of contextsOf(raw, 'map', say))
    for (const [keys, entry] of Object.entries(entries)) {
      const where = `map ${when} "${keys}"`;
      const read = keysOf(keys, leader);

      if ('why' in read) {
        say(`map ${when}`, read.why);
        continue;
      }

      const first = read.value.split(' ')[0] ?? '';

      if (TYPED.has(when) && ([...first].length === 1 || first === 'SPC')) {
        say(
          where,
          `would keep you from typing it; begin with a Ctrl key, or map it in "normal"`,
        );

        continue;
      }

      if (/^[1-9]$/.test(first)) {
        say(where, 'a digit begins a count, as in 5j');
        continue;
      }

      const binding = bindingOf(read.value, entry);
      if ('why' in binding) say(where, binding.why);
      else if (own[when].some(([other]) => other === read.value))
        say(where, 'is mapped twice');
      else own[when].push(binding.value);
    }

  // The shorter runs at once, so the longer could never be typed to its end.
  for (const when of CONTEXTS)
    for (const [keys] of own[when]) {
      const hidden = own[when].filter(([other]) =>
        other.startsWith(`${keys} `),
      );

      if (hidden.length > 0)
        say(
          `map ${when} "${keys}"`,
          `runs before ${hidden.map(([other]) => `"${other}"`).join(', ')} can be typed`,
        );
    }

  return own;
}

/** An entry of `map`: an action, several to try in turn, or either with a label. */
function bindingOf(keys: string, entry: unknown): Read<Binding> {
  const object = objectOf(entry);

  if (object !== undefined) {
    const other = Object.keys(object).find(
      name => name !== 'run' && name !== 'label',
    );

    if (other !== undefined)
      return {why: `"${other}" is neither "run" nor "label"`};
    if (object.label !== undefined && typeof object.label !== 'string')
      return {why: `"label" must be a text`};
  }

  const run = object === undefined ? entry : object.run;
  const actions =
    typeof run === 'string' ? [run] : Array.isArray(run) ? run : [];

  if (actions.length === 0)
    return {why: 'needs an action, like "session.next" or "werk:new-thread"'};

  for (const action of actions) {
    const why =
      typeof action === 'string' ? notAction(action) : 'an action is a text';

    if (why !== undefined) return {why};
  }

  const [first] = actions as string[];
  if (
    actions.length > 1 &&
    !actions.every(action => String(action).startsWith('werk:'))
  )
    return {why: 'only commands (werk:…) can be tried in turn'};
  const label =
    object?.label ??
    (first !== undefined && first in ACTIONS
      ? ACTIONS[first as keyof typeof ACTIONS]
      : '');

  return {value: [keys, actions.join('|') as Action, String(label)]};
}

/** Why `action` is none; whether there is a command of a `werk:…` only the running app knows. */
function notAction(action: string): string | undefined {
  if (/^werk:[\w.:/-]+$/.test(action) || Object.hasOwn(ACTIONS, action))
    return undefined;
  if (action.startsWith('werk:'))
    return `"${action}" isn't a command; one looks like "werk:new-thread"`;

  return `"${action}" isn't an action${closest(action, Object.keys(ACTIONS))}`;
}

/**
 * Leaves keys out of `base`. Without `say` it's a first go, and answers what it left out: those are done, as the key may
 * be a plugin's by now, and the last go says the rest.
 */
function unmap(
  raw: unknown,
  leader: string,
  base: Record<When, Binding[]>,
  say: Say = () => {},
  before: ReadonlySet<string> = new Set(),
): ReadonlySet<string> {
  const done = new Set(before);

  for (const [when, entries] of contextsOf(raw, 'unmap', say)) {
    if (!Array.isArray(entries)) {
      say(`unmap ${when}`, 'must be a list of keys, like ["C-c", "g t"]');
      continue;
    }

    for (const each of entries) {
      const keys =
        typeof each === 'string'
          ? keysOf(each, leader)
          : {why: 'a key is a text'};

      if ('why' in keys) {
        say(`unmap ${when}`, keys.why);
        continue;
      }

      const name = `${when} ${keys.value}`;
      if (before.has(name)) continue;
      const left = base[when].filter(([other]) => other !== keys.value);
      if (left.length < base[when].length) done.add(name);
      base[when] = left;

      // One file serves every computer: a key the mod has only on the other kind is no mistake.
      if (
        !done.has(name) &&
        ![true, false].some(mac =>
          defaultsOn(mac)[when].some(
            ([own]) => written(own, leader) === keys.value,
          ),
        )
      )
        say(`unmap ${when} "${each}"`, 'nothing has that key there');
    }
  }

  return done;
}

/** The contexts a `map` or `unmap` names, the ones there are. */
function contextsOf(
  raw: unknown,
  name: 'map' | 'unmap',
  say: Say,
): [When, Record<string, unknown> | unknown[]][] {
  if (raw === undefined) return [];
  const object = objectOf(raw);

  if (object === undefined) {
    say(name, 'must be an object by context, like { "normal": … }');

    return [];
  }

  const found: [When, Record<string, unknown> | unknown[]][] = [];

  for (const [when, entries] of Object.entries(object)) {
    const known = CONTEXTS.find(each => each === when);
    if (known === undefined)
      say(name, `"${when}" isn't a context${closest(when, CONTEXTS)}`);
    else if (Array.isArray(entries) && name === 'unmap')
      found.push([known, entries]);
    else if (objectOf(entries) !== undefined)
      found.push([known, entries as Record<string, unknown>]);
    else
      say(
        `${name} ${when}`,
        'must be an object, like { "H": "session.previous" }',
      );
  }

  return found;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** `; did you mean "…"?` for the nearest of `known`, if one is near. */
function closest(word: string, known: readonly string[]): string {
  const near = known
    .map(each => ({
      each,
      off: distance(word.toLowerCase(), each.toLowerCase()),
    }))
    .sort((a, b) => a.off - b.off)[0];

  return near !== undefined &&
    near.off <= Math.max(2, Math.floor(word.length / 4))
    ? `; did you mean "${near.each}"?`
    : '';
}

function distance(a: string, b: string): number {
  let row = Array.from({length: b.length + 1}, (_, at) => at);

  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }

  return row[b.length] ?? 0;
}
