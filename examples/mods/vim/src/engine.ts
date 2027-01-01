// The engine: one listener reads every key before the page does, works out from where the keyboard is what it means
// (`page.ts`, `keys.ts`), and runs it: a motion (`cursor.ts`, `monaco.ts`), or a command of the app by its id.
//
// The keys come from `werk.keys.capture`: what the app's shortcuts and other mods' panels leave. Every Cmd key is left
// alone too, and nothing is read in a terminal or an editor.

import type {Config} from './config.ts';
import {TextCursor} from './cursor.ts';
import {type LinkHint, linkHints, press} from './hints.ts';
import {ACTIONS, type Action, type Own, type When} from './keymap.ts';
import {
  countWith,
  type Hint,
  hintsAfter,
  matchKeys,
  repeats,
  tokenOf,
} from './keys.ts';
import {CodeCursor} from './monaco.ts';
import {
  choices,
  codeRegion,
  composer,
  contextsAt,
  controlsIn,
  type Direction,
  enterArea,
  field,
  fileRows,
  focused,
  focusOn,
  focusPane,
  inApproval,
  inRail,
  isActiveRow,
  isComposer,
  isControl,
  isEditor,
  isOn,
  isPicked,
  isTyping,
  type Mode,
  modeAt,
  neighbour,
  overlay,
  pane,
  railRows,
  scrollerIn,
  scrollerOf,
  sessionRows,
  suggesting,
  tabCount,
  textRegion,
  unmark,
} from './page.ts';
import {matchesIn, paintMatches} from './search.ts';

export interface VimState {
  readonly mode: Mode;
  /** The count and keys typed so far of a longer binding. */
  readonly pending: string;
  /** What may follow them, or every key here (`?`). */
  readonly hints: readonly Hint[];
  /** The labels on everything pressable, narrowed as they are typed. */
  readonly links: readonly LinkHint[];
  /** The field of `/` is open. */
  readonly searching: boolean;
  /** What just happened or couldn't, for a moment. */
  readonly note: string;
}

export interface VimHost {
  /** Hears every key press that may be the mod's, and takes those it says yes to. Returns how to stop. */
  capture(handler: (event: KeyboardEvent) => boolean): () => void;
  config(): Config;
  run(id: string): {ok: true} | {ok: false; reason: string};
  insert(text: string): boolean;
  focusComposer(): boolean;
  /** An element of the mod's own over the page, for the cursor in code. */
  root(): HTMLElement;
  changed(state: VimState): void;
}

const IDLE: VimState = {
  mode: 'normal',
  pending: '',
  hints: [],
  links: [],
  searching: false,
  note: '',
};

/** After a thread is opened from normal mode its composer takes the keyboard; for this long it is given back. */
const STAY_NORMAL_MS = 1500;
const NOTE_MS = 1600;
const SENT_MS = 500;
/**
 * What acts on the cursor, and so waits until it has arrived; a plugin's commands may too. Nothing else waits: it may
 * move the keyboard (writing, a search, a pane, the terminal), and the keys after it are then not Vim's to hold.
 */
const WAITS = /^(cursor|visual|copy|scroll|search\.(next|previous)$|werk:mod:)/;
/** What leaves for another tab or thread. It waits only behind a copy, which is of the text here. */
const LEAVES = /^werk:(next-tab|prev-tab|next-needy)$/;
const COPIES = /^(copy|visual\.copy$|werk:mod:)/;

/** How quickly the two characters of `insertEscape` must follow each other. */
const ESCAPE_MS = 200;
const LINE_PX = 60;
/** When to look again after a press that may open something: a file or a thread is drawn a moment later. */
const SETTLE_MS = [100, 300, 1000];
/** How long `gg` and `/` wait for earlier turns of the conversation. */
const EARLIER_MS = 700;
/** How often in a row nothing may come before that is all there is. */
const TRIES = 4;

const isOwn = (action: Action): action is Own => Object.hasOwn(ACTIONS, action);

