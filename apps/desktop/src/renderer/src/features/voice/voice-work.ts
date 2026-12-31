import type {
  VoiceWorkCheckInput,
  VoiceWorkPlan,
  VoiceWorkPlanInput,
  VoiceWorkVerdict,
} from '@n8n-werk/protocol/host-api/ipc';

import {needsYes} from './voice-consent';
import {norm} from './voice-match';
import type {
  ScreenStep,
  VoiceScreen,
  VoiceToolResult,
  VoiceWorkRequest,
} from './voice-types';

const MAX_ROUNDS = 14;
const MAX_FAILURES = 5;
const MAX_CHECKS = 3;
/** The quick model plans this many rounds before the thread's own model takes over. */
const QUICK_ROUNDS = 5;
const PAGE_MS = 350;
/** What the host takes (`VoiceWorkInput`). Past it the whole request would be refused. */
const MAX_SCREEN = 20_000;
const MAX_OUTCOME = 2000;
const MAX_PLACE = 120;
const MAX_PLACES = 200;

export interface VoiceWorkDeps {
  surface: 'werk' | 'mac';
  screen: VoiceScreen;
  plan: (input: VoiceWorkPlanInput) => Promise<VoiceWorkPlan>;
  check: (input: VoiceWorkCheckInput) => Promise<VoiceWorkVerdict>;
}

const PLAIN_YES =
  /^(?:(?:yes|yeah|yep|sure|ok|okay|please|go ahead|do it|do that|confirm|confirmed)\s*)+$/;

/** Text without a single word, such as an emoji, is compared as it is. */
const sameWords = (a: string, b: string): boolean =>
  norm(a) === norm(b) && (norm(a) !== '' || a.trim() === b.trim());

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => {
    setTimeout(resolve, ms);
  });

/** As much of a screen as fits, in whole lines, and says so when some are missing. */
export function fitScreen(screen: string, max = MAX_SCREEN): string {
  if (screen.length <= max) return screen;
  const lines = screen.split('\n');
  const kept: string[] = [];
  // Room for the last line, which says how much is missing.
  let left = max - 40;

  for (const line of lines) {
    if (line.length + 1 > left) continue;
    left -= line.length + 1;
    kept.push(line);
  }

  return [...kept, `[${lines.length - kept.length} lines not shown]`].join(
    '\n',
  );
}

/** The control's own words from the screen the step was planned on, so the history reads without ids. */
function nameOf(target: string, screen: string): string {
  const line = screen.split('\n').find(l => l.startsWith(`${target.trim()} `));

  return line ? line.slice(target.trim().length + 1).slice(0, 120) : target;
}

/** The first words of the page, so the history tells one screen from another. */
const pageOf = (screen: string): string =>
  screen
    .slice(screen.lastIndexOf('\nText:\n') + 7)
    .split('\n')
    .slice(0, 3)
    .join(' / ')
    .slice(0, 140);

/** Models put a page's name in either field. */
const withPlace = (step: ScreenStep): ScreenStep =>
  step.op === 'go' ? {...step, text: (step.text || step.target).trim()} : step;

function describe(step: ScreenStep, screen: string): string {
  if (step.op === 'go') return `open ${step.text}`;
  if (step.op === 'scroll') return `scroll ${step.text}`;
  if (step.op === 'wait' || step.op === 'close') return step.op;
  const words = step.text ? ` with "${step.text.slice(0, 200)}"` : '';

  return `${step.op} ${nameOf(step.target, screen)}${words}`;
}

/**
 * Works toward what the user asked for: a quick model plans steps from the screen, they run, and a second look decides
 * whether the outcome is there. Only that check can say it is done.
 */
