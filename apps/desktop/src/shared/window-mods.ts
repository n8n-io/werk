/** What the page and its preload agree on to run mods' scripts in the window (`preload/window-mods.ts`). */
import type {
  WerkCommand,
  WerkCommandResult,
  WerkQuestion,
  WerkRegion,
} from '@n8n-werk/protocol/host-api/window-mods';

/** Asks main whether this start of the app runs none of them. */
export const WINDOW_MODS_OFF_CHANNEL = 'n8n-werk:window-mods-off';
/** Says the page is new (false) or runs one (true), after which main opens only what the page says it opens itself. */
export const WINDOW_MODS_RUN_CHANNEL = 'n8n-werk:window-mods-run';
/** Says so, answered at once, so main knows before the address gets there. */
export const PAGE_OPENS_CHANNEL = 'n8n-werk:page-opens';
/** The app's switch for running none. */
export const NO_WINDOW_MODS_SWITCH = 'no-window-mods';

/**
 * In the page's address when it must start none, as chosen after the window froze or crashed. A reload can't change
 * the preload's arguments, so this is how it's told.
 */
export const NO_WINDOW_MODS = 'noWindowMods';

/** Why none run: started with the switch or with Shift held, or loaded again without them after a freeze. */
export type WindowModsOff = 'switch' | 'shift' | 'reload';

/**
 * What the app does for one start of one mod. Every value crosses between script contexts, so there is only plain data
 * and functions here; what needs the page's own objects, such as keys and elements, is in the kit.
 */
export interface WindowModBridge {
  readonly mod: {readonly id: string; readonly name: string};
  readonly mac: boolean;
  readonly hasHost: boolean;
  /** What the mod stored before, by key, as JSON. */
  readonly stored: Record<string, string>;
  /** The mod's settings when it started, by key. */
  readonly settings: Record<string, string | number | boolean>;
  /** The kit is up; `stop` ends the mod and says what went wrong doing so. */
  ready(stop: () => string[]): void;
  /** The mod's script ran to its end, or threw. */
  started(): void;
  /** Something the mod's code threw. */
  failed(message: string): void;
  listCommands(): WerkCommand[];
  runCommand(id: string): WerkCommandResult;
  addCommand(
    command: {id: string; title: string; keywords?: string},
    run: () => void,
  ): () => void;
  setFocus(region: WerkRegion): boolean;
  /** Remembers where the keyboard is; what it returns puts it back. */
  saveFocus(): () => boolean;
  composerText(): string;
  insertInComposer(text: string): boolean;
  replacePalette(open: () => boolean): () => void;
  openPalette(query: string): boolean;
  colorMode(): 'light' | 'dark';
  watchColorMode(fn: (mode: 'light' | 'dark') => void): () => void;
  colorsChanged(): void;
  approvalWaiting(): boolean;
  watchApproval(fn: (waiting: boolean) => void): () => void;
  /** Hears all of the mod's settings each time one changed. */
  watchSettings(
    fn: (settings: Record<string, string | number | boolean>) => void,
  ): () => void;
  watchQuestions(fn: (questions: WerkQuestion[]) => void): () => void;
  answerQuestion(
    id: string,
    answers: Record<string, string | string[]>,
  ): boolean;
  /** Keeps a value as JSON; undefined deletes it. */
  store(key: string, json: string | undefined): void;
  callHost(method: string, payload: unknown): Promise<unknown>;
  onHostEvent(event: string, fn: (data: unknown) => void): () => void;
}

/** What the preload gives the page, as `window.n8nWerkWindowMods`; absent on the web. */
export interface WindowModsPreload {
  /** Why none may run since the app started; null when they may. */
  off(): Promise<WindowModsOff | null>;
  /** Tells main that the app itself, or the user's click, opens this address outside the window. */
  opens(url: string): void;
  /** Runs a script in a context of its own, over `bridge`. */
  start(code: string, bridge: WindowModBridge): void;
}
