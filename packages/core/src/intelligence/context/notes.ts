import type {Observation, RecalledEntry} from '@n8n-werk/protocol';
import type {
  ModelMessage,
  ToolModelMessage,
  ToolResultPart,
  UserModelMessage,
} from 'ai';

import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';
import type {ToolResultMeta} from '../../shared/tool-result.ts';
import {renderNotes} from './context-block.ts';

/**
 * Notes are what the model is told once, when something happens (the workspace changed, the window is filling up),
 * as opposed to the context's sections, which are facts kept up to date (see context-block.ts). Each kind of note is
 * a source; a ledger asks the sources at a turn's start and between steps, and records what was told in the history,
 * so a resumed session knows what's been said and doesn't say it again.
 */

/** When notes are given: at the start of a turn, before a step's calls run (pre-action), or between steps on tool results. */
export type NoteMoment = 'turn' | 'step' | 'pre-step';

/** A tool call of the step that just ended, for sources that react to what the agent did. */
export interface NoteCall {
  tool: string;
  input: unknown;
  /** False when the call ended in an error or was denied; omitted when not tracked. */
  ok?: boolean;
  meta?: ToolResultMeta;
}

/**
 * What the moment is about: the user's message at a turn's start, the calls just made between steps. `text` is only
 * what the user wrote: a message the app wrote for them (continue, retry) has none.
 */
export interface NoteSubject {
  text?: string;
  calls?: readonly NoteCall[];
}

interface NoteCheck extends NoteSubject {
  moment: NoteMoment;
  /** The step that just ended, between steps. */
  step?: number;
  /** The key this source last told, in this thread; undefined when it never told anything. */
  last?: string;
}

interface Note {
  /** What was told, recorded for the next check's `last`; e.g. the threshold a warning was given for. */
  key: string;
  text: string;
  /** Long-term memory entries the note brings up, so the thread can show which were used. */
  recalled?: RecalledEntry[];
}

export interface NoteSource {
  /** Names the source in the history's record; keep it stable. */
  id: string;
  /** When it's asked. */
  at: readonly NoteMoment[];
  /**
   * Its notes are also given alongside the whole context (a thread's first message, or after a resume), where other
   * sources' notes are left out because the context already says all they would.
   */
  withContext?: boolean;
  check(check: NoteCheck): Note | undefined | Promise<Note | undefined>;
}

/** The last key each source told, by source id. */
export type Told = Record<string, string>;

export class NoteLedger {
  constructor(private readonly sources: readonly NoteSource[]) {}

  /**
   * The notes due at `moment`, in the sources' order, and what's been told once they are. `told` is the record as of
   * now, from `toldIn`. With `whole`, the whole context is being given: every source is still asked (so each can
   * mark where the turn starts), but only those marked `withContext` have their notes kept.
   */
  async collect(
    moment: NoteMoment,
    told: Told,
    step?: number,
    subject: NoteSubject = {},
    whole = false,
  ): Promise<{notes: string[]; told: Told; recalled: RecalledEntry[]}> {
    const due = this.sources.filter(s => s.at.includes(moment));
    const notes = await Promise.all(
      due.map(s =>
        Promise.resolve(
          s.check({
            moment,
            ...subject,
            ...(step === undefined ? {} : {step}),
            ...(s.id in told ? {last: told[s.id]} : {}),
          }),
        ).catch(() => undefined),
      ),
    );

    const next = {...told};
    const texts: string[] = [];
    const recalled: RecalledEntry[] = [];

    notes.forEach((note, i) => {
      if (!note || (whole && !due[i]!.withContext)) return;
      next[due[i]!.id] = note.key;
      texts.push(note.text);
      recalled.push(...(note.recalled ?? []));
    });

    return {notes: texts, told: next, recalled};
  }
}

type Options = Record<string, Record<string, unknown>>;

/** The record of what's been told, from the newest message that carries one; empty when none does. */
export function toldIn(messages: readonly ModelMessage[]): Told {
  for (let i = messages.length - 1; i >= 0; i--) {
    const told = (messages[i]!.providerOptions as Options | undefined)?.rokura
      ?.told;

    if (told && typeof told === 'object') return told as Told;
  }

  return {};
}

/** Marks `message` as carrying the record of what's been told. */
export function withTold(message: ModelMessage, told: Told): ModelMessage {
  const options = (message.providerOptions ?? {}) as Options;

  return {
    ...message,
    providerOptions: {...options, rokura: {...options.rokura, told}},
  } as ModelMessage;
}

/**
 * Notes between steps ride on the step's results rather than in a message of their own, which would read as a new
 * turn: added to the last result they can go with, a text output or a refusal's reason.
 */
export function appendToResults(
  results: ToolResultPart[],
  notes: readonly string[],
): void {
  if (!notes.length) return;
  const text = renderNotes(notes);

  for (let i = results.length - 1; i >= 0; i--) {
    const part = results[i]!;
    const out = part.output;

    if (out.type === OUTPUT.text || out.type === OUTPUT.errorText) {
      results[i] = {
        ...part,
        output: {...out, value: `${out.value}\n\n${text}`},
      };

      return;
    }

    if (out.type === OUTPUT.content) {
      results[i] = {
        ...part,
        output: {...out, value: [...out.value, {type: PART.text, text}]},
      };

      return;
    }

    if (out.type === OUTPUT.executionDenied) {
      results[i] = {
        ...part,
        output: {...out, reason: `${out.reason ?? ''}\n\n${text}`},
      };

      return;
    }
  }
}

