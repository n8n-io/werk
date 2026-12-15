import {createHash} from 'node:crypto';

import type {PgThreadLog} from '../data/pg/pg-storage';
import {passageTerms, startsTurn} from '../data/pg/search-text';
import type {History} from '../stores/workspace/types';
import {
  canReadEvidence,
  evidenceReader,
  evidenceScope,
  reference,
  textPart,
} from './evidence';

const MAX_WINDOWS = 128;
const PAGE = 8;
type Mode = 'user' | 'literal';
interface Turn {
  threadId: string;
  turn: number;
  messages: Readonly<History>;
  anchor?: number;
  version?: string;
}
interface Window {
  turn: Turn;
  message: number;
  part: number;
  start: number;
  end: number;
}

// Never treat generated context or a tool's arguments as original testimony.
function windows(turns: Turn[], query: string, mode: Mode) {
  const terms = new Set(passageTerms(query).slice(0, 24));
  const found: Window[] = [];
  const extra: Window[] = [];

  // Give another turn a chance before filling a page with one long log.
  nextTurn: for (const turn of turns) {
    let matched = false;

    for (const [message, entry] of turn.messages.entries()) {
      if (mode === 'user' && entry.role !== 'user') continue;
      const count =
        typeof entry.content === 'string' ? 1 : entry.content.length;

      for (let part = 0; part < count; part++) {
        const source = textPart(entry, part);
        if (!source || /<(context|system_reminder)>/.test(source.text))
          continue;
        const {text} = source;
        let after = 0;

        const add = (index: number, term: string) => {
          if (index < after) return;
          const start = Math.max(
            after,
            Math.min(
              index - Math.floor((360 - term.length) / 2),
              text.length - 360,
            ),
          );

          after = Math.min(text.length, start + 360);
          const target = matched ? extra : found;
          target.push({turn, message, part, start, end: after});
          matched = true;
        };

        if (mode === 'literal') {
          for (
            let i = text.indexOf(query);
            i >= 0;
            i = text.indexOf(query, after)
          ) {
            add(i, query);
            if (found.length > MAX_WINDOWS) return found;
            if (matched && extra.length >= MAX_WINDOWS) continue nextTurn;
          }
        } else {
          // FTS may have matched a stem rather than the exact surface form.
          if (
            turn.anchor === message &&
            entry.role === 'user' &&
            text.length <= 360 &&
            text.length > 0
          ) {
            add(0, '');
            if (found.length > MAX_WINDOWS) return found;
            if (matched && extra.length >= MAX_WINDOWS) continue nextTurn;
            continue;
          }

          for (const match of text.matchAll(/[\p{L}\p{N}_]+/gu)) {
            const term = match[0].toLowerCase();
            if (terms.has(term)) add(match.index, term);
            if (found.length > MAX_WINDOWS) return found;
            if (matched && extra.length >= MAX_WINDOWS) continue nextTurn;
          }
        }
      }
    }
  }

  return found.concat(extra).slice(0, MAX_WINDOWS + 1);
}

// Defer exact repeats within a single thread and role; do not collapse two
// clipped windows whose unseen context may tell a different story. Preserve
// every locator for chronology, including identical separated occurrences.
function distinctFirst(hits: Window[]) {
  const seen = new Set<string>();
  const deferred: Window[] = [];
  const unique = hits.filter(w => {
    const entry = w.turn.messages[w.message];
    if (!entry || w.start !== 0) return true;
    const source = textPart(entry, w.part);
    if (!source || w.end !== source.text.length) return true;
    const key = JSON.stringify([w.turn.threadId, entry.role, source.text]);

    if (seen.has(key)) {
      deferred.push(w);

      return false;
    }

    seen.add(key);

    return true;
  });

  return unique.concat(deferred);
}

