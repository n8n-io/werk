import {AsyncLocalStorage} from 'node:async_hooks';
import {randomUUID} from 'node:crypto';

import {
  APP_ACTIONS,
  APP_ACTIONS_NOT_FOR_MODS,
  type AppActionResult,
  type ModAppActionId,
} from '@n8n-werk/protocol/host-api/app-actions';
import type {
  ModAppActionResultInput,
  ModUiEffect,
} from '@n8n-werk/protocol/host-api/mods';

/** How long the window gets to answer. It only runs what it already has, so this is for one that has gone away. */
const ANSWER_MS = 5_000;

/** One call into a mod, for the mod that handles it. Once it's answered, `answered` is set and `press` goes. */
interface Handled {
  modId: string;
  press: string | undefined;
  answered: boolean;
}

const refused = (reason: string): AppActionResult => ({ok: false, reason});

/**
 * `ctx.app.run`: a mod asking the window the user pressed in to run one of the app's actions. It says no by answering,
 * not by throwing, so that a mod that asks from a timer isn't turned off or left with a rejection nothing catches.
 */
export class ModAppActions {
  private readonly handled = new AsyncLocalStorage<Handled>();
  private readonly waiting = new Map<
    string,
    (result: AppActionResult) => void
  >();

  constructor(
    private readonly send: (effect: ModUiEffect) => void,
    private readonly answerMs = ANSWER_MS,
  ) {}

  /**
   * Around one call into a mod: `run` runs it as handling `press`, or nobody's press, and `done` ends that, also for
   * whatever it left running, such as a timer.
   */
  handling(modId: string, press: string | undefined) {
    // Always set, also without a press, so a call made from inside another one's handling doesn't inherit its press.
    const handled: Handled = {modId, press, answered: false};

    return {
      run: <T>(call: () => T): T => this.handled.run(handled, call),
      done: () => {
        handled.press = undefined;
        handled.answered = true;
      },
    };
  }

  /**
   * Whether the code asking runs in answer to a call into this mod: a command, a menu item or an RPC call. Another call
   * the mod handles at the same time doesn't count, nor what one left running.
   */
  isAnswering(modId: string): boolean {
    const handled = this.handled.getStore();

    return handled?.modId === modId && !handled.answered;
  }

  run(modId: string, modName: string, id: unknown): Promise<AppActionResult> {
    const action = APP_ACTIONS.find(known => known === id);

    if (!action)
      return Promise.resolve(
        refused(`There is no action named "${String(id).slice(0, 80)}".`),
      );

    if ((APP_ACTIONS_NOT_FOR_MODS as readonly string[]).includes(action))
      return Promise.resolve(
        refused(`Mods can't run "${action}", as it can end running work.`),
      );

    const handled = this.handled.getStore();

    if (handled?.modId !== modId || !handled.press)
      return Promise.resolve(
        refused('A mod can only do this while it handles your press.'),
      );

    const requestId = randomUUID();
    const press = handled.press;

    return new Promise(resolve => {
      const answer = (result: AppActionResult) => {
        clearTimeout(timer);
        this.waiting.delete(requestId);
        resolve(result);
      };

      const timer = setTimeout(
        () => answer(refused("The window you pressed in didn't answer.")),
        this.answerMs,
      );

      timer.unref?.();
      this.waiting.set(requestId, answer);
      this.send({
        kind: 'run-app-action',
        modId,
        modName,
        press,
        requestId,
        action: action as ModAppActionId,
      });
    });
  }

  settle({requestId, ok, reason}: ModAppActionResultInput): void {
    this.waiting.get(requestId)?.(
      ok ? {ok: true} : refused(reason ?? "It couldn't run."),
    );
  }
}