/** `message`, the last one the model gets before its next call, with notes at its end. */
export function withNotes(
  message: ToolModelMessage | UserModelMessage,
  notes: readonly string[],
): ModelMessage {
  if (message.role === ROLE.tool) {
    const results = message.content.filter(p => p.type === PART.toolResult);
    appendToResults(results, notes);

    return {...message, content: results};
  }

  const content =
    typeof message.content === 'string'
      ? [{type: PART.text, text: message.content}]
      : message.content;

  return {
    ...message,
    content: [...content, {type: PART.text, text: renderNotes(notes)}],
  };
}

/** Shares of the context window that warn the agent, highest first. */
const CONTEXT_WARNINGS = [0.95, 0.8];

/** How far below the compaction share the agent is told compaction is coming. */
const COMPACTION_NOTICE_LEAD = 0.1;

/**
 * A note when the conversation takes most of the context window. A session that compacts on its own (`compactAt`)
 * is told once before each compaction that it's coming and to carry on; `compactions` changes with each one. Without
 * compaction, it's warned once per threshold in a thread, and told to wrap up when nearly full.
 */
export function contextWindowNotes(
  measure: () => {
    tokens: number;
    window: number | undefined;
    compactAt?: number;
    compactions?: number;
  },
): NoteSource {
  return {
    id: 'context-window',
    at: ['turn', 'step'],
    check({last}) {
      const {tokens, window, compactAt, compactions = 0} = measure();
      if (!window || tokens <= 0) return undefined;
      const share = tokens / window;

      if (compactAt !== undefined) {
        const key = `compact:${compactions}`;
        if (share < compactAt - COMPACTION_NOTICE_LEAD || last === key)
          return undefined;

        const pct = Math.round(compactAt * 100);
        const when =
          share >= compactAt
            ? 'Older history is about to be compacted automatically into notes'
            : `At ${pct}%, older history will be compacted automatically into notes`;

        return {
          key,
          text: `The conversation now takes ${Math.round(share * 100)}% of the model's context window (${tokens} of ${window} tokens). ${when} and this turn carries on from them. Keep working as normal: don't wrap up or suggest a new thread because of the context window. Keep what you read focused (fs.search, fs.read with offset and limit inside run_script, no large outputs) so the space lasts.`,
        };
      }

      const threshold = CONTEXT_WARNINGS.find(t => share >= t);
      if (threshold === undefined || threshold <= Number(last ?? 0))
        return undefined;
      const used = `${Math.round(share * 100)}% of the model's context window (${tokens} of ${window} tokens)`;

      return {
        key: String(threshold),
        text:
          threshold >= 0.95
            ? `The conversation now takes ${used} and is nearly full. Wrap up now: finish the step you're on, then report what's done and what remains, and suggest continuing in a new thread.`
            : `The conversation now takes ${used}. Keep what you read focused (fs.search, fs.read with offset and limit inside run_script, no large outputs), and if a lot of work remains, tell the user it may be better to continue in a new thread.`,
      };
    },
  };
}

/**
 * After a resume, the observations stand in for the conversation they cover: given at the start of the view (see
 * memory/view.ts) rather than as things happen, but in the same block and the same voice as the other notes.
 * `changed` names the files the observations rely on that changed since they were written.
 */
export function memoryNotes(
  {
    observations,
    currentTask,
    suggestedResponse,
    workingSet,
    compactionOnly,
  }: Observation & {compactionOnly?: boolean},
  changed: readonly string[],
  midTurn: boolean,
  codingLedger?: string,
): string[] {
  return [
    'The following observations block contains your memory of earlier parts of this current conversation. Everything recorded here (including file paths, ids and tool results) came from this conversation and is available for you to reuse.',
    `<observations>\n${observations}\n</observations>`,
    "When observations conflict, the newer one supersedes the older. What the user said is authoritative; what you only proposed isn't a fact unless the user adopted it; what you did (edited a file, ran a command) is a record of what happened." +
      (compactionOnly
        ? ''
        : ' Use history.* inside run_script (history.search / history.list / history.read) to see a turn or tool result in full when you need details the observations left out.'),
    ...(codingLedger
      ? [
          `File and command ledger from the compacted history (deterministic record of model-visible tool calls; verify current file state on disk if needed):\n<coding-ledger>\n${codingLedger}\n</coding-ledger>`,
        ]
      : []),
    ...(workingSet
      ? [
          `The plan you are carrying out and the commands found to work, as of the observations:\n<working-set>\n${workingSet}\n</working-set>`,
        ]
      : []),
    ...(currentTask ? [`<current-task>\n${currentTask}\n</current-task>`] : []),
    ...(suggestedResponse
      ? [`<suggested-response>\n${suggestedResponse}\n</suggested-response>`]
      : []),
    ...(changed.length
      ? [
          `These files changed since the observations were written; read them again before relying on what the observations say about them: ${changed.join(', ')}`,
        ]
      : []),
    midTurn
      ? "You were partway through the user's request below when these observations were written; they cover your work on it so far. Carry on from where they end, without redoing what's done. Don't mention memory, observations or missing messages."
      : "Continue naturally with the conversation and respond to the latest message, which takes priority. Don't mention memory, observations or missing messages.",
  ];
}

/** Model calls left in a turn when the agent is told to wrap up. */
const STEPS_WARNING = 5;

/** A warning when the turn is about to run out of model calls. */
export function stepBudgetNotes(maxSteps: number): NoteSource {
  return {
    id: 'step-budget',
    at: ['step'],
    check({step = 0}) {
      const left = maxSteps - (step + 1);

      if (maxSteps < 10 && left === 1) {
        return {
          key: '1',
          text: 'This is the last model call. Reply now without more tools. Use only evidence already gathered and say what you could not verify.',
        };
      }

      if (left !== STEPS_WARNING || maxSteps < 10) return undefined;

      return {
        key: String(left),
        text: `Only ${left} model calls are left in this turn. Wrap up: finish what you're doing and report what's done and what remains, so the user can continue.`,
      };
    },
  };
}
