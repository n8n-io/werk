import {
  MAX_MEMORY_DETAILS,
  type MemoryDetail,
  type MemoryEntry,
  memorySourceKind,
} from '@n8n-werk/protocol';

/**
 * Long-term memory as the model sees it: entries rendered in the Agent Memory Repo's one-line style. The store holds
 * the records; this is only their view in the prompt.
 */

/** 2,000 characters each for user and workspace memory; 4,000 for the named project. */
export const MEMORY_CONTEXT_CHARS = 8000;

/**
 * How many entries of a topic the context lists; the rest are a topic away, so memory stays a short index as it grows.
 */
const TOPIC_PREVIEW = 2;

export interface MemorySection {
  /** Heading for the entries, e.g. "Yours" or "github.com/acme/api". */
  title: string;
  entries: readonly MemoryEntry[];
  /** One list without topic headings, as a named project's memory is kept. */
  flat?: boolean;
}

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

const fileNote = (e: MemoryEntry) =>
  e.artifact ? ` (file: ${e.artifact.name})` : '';

/** The store records the writer. A citation is only the source the writer gave. */
export function memoryAttribution(e: MemoryEntry): string {
  const actor = e.writer?.actor;
  let writer = '';
  if (actor === 'user') writer = 'user';
  if (actor?.startsWith('thread:')) writer = 'agent';
  if (actor?.startsWith('dream:')) writer = 'dream';
  const source = e.writer?.cited ?? memorySourceKind(e.evidence?.from);

  return [
    writer,
    source !== 'other' && `cites ${source}`,
    e.confidence === 'inferred' && 'inferred',
  ]
    .filter(Boolean)
    .join(', ');
}

/** An entry's saved file in full, fenced, for when the entry is read rather than listed. */
function memoryArtifact(e: MemoryEntry): string {
  if (!e.artifact) return '';
  const fence = e.artifact.body.includes('```') ? '~~~~' : '```';
  const lang = e.artifact.name.split('.').pop() ?? '';

  return `${fence}${lang} ${e.artifact.name}\n${e.artifact.body.replace(/\n$/, '')}\n${fence}`;
}

/**
 * One entry as a line: its summary, its exact details, then where it came from. With `full`, a saved file follows in
 * full; else only its name.
 */
export function memoryLine(e: MemoryEntry, full = false): string {
  const meta = [
    `id: ${e.id}`,
    `source: ${e.source}`,
    `added: ${day(e.createdAt)}`,
    memoryAttribution(e),
  ]
    .filter(Boolean)
    .join('; ');

  const details = e.details?.length
    ? ` {${e.details.map(d => `${d.key}: ${d.value.replace(/\s+/g, ' ')}`).join('; ')}}`
    : '';

  const line = `- ${e.text.replace(/\s+/g, ' ')}${details}${fileNote(e)} [${meta}]`;

  return full && e.artifact ? `${line}\n${memoryArtifact(e)}` : line;
}

/** Keep the writer and id together in the short index. */
function memoryIndexLine(e: MemoryEntry): string {
  return `- ${e.text.replace(/\s+/g, ' ')}${fileNote(e)} [${memoryAttribution(e) || 'id:'} ${e.id}]`;
}

const isGoal = (e: MemoryEntry, now: number) =>
  e.kind === 'goal' && (!e.expires || e.expires > now);

const goalsHeading = '## Current goals';

function omission(count: number) {
  return count
    ? `(${count} more ${count === 1 ? 'entry' : 'entries'}: use memory(action: "search"))`
    : '';
}

/** Keep each section's entries together even when it borrows space from another. */
function renderSection(section: MemorySection, budget: number, now: number) {
  // A notice can cost more than the last few facts. Try the facts alone first.
  const full = fitSection(section, budget, now, false);

  return full.left ? fitSection(section, budget, now, true) : full;
}

function fitSection(
  section: MemorySection,
  budget: number,
  now: number,
  notify: boolean,
) {
  const entries = section.entries.filter(
    e => e.kind !== 'goal' || isGoal(e, now),
  );

  const heading = `## ${section.title}`;
  const goals: string[] = [];
  const lines: string[] = [];
  let left = entries.length;
  let used = 0;
  let priorityOverflow = false;

  // Count a leading newline per line, including headings and any omission notice.
  const footer = (count: number) =>
    notify && count ? 1 + omission(count).length : 0;

  function add(line: string, goal = false) {
    const cost =
      line.length + 1 + (goal && !goals.length ? goalsHeading.length + 1 : 0);

    const title = lines.length || !goal || left > 1 ? heading.length + 1 : 0;
    if (used + cost + title + footer(left - 1) > budget) return false;
    (goal ? goals : lines).push(line);
    used += cost;
    left--;

    return true;
  }

  const facts = entries.filter(e => e.kind !== 'goal');
  for (const e of entries)
    if (e.kind === 'goal' && !add(memoryIndexLine(e), true))
      priorityOverflow = true;
  for (const e of [
    ...facts.filter(e => e.pinned),
    ...facts.filter(e => !e.pinned && e.core),
  ])
    if (!add(memoryLine(e))) priorityOverflow = true;

  const topics = new Map<string, MemoryEntry[]>();

  for (const e of facts) {
    if (e.pinned || e.core) continue;
    if (section.flat) add(memoryIndexLine(e));
    else topics.set(e.topic, [...(topics.get(e.topic) ?? []), e]);
  }

  for (const [topic, group] of topics) {
    let shown = 0;

    for (const e of group.slice(0, TOPIC_PREVIEW)) {
      const prefix = shown ? '' : `### ${topic}\n`;
      if (add(prefix + memoryIndexLine(e))) shown++;
    }

    if (shown && shown < group.length) {
      const note = `- (${group.length - shown} more: open topic ${topic})`;

      if (
        used + heading.length + 1 + note.length + 1 + footer(left) <=
        budget
      ) {
        lines.push(note);
        used += note.length + 1;
      }
    }
  }

  if (notify && left && used + heading.length + 1 + footer(left) <= budget) {
    lines.push(omission(left));
    used += footer(left);
  }

  if (lines.length) {
    lines.unshift(heading);
    used += heading.length + 1;
  }

  return {goals, lines, used, left, priorityOverflow};
}

