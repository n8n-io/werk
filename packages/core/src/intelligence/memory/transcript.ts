import type {ModelMessage} from 'ai';

import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';
import {safeSlice} from '../../shared/text.ts';
import {marksOf, turnStarts} from './marks.ts';

/** Most characters of one tool input or result in the Observer's transcript; read_history has the rest. */
const MAX_PART = 4_000;

/** Host-injected context and system-reminder blocks stripped from user messages before the Observer reads them. */
const SYSTEM_BLOCKS = /<(context|system_reminder)>[\s\S]*?<\/\1>/g;

/** How each role is labelled in a transcript. */
const ROLE_LABEL: Record<ModelMessage['role'], string> = {
  [ROLE.system]: 'System',
  [ROLE.user]: 'User',
  [ROLE.assistant]: 'Agent',
  [ROLE.tool]: 'Tool',
};

/**
 * Messages as the Observer reads them: grouped by date, each user turn numbered (1-based, matching `read_history`),
 * each user message with the time it was sent, host-injected `<context>` / `<system_reminder>` blocks stripped, long
 * tool inputs and results clipped with their original character length (head+tail for results so errors and exit codes
 * at the end survive), and the agent's reasoning left out.
 */
export function formatTranscript(
  messages: readonly ModelMessage[],
  {turnOffset = 0}: {turnOffset?: number} = {},
): string {
  const blocks: string[] = [];
  const starts = new Set(turnStarts(messages));
  let turn = turnOffset;
  let lastDate: string | undefined;

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;
    const isTurnStart = starts.has(i);
    if (isTurnStart) turn++;
    const body = renderMessage(message, {
      maxPart: MAX_PART,
      reasoning: false,
      stripSystemBlocks: message.role === ROLE.user,
      headTailResults: true,
    });

    // Skip internal reminder-only user messages (e.g. empty-reply nudges) that have nothing left after stripping.
    if (!body && !isTurnStart) continue;

    const {at, app} = marksOf(message);
    let time = '';

    if (at !== undefined) {
      const {date, clock} = dateAndTime(at);
      if (date !== lastDate) blocks.push(`Date: ${date}`);
      lastDate = date;
      time = ` (${clock})`;
    }

    // The app's own wording (a commit or continue prompt) is not something the user said.
    const who =
      app && message.role === ROLE.user
        ? `App, for the user (${app})`
        : ROLE_LABEL[message.role];

    const turnTag = isTurnStart ? `[Turn ${turn}] ` : '';

    blocks.push(`**${turnTag}${who}${time}:**\n${body}`);
  }

  return blocks.join('\n\n');
}

function dateAndTime(at: number) {
  const d = new Date(at);

  return {
    date: d.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }),
    clock: d.toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit'}),
  };
}

interface RenderOptions {
  /** Clip tool inputs and results to this many characters. */
  maxPart?: number;
  /** Include the agent's reasoning. */
  reasoning?: boolean;
  /** Strip host-injected `<context>` and `<system_reminder>` blocks from text parts. */
  stripSystemBlocks?: boolean;
  /** Clip long tool results by keeping half from the head and half from the tail. */
  headTailResults?: boolean;
}

/** A message's content as plain text. */
export function renderMessage(
  message: ModelMessage,
  opts: RenderOptions = {},
): string {
  if (typeof message.content === 'string') {
    return opts.stripSystemBlocks
      ? stripSystem(message.content)
      : message.content;
  }

  return (message.content as Part[])
    .map(part => renderPart(part, opts))
    .filter(Boolean)
    .join('\n');
}

function stripSystem(text: string): string {
  SYSTEM_BLOCKS.lastIndex = 0;

  return text.replace(SYSTEM_BLOCKS, '').trim();
}

type Part = {type: string} & Record<string, unknown>;

export function renderPart(
  part: Part,
  {
    maxPart = Number.POSITIVE_INFINITY,
    reasoning = true,
    stripSystemBlocks = false,
    headTailResults = false,
  }: RenderOptions = {},
) {
  const clipHead = (s: string) =>
    s.length > maxPart
      ? `${safeSlice(s, 0, maxPart)}… [clipped, ${s.length} chars total]`
      : s;

  const clipResult = (s: string) => {
    if (s.length <= maxPart) return s;
    if (!headTailResults) return clipHead(s);
    const head = Math.floor(maxPart / 2);
    const tail = maxPart - head;

    return `${safeSlice(s, 0, head)}\n… [clipped, ${s.length} chars total] …\n${safeSlice(s, -tail)}`;
  };

  switch (part.type) {
    case PART.text: {
      const text = String(part.text ?? '');

      return stripSystemBlocks ? stripSystem(text) : text;
    }

    case PART.reasoning:
      return reasoning ? String(part.text ?? '') : '';
    case PART.toolCall:
      return `Tool call ${part.toolName} (${part.toolCallId}): ${clipHead(JSON.stringify(part.input))}`;
    case PART.toolResult:
      return `Result of ${part.toolName} (${part.toolCallId}): ${clipResult(resultText(part.output))}`;
    case PART.image:
      return '[image]';
    case PART.file:
      return typeof part.filename === 'string'
        ? `[file: ${part.filename}]`
        : '[file]';
    default:
      return `[${part.type}]`;
  }
}

export function resultText(output: unknown): string {
  const out = output as
    | {type?: string; value?: unknown; reason?: string}
    | undefined;

  switch (out?.type) {
    case OUTPUT.text:
    case OUTPUT.errorText:
      return String(out.value);
    case OUTPUT.executionDenied:
      return `Denied: ${out.reason ?? ''}`;
    case OUTPUT.content:
      return (out.value as {type: string; text?: string}[])
        .map(item => (item.type === PART.text ? (item.text ?? '') : '[image]'))
        .join('\n');
    default:
      return JSON.stringify(out?.value ?? out) ?? '';
  }
}