// Count searchable retained text, not duplicated observation/context metadata,
// binary attachments or tool inputs. Don't serialize an unbounded live dump.
function textSize(messages: Readonly<History>, mode: Mode): number {
  let size = 0;

  for (const entry of messages) {
    if (mode === 'user' && entry.role !== 'user') continue;
    const count = typeof entry.content === 'string' ? 1 : entry.content.length;
    if (count > 256) return Infinity;
    for (let part = 0; part < count; part++)
      size += textPart(entry, part)?.text.length ?? 0;
  }

  return size;
}

function liveTurns(history: Readonly<History>, caller: string, mode: Mode) {
  const starts = history.flatMap((m, i) => (startsTurn(m) ? [i] : []));
  const turns: Turn[] = [];
  let remaining = 2_000_000;
  let headers = 8192;

  for (
    let turn = starts.length;
    turn > Math.max(0, starts.length - 2048);
    turn--
  ) {
    const start = starts[turn - 1];
    if (start === undefined || (starts[turn] ?? history.length) - start > 256)
      continue;
    const messages = history.slice(start, starts[turn]);
    headers -= messages.length;
    if (headers < 0) break;
    const size = textSize(messages, mode);
    if (size > remaining) continue;
    remaining -= size;
    turns.push({threadId: caller, turn, messages});
  }

  return {turns, incomplete: turns.length < starts.length};
}

interface Scope {
  caller: string;
  store: Parameters<typeof canReadEvidence>[0] & {
    threads: readonly {id: string}[];
  };
  bots: Parameters<typeof canReadEvidence>[1];
  /** Host must positively establish ordinary, non-delegated provenance and stable saved sources. */
  ordinary: (id: string, revision?: string) => boolean;
  current: () => Readonly<History>;
  log: PgThreadLog;
}

/** Experimental paired callbacks for memoryTools and historyTool. Do not install
 * where the host cannot establish provenance for unloaded or resumed threads. */
