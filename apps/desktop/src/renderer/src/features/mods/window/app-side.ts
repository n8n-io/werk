/** Where the app and mods' window scripts meet: what the app offers them now, and what they added to it. */
import type {Question, QuestionAnswer} from '@n8n-werk/protocol';
import type {
  WerkCommand,
  WerkCommandResult,
  WerkQuestion,
  WerkRegion,
} from '@n8n-werk/protocol/host-api/window-mods';
import {useSyncExternalStore} from 'react';

import {type AskedQuestions, toAnswers, toWerkQuestion} from './questions';

/** A row of the command palette, as much of it as this needs. */
export interface CommandRow {
  id: string;
  label: string;
  keywords?: string;
  shortcut?: string;
  unavailable?: string;
  searchOnly?: boolean;
  items?: unknown;
  run?: () => unknown;
}

/** What `App` offers, as it is now. */
export interface WindowModApp {
  /** Every row of the palette: the one list of what can be run. */
  rows(): CommandRow[];
  /** Opens the app's own palette at a row that has a list under it. */
  openRow(id: string): void;
  focus(region: WerkRegion): boolean;
  /** Sends the user's answers to a question the agent asked. */
  answer(
    id: string,
    questions: Question[],
    answers: (QuestionAnswer | null)[],
  ): Promise<void>;
}

/** A command a mod registered. */
export interface WindowCommand {
  modId: string;
  modName: string;
  /** Within the mod. */
  id: string;
  title: string;
  keywords?: string;
  run(): void;
}

const IDLE: WindowModApp = {
  rows: () => [],
  openRow: () => {},
  focus: () => false,
  answer: async () => {},
};

let app = IDLE;

/** Called on every render of `App`, so what mods ask is answered from what's on screen. */
export function provideApp(next: WindowModApp): void {
  app = next;
}

export const currentApp = (): WindowModApp => app;

// ---- Commands ----

export const windowCommandId = (c: Pick<WindowCommand, 'modId' | 'id'>) =>
  `mod:${c.modId}/${c.id}`;

let commands: readonly WindowCommand[] = [];
const commandListeners = new Set<() => void>();

function setCommands(next: readonly WindowCommand[]) {
  commands = next;
  for (const listener of commandListeners) listener();
}

/** Adds a mod's command, in place of one with its id. */
export function addWindowCommand(command: WindowCommand): () => void {
  const id = windowCommandId(command);
  setCommands([...commands.filter(c => windowCommandId(c) !== id), command]);

  return () => {
    if (commands.includes(command))
      setCommands(commands.filter(c => c !== command));
  };
}

export const useWindowCommands = (): readonly WindowCommand[] =>
  useSyncExternalStore(
    listener => {
      commandListeners.add(listener);

      return () => commandListeners.delete(listener);
    },
    () => commands,
  );

/** The palette's top level, as mods see it. */
export const listCommands = (): WerkCommand[] =>
  app
    .rows()
    .filter(row => !row.searchOnly && (row.run || row.items))
    .map(row => ({
      id: row.id,
      title: row.label,
      ...(row.keywords ? {keywords: row.keywords} : {}),
      ...(row.shortcut ? {shortcut: row.shortcut} : {}),
      ...(row.unavailable ? {unavailable: row.unavailable} : {}),
    }));

export function runCommand(id: string): WerkCommandResult {
  const row = app.rows().find(r => r.id === id);
  if (!row) return {ok: false, reason: `There is no command "${id}" here.`};
  if (row.unavailable) return {ok: false, reason: row.unavailable};

  if (row.items) {
    app.openRow(row.id);

    return {ok: true};
  }

  try {
    // One of the app's actions says false when it didn't go ahead after all.
    if (row.run?.() === false)
      return {ok: false, reason: `“${row.label}” isn't possible now.`};
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  return {ok: true};
}

/**
 * A mod's command as run from the palette, which then gives the keyboard back to where it was: `finalFocus` keeps it
 * where the command put it, if it did.
 */
export function windowCommandRun(command: WindowCommand) {
  let moved: HTMLElement | undefined;

  return {
    run: () => {
      command.run();
      const at = document.activeElement;
      moved =
        at instanceof HTMLElement &&
        at !== document.body &&
        !at.closest('[data-command-palette]')
          ? at
          : undefined;
    },
    finalFocus: () => (moved?.isConnected ? moved : undefined),
  };
}

// ---- Palette ----

const palettes: (() => boolean)[] = [];

/** `open` is asked before the app's own palette opens, the newest one; false when it doesn't open after all. */
export function replacePalette(open: () => boolean): () => void {
  palettes.push(open);

  return () => {
    const at = palettes.indexOf(open);
    if (at >= 0) palettes.splice(at, 1);
  };
}

/** Opens a mod's palette in place of the app's; false when there is none, or it wouldn't. */
export function openReplacement(): boolean {
  try {
    return palettes.at(-1)?.() ?? false;
  } catch (err) {
    console.error('A mod failed to open its palette:', err);

    return false;
  }
}

// ---- Questions ----

let asked: readonly AskedQuestions[] = [];
let questions: readonly WerkQuestion[] = [];
const questionListeners = new Set<(q: WerkQuestion[]) => void>();
/** Those whose answer is on its way, so a second press doesn't send another. */
const answering = new Set<string>();

/** What the agent asks in the thread on screen now. */
export function setAsked(
  thread: string,
  next: readonly AskedQuestions[],
): void {
  if (!next.length && !asked.length) return;
  asked = next;
  questions = next.map(a => toWerkQuestion(a, thread));
  for (const id of answering)
    if (!next.some(a => a.id === id)) answering.delete(id);
  for (const listener of questionListeners) listener([...questions]);
}

export function watchQuestions(
  listener: (q: WerkQuestion[]) => void,
): () => void {
  questionListeners.add(listener);
  listener([...questions]);

  return () => questionListeners.delete(listener);
}

/** Sends a mod's answer; false when the question isn't there any more or the answers don't fit it. */
export function answerQuestion(
  id: string,
  given: Record<string, string | string[]>,
): boolean {
  const card = asked.find(a => a.id === id);
  if (!card || answering.has(id)) return false;
  const answers = toAnswers(card.questions, given);
  if (!answers) return false;
  answering.add(id);
  app.answer(id, card.questions, answers).catch(() => {
    // The app's own card is still there to answer on.
    answering.delete(id);
  });

  return true;
}
