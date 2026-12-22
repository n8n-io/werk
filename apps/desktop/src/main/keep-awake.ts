import {type ChildProcess, spawn} from 'node:child_process';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname} from 'node:path';

import type {Handlers} from '@n8n-werk/host';
import {
  KeepAwakeMode,
  type KeepAwakeState,
  type KeepAwakeUpdate,
} from '@n8n-werk/protocol/host-api/ipc';
import {powerSaveBlocker} from 'electron';

type KeepAwakeHandlers = Pick<Handlers, 'keepAwake' | 'setKeepAwake'>;
type BlockerType = 'prevent-app-suspension' | 'prevent-display-sleep';

interface SavedKeepAwake {
  mode: KeepAwakeMode;
  keepDisplay: boolean;
}

/** The saved preference; anything unreadable falls back to `off` with screen sleep allowed. */
function readSaved(file: string): SavedKeepAwake {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      mode?: unknown;
      keepDisplay?: unknown;
    };

    const mode = KeepAwakeMode.safeParse(saved?.mode);

    return {
      mode: mode.success ? mode.data : 'off',
      keepDisplay: saved?.keepDisplay === true,
    };
  } catch {
    return {mode: 'off', keepDisplay: false};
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
 * By default it holds `prevent-app-suspension`, which keeps the system up while letting the screen turn off and lock.
 * When `keepDisplay` is enabled, it holds `prevent-display-sleep` instead so the screen also stays on and unlocked.
 * On a Mac, `caffeinate -s` runs alongside either blocker to hold off lid-closed system sleep on AC power.
 */
export class KeepAwake {
  private readonly filePath: () => string;
  private mode: KeepAwakeMode = 'off';
  private keepDisplay = false;
  private working = false;
  private disposed = false;
  /** The power save blocker held while the computer is kept awake. */
  private blocker: number | undefined;
  /** Which Electron powerSaveBlocker type is currently held. */
  private blockerType: BlockerType | undefined;
  /** `caffeinate -s`, run alongside the blocker on a Mac. */
  private caffeinate: ChildProcess | undefined;
  /** What the window was last told, so it hears only of changes. */
  private told: KeepAwakeState = {
    mode: 'off',
    keepDisplay: false,
    active: false,
  };

  constructor(
    file: string | (() => string),
    private readonly onChange: (state: KeepAwakeState) => void,
    opts?: {deferStart?: boolean},
  ) {
    this.filePath = typeof file === 'function' ? file : () => file;

    if (!opts?.deferStart) {
      const saved = readSaved(this.filePath());
      this.mode = saved.mode;
      this.keepDisplay = saved.keepDisplay;
      this.told = this.hold();
    }
  }

  get state(): KeepAwakeState {
    return {
      mode: this.mode,
      keepDisplay: this.keepDisplay,
      active: this.blocker !== undefined,
    };
  }

  /** Reads the saved choice from disk and applies it (at startup once ready, or after switching data folders). */
  reload(): KeepAwakeState {
    if (this.disposed) return this.state;
    const saved = readSaved(this.filePath());
    this.mode = saved.mode;
    this.keepDisplay = saved.keepDisplay;
    this.update();

    return this.state;
  }

  /** The host's word on whether any agent is working. */
  setWorking(working: boolean): void {
    this.working = working;
    this.update();
  }

  setMode(mode: KeepAwakeMode): KeepAwakeState {
    return this.set({mode});
  }

  set(update: KeepAwakeMode | KeepAwakeUpdate): KeepAwakeState {
    const patch: KeepAwakeUpdate =
      typeof update === 'string' ? {mode: update} : update;

    let changed = false;

    if (patch.mode !== undefined && patch.mode !== this.mode) {
      this.mode = patch.mode;
      changed = true;
    }

    if (
      patch.keepDisplay !== undefined &&
      patch.keepDisplay !== this.keepDisplay
    ) {
      this.keepDisplay = patch.keepDisplay;
      changed = true;
    }

    if (changed) this.save();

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
      setKeepAwake: update => this.set(update),
    };
  }

  /** Holds the blocker while the computer should stay awake and lets it go once it needn't; the state that leaves. */
  private hold(): KeepAwakeState {
    const awake =
      !this.disposed &&
      (this.mode === 'always' || (this.mode === 'agents' && this.working));

    const desiredType: BlockerType = this.keepDisplay
      ? 'prevent-display-sleep'
      : 'prevent-app-suspension';

    if (awake) {
      if (this.blocker === undefined) {
        this.blocker = powerSaveBlocker.start(desiredType);
        this.blockerType = desiredType;
        const child = caffeinate();
        this.caffeinate = child;
        child?.once('exit', () => {
          if (this.caffeinate === child) this.caffeinate = undefined;
        });
      } else if (this.blockerType !== desiredType) {
        powerSaveBlocker.stop(this.blocker);
        this.blocker = powerSaveBlocker.start(desiredType);
        this.blockerType = desiredType;
      }
    } else if (this.blocker !== undefined) {
      this.release();
    }

    return this.state;
  }

  private release(): void {
    if (this.blocker !== undefined) {
      powerSaveBlocker.stop(this.blocker);
      this.blocker = undefined;
      this.blockerType = undefined;
    }

    this.caffeinate?.kill();
    this.caffeinate = undefined;
  }

  private update(): void {
    const state = this.hold();
    if (
      state.mode === this.told.mode &&
      state.keepDisplay === this.told.keepDisplay &&
      state.active === this.told.active
    )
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
        `${JSON.stringify({mode: this.mode, keepDisplay: this.keepDisplay}, null, 2)}\n`,
        'utf8',
      );
    } catch (err) {
      console.error('Failed to save keep-awake.json:', err);
    }
  }
}
