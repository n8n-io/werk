import type {MessageBoxOptions, PowerMonitor, WebContents} from 'electron';

/** How long a page reported as hung gets to answer before the user is told. */
export const ANSWER_MS = 1000;
/** After the computer wakes, a report waits this long: every process is still catching up. */
export const WAKING_MS = 10_000;
/** After Wait, how long before the same freeze may be reported again. */
export const WAITED_MS = 60_000;
/** A page that crashes this many times within a minute isn't loaded again without asking. */
const CRASH_LIMIT = 3;
const CRASH_WINDOW_MS = 60_000;

export interface WindowRecoveryDeps {
  /** The app's own page. */
  contents: WebContents;
  power: Pick<PowerMonitor, 'on' | 'off'>;
  /** A system dialog on the window. */
  ask(options: MessageBoxOptions): Promise<{response: number}>;
  /** Loads the page again; with `noWindowMods`, so that it starts no mods in the window. */
  load(noWindowMods: boolean): void;
  /** The page's process is gone: takes down what was drawn over the window for it. */
  onPageGone(): void;
  /** Asks the app to quit; `stayed` runs if the user then cancels that, as quitting would stop a running command. */
  quit(stayed: () => void): void;
}

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/**
 * Gets the window back when its page stops answering or its process dies. Only the page is restarted: the agents and
 * terminals run outside it. Returns what stops watching.
 */
export function recoverWindow({
  contents,
  power,
  ask,
  load,
  onPageGone,
  quit,
}: WindowRecoveryDeps): () => void {
  /** Goes up when a freeze is over, so what was waiting on it does nothing. */
  let episode = 0;
  /** A freeze is being checked or asked about; more reports of it are ignored. */
  let reporting = false;
  let dialog: AbortController | undefined;
  let quietUntil = 0;
  let wokeAt = -WAKING_MS;
  /** Set while the process is being ended on the user's word. */
  let asked: {noWindowMods: boolean} | undefined;
  let crashes: number[] = [];

  /** The page answers again, or is gone: the dialog goes, and a later freeze is a new one. */
  const over = () => {
    episode++;
    reporting = false;
    quietUntil = 0;
    dialog?.abort();
    dialog = undefined;
  };

  const debugged = () =>
    contents.isDevToolsOpened() || contents.debugger.isAttached();

  /** Ends the page's process, the only way out of a loop; the page is loaded once it's gone. */
  const reload = (noWindowMods: boolean) => {
    asked = {noWindowMods};
    contents.forcefullyCrashRenderer();
  };

  const loadAgain = (noWindowMods: boolean) => {
    // Not from inside the event that reports the process gone.
    setImmediate(() => {
      if (!contents.isDestroyed()) load(noWindowMods);
    });
  };

  const onUnresponsive = async () => {
    if (reporting || debugged() || Date.now() < quietUntil) return;
    reporting = true;
    const at = episode;
    const waking = wokeAt + WAKING_MS - Date.now();
    if (waking > 0) await sleep(waking);
    if (at !== episode) return;

    // A running page answers this: a report left over from sleep, or a long task that has ended. A hung one answers
    // when it's back, if it ever is, which closes the dialog.
    const answered = contents.mainFrame.executeJavaScript('0').then(
      () => {
        if (at === episode) over();
      },
      () => {},
    );

    await Promise.race([answered, sleep(ANSWER_MS)]);
    if (at !== episode) return;

    if (debugged()) {
      reporting = false;

      return;
    }

    dialog = new AbortController();

    const {response} = await ask({
      type: 'warning',
      message: 'n8n Werk isn’t responding.',
      detail:
        'Reloading restarts the window only. Running threads keep going. What you typed in the last moment may be lost.',
      buttons: ['Wait', 'Reload', 'Reload without mods'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      signal: dialog.signal,
    });

    if (at !== episode) return;
    reporting = false;
    dialog = undefined;
    if (response === 0) quietUntil = Date.now() + WAITED_MS;
    else reload(response === 2);
  };

  const askAfterCrashes = async () => {
    const {response} = await ask({
      type: 'error',
      message: 'n8n Werk’s window keeps crashing.',
      detail:
        'It crashed several times within a minute. Running threads keep going.',
      buttons: ['Reload', 'Reload without mods', 'Quit n8n Werk'],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });

    if (response !== 2) loadAgain(response === 1);
    // The window has no page to go back to.
    else
      quit(() => {
        if (!contents.isDestroyed()) void askAfterCrashes();
      });
  };

  const onGone = (_e: unknown, {reason}: {reason: string}) => {
    if (reason === 'clean-exit') return;
    over();
    onPageGone();
    const wanted = asked;
    asked = undefined;

    if (wanted) {
      loadAgain(wanted.noWindowMods);

      return;
    }

    const now = Date.now();
    crashes = [...crashes.filter(t => now - t < CRASH_WINDOW_MS), now];
    if (crashes.length < CRASH_LIMIT) loadAgain(false);
    else void askAfterCrashes();
  };

  const report = () => void onUnresponsive();

  const woke = () => {
    wokeAt = Date.now();
  };

  contents.on('unresponsive', report);
  contents.on('responsive', over);
  contents.on('render-process-gone', onGone);
  power.on('resume', woke);

  return () => {
    over();
    power.off('resume', woke);
  };
}