export function startVim(host: VimHost) {
  const textCursor = new TextCursor(textRegion);
  const codeCursor = new CodeCursor(() => host.root());
  const stop = new AbortController();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let state = IDLE;
  let typed = '';
  let count: number | undefined;
  let stayNormalUntil = 0;
  /** Whether the keyboard rested in normal mode before it went into a dialog or a menu. */
  let resting = true;
  /** What had the keyboard last, to know it came out of a dialog. */
  let wasIn: 'overlay' | 'page' = 'page';
  /** Whether Space was taken: its release would press a focused button. */
  let spaced = false;
  let pointing = false;
  /** When Tab was last pressed: the user walking to a button themselves. */
  let tabbedAt = -1000;
  /** When Esc was last pressed: what closed a dialog, rather than something picked in it. */
  let escapedAt = -1000;
  let escapeFrom = -1000;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  /** What `/` looks in, and where it was asked from, as its field takes the keyboard. */
  let looking: {
    text: HTMLElement | null;
    code: HTMLElement | null;
    back: Element | null;
  } | null = null;

  let query = '';
  /** Goes up with each search, key and press of the pointer, so that a walk through the turns gives up. */
  let walking = 0;
  /** The keys typed while the cursor is on its way to an end of the text (`gg`, `G`), which are read once it's there. */
  let held: KeyboardEvent[] | undefined;
  let stopped = false;

  const setState = (next: Partial<VimState>) => {
    if (stopped) return;
    const differs = (Object.keys(next) as (keyof VimState)[]).some(
      key => state[key] !== next[key],
    );

    if (!differs) return;
    state = {...state, ...next};
    host.changed(state);
  };

  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);

    timers.add(timer);
  };

  const wait = (ms: number) => new Promise<void>(done => later(done, ms));

  const frames = async (n: number) => {
    for (let i = 0; i < n; i++)
      await new Promise<void>(done => requestAnimationFrame(() => done()));
  };

  const note = (text: string) => {
    if (noteTimer !== undefined) clearTimeout(noteTimer);
    setState({note: text});
    noteTimer = setTimeout(() => setState({note: ''}), NOTE_MS);
  };

  /** The cursor of what the pane shows. */
  const code = (): CodeCursor | null => {
    const root = codeRegion();

    return root === null ? null : codeCursor.at(root);
  };

  const cursor = () => code() ?? textCursor;
  const selecting = () =>
    textCursor.selecting !== undefined || codeCursor.selecting !== undefined;

  const contextsNow = (at: Element | null) => contextsAt(at, selecting());

  const endRun = () => {
    typed = '';
    count = undefined;
    setState({pending: '', hints: IDLE.hints});
  };

  const hintsAt = (contexts: readonly When[], keys: string) =>
    hintsAfter(host.config().keymaps, host.config().groups, contexts, keys);

  /** Shows the mode and the cursor as they are now. */
  const sync = () => {
    if (stopped) return;
    const at = focused();
    if (state.searching) return;
    const mode = modeAt(at, selecting());
    setState({mode});
    if (pointing) return;

    if (mode !== 'insert' && !inRail(at) && choices() === null) {
      const inCode = code();

      if (inCode) {
        textCursor.hide();
        inCode.show();
      } else {
        codeCursor.hide();
        textCursor.show();
      }
    } else {
      textCursor.hide();
      codeCursor.hide();
    }
  };

  const settle = () => {
    for (const ms of SETTLE_MS) later(sync, ms);
  };

  const toNormal = () => {
    textCursor.cancel();
    codeCursor.cancel();
    const at = focused();

    const open = overlay();

    // Out of a dialog's field, to the dialog: Esc again closes it.
    if (open !== undefined && isTyping(at) && open.contains(at)) focusOn(open);
    else focusPane();

    sync();
  };

  /** Puts the caret of `editor` where the cursor is, and the keyboard in it. */
  const writeAt = (editor: HTMLElement) => {
    if (code()?.press()) return;
    const point = textCursor.point;
    editor.focus();
    if (point && editor.contains(point.node))
      getSelection()?.collapse(point.node, point.offset);
  };

  const toInsert = (): boolean => {
    stayNormalUntil = 0;
    // In a file, that file, also when another pane shows the message box.
    const here = inRail(focused()) ? null : field();
    if (isEditor(here)) writeAt(here as HTMLElement);
    else if (!host.focusComposer()) field()?.focus();
    else if (!isTyping(focused())) composer()?.focus();

    return isTyping(focused());
  };

  const openSession = (row: HTMLElement) => {
    stayNormalUntil = performance.now() + STAY_NORMAL_MS;
    row.click();
    later(toNormal, 0);
    settle();
  };

  const stepSession = (step: 1 | -1): boolean => {
    const rows = sessionRows();
    const at = rows.findIndex(isActiveRow);
    const row = at === -1 ? rows.at(step === 1 ? 0 : -1) : rows[at + step];
    if (row === undefined) return false;
    openSession(row);

    return true;
  };

  const toRail = (): boolean => {
    const land = () => {
      const rows = railRows();
      textCursor.hide();
      codeCursor.hide();
      (rows.find(isActiveRow) ?? rows[0])?.focus();
      sync();

      return rows.length > 0;
    };

    if (land()) return true;
    if (!host.run('sidebar').ok) return false;
    later(land, 250);

    return true;
  };

  const toArea = (direction: Direction): boolean => {
    const area = neighbour(direction);
    if (area === undefined) return false;
    textCursor.cancel();
    codeCursor.cancel();
    enterArea(area);

    return true;
  };

  const moveRow = (to: number | 'first' | 'last'): boolean => {
    const rows = railRows();
    const at = rows.findIndex(row => row.contains(focused()));
    const next =
      to === 'first'
        ? 0
        : to === 'last'
          ? rows.length - 1
          : Math.max(0, Math.min(rows.length - 1, at + to));

    rows[next]?.focus();
    rows[next]?.scrollIntoView({block: 'nearest'});

    return rows.length > 0;
  };

  const scroll = (by: (height: number) => number): boolean => {
    if (overlay() === undefined && (code() || textRegion())) {
      cursor().scroll(by);

      return true;
    }

    const root = choices() ?? pane();
    const scroller = root === null ? null : scrollerIn(root);
    scroller?.scrollBy({top: by(scroller.clientHeight)});

    return scroller !== null;
  };

  /** The first turn of the conversation drawn in `region`; the app draws the last 20 and more as one scrolls up. */
  const firstTurn = (region: HTMLElement): number =>
    Number(region.querySelector<HTMLElement>('[data-turn]')?.dataset.turn ?? 0);

  /**
   * Scrolls up until the conversation's first turn is drawn, or nothing more comes. The app loads as its top comes
   * into view: where nothing came, the view leaves the top and comes back.
   */
  const drawEarlier = async (region: HTMLElement): Promise<void> => {
    const scroller = scrollerOf(region);
    if (scroller === null) return;
    const run = walking;
    let tries = 0;

    while (
      !stopped &&
      run === walking &&
      region.isConnected &&
      firstTurn(region) > 0 &&
      tries < TRIES
    ) {
      const before = firstTurn(region);
      note(`Loading earlier turns… ${before} to go`);
      // Away from the top and back, two frames apart, for the app to see it come into view.
      scroller.scrollTop = scroller.clientHeight * 2;
      await frames(2);
      scroller.scrollTop = 0;
      const until = performance.now() + EARLIER_MS;
      while (firstTurn(region) === before && performance.now() < until)
        await wait(16);
      tries = firstTurn(region) === before ? tries + 1 : 0;
    }

    setState({note: ''});
  };

  const toEdge = (which: 'first' | 'last') => (): boolean => {
    const going = code() ? code()?.edge(which) : toEnd(which);
    if (going) void holdKeys(going);

    return true;
  };

  /** Brings the message box into view from a file's tab, tab by tab: the app has no command that does. */
  const toComposer = async (): Promise<boolean> => {
    for (let left = tabCount(); composer() === null && left > 0; left--) {
      if (!host.run('next-tab').ok) return false;
      await frames(2);
    }

    return composer() !== null;
  };

  /** Better no copy than one with a hole. */
  const tooFar = (): boolean => {
    if (code() || !textCursor.hasHoles()) return false;
    note('Too far apart: the app hasn’t drawn all of it. Select less');

    return true;
  };

  const quote = async (): Promise<void> => {
    if (tooFar()) return;
    // The first line keeps its indent, as the others do.
    const text = (await cursor().text()).replace(/^(\s*\n)+/, '').trimEnd();
    if (text === '') return note('Nothing selected');
    textCursor.cancel();
    codeCursor.cancel();
    if (!(await toComposer())) return note('No message box here');
    stayNormalUntil = 0;
    const lines = text.split('\n').map(line => `> ${line}`.trimEnd());
    const written = composer()?.textContent?.trim() ?? '';
    host.focusComposer();
    composer()?.focus();
    if (!host.insert(`${written ? '\n\n' : ''}${lines.join('\n')}\n\n`))
      note("Couldn't quote into the message box");
    sync();
  };

  const copy = async (line: boolean): Promise<void> => {
    if (!line && tooFar()) return;
    const at = cursor();
    const done = await (line ? at.copyLine() : at.copy());
    at.cancel();
    note(done ? 'Copied' : "Couldn't copy");
    sync();
  };

  // ---- Search ----

  /** Paints what `typedSoFar` finds, while it is typed. */
  const searchPreview = (typedSoFar: string) => {
    const region = looking?.text;
    paintMatches(
      region ? matchesIn(region, typedSoFar).map(each => each.range) : [],
    );
  };

  /**
   * Moves to the next or previous place `query` is, from the cursor. The app keeps the turns far from view empty, so
   * a conversation is gone through turn by turn, each brought into view to be read.
   */
  const find = async (
    way: 'forward' | 'backward',
    fromHere = false,
  ): Promise<void> => {
    if (query === '') return note('Search with / first');
    const inCode = code();

    if (inCode) {
      note(`Searching… /${query}`);
      if (!(await inCode.search(query, way, fromHere)))
        note(`Not found: ${query}`);
      else note(`/${query}`);

      return sync();
    }

    const region = textRegion();
    if (region === null) return note('Nothing to search here');
    const run = ++walking;
    const scroller = scrollerOf(region);
    const before = scroller?.scrollTop ?? 0;
    const head = textCursor.point;
    const at = document.createRange();
    if (head) at.setStart(head.node, head.offset);
    const side = (range: Range) =>
      range.compareBoundaryPoints(Range.START_TO_START, at);

    const onSide = (range: Range) => {
      if (!head) return true;
      if (way === 'backward') return side(range) < 0;

      return side(range) > (fromHere ? -1 : 0);
    };

    const pick = (found: ReturnType<typeof matchesIn>) =>
      way === 'forward' ? found[0] : found.at(-1);

    const land = (next: ReturnType<typeof matchesIn>[number]) => {
      paintMatches(matchesIn(region, query).map(each => each.range));
      textCursor.goTo(next.node, next.offset);
      sync();
      note(`/${query}`);
    };

    const turns = () => [
      ...region.querySelectorAll<HTMLElement>(':scope [data-turn]'),
    ];

    if (turns().length === 0) {
      const found = matchesIn(region, query);
      const next =
        pick(found.filter(each => onSide(each.range))) ?? pick(found);

      return next ? land(next) : note(`Not found: ${query}`);
    }

    const step = way === 'forward' ? 1 : -1;
    const from = turns().findIndex(each => head && each.contains(head.node));
    let index =
      from === -1 ? (way === 'forward' ? 0 : turns().length - 1) : from;

    let wrapped = false;
    let first = from !== -1;

    while (run === walking && !stopped) {
      let turn = turns()[index];

      if (turn === undefined) {
        // Past an end: earlier turns are drawn first, then the search goes round once.
        if (way === 'backward' && firstTurn(region) > 0) {
          const left = turns().length;
          await drawEarlier(region);
          index = turns().length - left - 1;
          continue;
        }

        if (wrapped) break;
        wrapped = true;
        if (way === 'forward') await drawEarlier(region);
        index = way === 'forward' ? 0 : turns().length - 1;
        continue;
      }

      if (!turn.textContent) {
        note(`Searching… /${query}`);
        turn.scrollIntoView({block: 'center'});
        const until = performance.now() + 200;

        while (!turn.textContent && performance.now() < until) {
          await wait(16);
          turn = turns()[index] ?? turn;
        }
      }

      const found = matchesIn(turn, query);
      const next = pick(
        first ? found.filter(each => onSide(each.range)) : found,
      );

      first = false;
      if (next !== undefined) return land(next);
      index += step;
    }

    if (run !== walking || stopped) return;
    if (scroller) scroller.scrollTop = before;
    note(`Not found: ${query}`);
    sync();
  };

  /**
   * `gg` and `G` in a conversation: at once where that end is drawn, else (the promise) once it is. A key or a press
   * meanwhile ends it: the page may show another thread by then.
   */
  const toEnd = (which: 'first' | 'last'): Promise<void> | undefined => {
    const region = textRegion();
    if (region === null) return undefined;
    const run = walking;
    const over = () => stopped || run !== walking || textRegion() !== region;
    const turns = [...region.querySelectorAll('[data-turn]')];
    const turn = which === 'first' ? turns[0] : turns.at(-1);
    const isDrawn =
      turn === undefined ||
      (Boolean(turn.textContent) &&
        (which === 'last' || firstTurn(region) === 0));

    if (isDrawn) textCursor.edge(which);

    const settled = async () => {
      if (which === 'first' && !isDrawn) await drawEarlier(region);
      const scroller = scrollerOf(region);

      for (let i = 0; i < 2 && scroller && !over(); i++) {
        scroller.scrollTop = which === 'first' ? 0 : scroller.scrollHeight;
        await wait(50);
      }

      if (over()) return;
      if (!isDrawn) textCursor.edge(which);
      sync();
    };

    const going = settled();

    return isDrawn ? undefined : going;
  };

  /** Keeps the keys typed until `going` is over, then reads them: `ggyy` copies the line it ends on. */
  const holdKeys = async (going: Promise<void>): Promise<void> => {
    if (held) return;
    const keys: KeyboardEvent[] = [];
    held = keys;
    await going;
    // A key that couldn't wait ended this.
    if (held !== keys) return;
    held = undefined;

    while (keys.length > 0 && !stopped) {
      // One of them set out for an end again.
      if (held) return void (held as KeyboardEvent[]).push(...keys);
      const event = keys.shift() as KeyboardEvent;
      // Taken from the page already: after a quote they are words for the message box.
      if (isTyping(focused()) && event.key.length === 1 && !event.ctrlKey)
        document.execCommand('insertText', false, event.key);
      else pressed(event);
    }
  };

  /**
   * Whether `token`, typed after the keys that wait, runs something that doesn't (`WAITS`). Leaves the run it ends in
   * `typed`, and says so when other keys waited, which are dropped.
   */
  const cannotWait = (waiting: readonly KeyboardEvent[], token: string) => {
    const {keymaps} = host.config();
    const contexts = contextsNow(focused());
    let before = '';
    let copies = false;

    const tokens = [...waiting.map(tokenOf), token];

    for (const [index, each] of tokens.entries()) {
      const keys = before === '' ? (each ?? '') : `${before} ${each}`;
      const match = matchKeys(keymaps, contexts, keys);
      const last = index === tokens.length - 1;

      if (match.kind === 'pending') before = keys;
      else if (
        last &&
        match.kind === 'run' &&
        !WAITS.test(match.action) &&
        !(copies && LEAVES.test(match.action))
      ) {
        typed = before;
        const own = before === '' ? 0 : before.split(' ').length;
        if (waiting.length > own)
          // Once the key itself has been read, which clears what was said before.
          later(() => note('Not all done: the text was still loading'), 0);

        return true;
      } else {
        before = '';
        if (match.kind === 'run' && COPIES.test(match.action)) copies = true;
      }
    }

    return false;
  };

  const openSearch = (): boolean => {
    looking = {text: textRegion(), code: codeRegion(), back: focused()};
    if (looking.text === null && looking.code === null) return false;
    setState({searching: true});

    return true;
  };

  /** Closes the field of `/`: with what was typed, or `null` for never mind. */
  const searchDone = (typedQuery: string | null) => {
    const back = looking?.back;
    setState({searching: false});
    if (back instanceof HTMLElement && back.isConnected) focusOn(back);

    if (typedQuery === null || typedQuery === '') {
      paintMatches([]);
      sync();
    } else {
      query = typedQuery;
      void find('forward', true);
    }

    looking = null;
  };

  const arrow = (
    key: 'ArrowDown' | 'ArrowUp' | 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End',
  ): boolean => {
    const rows = fileRows();
    const at = rows.indexOf(focused() as HTMLElement);

    if (at !== -1) {
      const row = rows[at] as HTMLElement;
      const open = row.getAttribute('aria-expanded');
      const to = {
        ArrowDown: at + 1,
        ArrowUp: at - 1,
        Home: 0,
        End: rows.length - 1,
        ArrowLeft: at,
        ArrowRight: at,
      }[key];

      if (key === 'ArrowRight' && open === 'false') row.click();
      else if (key === 'ArrowLeft' && open === 'true') row.click();
      else rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus();

      return true;
    }

    focused()?.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: key,
        bubbles: true,
        cancelable: true,
      }),
    );

    return true;
  };

  /** Among the controls of a dialog. */
  const stepControl = (by: number | 'first' | 'last'): boolean => {
    const root = choices();
    if (root === null) return false;
    const all = controlsIn(root);
    const at = all.indexOf(focused() as HTMLElement);
    const to =
      by === 'first'
        ? 0
        : by === 'last'
          ? all.length - 1
          : at === -1
            ? 0
            : Math.max(0, Math.min(all.length - 1, at + by));

    all[to]?.focus();
    all[to]?.scrollIntoView({block: 'nearest'});

    return all.length > 0;
  };

  const did = (run: () => unknown) => () => {
    void run();

    return true;
  };

  const times = (run: () => void) => (n: number) => {
    for (let i = 0; i < n; i++) run();

    return true;
  };

  /** What each action does, given the count typed; `false`: nothing to do here. */
  const own: Readonly<Record<Own, (n: number) => boolean>> = {
    'mode.normal': did(toNormal),
    'mode.insert': toInsert,
    'list.down': times(() => arrow('ArrowDown')),
    'list.up': times(() => arrow('ArrowUp')),
    'list.in': () => arrow('ArrowRight'),
    'list.out': () => arrow('ArrowLeft'),
    'list.open': did(() => (focused() as HTMLElement | null)?.click()),
    'list.first': () => arrow('Home'),
    'list.last': () => arrow('End'),
    'control.next': n => stepControl(n),
    'control.previous': n => stepControl(-n),
    'control.left': () => stepControl(-1),
    'control.right': () => stepControl(1),
    'control.first': () => stepControl('first'),
    'control.last': () => stepControl('last'),
    'control.pick': () => {
      const at = focused() as HTMLElement | null;
      if (at === null || inApproval(at)) return false;
      press(at);

      return true;
    },
    'control.press': () => {
      const at = focused() as HTMLElement | null;
      if (at === null || inApproval(at) || (isPicked(at) && isOn(at)))
        return false;
      press(at);
      later(sync, SENT_MS);

      return true;
    },
    'control.write': () => {
      const root = choices();
      const input = root === null ? undefined : controlsIn(root).find(isTyping);
      input?.focus();

      return input !== undefined;
    },
    'pane.left': () => toArea('left') || (!inRail(focused()) && toRail()),
    'pane.right': () => toArea('right'),
    'pane.up': () => toArea('up'),
    'pane.down': () =>
      toArea('down') ||
      (!inRail(focused()) && composer() !== null && toInsert()),
    'session.previous': () => stepSession(-1),
    'session.next': () => stepSession(1),
    'rail.focus': toRail,
    'rail.down': n => moveRow(n),
    'rail.up': n => moveRow(-n),
    'rail.first': () => moveRow('first'),
    'rail.last': () => moveRow('last'),
    'rail.open': () => {
      const row = focused();
      if (row instanceof HTMLElement) openSession(row);

      return true;
    },
    'cursor.left': times(() => cursor().chars('backward')),
    'cursor.right': times(() => cursor().chars('forward')),
    'cursor.down': times(() => cursor().line('forward')),
    'cursor.up': times(() => cursor().line('backward')),
    'cursor.wordNext': times(() => cursor().wordNext()),
    'cursor.wordBack': times(() => cursor().wordBack()),
    'cursor.wordEnd': times(() => cursor().wordEnd()),
    'cursor.lineStart': did(() => cursor().lineEdge('backward')),
    'cursor.lineEnd': did(() => cursor().lineEdge('forward')),
    'cursor.blockNext': times(() => {
      const at = code();
      if (at) at.part('forward');
      else textCursor.part('forward', 'block');
    }),
    'cursor.blockBack': times(() => {
      const at = code();
      if (at) at.part('backward');
      else textCursor.part('backward', 'block');
    }),
    'cursor.messageNext': times(() => {
      const at = code();
      if (at) at.part('forward');
      else textCursor.part('forward', 'message');
    }),
    'cursor.messageBack': times(() => {
      const at = code();
      if (at) at.part('backward');
      else textCursor.part('backward', 'message');
    }),
    'cursor.top': toEdge('first'),
    'cursor.bottom': toEdge('last'),
    'cursor.press': () => {
      const target = code() ? undefined : textCursor.pressable();
      if (target === undefined) return false;
      if (inApproval(target)) note('Approvals are yours to press');
      else press(target);

      return true;
    },
    'scroll.down': n => scroll(() => LINE_PX * n),
    'scroll.up': n => scroll(() => -LINE_PX * n),
    'scroll.halfDown': () => scroll(height => height / 2),
    'scroll.halfUp': () => scroll(height => -height / 2),
    'scroll.pageDown': () => scroll(height => height - LINE_PX),
    'scroll.pageUp': () => scroll(height => LINE_PX - height),
    'visual.chars': did(() => cursor().select('chars')),
    'visual.lines': did(() => cursor().select('lines')),
    'visual.swap': did(() => cursor().swap()),
    'visual.cancel': did(() => cursor().cancel()),
    'visual.copy': did(() => copy(false)),
    'visual.quote': did(quote),
    'copy.line': did(() => copy(true)),
    'hints.show': () => {
      const links = linkHints();
      typed = '';
      setState({links});

      return links.length > 0;
    },
    'help.show': did(() =>
      setState({hints: hintsAt(contextsNow(focused()), '')}),
    ),
    'search.open': openSearch,
    'search.next': times(() => void find('forward')),
    'search.previous': times(() => void find('backward')),
    'palette.open': () => {
      // Its shortcut, so that a palette another mod put in its place opens: `werk.palette.open` is always Werk's.
      const mac = /Mac/.test(navigator.platform);
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'k',
          code: 'KeyK',
          metaKey: mac,
          ctrlKey: !mac,
          bubbles: true,
          cancelable: true,
        }),
      );

      return true;
    },
  };

  /** Moving in the text takes the keyboard back from a button pressed before, or Enter would press that again. */
  const leaveControl = () => {
    if (choices() === null && isControl(focused())) focusPane();
  };

  /**
   * Another mod's command, which may move the cursor (README.md, "Plugins"): it finds it as the page's selection, in
   * the code editor as that of a text field, with the count typed before the keys, and the cursor goes where it leaves
   * it.
   */
  const runMods = (id: string, n: number) => {
    const {dataset} = document.documentElement;
    // Only where the cursor is: from the sidebar, say, there is none to lend.
    const back = contextsNow(focused()).includes('text')
      ? cursor().lend()
      : undefined;

    const at = focused();
    dataset.vimCount = String(n);

    try {
      return host.run(id);
    } finally {
      delete dataset.vimCount;
      // A command that put the keyboard somewhere itself knows best.
      if (back?.() && focused() === at) leaveControl();
    }
  };

  const run = (action: Action, label: string, n: number) => {
    if (isOwn(action)) {
      if (!own[action](n)) note(`Not here: ${label || action}`);
    } else {
      let reason = '';

      for (const part of action.split('|')) {
        const id = part.slice('werk:'.length);
        if (/^(next-tab|prev-tab|next-needy)$/.test(id))
          stayNormalUntil = performance.now() + STAY_NORMAL_MS;
        const result = id.startsWith('mod:') ? runMods(id, n) : host.run(id);

        if (result.ok) {
          reason = '';
          break;
        }

        reason = result.reason;
      }

      if (reason) note(reason);
      settle();
    }

    if (/^(cursor|visual|search)\.(?!press|open)/.test(action)) leaveControl();
    sync();
  };

  const take = (event: Event) => event.preventDefault();

  /** A key while labels show: one of a label's, or the end of them. */
  const readLink = (event: KeyboardEvent, token: string) => {
    take(event);
    typed += token.toLowerCase();
    const links = state.links.filter(({label}) => label.startsWith(typed));
    const only =
      links.length === 1 && links[0]?.label === typed ? links[0] : undefined;

    if (only === undefined && links.length > 0 && token.length === 1) {
      setState({links, pending: typed});

      return;
    }

    setState({links: IDLE.links});
    endRun();
    if (only === undefined) return;
    // A page that changed under the labels must not send a press elsewhere.
    if (only.element.isConnected && !inApproval(only.element))
      press(only.element);
    settle();
  };

  /** `insertEscape`, such as `jk`, typed at once in the message box: takes the first letter back and leaves. */
  const escapes = (event: KeyboardEvent, token: string): boolean => {
    const {insertEscape} = host.config();
    if (insertEscape === null) return false;
    const [first, second] = insertEscape;
    const quick = performance.now() - escapeFrom <= ESCAPE_MS;
    escapeFrom = 0;

    if (token === second && quick) {
      take(event);
      document.execCommand('delete');
      toNormal();

      return true;
    }

    if (token === first && !event.repeat) escapeFrom = performance.now();

    return false;
  };

  const pressed = (event: KeyboardEvent) => {
    if (!event.isTrusted || state.searching) return;
    pointing = false;
    const at = focused();
    // Said here too, as no `focusin` tells that the keyboard fell back to the page itself.
    if (!isTyping(at) && overlay() === undefined) resting = true;
    const token = tokenOf(event);

    // Not those typed elsewhere meanwhile, in a palette or the message box.
    if (held && token !== null && contextsNow(at).includes('text')) {
      if (token === 'Esc') {
        take(event);
        held.length = 0;
      } else if (cannotWait(held, token)) {
        held = undefined;
      } else {
        take(event);

        return void held.push(event);
      }
    }

    if (token === null) {
      // A Cmd key is the app's, and puts the keyboard where it wants.
      if (event.metaKey && event.key !== 'Meta') {
        walking++;
        if (held) held.length = 0;
        stayNormalUntil = 0;
        setState({links: IDLE.links});
        endRun();
        settle();
      }

      return;
    }

    walking++;
    if (event.key === 'Tab') tabbedAt = performance.now();
    if (event.key === 'Escape') escapedAt = performance.now();
    // A terminal keeps every key.
    if (contextsNow(at).length === 0) return;
    if (state.links.length > 0) return readLink(event, token);
    const contexts = contextsNow(at);
    const typing = isTyping(at);
    if (isComposer(at) && typed === '' && escapes(event, token)) return;

    if (token === 'Esc') {
      // A run, the help or the search's paint is what Esc closes first.
      if (typed !== '' || count !== undefined || state.hints.length > 0) {
        take(event);
        endRun();

        return;
      }

      if (!typing) paintMatches([]);

      // A field of the page may use Esc itself (a rename puts the old name back), as does the list of `@` over the
      // message box: it goes first, and the keyboard leaves only if it left the press alone and stayed.
      if (
        typing &&
        contexts[0] === 'insert' &&
        (!isComposer(at) || suggesting(at))
      ) {
        later(() => {
          if (!event.defaultPrevented && focused() === at) toNormal();
        }, 0);

        return;
      }
    }

    // A focused button is pressed by these, as without the mod.
    if (token === 'Enter' && typed === '' && isControl(at) && !isPicked(at)) {
      later(sync, SENT_MS);

      return;
    }

    // A held key adds nothing to a run: Space held is not Space twice.
    if (event.repeat && typed !== '') return take(event);

    if (contexts.includes('normal') && typed === '') {
      const next = countWith(count, token);

      if (next !== undefined) {
        take(event);
        count = next;
        setState({pending: String(next), hints: IDLE.hints});

        return;
      }
    }

    const keys = typed === '' ? token : `${typed} ${token}`;
    const match = matchKeys(host.config().keymaps, contexts, keys);

    if (match.kind === 'pending') {
      take(event);
      spaced ||= token === 'SPC';
      typed = keys;
      setState({
        pending: `${count ?? ''}${keys}`,
        hints: hintsAt(contexts, keys),
      });

      return;
    }

    const under = typed !== '' || count !== undefined;
    const n = count ?? 1;
    endRun();

    if (match.kind === 'none') {
      // A run that leads nowhere is dropped with its last key, as in Vim.
      if (under) take(event);

      return;
    }

    // In the message box Esc leaves it; the app must not take the same press for stopping the agent.
    take(event);
    if (event.repeat && !repeats(match.action)) return;
    spaced ||= token === 'SPC';
    run(match.action, match.label, n);
  };

  const on = {capture: true, signal: stop.signal} as const;
  const release = host.capture(event => {
    pressed(event);

    return event.defaultPrevented;
  });

  window.addEventListener(
    'keyup',
    event => {
      if (event.key !== ' ' || !spaced) return;
      spaced = false;
      take(event);
      event.stopImmediatePropagation();
    },
    on,
  );

  window.addEventListener(
    'focusin',
    () => {
      if (state.searching) return;
      endRun();
      const at = focused();
      const inOverlay = overlay()?.contains(at) === true;
      const cameOut = wasIn === 'overlay' && !inOverlay;
      wasIn = inOverlay ? 'overlay' : 'page';

      // The app puts the keyboard on Allow as an approval appears: here a next Enter, meant for the text, would
      // run the command. Unless the user walked there, the keyboard goes back to the conversation.
      if (
        !pointing &&
        inApproval(at) &&
        isControl(at) &&
        performance.now() - tabbedAt > 500
      )
        later(() => {
          if (focused() === at) toNormal();
        }, 0);
      // Opened from normal mode, a palette or dialog gives it back on closing, whatever had the keyboard. A field
      // other than the message box keeps it unless Esc closed the dialog: a command such as a rename opened it.
      else if (
        !pointing &&
        ((isComposer(at) && performance.now() < stayNormalUntil) ||
          (cameOut &&
            resting &&
            isTyping(at) &&
            (isComposer(at) || performance.now() - escapedAt < SENT_MS)))
      )
        later(toNormal, 0);
      else {
        if (!inOverlay) resting = !isTyping(at);
        sync();
      }
    },
    on,
  );

  window.addEventListener('focus', () => textCursor.focusing(), on);
  window.addEventListener('focusout', () => later(sync, 0), on);
  // From a plugin whose motion ends later, such as after a letter was typed: the cursor goes to the page's selection.
  document.addEventListener(
    'vim-follow',
    () => {
      const inCode = code();
      const at = focused();
      if (inCode) inCode.follow();
      // A selection put in a document gave it the keyboard.
      else if (!isTyping(at) || textRegion()?.contains(at)) textCursor.follow();
      leaveControl();
      sync();
    },
    on,
  );

  // What a plugin has to say, such as why it did nothing, in the place of Vim's own notes.
  document.addEventListener(
    'vim-note',
    event => {
      const {detail} = event as CustomEvent<unknown>;
      if (typeof detail === 'string' && detail !== '') note(detail);
    },
    on,
  );

  window.addEventListener(
    'pointerdown',
    event => {
      if (!event.isTrusted) return;
      pointing = true;
      walking++;
      if (held) held.length = 0;
      stayNormalUntil = 0;
      wasIn = 'page';
      setState({links: IDLE.links});
      endRun();
    },
    on,
  );

  window.addEventListener(
    'pointerup',
    event => {
      if (!event.isTrusted) return;
      pointing = false;
      later(() => {
        if (!isTyping(focused()) && !isEditor(focused())) textCursor.adopt();
        sync();
      }, 0);

      settle();
    },
    on,
  );

  window.addEventListener(
    'pointercancel',
    () => {
      pointing = false;
    },
    on,
  );

  host.changed(state);
  sync();

  return {
    sync,
    searchPreview,
    searchDone,
    stop() {
      stopped = true;
      release();
      stop.abort();
      for (const timer of timers) clearTimeout(timer);
      if (noteTimer !== undefined) clearTimeout(noteTimer);
      textCursor.cancel();
      textCursor.hide();
      codeCursor.dispose();
      paintMatches([]);
      unmark();
    },
  };
}
