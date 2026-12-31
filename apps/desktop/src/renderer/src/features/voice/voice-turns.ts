import type {
  VoiceThinkMessage,
  VoiceThinkResult,
  VoiceThinkTool,
} from '@n8n-werk/protocol/host-api/ipc';

import type {VoiceRecorder, VoiceRequestTrace} from './voice-recorder';
import {
  buildTurnInstructions,
  buildTurnMessage,
  NOT_FOR_ME,
  STOP_WORK,
  VOICE_TURN_TOOLS,
  WAIT_FOR_MORE,
} from './voice-turn-prompt';
import type {VoiceAppSnapshot, VoiceToolResult} from './voice-types';

/**
 * Silence before anything is changed, sent or said. Sentences that sound finished often go on ("Stop making a sound",
 * "when it finishes"), and recognition and thinking take most of this time anyway.
 */
const QUIET_MS = 1900;
/** How long half a sentence waits for its other half. */
const WAIT_MS = 2200;
/** Words still being said are waited for this long before acting on the ones that came. */
const SETTLE_MS = 6000;
/** Speech that never turned into words, such as when the connection dropped, doesn't hold a request forever. */
const LOST_MS = 20_000;
const MAX_STEPS = 6;
const MAX_TURNS = 10;
const MAX_OUTPUT = 6000;