export function passageTools(scope: Scope): {
  searchPassages(
    query: string,
    mode: Mode,
    cursor?: string,
  ): Promise<{
    next?: string;
    passages: {
      threadId: string;
      role: string;
      saidAt?: string;
      turn: number;
      quote: string;
      token: string;
    }[];
    incomplete: boolean;
  }>;
  evidence: ReturnType<typeof evidenceReader>;
} {
  const {caller, store, log} = scope;
  const eligible = (id: string) =>
    canReadEvidence(store, scope.bots, caller, id) &&
    scope.ordinary(id) === true;

  const allowed = (id: string) =>
    eligible(caller) && (id === caller || eligible(id));

  const saved = async (id: string, turn: number) => {
    const row = (await log.passageTurns([id], {turns: [turn]})).turns[0];

    return row && scope.ordinary(id, row.version) ? row : null;
  };

  const evidence = evidenceReader(
    caller,
    async id => allowed(id),
    saved,
    log.accountId,
  );

  async function searchPassages(query: string, mode: Mode, cursor?: string) {
    if (
      !allowed(caller) ||
      !query.trim() ||
      (mode !== 'user' && mode !== 'literal') ||
      query.length > 360 ||
      (mode === 'literal' && query.trim().length < 4)
    )
      throw new Error('Unavailable');
    const ids = store.threads
      .map(t => t.id)
      .filter(id => id !== caller && eligible(id));

    const result = await log.passageTurns(ids, {query, mode});
    if (!allowed(caller) || ids.some(id => !eligible(id)))
      throw new Error('Unavailable');
    const stable = () =>
      result.turns.every(t => scope.ordinary(t.threadId, t.version));

    if (!stable()) throw new Error('Unavailable');
    // Follow-ups append tool calls to the live history. Keep the original
    // prefix, but never accept a different user turn, edit or steering input.
    const history = scope.current();
    const offset = cursor === undefined ? 0 : Number(cursor.split('.')[0]);
    const length =
      cursor === undefined ? history.length : Number(cursor.split('.')[1]);

    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= MAX_WINDOWS ||
      offset % PAGE !== 0 ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > history.length ||
      history.slice(length).some(m => m.role === 'user')
    )
      throw new Error('Unavailable');
    const currentTurns = liveTurns(history.slice(0, length), caller, mode);

    const live = (n: number) => {
      const current = scope.current();
      const boundaries = current.flatMap((m, i) => (startsTurn(m) ? [i] : []));

      return boundaries[n - 1] === undefined
        ? []
        : current.slice(boundaries[n - 1], boundaries[n]);
    };

    const incomplete =
      currentTurns.incomplete ||
      result.incomplete ||
      (mode === 'user' && passageTerms(query).length > 24);

    // Don't compare live recency with ts_rank. Alternate the two streams so
    // neither a noisy active thread nor a long archive can monopolize the page.
    const local = distinctFirst(windows(currentTurns.turns, query, mode));
    const archive = distinctFirst(windows(result.turns, query, mode));
    const found: Window[] = [];

    for (let i = 0; i < Math.max(local.length, archive.length); i++) {
      const a = local[i];
      const b = archive[i];
      if (a) found.push(a);
      if (b) found.push(b);
    }

    // A cursor is a consistency check, not a capability. Recompute the
    // authorized candidate set and verify each new page as on first open.
    const fingerprint = createHash('sha256').update(
      JSON.stringify([
        log.accountId,
        caller,
        query,
        mode,
        ids,
        result.turns.map(t => [t.threadId, t.turn, t.version]),
      ]),
    );

    for (const t of currentTurns.turns) {
      fingerprint.update(String(t.turn) + ':');

      for (const m of t.messages) {
        if (mode === 'user' && m.role !== 'user') continue;
        const count = typeof m.content === 'string' ? 1 : m.content.length;
        for (let i = 0; i < count; i++)
          fingerprint.update(JSON.stringify([m.role, i, textPart(m, i)]));
      }
    }

    const digest = fingerprint.digest('base64url');
    const marker = (n: number) => `${n}.${length}.${digest}`;
    if (
      cursor !== undefined &&
      (offset === 0 || offset >= found.length || cursor !== marker(offset))
    )
      throw new Error('Unavailable');
    const page = found.slice(offset, offset + PAGE);
    const targets = page.map(w => w.turn).filter(t => t.threadId !== caller);
    // One fresh snapshot for the whole page. Never mix results from different
    // versions of an edited turn, or reuse a cached discovery body at open.
    if (targets.some(t => !allowed(t.threadId))) throw new Error('Unavailable');
    const fresh = await log.passageTurns(
      targets.map(t => t.threadId),
      {turns: targets.map(t => t.turn)},
    );

    const verify = evidenceReader(
      caller,
      async id => allowed(id),
      async (id, n) =>
        fresh.turns.find(t => t.threadId === id && t.turn === n) ?? null,
      log.accountId,
    );

    const passages = [];

    for (const w of page) {
      const {threadId, turn, messages} = w.turn;
      const ref = reference(
        messages,
        {
          threadId,
          turn,
          message: w.message,
          part: w.part,
          start: w.start,
          end: w.end,
        },
        evidenceScope(log.accountId, w.turn.version),
      );

      const entry = messages[w.message];
      if (!ref || !entry) throw new Error('Unavailable');
      const token = Buffer.from(JSON.stringify(ref)).toString('base64url');
      const verified = token.length <= 4096 && (await verify({token}, live));
      if (!verified) throw new Error('Unavailable');
      // A saved start event dates only its opening prompt. Never infer a
      // timestamp for a steering message, reply or tool from the same turn.
      const saidAt =
        w.message === 0 && entry.role === 'user'
          ? fresh.turns.find(t => t.threadId === threadId && t.turn === turn)
              ?.startedAt
          : undefined;

      passages.push({
        ...verified,
        threadId,
        role: entry.role,
        ...(saidAt && {saidAt}),
      });
    }

    if (!allowed(caller) || ids.some(id => !eligible(id)))
      throw new Error('Unavailable');

    if (!stable()) throw new Error('Unavailable');
    const more = found.length > offset + PAGE;

    return {
      passages,
      incomplete: incomplete || more,
      ...(more && offset + PAGE < MAX_WINDOWS && {next: marker(offset + PAGE)}),
    };
  }

  return {searchPassages, evidence};
}