export function createVoiceWork(
  deps: VoiceWorkDeps,
): (request: VoiceWorkRequest) => Promise<VoiceToolResult> {
  let latest = 0;
  let paused: {outcome: string; history: string[]} | null = null;

  return async request => {
    const {outcome, confirmed, turn, active, onStep} = request;
    const run = ++latest;
    const stopped = () => run !== latest || !active();
    const resumed = confirmed ? paused : null;
    // One yes answers one question. Whatever comes of this request, an older one must not be picked up by the next.
    paused = null;

    // People add to a yes: "yes, but on Friday".
    const wants =
      resumed && PLAIN_YES.test(norm(outcome))
        ? resumed.outcome
        : resumed && !sameWords(resumed.outcome, outcome)
          ? `${resumed.outcome}\nWhen they were asked about it, they said: ${outcome}`
          : outcome;

    // Cutting it could drop the part that matters most, such as "but don't send it", and nobody would notice.
    if (wants.length > MAX_OUTCOME) {
      return {
        ok: false,
        summary: 'That is too much for one request',
        detail: 'Nothing was done. Ask the user to say it in shorter parts.',
      };
    }

    const history = resumed
      ? [...resumed.history, '- The user said yes to that.']
      : [];

    let failures = 0;
    let checks = 0;
    let repeats = 0;
    let found = '';

    const context = (screen: string) => ({
      surface: deps.surface,
      outcome: wants,
      screen: fitScreen(screen),
      history: history.slice(-60).map(line => line.slice(0, 600)),
      places: request.places
        .filter(place => place.length <= MAX_PLACE)
        .slice(0, MAX_PLACES),
      threadId: request.threadId,
    });

    for (let round = 0; round < MAX_ROUNDS; round++) {
      const screen = await deps.screen.look();

      const plan = await deps.plan({
        ...context(screen),
        careful: failures + repeats > 0 || round >= QUICK_ROUNDS,
      });

      let interrupted = false;

      for (const [i, planned] of plan.steps.entries()) {
        const step = withPlace(planned);
        if (stopped()) return {ok: false, summary: 'Stopped'};
        const what = describe(step, screen);
        onStep(`${what.charAt(0).toUpperCase()}${what.slice(1, 70)}`);

        const result =
          step.op === 'go'
            ? await request.go(step.text).then(async res => {
                await sleep(PAGE_MS);

                return {
                  ok: res.ok,
                  note: res.ok ? 'opened' : (res.detail ?? res.summary),
                  changed: true,
                  needsYes: undefined,
                  stopped: undefined,
                };
              })
            : await deps.screen.act(step, {turn, confirmed});

        if (result.stopped) return {ok: false, summary: 'Stopped'};

        if (result.needsYes) {
          paused = {
            outcome: wants,
            history: [...history, `- ${what}: waiting for the user's yes`],
          };

          return needsYes(result.needsYes);
        }

        const landed = result.changed ? pageOf(await deps.screen.look()) : '';

        history.push(
          `- ${what}: ${result.ok ? result.note : `did not work, ${result.note}`}${landed ? `. Now showing: ${landed}` : ''}`,
        );

        const line = history.at(-1) ?? '';

        // The same step ending the same way again: the quick model is going in circles.
        if (result.ok && history.indexOf(line) < history.length - 1) {
          repeats++;

          history.push(
            '- That was the same step with the same result as before. Do something else.',
          );

          interrupted = true;
          break;
        }

        if (!result.ok) {
          failures++;
          interrupted = true;
          break;
        }

        if (result.changed && i < plan.steps.length - 1) {
          interrupted = true;
          break;
        }
      }

      if (stopped()) return {ok: false, summary: 'Stopped'};

      if (failures >= MAX_FAILURES) {
        return {
          ok: false,
          summary: found || 'Not done',
          detail: `It is not done. Several ways did not work. ${history.at(-1) ?? ''}`,
        };
      }

      if (interrupted || !plan.finished) continue;
      onStep('Checking the result');

      let verdict: VoiceWorkVerdict;

      try {
        verdict = await deps.check({
          ...context(await deps.screen.look()),
          claim: plan.say.slice(0, 600),
        });
      } catch {
        // The steps ran. Calling that a failure would have the user do them again.
        return {
          ok: true,
          summary: plan.say || 'The steps are done',
          detail:
            'The result could not be checked. Say what was done and that you could not check it.',
        };
      }

      if (verdict.status === 'done') return {ok: true, summary: verdict.say};

      if (verdict.status === 'cannot' || ++checks >= MAX_CHECKS) {
        return {ok: false, summary: verdict.say, detail: 'It is not done.'};
      }

      failures++;
      found = verdict.say;
      history.push(`- Check: not done yet. ${verdict.say}`);
    }

    return {
      ok: false,
      summary: found || 'Not done',
      detail: `It is not done and took too many steps. ${history.at(-1) ?? ''}`,
    };
  };
}
