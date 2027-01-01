/** What the palette can list, and in which sections. Nothing here touches the page. */
import type {WerkCommand} from '../../../../packages/protocol/src/host-api/window-mods';
import {commandIcon, type IconName} from './icons';
import {frecency, match, normalize, type Prefs} from './rank';

export interface Thread {
  id: string;
  title: string;
  workspaceId: string;
  branch?: string;
  /** Also while it waits. */
  running: boolean;
  /** It stopped for the user. */
  waiting: boolean;
  updatedAt: number;
}

export interface Workspace {
  id: string;
  name: string;
}

/** What a search is limited to. */
export type Scope = 'all' | 'threads' | 'files' | 'commands';

export const SCOPES: readonly {
  id: Scope;
  name: string;
  /** Typed first, it goes there. */
  sign?: string;
  hint: string;
}[] = [
  {id: 'all', name: 'All', hint: 'Search threads, files and commands…'},
  {id: 'threads', name: 'Threads', sign: '@', hint: 'Go to a thread…'},
  {id: 'files', name: 'Files', sign: '/', hint: 'Open a file…'},
  {id: 'commands', name: 'Commands', sign: '>', hint: 'Run a command…'},
];

interface Base {
  /** Unique in the list, and what pins, aliases and use are kept by. */
  id: string;
  title: string;
  icon: IconName;
  /** Beside the title, quieter. */
  detail?: string;
}

export type Item = Base &
  (
    | {kind: 'command'; command: WerkCommand; alias?: string}
    | {kind: 'thread'; thread: Thread}
    | {kind: 'workspace'; thread: Thread}
    | {kind: 'file'; path: string}
    /** Starts a thread with what was typed. */
    | {kind: 'draft'; prompt: string}
    /** The rest of a section that was cut short. */
    | {kind: 'more'; scope: Scope}
  );

export interface Section {
  name: string;
  items: Item[];
}

export interface Source {
  commands: readonly WerkCommand[];
  /** Last used first. */
  threads: readonly Thread[];
  workspaces: readonly Workspace[];
  /** Those that fit what's typed, best first; with nothing typed, the changed ones. */
  files: readonly string[];
  /** The thread on screen. */
  current?: string;
}

export interface View {
  scope: Scope;
  query: string;
  showHidden?: boolean;
  now?: number;
}

const MANY = 100;
const SUGGESTED = 5;

/** Offered until enough was used to know better. */
const STARTERS = [
  'new-thread',
  'next-needy',
  'model',
  'split-right',
  'toggle-terminal',
  'new-worktree',
  'settings',
];

export const threadKey = (id: string): string => `thread:${id}`;

export function fileItem(path: string): Item {
  const cut = path.lastIndexOf('/');

  return {
    kind: 'file',
    id: `file:${path}`,
    title: path.slice(cut + 1),
    icon: 'file',
    path,
    ...(cut > 0 ? {detail: path.slice(0, cut)} : {}),
  };
}

