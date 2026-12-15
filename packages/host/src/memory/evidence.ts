import {createHash} from 'node:crypto';

import type {ThreadHistoryReader} from '@n8n-loop/core';
import type {CoreEvent} from '@n8n-loop/protocol';
import {z} from 'zod';

import {passageUser, startsTurn} from '../data/pg/search-text';
import type {History} from '../stores/workspace/types';

// Unlike current-task policy, passage retrieval can disclose any earlier turn.
// Validate the entire live user stream, not merely the last turn's origin.
export function ordinaryStream(
  events: readonly CoreEvent[],
  history?: Readonly<History>,
): boolean {
  const prompts = events.filter(
    e => e.type === 'turn.started' || e.type === 'turn.steered',
  );

  if (
    prompts[0]?.type !== 'turn.started' ||
    prompts.some(e => e.intent !== undefined)
  )
    return false;
  if (!history) return true;
  const users = history.filter(m => m.role === 'user');

  return (
    prompts.length === users.length &&
    prompts.every((e, i) => {
      const m = users[i];

      return (
        m &&
        passageUser(m)?.text === e.text &&
        startsTurn(m) === (e.type === 'turn.started')
      );
    })
  );
}

interface EvidenceScope {
  thread(id: string):
    | {
        projectId: string;
        reviewOf?: unknown;
        privateTo?: unknown;
        startedBy?: unknown;
      }
    | undefined;
  project(id: string): {memoryOff?: boolean} | undefined;
}

/** Only ordinary threads within a live, memory-enabled project can share quotes. */
export function canReadEvidence(
  store: EvidenceScope,
  bots:
    | {ofProject(id: string): unknown; ofThread(id: string): unknown}
    | undefined,
  caller: string,
  source: string,
): boolean {
  const from = store.thread(caller);
  const to = store.thread(source);
  if (!from || !to || from.projectId !== to.projectId) return false;
  const project = store.project(from.projectId);

  return Boolean(
    project &&
    !project.memoryOff &&
    !from.reviewOf &&
    !to.reviewOf &&
    !from.privateTo &&
    !to.privateTo &&
    !from.startedBy &&
    !to.startedBy &&
    bots &&
    !bots.ofProject(from.projectId) &&
    !bots.ofThread(caller) &&
    !bots.ofThread(source),
  );
}

/** Indices within a turn are zero-based, offsets are UTF-16, end exclusive. */
interface Location {
  threadId: string;
  turn: number;
  message: number;
  part: number;
  start: number;
  end: number;
}

export interface EvidenceRef extends Location {
  digest: string;
  toolCallId?: string;
}

export function textPart(
  entry: History[number],
  part: number,
): {text: string; toolCallId?: string} | null {
  if (entry.role === 'system') return null;

  if (entry.role === 'user') {
    const original = passageUser(entry);

    return original?.part === part &&
      !/<(context|system_reminder)>/.test(original.text)
      ? {text: original.text}
      : null;
  }

  const content = entry.content;
  if (typeof content === 'string') return part === 0 ? {text: content} : null;
  const item = content[part];
  if (item?.type === 'text') return {text: item.text};

  if (item?.type === 'tool-result' && item.output.type === 'text') {
    // A prior lookup is a copy, not a new independently authorized source.
    // Mirrors both exact PG predicates, including the older pointer path.
    if (
      !item.toolName ||
      ['memory', 'read_history', 'query_memory'].includes(item.toolName)
    )
      return null;
    return {text: item.output.value, toolCallId: item.toolCallId};
  }

  return null;
}

function passage(messages: Readonly<History>, loc: Location, account?: string) {
  const {threadId, turn, message, part, start, end} = loc;

  if (
    !threadId ||
    ![turn, message, part, start, end].every(Number.isSafeInteger) ||
    turn < 1 ||
    message < 0 ||
    part < 0 ||
    start < 0 ||
    end <= start
  ) {
    return null;
  }

  const entry = messages[message];
  if (!entry) return null;
  const source = textPart(entry, part);
  if (!source || end > source.text.length) return null;
  const {text, toolCallId} = source;
  const digest = createHash('sha256')
    .update(
      JSON.stringify([
        threadId,
        turn,
        message,
        part,
        start,
        end,
        entry.role,
        toolCallId,
        text,
        ...(account === undefined ? [] : [account]),
      ]),
    )
    .digest('hex');

  return {digest, toolCallId, quote: text.slice(start, end)};
}

