import {copyFileSync, existsSync, mkdirSync, renameSync} from 'node:fs';
import {basename, join} from 'node:path';

import type {ApprovalPolicy} from '@n8n-werk/protocol';
import type {Bot, BotAccess, BotInput} from '@n8n-werk/protocol/host-api/bots';
import type {Schedule} from '@n8n-werk/protocol/host-api/schedule';

import {writeFileAtomic} from '../stores/durable-file';
import {readJsonFile} from '../stores/json-file';

/**
 * An automation as Loop saved it in `automations.json`, before bots took their place. Only read, once, to move each one
 * into a bot.
 */
export interface OldAutomation {
  id: string;
  name: string;
  prompt: string;
  workspaceId?: string;
  projectId?: string;
  policy: ApprovalPolicy;
  /** Null: every enabled app. */
  mcpServers?: string[] | null;
  attachments?: {id: string; name: string}[];
  schedule: Schedule;
  enabled: boolean;
}

interface OldFile {
  automations?: OldAutomation[];
}

/** What an automation's policy meant for its apps, now that a bot's apps have limits of their own. */
const ACCESS: Record<ApprovalPolicy, BotAccess> = {
  'read-only': 'read',
  ask: 'ask',
  // Nobody watched a run, so an automation that could act without asking keeps doing so in its apps.
  auto: 'auto',
  yolo: 'auto',
};

/** Where a moved automation's files go in its bot's folder, so its routine can point at them. */
const MOVED_FILES = 'files';

/**
 * The bot an automation becomes: named after it, with its prompt and schedule as its one routine, its project's folders
 * to work in, its apps (every enabled one, for an automation that had them all) and the same freedom to act.
 */
export function botFromAutomation(
  a: OldAutomation,
  workspace: {name: string; folders: string[]} | undefined,
  enabledApps: readonly string[],
): BotInput {
  const apps = a.mcpServers ?? [...enabledApps];
  const files = (a.attachments ?? []).map(
    f => `${MOVED_FILES}/${basename(f.name)}`,
  );

  const prompt = files.length
    ? `${a.prompt}\n\nFiles for this, in your folder: ${files.join(', ')}`
    : a.prompt;

  return {
    name: a.name.slice(0, 60),
    job: [
      `Took over the "${a.name}" automation${workspace ? `, which worked in ${workspace.name}` : ''}.`,
      'Its routine runs on the same schedule: each run is a fresh request. Do what it asks, then say in a line or two what you did and anything that needs the user.',
    ].join(' '),
    mcpServers: apps,
    access: Object.fromEntries(apps.map(app => [app, ACCESS[a.policy]])),
    rules: [],
    ...(workspace?.folders.length && {folders: workspace.folders}),
    policy: a.policy,
    routines: [{prompt, schedule: a.schedule, enabled: a.enabled}],
  };
}

export interface MoveDeps {
  dataDir: string;
  /** The automation's project, with its folders on this machine; undefined when it's gone. */
  workspaceOf(
    workspaceId: string,
  ): {name: string; folders: string[]} | undefined;
  enabledApps(): readonly string[];
  /** A bot's own folder. */
  botFolder(botId: string): string;
  saveBot(input: BotInput): Bot;
  now(): number;
}

/**
 * Turns the automations an older Loop saved into bots, once, at launch. `automations.json` is then renamed aside, so
 * nothing is lost and it never runs twice. One that fails to become a bot stays in the file and is tried again at the
 * next launch. Returns the bots made.
 */
export function moveAutomationsToBots(deps: MoveDeps): Bot[] {
  const file = join(deps.dataDir, 'automations.json');
  if (!existsSync(file)) return [];

  let broken = false;
  const data = readJsonFile<OldFile>(
    file,
    {},
    {
      parse: raw => {
        if (!raw || typeof raw !== 'object') throw new Error('Not an object.');

        return raw as OldFile;
      },
      onError: err => {
        console.warn('[bots] unreadable automations.json:', err);
        broken = true;
      },
    },
  );

  // Left where it is, so a file mid-write by another copy of the app isn't moved aside before it was read.
  if (broken) return [];

  const made: Bot[] = [];
  const left: OldAutomation[] = [];

  for (const a of data.automations ?? []) {
    let bot: Bot;

    try {
      bot = deps.saveBot(
        botFromAutomation(
          a,
          deps.workspaceOf(a.workspaceId ?? a.projectId ?? ''),
          deps.enabledApps(),
        ),
      );
    } catch (err) {
      console.error(`[bots] couldn't move automation "${a.name}":`, err);
      left.push(a);
      continue;
    }

    copyFiles(
      a,
      join(deps.dataDir, 'automations', a.id),
      deps.botFolder(bot.id),
    );

    made.push(bot);
  }

  renameSync(file, join(deps.dataDir, `automations.moved-${deps.now()}.json`));

  if (left.length)
    writeFileAtomic(file, JSON.stringify({automations: left}, null, 2));

  return made;
}

function copyFiles(a: OldAutomation, from: string, botDir: string) {
  if (!a.attachments?.length) return;
  const to = join(botDir, MOVED_FILES);
  mkdirSync(to, {recursive: true});

  for (const f of a.attachments) {
    const src = join(from, f.id);
    if (existsSync(src)) copyFileSync(src, join(to, basename(f.name)));
  }
}