export function sections(
  source: Source,
  prefs: Prefs,
  {scope, query, showHidden = false, now = Date.now()}: View,
): Section[] {
  const q = normalize(query);
  const names = new Map(source.workspaces.map(w => [w.id, w.name]));
  const hidden = new Set(prefs.hidden);
  const pinned = new Set(prefs.pinned);
  const seen = new Set<string>();
  /** Titles more than one command has: those say where they're from. */
  const alike = new Set<string>();
  for (const {title} of source.commands)
    (seen.has(title) ? alike : seen).add(title);

  const command = (c: WerkCommand): Item => {
    const alias = prefs.aliases[c.id];
    const from = c.mod?.name ?? (alike.has(c.title) ? 'Werk' : undefined);

    return {
      kind: 'command',
      id: c.id,
      title: c.title,
      icon: commandIcon(c),
      command: c,
      ...(alias ? {alias} : {}),
      ...(from ? {detail: from} : {}),
    };
  };

  const thread = (t: Thread): Item => {
    const workspace = names.get(t.workspaceId);

    return {
      kind: 'thread',
      id: threadKey(t.id),
      title: t.title || 'New thread',
      icon: 'thread',
      thread: t,
      ...(workspace ? {detail: workspace} : {}),
    };
  };

  const shown = source.commands.filter(c => !hidden.has(c.id));
  const usable = shown.filter(c => !c.unavailable);
  const others = source.threads.filter(t => t.id !== source.current);
  const out: Section[] = [];

  const add = (name: string, items: Item[]) => {
    if (items.length) out.push({name, items});
  };

  const rank = <T>(
    all: readonly T[],
    item: (each: T) => Item,
    keywords: (each: T) => string,
  ) =>
    all
      .map((each, index) => {
        const made = item(each);
        const isCommand = made.kind === 'command';

        return {
          item: made,
          index,
          fit: match(q, made.title, {
            keywords: keywords(each),
            alias: isCommand ? made.alias : undefined,
            // Letters here and there find a command by its initials, and in long titles nearly anything.
            loose: isCommand,
          }),
          used: frecency(prefs, made.id, now),
          pinned: pinned.has(made.id),
          off: isCommand && Boolean(made.command.unavailable),
        };
      })
      .flatMap(each => (each.fit ? [{...each, fit: each.fit}] : []))
      .sort(
        (a, b) =>
          Number(a.off) - Number(b.off) ||
          b.fit[0] - a.fit[0] ||
          b.used - a.used ||
          Number(b.pinned) - Number(a.pinned) ||
          b.fit[1] - a.fit[1] ||
          a.index - b.index,
      );

  const rankCommands = (all: readonly WerkCommand[]) =>
    rank(
      all,
      command,
      c => `${c.keywords ?? ''} ${c.group} ${c.mod?.name ?? ''}`,
    );

  const hiddenOnes = () => {
    if (!showHidden || (scope !== 'all' && scope !== 'commands')) return;
    const all = source.commands.filter(c => hidden.has(c.id));
    add('Hidden', q ? rankCommands(all).map(r => r.item) : all.map(command));
  };

  if (q) {
    const found: (Section & {best: number})[] = [];

    const take = (
      name: string,
      only: Scope,
      ranked: ReturnType<typeof rank>,
      few: number,
    ) => {
      if (!ranked.length) return;
      // Where a word starts with it is what was meant; the rest are guesses, and leave the room to other sections.
      const meant = ranked.filter(r => r.fit[0] >= 4).length;
      const room = Math.min(few, Math.max(2, meant));
      const cut = scope === 'all' && ranked.length > room + 1;
      const items = ranked.slice(0, cut ? room : MANY).map(r => r.item);
      if (cut)
        items.push({
          kind: 'more',
          id: `more:${name}`,
          title: `All ${ranked.length} ${name.toLowerCase()}`,
          icon: 'more',
          scope: only,
        });
      found.push({
        name,
        items,
        best: ranked[0]?.off ? 0 : (ranked[0]?.fit[0] ?? 0),
      });
    };

    if (scope === 'all' || scope === 'commands')
      take('Commands', 'commands', rankCommands(shown), 5);

    if (scope === 'all' || scope === 'threads') {
      take(
        'Threads',
        'threads',
        rank(
          source.threads,
          thread,
          t => `${names.get(t.workspaceId) ?? ''} ${t.branch ?? ''}`,
        ),
        5,
      );

      // A workspace opens where it was last used; one without threads has nowhere to go to.
      const places = source.workspaces.flatMap(w => {
        const last = source.threads.find(t => t.workspaceId === w.id);

        return last ? [{w, last}] : [];
      });

      take(
        'Workspaces',
        'threads',
        rank(
          places,
          ({w, last}) => ({
            kind: 'workspace',
            id: `workspace:${w.id}`,
            title: w.name,
            icon: 'folder',
            thread: last,
            detail: last.title || 'New thread',
          }),
          () => '',
        ),
        3,
      );
    }

    for (const {name, items} of found.sort((a, b) => b.best - a.best))
      add(name, items);

    // They come a moment later, so they stand below: what Enter does mustn't change under the finger.
    if (scope === 'all' && source.files.length > 6)
      add('Files', [
        ...source.files.slice(0, 5).map(fileItem),
        {
          kind: 'more',
          id: 'more:Files',
          title: 'More files',
          icon: 'more',
          scope: 'files',
        },
      ]);
    else if (scope === 'all' || scope === 'files')
      add('Files', source.files.map(fileItem));

    hiddenOnes();

    const prompt = query.trim();
    if ((scope === 'all' || scope === 'threads') && prompt.length > 2)
      add('Start something new', [
        {
          kind: 'draft',
          id: 'draft',
          title: `New thread: “${prompt}”`,
          icon: 'draft',
          prompt,
        },
      ]);

    return out;
  }

  if (scope === 'files') {
    add('Changed files', source.files.map(fileItem));

    return out;
  }

  if (scope === 'threads') {
    const here = source.threads.find(t => t.id === source.current)?.workspaceId;
    const calm = others.filter(t => !t.waiting && !pinned.has(threadKey(t.id)));
    add('Needs you', others.filter(t => t.waiting).map(thread));
    add(
      'Pinned',
      others.filter(t => !t.waiting && pinned.has(threadKey(t.id))).map(thread),
    );

    add(
      names.get(here ?? '') ?? 'This workspace',
      calm
        .filter(t => t.workspaceId === here)
        .slice(0, MANY)
        // The heading says which workspace; the branch is what's left to tell.
        .map(t => ({...thread(t), detail: t.branch ?? ''})),
    );

    add(
      here ? 'Other workspaces' : 'Threads',
      calm
        .filter(t => t.workspaceId !== here)
        .slice(0, MANY)
        .map(thread),
    );

    return out;
  }

  const all = scope === 'all';
  const waiting = all ? others.filter(t => t.waiting).slice(0, 5) : [];
  add('Needs you', waiting.map(thread));

  const commandById = new Map(shown.map(c => [c.id, c]));
  const threadById = new Map(others.map(t => [threadKey(t.id), t]));
  add(
    'Pinned',
    prefs.pinned.flatMap(id => {
      const c = commandById.get(id);
      const t = all ? threadById.get(id) : undefined;

      return c ? [command(c)] : t && !waiting.includes(t) ? [thread(t)] : [];
    }),
  );

  if (all)
    add(
      'Recent threads',
      others
        .filter(t => !waiting.includes(t) && !pinned.has(threadKey(t.id)))
        .slice(0, 5)
        .map(thread),
    );

  const free = usable.filter(c => !pinned.has(c.id));
  const used = free
    .map(c => ({c, used: frecency(prefs, c.id, now)}))
    .filter(x => x.used > 0.05)
    .sort((a, b) => b.used - a.used)
    .map(x => x.c);

  const starters = STARTERS.flatMap(id => free.find(c => c.id === id) ?? []);
  const suggested = [...new Set([...used, ...starters])].slice(0, SUGGESTED);
  add('Suggested', suggested.map(command));

  // What can't run now is left out until it's searched for, where it says why.
  const groups = new Map<string, WerkCommand[]>();
  for (const c of free)
    if (!suggested.includes(c))
      groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  for (const [name, each] of groups) add(name, each.map(command));
  hiddenOnes();

  return out;
}