export function evidenceScope(account?: string, version?: string) {
  return version === undefined ? account : JSON.stringify([account, version]);
}

/** Issue only from an already authorized turn. The digest is not a permission. */
export function reference(
  messages: Readonly<History>,
  loc: Location,
  account?: string,
): EvidenceRef | null {
  const source = passage(messages, loc, account);
  if (!source) return null;

  return {...loc, digest: source.digest, toolCallId: source.toolCallId};
}

/** Denial, deletion and stale locators are indistinguishable. Errors propagate. */
export async function readEvidence(
  ref: EvidenceRef,
  canRead: (threadId: string) => Promise<boolean>,
  readTurn: (
    id: string,
    turn: number,
  ) => Promise<{messages: Readonly<History>; version?: string} | null>,
  account?: string,
): Promise<string | null> {
  const target = {...ref};
  if (!(await canRead(target.threadId))) return null;
  const turn = await readTurn(target.threadId, target.turn);
  if (!turn) return null;
  const source = passage(
    turn.messages,
    target,
    evidenceScope(account, turn.version),
  );

  if (
    !source ||
    source.digest !== target.digest ||
    source.toolCallId !== target.toolCallId ||
    !(await canRead(target.threadId))
  ) {
    return null;
  }

  return source.quote;
}

const locator = z.strictObject({
  threadId: z.string().min(1),
  turn: z.int().positive(),
  message: z.int().nonnegative(),
  part: z.int().nonnegative(),
  start: z.int().nonnegative(),
  end: z.int().positive(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  toolCallId: z.string().optional(),
});

function decode(token: string): EvidenceRef | null {
  try {
    const parsed = locator.safeParse(
      JSON.parse(Buffer.from(token, 'base64url').toString('utf8')),
    );

    if (!parsed.success) return null;
    const ref = parsed.data;
    const size = ref.end - ref.start;

    return size > 0 && size <= 4000 ? ref : null;
  } catch {
    return null;
  }
}

/** Repeated quotes are ambiguous; never guess which occurrence was meant. */
function locate(
  messages: Readonly<History>,
  threadId: string,
  turn: number,
  quote: string,
  account?: string,
): EvidenceRef | null {
  let match: Location | undefined;

  for (const [message, entry] of messages.entries()) {
    const count = typeof entry.content === 'string' ? 1 : entry.content.length;

    for (let part = 0; part < count; part++) {
      const source = textPart(entry, part);
      if (!source) continue;
      const start = source.text.indexOf(quote);
      if (start < 0) continue;
      if (match || source.text.indexOf(quote, start + 1) >= 0) return null;
      match = {threadId, turn, message, part, start, end: start + quote.length};
    }
  }

  return match ? reference(messages, match, account) : null;
}

export function evidenceReader(
  caller: string,
  canRead: (id: string) => Promise<boolean>,
  readSaved: (
    id: string,
    turn: number,
  ) => Promise<{messages: Readonly<History>; version?: string} | null>,
  account?: string,
): NonNullable<ThreadHistoryReader['evidence']> {
  return async (request, current) => {
    const load = async (id: string, turn: number) =>
      id === caller
        ? {messages: current(turn), version: undefined}
        : readSaved(id, turn);

    if ('token' in request) {
      const ref = decode(request.token);
      if (!ref) return null;
      const quote = await readEvidence(ref, canRead, load, account);

      return quote ? {token: request.token, turn: ref.turn, quote} : null;
    }

    const {threadId = caller, turn, quote} = request;
    if (!(await canRead(threadId))) return null;
    const window = await load(threadId, turn);
    if (!window) return null;
    const ref = locate(
      window.messages,
      threadId,
      turn,
      quote,
      evidenceScope(account, window.version),
    );

    if (!ref || !(await canRead(threadId))) return null;
    const token = Buffer.from(JSON.stringify(ref)).toString('base64url');

    return token.length <= 4096 ? {token, turn, quote} : null;
  };
}
