import path from 'node:path';

import type {ApprovalPolicy} from '@n8n-loop/protocol';
import type {ModelMessage} from 'ai';

import {describeJobs, type Job} from '../../execution/jobs.ts';
import type {WorkspaceView} from '../../execution/sandbox.ts';
import {type CatalogEntry, catalogContext} from './catalog.ts';
import {formatGitStatusSnapshot, scanGitStatus} from './git-status.ts';
import type {PromptSection} from './system-prompt.ts';

const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', '.cursorrules'];
const MAX_INSTRUCTIONS_CHARS = 20_000;
/** Changed files listed per folder in the git status snapshot. */
const MAX_STATUS_LINES = 40;

const TITLES = {
  environment: 'Environment',
  topLevel: 'Top-level entries',
  git: 'Git status',
  catalog: 'Tool catalog',
  instructions: 'Project instructions',
  jobs: 'Background commands',
} as const;

const INSTRUCTIONS_PREAMBLE =
  "These come from the project's own files. Follow them; where they conflict with the system prompt, they win.";

/**
 * One part of what the model is told about where it works. A snapshot is given once, at the start (the workspace's
 * layout, git status); the rest is given again, in a reminder, whenever it changes.
 */
export interface ContextSection {
  title: string;
  body: string;
  snapshot?: boolean;
  /** Which slice of the context panel it counts toward. */
  kind?: 'rules' | 'skills' | 'mcp';
}

/** What the model was last told, by section title, kept on the user message that told it. */
export type ContextState = Record<string, string>;

export interface ContextInputs {
  sandbox: WorkspaceView;
  policy: ApprovalPolicy;
  sections?: readonly PromptSection[];
  /** The tool catalog's namespaces; without them (e.g. for subagents) there's no catalog. */
  namespaces?: readonly CatalogEntry[];
  hasRunScript?: boolean;
  /** The thread's commands running in the background; listed so the agent always has their ids. */
  jobs?: readonly Job[];
}

/** The context as it stands. Snapshots are only gathered when asked for, since they take a moment (git). */
export async function buildContext(
  {
    sandbox,
    policy,
    sections = [],
    namespaces,
    hasRunScript,
    jobs = [],
  }: ContextInputs,
  {snapshots}: {snapshots: boolean},
): Promise<ContextSection[]> {
  const mounts = sandbox.mounts;
  const multi = mounts.length > 1;
  const folders = await Promise.all(
    mounts.map(async m => {
      const prefix = multi ? `${m.name}/` : '';
      const [entries, instructions, status] = await Promise.all([
        snapshots ? listTopLevel(sandbox, m.path) : '',
        readInstructions(sandbox, m.path, prefix),
        snapshots ? gitStatus(sandbox, m.path) : undefined,
      ]);

      return {prefix, entries, instructions, status};
    }),
  );

  const first = mounts[0]!;
  const workspace = multi
    ? [
        '- Workspace folders:',
        ...mounts.map(m => `  - ${m.name}/ (${m.path})`),
        `- Paths start with a folder name, e.g. ${first.name}/README.md. The workspace root itself only holds these folders.`,
        `- Shell commands run in ${first.name}/ unless you pass cwd.`,
      ].join('\n')
    : `- Workspace root: ${first.path}\n- All paths are relative to the workspace root.`;

  const environment = `${workspace}
- Platform: ${sandbox.platform.os} (${sandbox.platform.release}), shell commands run via ${sandbox.platform.shell}
- Sandbox: ${sandbox.description}
- Approval policy: ${policy}${policy === 'read-only' ? ' (file writes and non-read-only commands will be rejected)' : ''}
- Today's date: ${new Date().toLocaleDateString('en-US', {weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'})}`;

  const out: ContextSection[] = [
    {title: TITLES.environment, body: environment},
  ];

  if (snapshots) {
    const topLevel = multi
      ? folders.map(f => `## ${f.prefix}\n${f.entries}`).join('\n\n')
      : folders[0]!.entries;

    out.push({title: TITLES.topLevel, body: topLevel, snapshot: true});
    const repos = folders.filter(f => f.status !== undefined);

    if (repos.length) {
      const body = [
        "As it was when this conversation started; it doesn't update. Run git status for the current state.",
        ...repos.map(f => (multi ? `## ${f.prefix}\n${f.status}` : f.status!)),
      ].join('\n');

      out.push({title: TITLES.git, body, snapshot: true});
    }
  }

  const bodies = await Promise.all(
    sections.map(s => (s.refreshContext ? s.refreshContext() : s.context)),
  );

  sections.forEach((s, i) => {
    const body = bodies[i];
    if (!body) return;
    const kind =
      s.slot === 'skills' ? 'skills' : s.slot === 'mcp' ? 'mcp' : undefined;

    out.push({title: s.title, body, ...(kind ? {kind} : {})});
  });

  if (namespaces)
    out.push({
      title: TITLES.catalog,
      body: catalogContext(namespaces, hasRunScript),
      kind: 'mcp',
    });
  const instructions = folders
    .map(f => f.instructions)
    .filter(Boolean)
    .join('\n\n')
    .slice(0, MAX_INSTRUCTIONS_CHARS);

  if (instructions) {
    out.push({
      title: TITLES.instructions,
      body: `${INSTRUCTIONS_PREAMBLE}\n${instructions}`,
      kind: 'rules',
    });
  }

  if (jobs.length)
    out.push({
      title: TITLES.jobs,
      body: `Started by you and still running; wait with command_output, stop with command_stop.\n${describeJobs(jobs)}`,
    });

  return out;
}

