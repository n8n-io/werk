/// <reference lib="dom" />

/**
 * What a mod's script in the window finds as `werk`. Mods are written against this, and `packages/host/scripts/mod-types.ts`
 * publishes it to them, so a change here is a change for every mod.
 */

/** One thing the app can do, as the command palette names it. */
export interface WerkCommand {
  id: string;
  title: string;
  /** The palette's section it's in, e.g. `Panels`. */
  group: string;
  /** The mod it's from; absent for the app's own. */
  mod?: {id: string; name: string};
  /** It doesn't do something by itself: it opens a list in Werk's own palette, such as the models to pick from. */
  opensList?: boolean;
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
    /**
     * Synchronous, so a key can run one. `reason` is for the user. `archive-thread` and `close-tab` can end running
     * work, so they only run while handling the user's own key or click: not from a timer, a promise or an event.
     */
    run(id: string): WerkCommandResult;
    /** Adds a command to the palette, as `mod:<mod id>/<id>`. Returns how to take it out. */
    register(command: WerkCommandInput): () => void;
  };

  readonly keys: {
    /**
     * Takes `Cmd+Shift+P` (Cmd is Ctrl off macOS), or keys pressed after each other such as `g t`. Keys without Cmd or
     * Ctrl aren't taken while typing, and a terminal keeps all but Cmd's on macOS. The app's own shortcuts come first,
     * then what mods `capture`. While the keyboard is in another mod's part of the page, nothing runs.
     */
    on(keys: string, run: (event: KeyboardEvent) => void): () => void;
    /**
     * For a mod with modes, such as Vim: hears every key press the app's shortcuts left, before the page does. Return
     * true to take it; then no one else gets it. That includes keys typed in a field or a terminal, so take only what
     * you mean to. Where several mods capture, they are asked in the order they started, one mod's own handlers in the
     * order they were added, and all of them before any mod's `on`. Not asked while the keyboard is in another mod's
     * part of the page, or while a character is being composed.
     */
    capture(handler: (event: KeyboardEvent) => boolean | void): () => void;
    /**
     * For your own `keydown` listeners on the page: whether this press is yours to take. False when the app or another
     * mod already took it, while a character is being composed, and while the keyboard is in another mod's part of the
     * page. That is an element inside its `ui.root()`, or one it marked with `data-werk-mod="<its id>"`; mark what you
     * add elsewhere the same way, and other mods leave your keys alone.
     */
    isMine(event: KeyboardEvent): boolean;
  };

  readonly focus: {
    /** Moves the keyboard. False when that region isn't on screen. */
    set(region: WerkRegion): boolean;
    /**
     * Remembers where the keyboard is, with the cursor in the text, and returns how to put it back. In a command run
     * from Werk's palette that's where it was before the palette. What it returns says false when that place is gone.
     */
    save(): () => boolean;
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
    /** Adds CSS to the page, such as a theme's variables (then see `theme.changed`). Returns how to remove it. */
    style(css: string): () => void;
  };

  readonly theme: {
    /** What the app shows now, also when the user left it to the system. */
    mode(): 'light' | 'dark';
    /** Called when that changes, not at once. */
    onChange(fn: (mode: 'light' | 'dark') => void): () => void;
    /**
     * Say so after you changed the page's colours with `ui.style`: code editors, terminals and diagrams read them only
     * then. Once you used it, it's done for you when the mod stops.
     */
    changed(): void;
  };

  readonly palette: {
    /** Cmd+K opens this instead. Return false, or throw, and Werk's own opens. */
    replace(open: () => boolean | void): () => void;
    /**
     * Opens Werk's own, whatever replaced it, with `query` already typed. Take your own off the page first, so that the
     * keyboard goes back to where it was. False when it can't open.
     */
    open(query?: string): boolean;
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

  readonly approvals: {
    /** Whether the thread on screen waits for the user to allow or reject something. Only that; answering is theirs. */
    waiting(): boolean;
    /** Called when that changes, not at once. */
    onChange(fn: (waiting: boolean) => void): () => void;
  };

  /**
   * The mod's `settings` from `mod.json`, as the user set them in Settings → Mods. Changing one needs no new approval.
   * It's the value for all workspaces: one set for a single workspace is only for `host.ts`.
   */
  readonly settings: {
    /** What the user chose, else the `default`; undefined when there's neither. */
    get<T extends string | number | boolean = string | number | boolean>(
      key: string,
    ): T | undefined;
    /** Called with the ones that changed, by key; undefined for one that has no value any more. */
    onChange(
      fn: (
        changed: Record<string, string | number | boolean | undefined>,
      ) => void,
    ): () => void;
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
