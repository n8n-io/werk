import type {
  MacControlInput,
  MacControlReply,
  VoiceWorkStep,
} from '@n8n-werk/protocol/host-api/ipc';

import {createConfirmGate, isNamed} from './screen-rules';
import type {
  ScreenStepResult,
  VoiceToolResult,
  VoiceWorkRequest,
} from './voice-types';
import {createVoiceWork, type VoiceWorkDeps} from './voice-work';

/** How soon a stop reaches a step that is under way. */
const STOP_CHECK_MS = 100;

/** Models add the control's words to its id. */
const idOf = (target: string): string =>
  /^#\d+/.exec(target.trim())?.[0] ?? target.trim();

export interface MacWorkDeps {
  /** Undefined where there is no desktop app to do it. */
  call: (input: MacControlInput) => Promise<MacControlReply> | undefined;
  plan: VoiceWorkDeps['plan'];
  check: VoiceWorkDeps['check'];
}

/** Works in the Mac's other apps with the same loop as n8n Werk's own window. */
export function createMacWork(
  deps: MacWorkDeps,
): (request: VoiceWorkRequest) => Promise<VoiceToolResult> {
  const allowed = createConfirmGate();
  let seen = '';

  const call = async (input: MacControlInput): Promise<MacControlReply> => {
    const reply = await deps.call(input);
    if (!reply) throw new Error('This needs the n8n Werk app on a Mac.');

    return reply;
  };

  /** `answered` is the question the user said yes to. */
  const act = async (
    step: Pick<VoiceWorkStep, 'op' | 'target' | 'text' | 'risky'>,
    answered?: string,
  ): Promise<ScreenStepResult & {question?: string}> => {
    const {ok, note, changed, needsYes, question, stopped} = await call({
      method: 'act',
      op: step.op,
      target: step.target.trim(),
      text: step.text,
      risky: step.risky,
      confirmed: answered !== undefined,
      ...(answered === undefined ? {} : {question: answered}),
    });

    return {ok, note, changed, needsYes, question, stopped};
  };

  const work = createVoiceWork({
    surface: 'mac',
    plan: deps.plan,
    check: deps.check,
    screen: {
      look: async () => {
        const reply = await call({method: 'look'});
        seen = reply.text ?? reply.note;

        return seen;
      },
      act: async (planned, {turn, confirmed}) => {
        const target = idOf(planned.target);
        const step = {...planned, target};

        if (target.startsWith('#')) {
          const line = seen
            .split('\n')
            .find(l => l.trim().startsWith(`${target} `));

          if (!line || !isNamed(line, step.name)) {
            return {
              ok: false,
              note: line
                ? `${target} is ${line.trim().slice(target.length + 1, 90)}, not "${step.name}", so it was left alone`
                : `there is no control ${target}`,
              changed: false,
            };
          }
        }

        const result = await act(step);
        const {needsYes, question} = result;
        if (!needsYes || !question) return result;

        const yes = allowed({
          word: 'risky',
          key: question,
          inDialog: false,
          turn,
          confirmed,
        });

        return yes ? act(step, question) : result;
      },
    },
  });

  const run = async (request: VoiceWorkRequest): Promise<VoiceToolResult> => {
    const opened = await call({method: 'open', text: request.outcome});
    if (opened.text) return {ok: true, summary: `${opened.text} is open.`};
    if (!opened.ok) return {ok: false, summary: opened.note};

    try {
      const begun = await call({method: 'start', text: request.outcome});

      if (!begun.trusted) {
        await call({method: 'trust'});

        return {
          ok: false,
          summary: 'macOS has to allow this first',
          detail:
            'Ask the user to turn on n8n Werk Control in System Settings, under Privacy & Security, Accessibility, and then ask again.',
        };
      }

      if (!begun.ok) return {ok: false, summary: begun.note};

      return await work({
        ...request,
        places: (begun.names ?? []).slice(0, 200),
        go: async name => {
          const result = await act({
            op: 'go',
            target: '',
            text: name,
            risky: false,
          });

          return {ok: result.ok, summary: result.note};
        },
      });
    } finally {
      await call({method: 'finish'});
    }
  };

  return async request => {
    const watch = setInterval(() => {
      if (request.active()) return;
      clearInterval(watch);
      // The step answers by itself that it was stopped.
      void deps.call({method: 'stop'})?.catch(() => {});
    }, STOP_CHECK_MS);

    try {
      return await run(request);
    } finally {
      clearInterval(watch);
    }
  };
}