const render = (s: {title: string; body: string}) => `# ${s.title}\n${s.body}`;

/** Put the workspace rules and catalog before file lists, Git status and running jobs. */
export function renderWorkspace(
  sections: readonly ContextSection[],
  ephemeral = false,
): {
  text: string;
  prefixChars: number;
} {
  const shared: string[] = [];
  const current: string[] = [];

  for (const section of sections) {
    // Independent ephemeral checkouts can differ in path, date and staged skills. Share only
    // project instructions and the tool catalog; keep reminder state intact.
    if (ephemeral && section.kind === 'rules') shared.unshift(render(section));
    else if (
      section.snapshot ||
      section.title === TITLES.jobs ||
      (ephemeral && section.title !== TITLES.catalog)
    )
      current.push(render(section));
    else shared.push(render(section));
  }

  const prefix = `<context>\n${shared.join('\n\n')}`;
  const text = `${[prefix, ...current].join('\n\n')}\n</context>`;

  return {text, prefixChars: ephemeral && !shared.length ? 0 : prefix.length};
}

/** Include all sections and snapshots in their original order. */
export function renderContext(sections: readonly ContextSection[]): string {
  return `<context>\n${sections.map(render).join('\n\n')}\n</context>`;
}

/** The context as last told, from its tracked sections; snapshots, which aren't tracked, are left out. */
export function renderState(state: ContextState): string {
  return renderContext(
    Object.entries(state).map(
      ([title, body]) => ({title, body}) as ContextSection,
    ),
  );
}

/**
 * What changed since `before`, plus any `notes` (e.g. files the user changed), as a block for the next user message,
 * or undefined when there's nothing to say. Snapshots are never given again.
 */
export function renderReminder(
  before: ContextState,
  sections: readonly ContextSection[],
  notes: readonly string[] = [],
): string | undefined {
  const now = stateOf(sections);
  const changed = sections.filter(
    s => !s.snapshot && before[s.title] !== s.body,
  );

  const removed = Object.keys(before).filter(title => !(title in now));
  const parts: string[] = [];

  if (changed.length || removed.length) {
    parts.push(
      'Changed since earlier in this conversation; this replaces what was said before.',
      ...changed.map(s => renderSectionDiff(before[s.title], s)),
      ...removed.map(title => render({title, body: 'No longer applies.'})),
    );
  }

  parts.push(...notes);

  return parts.length ? renderNotes(parts) : undefined;
}

/**
 * Renders a changed section: for bullet-list sections (`- ...`), emits only added/updated/removed items when that is
 * shorter than re-emitting the whole list; otherwise emits the full replacement section.
 */
