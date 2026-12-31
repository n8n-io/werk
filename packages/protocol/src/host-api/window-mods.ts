/// <reference lib="dom" />

/**
 * What a mod's script in the window finds as `werk`. Mods are written against this, and `packages/host/scripts/mod-types.ts`
 * publishes it to them, so a change here is a change for every mod.
 */

/** One thing the app can do, as the command palette names it. */
export interface WerkCommand {
  id: string;
  title: string;
  keywords?: string;
  /** Its keys as the app shows them, e.g. `⌘B`. */
  shortcut?: string;
  /** Why it can't run now, for the user; absent when it can. */
  unavailable?: string;
}

export type WerkCommandResult = {ok: true} | {ok: false; reason: string};

/** A command a mod adds to the palette. */
export interface WerkCommandInput {
  /** Unique within the mod. Everyone else knows it as `mod:<mod id>/<id>`. */
  id: string;
  title: string;
  keywords?: string;
  run(): void;
}

export type WerkRegion = 'sidebar' | 'transcript' | 'composer' | 'panel';

export interface WerkQuestionOption {
  label: string;
  description?: string;
  /** The one the agent would pick. */
  recommended?: boolean;
}

/** One of the things asked in a `WerkQuestion`. */
export interface WerkQuestionItem {
  /** What `answer` calls it. */
  id: string;
  /** `choice`: pick from the options; `confirm`: one of two; `text`: a typed answer. */
  type: 'choice' | 'confirm' | 'text';
  prompt: string;
  /** Markdown shown under the prompt. */
  details?: string;
  /** Empty for `text`. */
  options: WerkQuestionOption[];
  /** Several options may be picked. */
  multiple: boolean;
  /** An answer in the user's own words is fine, also beside options. */
  allowsText: boolean;
  /** `text`: more than a line is expected. */
  multiline?: boolean;
  placeholder?: string;
  /** `text`: an answer to start from. */
  default?: string;
}

/** What the agent stopped to ask: one card, with one or more questions. */
export interface WerkQuestion {
  id: string;
  /** The thread's id. */
  thread: string;
  /** The first prompt, for a heading. */
  title: string;
  questions: WerkQuestionItem[];
}

export interface WerkWindow {
  readonly mod: {readonly id: string; readonly name: string};
  /**
   * Runs when the mod stops: turned off, reloaded, or the app is leaving. What was registered through `werk` is removed
   * anyway; remove here what you added to the page yourself (listeners, timers, observers).
   */
  onStop(fn: () => void): void;

  readonly commands: {
    /** The app's shared actions, the palette's other top-level rows, and mods' commands, as they are now. */
    list(): WerkCommand[];
    /** Synchronous, so a key can run one. `reason` is for the user. */
    run(id: string): WerkCommandResult;
    /** Adds a command to the palette, as `mod:<mod id>/<id>`. Returns how to take it out. */
    register(command: WerkCommandInput): () => void;
  };

  readonly keys: {
    /**
     * Takes `Cmd+Shift+P` (Cmd is Ctrl off macOS), or keys pressed after each other such as `g t`. Keys without Cmd or
     * Ctrl aren't taken while typing, and a terminal keeps all but Cmd's on macOS. The app's own shortcuts come first.
     */
    on(keys: string, run: (event: KeyboardEvent) => void): () => void;
  };

  readonly focus: {
    /** Moves the keyboard. False when that region isn't on screen. */
    set(region: WerkRegion): boolean;
  };

  readonly composer: {
    /** What's written in the message box; empty when there is none. */
    text(): string;
    /** Writes at the cursor. It never sends. False when there's no message box. */
    insert(text: string): boolean;
  };

  readonly ui: {
    /** An element of the mod's own over the page. It ignores the pointer, except where a child sets `pointer-events: auto`. */
    root(): HTMLElement;
    /** Adds CSS to the page, such as a theme's variables. Returns how to remove it. */
    style(css: string): () => void;
  };

  readonly palette: {
    /** Cmd+K opens this instead. Return false, or throw, and Werk's own opens. */
    replace(open: () => boolean | void): () => void;
  };

  readonly questions: {
    /** What the agent asks in the thread on screen; called at once and on every change. Never approvals. */
    watch(fn: (questions: WerkQuestion[]) => void): () => void;
    /**
     * Answers a question, by the ids of its `questions`: the label of an option, several labels, or the user's own
     * words. Those left out count as skipped. Only while handling the user's own key or click; false otherwise.
     */
    answer(id: string, answers: Record<string, string | string[]>): boolean;
  };

  /** Kept with the mod on this computer. Values are JSON, 1 MB in all. */
  readonly storage: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };

  /** The mod's own `host.ts`. */
  readonly host: {
    /** Calls what it registered with `ctx.rpc.handle`. Rejects when the mod has no `host.ts`. */
    call<T = unknown>(method: string, payload?: unknown): Promise<T>;
    /** Hears what it sends with `ctx.emit`. */
    on(event: string, fn: (data: unknown) => void): () => void;
  };
}