/** Script calls that change something. A script without them only looks or opens pages. */
const CHANGES =
  /\.(?:create|send|stop|rename|archive|unarchive|delete|fork|import|run|setDraft|appendDraft|clearDraft|stageAll|commit|push|pull|respond|answerQuestion|setModel|update|closeOverlay|add|complete|remember|forget|undo|restore|pin|set|tool)\s*\(|create_file|close_tab/;

/** Opening something is harmless when more words follow, and stopping can't wait. */
function canRunEarly({name, args}: VoiceThinkResult['calls'][number]): boolean {
  if (name === 'run_app_script') return !CHANGES.test(String(args.code));
  if (name === 'do_on_mac') return /^open \S+$/i.test(String(args.outcome));

  return ['switch_thread', 'stop_turn', STOP_WORK, WAIT_FOR_MORE].includes(
    name,
  );
}

/** Work that uses the screen, so two of a kind can't run at once. */
const SCREEN_WORK = new Set(['do_on_screen', 'do_on_mac']);

export interface VoiceTurnDeps {
  think: (
    input: {
      instructions: string;
      messages: VoiceThinkMessage[];
      tools: VoiceThinkTool[];
    },
    signal: AbortSignal,
  ) => Promise<VoiceThinkResult>;
  /** Runs a voice tool. `active` turns false once the user stops it. */
  run: (
    name: string,
    args: Record<string, unknown>,
    active: () => boolean,
  ) => Promise<VoiceToolResult>;
  snapshot: () => VoiceAppSnapshot;
  spokenReplies: () => boolean;
  /** Everything said so far in the request that is being put together. */
  onHeard: (text: string) => void;
  onThinking: () => void;
  onReply: (text: string) => void;
  /** It took the words as meant for someone else. Said on screen only, so a wrong guess doesn't look like a dead app. */
  onIgnored: () => void;
  /** What was said earlier, when a recorded request is played again. */
  before?: readonly VoiceThinkMessage[];
  /** A request is complete, with the conversation before it. What it returns gets how the request went. */
  onRequest?: VoiceRecorder['taken'];
  /** Ready for more. `done` is false while it waits for the rest of a request. */
  onListening: (done: boolean) => void;
}

export interface VoiceTurns {
  /** The user started to say something. */
  speechStarted: () => void;
  /** The connection dropped, so words that were on their way will be heard again from the start. */
  speechLost: () => void;
  /** They paused, this long ago. */
  speechEnded: (msAgo: number) => void;
  /** What they said, or an empty string when it was no speech after all. */
  heard: (text: string, complete?: boolean) => void;
  stop: () => void;
}

interface Job {
  label: string;
  stopped: boolean;
}

const LOST_REST = "I didn't catch the rest.";

/** Sounds people make while they think. Reading them as words would only confuse the request. */
const FILLER =
  /^(?:(?:u+m+|u+h+|e+r+m*|h+m+|m+|a+h+|o+h+|om|eh)[\s.,!?…-]*)+$/i;

const delay = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/**
 * Turns pieces of speech into requests and carries them out. A model reads each piece in the light of the app's state
 * and says whether the sentence is finished, so a pause to think neither cuts a request in half nor slows a short one.
 */
export function createVoiceTurns(deps: VoiceTurnDeps): VoiceTurns {
  const past: VoiceThinkMessage[][] = deps.before?.length
    ? [[...deps.before]]
    : [];

  const jobs = new Set<Job>();
  const lanes = new Map<string, Promise<unknown>>();
  let pending = '';
  let latest = 0;
  /** Pieces of speech that have no words yet. The next can start before the last one is written down. */
  let unwritten = 0;
  /** They are saying something right now. */
  let talking = false;
  let quietSince = 0;
  const settled: (() => void)[] = [];
  const interrupted: (() => void)[] = [];
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  let thinking: AbortController | null = null;
  let considering = false;
  let ended = false;

  const written = () => {
    unwritten = Math.max(0, unwritten - 1);
    if (unwritten) return;
    for (const done of settled.splice(0)) done();
  };

  /** Starts keeping a request, and returns what ends it. */
  const kept = (said: string) =>
    deps.onRequest?.(said, past.flat()) ?? (() => {});

  /** Keeps what was said in the conversation, for when the next words lean on it. */
  const note = (said: string, answer: string) => {
    past.push([
      {role: 'user', text: said},
      {role: 'assistant', text: answer, calls: []},
    ]);

    if (past.length > MAX_TURNS) past.shift();
  };

  const clearWait = () => {
    if (waitTimer) clearTimeout(waitTimer);
    waitTimer = null;
  };

  const waitForMore = (ms: number) => {
    clearWait();

    waitTimer = setTimeout(() => {
      waitTimer = null;
      if (!pending || considering || ended) return;
      // Whatever they are still saying may change what they asked for.
      if (talking) return waitForMore(LOST_MS);
      // Nothing came of the rest, so the words that did come are all there is.
      unwritten = 0;
      void consider(true);
    }, ms);
  };

  const stopJobs = (): boolean => {
    const running = [...jobs];
    for (const job of running) job.stopped = true;

    return running.length > 0;
  };

  const runCall = async (
    name: string,
    args: Record<string, unknown>,
    job: Job,
  ): Promise<VoiceToolResult> => {
    if (name === STOP_WORK) {
      if (stopJobs()) return {ok: true, summary: 'Stopped'};
      name = 'stop_turn';
    }

    const active = () => !ended && !job.stopped;

    const go = async () => {
      if (!active()) return {ok: false, summary: 'Stopped'};

      try {
        return await deps.run(name, args, active);
      } catch (err) {
        return {
          ok: false,
          summary: err instanceof Error ? err.message : 'It failed',
        };
      }
    };

    if (!SCREEN_WORK.has(name)) return go();

    const mine = (lanes.get(name) ?? Promise.resolve()).then(go);
    lanes.set(name, mine);

    return mine;
  };

  const think = async (messages: VoiceThinkMessage[]) => {
    const mine = new AbortController();
    thinking = mine;

    const input = {
      instructions: buildTurnInstructions(
        deps.snapshot(),
        deps.spokenReplies(),
      ),
      messages: [...past.flat(), ...messages],
      tools: VOICE_TURN_TOOLS,
    };

    try {
      return await deps.think(input, mine.signal);
    } catch (err) {
      if (mine.signal.aborted || ended) throw err;

      return await deps.think(input, mine.signal);
    }
  };

  /** Carries out a request that is certain now. What is said from here on is a new one. */
  const carryOut = async (said: string, first: VoiceThinkResult) => {
    const finished = kept(said);
    const ran: VoiceRequestTrace['calls'] = [];
    const turn: VoiceThinkMessage[] = [{role: 'user', text: said}];
    const job: Job = {label: said, stopped: false};
    let result = first;
    let outcome: VoiceRequestTrace['outcome'] = 'failed';

    try {
      for (let step = 1; ; step++) {
        const calls = result.calls.filter(
          c => c.name !== WAIT_FOR_MORE && c.name !== NOT_FOR_ME,
        );

        if (!calls.length || step > MAX_STEPS) break;
        turn.push({role: 'assistant', text: result.text, calls});
        const results = [];

        for (const call of calls) {
          // Stopping covers earlier requests, so this one joins them only for its own work.
          if (call.name !== STOP_WORK) jobs.add(job);
          const began = Date.now();
          const out = await runCall(call.name, call.args, job);
          const output = JSON.stringify(out).slice(0, MAX_OUTPUT);
          results.push({id: call.id, name: call.name, output});

          ran.push({
            name: call.name,
            args: call.args,
            result: output,
            ms: Date.now() - began,
          });
        }

        turn.push({role: 'tool', results});
        if (ended || job.stopped) return;
        result = await think(turn);
        if (ended || job.stopped) return;
      }

      turn.push({role: 'assistant', text: result.text || 'Done.', calls: []});
      outcome = 'done';
      deps.onReply(result.text.trim());
    } finally {
      jobs.delete(job);

      finished({
        said,
        outcome: ended || job.stopped ? 'stopped' : outcome,
        reply: outcome === 'done' ? result.text.trim() : '',
        calls: ran,
      });

      // Calls without their results would be refused by the provider.
      const last = turn.at(-1);
      if (last?.role === 'assistant' && last.calls.length) turn.pop();

      if (last?.role === 'tool') {
        turn.push({role: 'assistant', text: 'Stopped.', calls: []});
      }

      past.push(turn);
      if (past.length > MAX_TURNS) past.shift();
    }
  };

  const consider = async (complete: boolean): Promise<void> => {
    const mine = ++latest;
    const newer = () => ended || mine !== latest;
    const said = pending;
    clearWait();
    thinking?.abort();
    considering = true;
    deps.onThinking();

    try {
      const first = await think([
        {
          role: 'user',
          text: buildTurnMessage({
            said,
            snapshot: deps.snapshot(),
            working: [...jobs].filter(j => !j.stopped).map(j => j.label),
            complete,
          }),
        },
      ]);

      if (newer()) return;

      const early =
        complete || (first.calls.length > 0 && first.calls.every(canRunEarly));

      const left = QUIET_MS - (Date.now() - quietSince);

      if (!early && left > 0 && !unwritten) {
        await Promise.race([
          new Promise<void>(resolve => {
            interrupted.push(resolve);
          }),
          delay(left),
        ]);

        if (newer()) return;
      }

      const stops =
        jobs.size > 0 &&
        first.calls.length > 0 &&
        first.calls.every(c => c.name === STOP_WORK);

      // They went on talking: these words may be only the start. Stopping what is under way can't wait for the rest.
      if (unwritten && !stops) {
        await Promise.race([
          new Promise<void>(resolve => {
            settled.push(resolve);
          }),
          delay(SETTLE_MS),
        ]);

        if (newer()) return;

        // Still no words for what they went on to say, which may be a correction. It is read again together with them.
        if (unwritten) {
          considering = false;
          waitForMore(LOST_MS);
          deps.onListening(false);

          return;
        }
      }

      considering = false;
      const names = first.calls.map(c => c.name);

      if (names.includes(WAIT_FOR_MORE)) {
        if (complete) {
          pending = '';
          kept(said)({said, outcome: 'failed', reply: LOST_REST, calls: []});
          note(said, LOST_REST);
          deps.onReply(LOST_REST);
        } else {
          waitForMore(unwritten ? LOST_MS : WAIT_MS);
        }

        deps.onListening(complete);

        return;
      }

      pending = '';

      if (names.includes(NOT_FOR_ME)) {
        kept(said)({said, outcome: 'ignored', reply: '', calls: []});
        note(said, '(Said to someone else. I did nothing.)');
        deps.onIgnored();
        deps.onListening(true);

        return;
      }

      await carryOut(said, first);
      if (!ended && !pending) deps.onListening(true);
    } catch (err) {
      if (newer()) return;
      considering = false;
      pending = '';
      deps.onReply(
        err instanceof Error && err.message
          ? err.message.slice(0, 200)
          : 'That did not work.',
      );

      deps.onListening(true);
    }
  };

  return {
    speechStarted: () => {
      unwritten += 1;
      talking = true;
      for (const go of interrupted.splice(0)) go();
      if (waitTimer) waitForMore(LOST_MS);
    },
    speechEnded: msAgo => {
      talking = false;
      quietSince = Date.now() - msAgo;
    },
    heard: (text, complete = false) => {
      if (ended) return;
      const words = text.trim();

      if (!words || FILLER.test(words)) {
        written();
        if (considering) return;
        if (pending) waitForMore(unwritten ? LOST_MS : WAIT_MS);
        if (!jobs.size) deps.onListening(!pending);

        return;
      }

      pending = pending ? `${pending} ${words}` : words;
      deps.onHeard(pending);
      const run = consider(complete);
      written();
      void run;
    },
    stop: () => {
      ended = true;
      clearWait();
      thinking?.abort();
      stopJobs();
      unwritten = 0;
      written();
    },
    speechLost: () => {
      talking = false;
      if (!unwritten) return;
      unwritten = 1;
      written();
    },
  };
}
