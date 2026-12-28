import {type ChildProcess, spawn} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

import type {Handlers} from '@n8n-werk/host';
import {
  KeepAwakeMode,
  type KeepAwakeState,
} from '@n8n-werk/protocol/host-api/ipc';
import {powerSaveBlocker} from 'electron';

type KeepAwakeHandlers = Pick<Handlers, 'keepAwake' | 'setKeepAwake'>;

/** The saved preference; anything unreadable falls back to `off`. */
function readMode(file: string): KeepAwakeMode {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {mode?: unknown};
    const mode = KeepAwakeMode.safeParse(saved?.mode);

    return mode.success ? mode.data : 'off';
  } catch {
    return 'off';
  }
}

/**
 * On a Mac on power, `caffeinate -s` also holds off system sleep, which Electron's blocker can't ask for; `-w` ends it
 * with the app, even one that crashes. Best effort: without it, the blocker still holds off idle sleep.
 */
function caffeinate(): ChildProcess | undefined {
  if (process.platform !== 'darwin') return undefined;

  try {
    const child = spawn(
      '/usr/bin/caffeinate',
      ['-s', '-w', String(process.pid)],
      {stdio: 'ignore'},
    );

    child.on('error', err => console.error('caffeinate failed:', err));
    child.unref();

    return child;
  } catch (err) {
    console.error('caffeinate failed:', err);

    return undefined;
  }
}

/**
 * Keeps the computer from going to sleep on its own while the user wants it to: while an agent is working, or always.
 * The host says when agents start and stop working (`DesktopShell.agentsWorking`), in main or in the server process.
 * The choice is saved in `file`, so it belongs to this computer, not to the account.
 *
 * Holds `prevent-display-sleep` whenever awake, so both the computer and screen stay on and unlocked.
 * On a Mac, `caffeinate -s` runs alongside the blocker to hold off lid-closed system sleep on AC power.
 */
export class KeepAwake {
  private readonly filePath: () => string;
  private mode: KeepAwakeMode = 'off';
  private working = false;
  private disposed = false;
  /** The power save blocker held while the computer is kept awake. */
  private blocker: number | undefined;
  /** `caffeinate -s`, run alongside the blocker on a Mac. */
  private caffeinate: ChildProcess | undefined;
  /** What the window was last told, so it hears only of changes. */
  private told: KeepAwakeState = {
    mode: 'off',
    active: false,
  };

  constructor(
    file: string | (() => string),
    private readonly onChange: (state: KeepAwakeState) => void,
    opts?: {deferStart?: boolean},
  ) {
    this.filePath = typeof file === 'function' ? file : () => file;

    if (!opts?.deferStart) {
      this.mode = readMode(this.filePath());
      this.told = this.hold();
    }
  }

  get state(): KeepAwakeState {
    return {
      mode: this.mode,
      active: this.blocker !== undefined,
    };
  }

  /** Reads the saved choice from disk and applies it (at startup once ready, or after switching data folders). */
  reload(): KeepAwakeState {
    if (this.disposed) return this.state;
    this.mode = readMode(this.filePath());
    this.update();

    return this.state;
  }

  /** The host's word on whether any agent is working. */
  setWorking(working: boolean): void {
    this.working = working;
    this.update();
  }

  setMode(mode: KeepAwakeMode): KeepAwakeState {
    if (mode !== this.mode) {
      this.mode = mode;
      this.save();
    }

    this.update();

    return this.state;
  }

  /** Releases the blocker and `caffeinate` as the app quits; later signals won't re-acquire them. */
  dispose(): void {
    this.disposed = true;
    this.working = false;
    this.release();
  }

  handlers(): KeepAwakeHandlers {
    return {
      keepAwake: () => this.state,
      setKeepAwake: mode => this.setMode(mode),
    };
  }

  /** Holds the blocker while the computer should stay awake and lets it go once it needn't; the state that leaves. */
  private hold(): KeepAwakeState {
    const awake =
      !this.disposed &&
      (this.mode === 'always' || (this.mode === 'agents' && this.working));

    if (awake && this.blocker === undefined) {
      this.blocker = powerSaveBlocker.start('prevent-display-sleep');
      const child = caffeinate();
      this.caffeinate = child;
      child?.once('exit', () => {
        if (this.caffeinate === child) this.caffeinate = undefined;
      });
    } else if (!awake && this.blocker !== undefined) {
      this.release();
    }

    return this.state;
  }

  private release(): void {
    if (this.blocker !== undefined) {
      powerSaveBlocker.stop(this.blocker);
      this.blocker = undefined;
    }

    this.caffeinate?.kill();
    this.caffeinate = undefined;
  }

  private update(): void {
    const state = this.hold();
    if (state.mode === this.told.mode && state.active === this.told.active)
      return;
    this.told = state;
    this.onChange(state);
  }

  /** A choice that can't be saved still holds until the app quits. */
  private save(): void {
    try {
      const file = this.filePath();
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(
        file,
        `${JSON.stringify({mode: this.mode}, null, 2)}\n`,
        'utf8',
      );
    } catch (err) {
      console.error('Failed to save keep-awake.json:', err);
    }
  }
}
