import type {
  MacControlInput,
  MacControlReply,
  VoiceWorkStep,
} from '@n8n-werk/protocol/host-api/ipc';

import {createConfirmGate, isNamed} from './screen-rules';
import {norm} from './voice-match';
import type {
  ScreenStepResult,
  VoiceToolResult,
  VoiceWorkRequest,
} from './voice-types';
import {createVoiceWork, type VoiceWorkDeps} from './voice-work';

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

  const act = async (
    step: Pick<VoiceWorkStep, 'op' | 'target' | 'text' | 'risky'>,
    confirmed = false,
  ): Promise<ScreenStepResult> => {
    const {ok, note, changed, needsYes, stopped} = await call({
      method: 'act',
      op: step.op,
      target: step.target.trim(),
      text: step.text,
      risky: step.risky,
      confirmed,
    });

    return {ok, note, changed, needsYes, stopped};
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
      act: async (step, {turn, confirmed}) => {
        const target = step.target.trim();

        const line = seen
          .split('\n')
          .find(l => l.trim().startsWith(`${target} `));

        if (target.startsWith('#') && line && !isNamed(line, step.name)) {
          return {
            ok: false,
            note: `${target} is ${line.trim().slice(target.length + 1, 90)}, not "${step.name}", so it was left alone`,
            changed: false,
          };
        }

        const result = await act(step);
        if (!result.needsYes) return result;

        const yes = allowed({
          word: 'risky',
          key: norm(result.needsYes),
          inDialog: false,
          turn,
          confirmed,
        });

        return yes ? act(step, true) : result;
      },
    },
  });

  return async request => {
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
}