/** Reserve user/project/workspace shares first, then lend unused space to overflowing sections. */
export function renderMemory(
  sections: readonly MemorySection[],
  maxChars = MEMORY_CONTEXT_CHARS,
  now = Date.now(),
): string {
  if (!(maxChars > 0)) return '';
  const active = sections.filter(s => s.entries.length);
  const scopes = active.map(s => {
    if (s.flat) return 'project';

    return s.entries[0]?.scope.kind === 'user' ? 'user' : 'workspace';
  });

  // Additional workspace scopes (e.g. a repo and its local checkout) share one reservation.
  const parts = active.map((section, i) => {
    const scope = scopes[i];
    const share = scope === 'project' ? 0.5 : 0.25;
    const budget = Math.floor(
      (maxChars * share) / scopes.filter(s => s === scope).length,
    );

    return {section, result: renderSection(section, budget, now)};
  });

  // The first line doesn't need its leading newline.
  let spare = maxChars + 1 - parts.reduce((sum, p) => sum + p.result.used, 0);
  const overflow = parts
    .filter(p => p.result.left)
    .sort(
      (a, b) =>
        Number(b.result.priorityOverflow) - Number(a.result.priorityOverflow),
    );

  for (const part of overflow) {
    if (spare <= 0) break;
    const budget = part.result.used + spare;
    part.result = renderSection(part.section, budget, now);
    spare = budget - part.result.used;
  }

  const goals = parts.flatMap(p => p.result.goals);

  return [
    ...(goals.length ? [goalsHeading, ...goals] : []),
    ...parts.flatMap(p => p.result.lines),
  ].join('\n');
}

/** A fact the Observer thinks is worth keeping beyond its thread. */
export interface DurableCandidate {
  /** `user` for the user's own preferences and habits, anywhere; `project` for facts about this codebase. */
  scope: 'user' | 'workspace';
  text: string;
  /**
   * The user said it in their own messages. A fact about the user without it is a hint (how they corrected the agent,
   * what they chose): the memory watch keeps it as evidence, and it only becomes memory when other conversations
   * show it too.
   */
  userSaid?: boolean;
  /** Where the agent read it, so it can be checked again: `file:<path>`, `command:<cmd>`, `mcp:…` or `web:…`. */
  from?: string;
  /** The exact values behind the summary (paths, commands, ids, versions). */
  details?: MemoryDetail[];
}

/** A place a source may say it read a fact from; `user` is said with `[said]` instead. */
export function durableFrom(raw: string | undefined): string | undefined {
  const from = raw?.trim().slice(0, 300);
  if (!from) return undefined;
  const kind = memorySourceKind(from);

  return kind === 'file' ||
    kind === 'command' ||
    kind === 'mcp' ||
    kind === 'web'
    ? from
    : undefined;
}

/** Key/value details, deduplicated by key and trimmed to what memory accepts; pairs missing either half are left out. */
export function durableDetails(
  pairs: readonly {key: string; value: string}[],
): MemoryDetail[] {
  const byKey = new Map<string, MemoryDetail>();

  for (const p of pairs) {
    const key = p.key.trim().slice(0, 40);
    const value = p.value.trim().slice(0, 200);
    if (key && value) byKey.set(key, {key, value});
  }

  return [...byKey.values()].slice(0, MAX_MEMORY_DETAILS);
}

const DETAILS_TAIL = /\s*\{([^{}]*)\}\s*$/;
const FROM_TAIL = /\s*\(from:\s*([^()]+)\)\s*$/i;

/**
 * The Observer's `<durable>` lines: `- [user|project] [said] text (from: file:path) {key: value; key: value}`. The
 * scope tag defaults to project; `[said]` marks the user's own words; the source and details are optional, in either
 * order, at the end.
 */
export function parseDurable(section: string | undefined): DurableCandidate[] {
  if (!section) return [];

  return section.split('\n').flatMap(raw => {
    let line = raw.replace(/^\s*[-*]\s*/, '').trim();
    if (!line || /^\(?none\)?\.?$/i.test(line)) return [];
    const tagged = /^\[(user|workspace|project)\]\s*/i.exec(line);
    if (tagged) line = line.slice(tagged[0].length);
    const said = /^\[said\]\s*/i.exec(line);
    if (said) line = line.slice(said[0].length);

    let from: string | undefined;
    let details: MemoryDetail[] = [];

    for (let i = 0; i < 2; i++) {
      const d = DETAILS_TAIL.exec(line);

      if (d) {
        details = durableDetails(
          d[1]!.split(';').map(pair => {
            const at = pair.indexOf(':');

            return at < 0
              ? {key: '', value: ''}
              : {key: pair.slice(0, at), value: pair.slice(at + 1)};
          }),
        );

        line = line.slice(0, d.index);
        continue;
      }

      const f = FROM_TAIL.exec(line);

      if (f) {
        from = durableFrom(f[1]);
        line = line.slice(0, f.index);
      }
    }

    const text = line.trim().slice(0, 500);
    if (!text) return [];

    return [
      {
        scope: (tagged?.[1]?.toLowerCase() === 'user'
          ? 'user'
          : 'workspace') as 'user' | 'workspace',
        text,
        ...(said && {userSaid: true}),
        ...(from && {from}),
        ...(details.length && {details}),
      },
    ];
  });
}