function renderSectionDiff(
  prevBody: string | undefined,
  section: ContextSection,
): string {
  if (prevBody === undefined) return render(section);
  const prevLines = prevBody.split('\n').filter(Boolean);
  const nextLines = section.body.split('\n').filter(Boolean);

  if (
    prevLines.length === 0 ||
    nextLines.length === 0 ||
    !prevLines.every(l => l.startsWith('- ')) ||
    !nextLines.every(l => l.startsWith('- '))
  ) {
    return render(section);
  }

  const prevSet = new Set(prevLines);
  const nextSet = new Set(nextLines);
  const added = nextLines.filter(l => !prevSet.has(l));
  const removed = prevLines.filter(l => !nextSet.has(l));
  const addedKeys = new Set(added.map(bulletKey).filter(Boolean));
  const removedKeys = new Set(removed.map(bulletKey).filter(Boolean));

  const diffLines = [
    ...added.map(l => {
      const key = bulletKey(l);

      return key && removedKeys.has(key)
        ? `- updated: ${l.slice(2)}`
        : `- added: ${l.slice(2)}`;
    }),
    ...removed
      .filter(l => {
        const key = bulletKey(l);

        return !key || !addedKeys.has(key);
      })
      .map(l => `- removed: ${l.slice(2)}`),
  ];

  if (diffLines.length === 0 || diffLines.length >= nextLines.length) {
    return render(section);
  }

  return `# ${section.title} (changes only)\n${diffLines.join('\n')}`;
}

/** Extracts the leading item name from a `- name: ...` or `- name (...): ...` bullet for matching updates. */
function bulletKey(line: string): string | undefined {
  const rest = line.slice(2);
  const match = /^([^:(]+?)(?:\s*\(|:)/.exec(rest);

  return match?.[1]?.trim() || undefined;
}

/** Notes from Rokura, in the block the system prompt says to heed without mentioning. */
export function renderNotes(notes: readonly string[]): string {
  return `<system_reminder>\n${notes.join('\n\n')}\n</system_reminder>`;
}

/** The sections that are tracked for changes, by title. */
export function stateOf(sections: readonly ContextSection[]): ContextState {
  return Object.fromEntries(
    sections.filter(s => !s.snapshot).map(s => [s.title, s.body]),
  );
}

/**
 * Keep the full context in one text part for history. Save its prefix length so
 * request adapters can split it without parsing project files or user text.
 */
export function withContextState(
  message: ModelMessage,
  state: ContextState,
  full = false,
  prefixChars?: number,
): ModelMessage {
  const options = (message.providerOptions ?? {}) as Record<
    string,
    Record<string, unknown>
  >;

  return {
    ...message,
    providerOptions: {
      ...options,
      rokura: {
        ...options.rokura,
        context: state,
        ...(full ? {contextFull: true} : {}),
        ...(prefixChars ? {contextPrefixChars: prefixChars} : {}),
      },
    },
  } as ModelMessage;
}

/** Whether `message` told the whole context. Messages saved before the mark existed are told by how they start. */
export function toldFullContext(message: ModelMessage): boolean {
  const rokura = (
    message.providerOptions as {rokura?: Record<string, unknown>} | undefined
  )?.rokura;

  if (rokura?.contextFull === true) return true;
  if (rokura?.context === undefined || typeof message.content === 'string')
    return false;
  const first = message.content[0];

  return first?.type === 'text' && first.text.startsWith('<context>');
}

/** What the model was last told, from the newest message that told it; undefined when it was never told. */
export function announcedContext(
  messages: readonly ModelMessage[],
): ContextState | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'user') continue;
    const state = (
      m.providerOptions as {rokura?: {context?: unknown}} | undefined
    )?.rokura?.context;

    if (state && typeof state === 'object') return state as ContextState;
  }

  return undefined;
}

async function listTopLevel(
  sandbox: WorkspaceView,
  root: string,
): Promise<string> {
  const entries = await sandbox.readDir(root);

  return (
    entries
      .filter(e => e.name !== '.git' && e.name !== 'node_modules')
      .map(e => (e.dir ? `${e.name}/` : e.name))
      .sort()
      .slice(0, 100)
      .join('\n') || '(empty)'
  );
}

/**
 * The folder's branch and changed files, or undefined when it isn't in a git repository. Shares an in-flight git
 * status scan with `workspace-watch` on turn 1, collapsing untracked directories in JS to match normal output.
 */
async function gitStatus(
  sandbox: WorkspaceView,
  root: string,
): Promise<string | undefined> {
  const scan = await scanGitStatus(sandbox, root);
  if (!scan) return undefined;

  return formatGitStatusSnapshot(scan, MAX_STATUS_LINES);
}

async function readInstructions(
  sandbox: WorkspaceView,
  root: string,
  prefix: string,
): Promise<string> {
  const parts: string[] = [];

  for (const name of INSTRUCTION_FILES) {
    try {
      const text = await sandbox.readAbsolute(path.join(root, name));
      parts.push(`## ${prefix}${name}\n${text.trim()}`);
    } catch {}
  }

  return parts.join('\n\n');
}
